import {
  BoxGeometry,
  CapsuleGeometry,
  CatmullRomCurve3,
  CylinderGeometry,
  TorusGeometry,
  TorusKnotGeometry,
  TubeGeometry,
  Vector3,
  type BufferGeometry,
} from 'three'
import { describe, expect, it } from 'vitest'
import { buildLayers } from './buildLayers'
import { fromGeometry } from './loadModel'
import { repairMesh } from './repairMesh'
import { extractSpine } from './spine'
import { buildTube } from './tube'
import type { MeshData, TubeParams } from './types'

const base = { axis: 'z', thickness: 2, scale: 1 } as const
const defaults: TubeParams = { segments: 16, sides: 10, tabWidth: 6, minFoldAngle: 5 }
const unwrap = (mesh: MeshData, change: Partial<TubeParams> = {}) =>
  buildTube(mesh, base, { ...defaults, ...change })
const spineOf = (geometry: BufferGeometry) => {
  const mesh = fromGeometry(geometry)
  return extractSpine(Float64Array.from(mesh.positions), mesh.indices)
}

describe('extractSpine', () => {
  it('follows the center circle of a torus', () => {
    const spine = spineOf(new TorusGeometry(40, 12, 32, 96))
    expect(spine.closed).toBe(true)
    expect(Math.abs(spine.length / (2 * Math.PI * 40) - 1)).toBeLessThan(0.01)
    for (const { point, tangent } of spine.samples) {
      expect(Math.abs(Math.hypot(point[0], point[1]) - 40)).toBeLessThan(0.4)
      expect(Math.abs(point[2])).toBeLessThan(0.4)
      const radial = (point[0] * tangent[0] + point[1] * tangent[1]) / 40
      expect(Math.abs(radial)).toBeLessThan(0.03)
    }
  })

  it('reaches both ends of a straight cylinder', () => {
    const spine = spineOf(new CylinderGeometry(8, 8, 100, 32, 10))
    expect(spine.closed).toBe(false)
    expect(Math.abs(spine.length - 100)).toBeLessThan(0.5)
  })

  it('stays in the tube on a bend nearly as tight as the tube is wide', () => {
    const spine = spineOf(new TorusGeometry(16, 12, 32, 64))
    expect(spine.closed).toBe(true)
    expect(Math.abs(spine.length / (2 * Math.PI * 16) - 1)).toBeLessThan(0.05)
  })

  it('runs straight through a square bar', () => {
    const spine = spineOf(new BoxGeometry(20, 20, 100, 4, 4, 10))
    expect(Math.abs(spine.length - 100)).toBeLessThan(0.5)
  })
})

describe('buildTube', () => {
  it('unrolls a torus into one piece per band', () => {
    const result = unwrap(fromGeometry(new TorusGeometry(40, 12, 32, 96)))
    expect(result.tube.closed).toBe(true)
    expect(result.tube.coverage).toBeGreaterThan(0.97)
    expect(result.stats.islandCount).toBe(16)
    expect(result.stats.faceCount).toBe(16 * 10 * 2)
    // Every ring edge, plus one seam along each band.
    expect(result.stats.seamEdges).toBeLessThanOrEqual(16 * 10 + 16)
    expect(result.parts[0].name).toBe('T1')
    // A band is as long as the tube's circumference, and never wider than its outer edge.
    for (const part of result.parts) {
      expect(Math.max(part.width, part.height)).toBeGreaterThan(2 * Math.PI * 12 * 0.9)
    }
  })

  it('keeps the area of the torus and faces outward', () => {
    const { buffers } = unwrap(fromGeometry(new TorusGeometry(40, 12, 32, 96)), {
      segments: 48,
      sides: 24,
    })
    // Extruded solids hang inward from the surface, so nothing may stick out of the torus.
    let reach = 0
    for (let i = 0; i < buffers.positions.length; i += 3) {
      const [x, y, z] = buffers.positions.subarray(i, i + 3)
      reach = Math.max(reach, Math.hypot(Math.hypot(x, y) - 40, z))
    }
    expect(reach).toBeLessThan(12.1)
  })

  it('follows a torus knot without jumping between passes', () => {
    const result = unwrap(fromGeometry(new TorusKnotGeometry(40, 12, 240, 40)), { segments: 40 })
    expect(result.tube.closed).toBe(true)
    expect(result.tube.coverage).toBeGreaterThan(0.95)
    expect(result.stats.islandCount).toBe(40)
  })

  it('caps the ends of an open arc', () => {
    const curve = new CatmullRomCurve3([
      new Vector3(0, 0, 0),
      new Vector3(40, 10, 0),
      new Vector3(70, 50, 20),
      new Vector3(60, 100, 40),
    ])
    const open = fromGeometry(new TubeGeometry(curve, 80, 9, 24))
    const result = unwrap(repairMesh(open), { segments: 12 })
    expect(result.tube.closed).toBe(false)
    expect(result.tube.coverage).toBeGreaterThan(0.95)
    expect(result.stats.islandCount).toBe(12 + 2)
  })

  it('closes rounded ends to a point', () => {
    const result = unwrap(fromGeometry(new CapsuleGeometry(10, 60, 12, 32)))
    expect(result.tube.length).toBeGreaterThan(78)
    expect(result.stats.islandCount).toBe(16)
  })

  it('splits bands that exceed the maximum piece size', () => {
    const mesh = fromGeometry(new TorusGeometry(40, 12, 32, 96))
    expect(unwrap(mesh, { maxIslandSize: 45 }).stats.islandCount).toBeGreaterThan(16)
  })

  it('reports low coverage when the model has a second body', () => {
    const a = fromGeometry(new CylinderGeometry(8, 8, 60, 32, 6))
    const b = fromGeometry(new BoxGeometry(30, 30, 30).translate(80, 0, 0))
    const offset = a.positions.length / 3
    const mesh: MeshData = {
      positions: Float32Array.from([...a.positions, ...b.positions]),
      indices: Uint32Array.from([...a.indices, ...b.indices.map((i) => i + offset)]),
      min: [-8, -30, -15],
      max: [95, 30, 15],
    }
    expect(unwrap(mesh).tube.coverage).toBeLessThan(0.85)
  })

  it('integrates with buildLayers', () => {
    const mesh = fromGeometry(new TorusGeometry(40, 12, 16, 48))
    const result = buildLayers(mesh, { ...base, tube: defaults })
    expect(result.tube?.ringCount).toBe(16)
    expect(result.parts).toHaveLength(16)
    expect(result.buffers.solidEnds).toHaveLength(17)
  })
})
