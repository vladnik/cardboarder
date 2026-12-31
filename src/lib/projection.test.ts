import { BoxGeometry, TorusKnotGeometry } from 'three'
import { describe, expect, it } from 'vitest'
import { buildLayers } from './buildLayers'
import { fromGeometry } from './loadModel'
import { buildProjection } from './projection'
import type { MeshData, ProjectionParams, SliceParams } from './types'

const base: SliceParams = { axis: 'z', thickness: 2, scale: 1 }
const options = (change: Partial<ProjectionParams> = {}): ProjectionParams => ({
  tabWidth: 0,
  minFoldAngle: 5,
  ...change,
})

/** An open arch, 40 mm long, bent around the Y axis with a radius of 50 mm. */
function arch(halfAngle: number): MeshData {
  const steps = 24
  const positions: number[] = []
  const indices: number[] = []
  for (let i = 0; i <= steps; i++) {
    const angle = -halfAngle + (2 * halfAngle * i) / steps
    for (const y of [0, 40]) positions.push(50 * Math.sin(angle), y, 50 * Math.cos(angle))
  }
  for (let i = 0; i < steps; i++) {
    const a = i * 2
    indices.push(a, a + 2, a + 3, a, a + 3, a + 1)
  }
  return {
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
    min: [-50, 0, 0],
    max: [50, 40, 50],
  }
}

describe('buildProjection', () => {
  it('projects a flat quad as one exact piece with zero deviation', () => {
    const quad: MeshData = {
      positions: new Float32Array([0, 0, 0, 40, 0, 0, 40, 30, 0, 0, 30, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      min: [0, 0, 0],
      max: [40, 30, 0],
    }
    const result = buildProjection(quad, base, options())
    expect(result.parts).toHaveLength(1)
    expect(result.stats.islandCount).toBe(1)
    expect(result.projection.maxDeviation).toBeCloseTo(0, 3)
    const sides = [result.parts[0].width, result.parts[0].height].sort((a, b) => a - b)
    expect(sides[0]).toBeCloseTo(30, 2)
    expect(sides[1]).toBeCloseTo(40, 2)
  })

  it('stretches a projected arch to its true length along the surface', () => {
    const halfAngle = 0.9
    const result = buildProjection(arch(halfAngle), base, options())
    expect(result.parts).toHaveLength(1)
    expect(result.projection.maxDeviation).toBeGreaterThan(5)
    const sides = [result.parts[0].width, result.parts[0].height].sort((a, b) => a - b)
    expect(sides[0]).toBeCloseTo(40, 0)
    // The bare projection would be 2 * 50 * sin(0.9) = 78.3 mm long.
    expect(Math.abs(sides[1] - 100 * halfAngle)).toBeLessThan(0.5)
  })

  it('produces one single piece even for a closed body', () => {
    const result = buildProjection(fromGeometry(new BoxGeometry(40, 30, 10)), base, options())
    expect(result.parts).toHaveLength(1)
    expect(result.stats.islandCount).toBe(1)
    expect(result.projection.maxDeviation).toBeCloseTo(5, 3)
    expect(result.buffers.solidEnds).toHaveLength(2)
  })

  it('works inside a multi-part model', () => {
    const mesh = fromGeometry(new TorusKnotGeometry(40, 12, 120, 16))
    const result = buildLayers(mesh, {
      ...base,
      submeshes: [{ name: 'A', mesh, projection: options() }],
    })
    expect(result.parts).toHaveLength(1)
    expect(result.parts[0].name).toBe('A1')
    expect(result.submeshes?.[0].islandCount).toBe(1)
    expect(result.submeshes?.[0].projection?.maxDeviation).toBeGreaterThan(0)
    expect(result.buffers.solidEnds).toHaveLength(2)
    expect(result.buffers.positions.every(Number.isFinite)).toBe(true)
  })
})
