import { BoxGeometry, CylinderGeometry, TorusGeometry, type BufferGeometry } from 'three'
import { describe, expect, it } from 'vitest'
import { buildLayers } from './buildLayers'
import { fromGeometry } from './loadModel'
import { repairMesh } from './repairMesh'
import {
  analyzeEdgeCut,
  cutMeshByEdges,
  findBodies,
  MAX_BODIES,
  optionsFor,
  resolveEdgeCutPath,
  shortestEdgePath,
  splitMesh,
  stripInnerWalls,
  submeshName,
} from './submeshes'
import type { MeshData, SubmeshOptions } from './types'

function join(...geometries: BufferGeometry[]): MeshData {
  const positions: number[] = []
  const indices: number[] = []
  const min: MeshData['min'] = [Infinity, Infinity, Infinity]
  const max: MeshData['max'] = [-Infinity, -Infinity, -Infinity]
  for (const geometry of geometries) {
    const mesh = fromGeometry(geometry)
    const offset = positions.length / 3
    positions.push(...mesh.positions)
    indices.push(...Array.from(mesh.indices, (i) => i + offset))
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], mesh.min[k])
      max[k] = Math.max(max[k], mesh.max[k])
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices), min, max }
}

const torus = () => new TorusGeometry(40, 10, 24, 64)
const box = () => new BoxGeometry(30, 30, 30).translate(100, 0, 0)
const surface = { tabWidth: 6, minFoldAngle: 5 }
const tube = { ...surface, segments: 12, sides: 12 }
const base = { axis: 'z', thickness: 2, scale: 1 } as const

describe('findBodies', () => {
  it('separates bodies that do not touch, with their own bounds', () => {
    const bodies = findBodies(join(box(), torus()))
    expect(bodies.map((body) => body.indices.length / 3)).toEqual([24 * 64 * 2, 12])
    expect(bodies[1].min).toEqual([85, -15, -15])
    expect(bodies[1].positions).toHaveLength(8 * 3)
  })

  it('groups the smallest bodies when there are very many', () => {
    const boxes = Array.from({ length: MAX_BODIES + 5 }, (_, i) =>
      new BoxGeometry(1, 1, 1).translate(i * 3, 0, 0),
    )
    const bodies = findBodies(join(...boxes))
    expect(bodies).toHaveLength(MAX_BODIES)
    expect(bodies.reduce((sum, body) => sum + body.indices.length / 3, 0)).toBe(boxes.length * 12)
  })
})

describe('splitMesh', () => {
  it('splits only the chosen submesh and keeps every piece watertight', () => {
    const pieces = splitMesh(join(torus(), box()), [{ target: '1', axis: 'x', position: 0.5 }])
    expect(pieces.map(({ id, name }) => [id, name])).toEqual([
      ['1.1', 'A'],
      ['1.2', 'B'],
      ['2', 'C'],
    ])
    for (const { mesh } of pieces) expect(repairMesh(mesh).health?.watertight).toBe(true)
  })

  it('separates disconnected pieces on the same side of a cut', () => {
    // Off center, the plane leaves one arc on each side; a second cut splits an arc's legs.
    const pieces = splitMesh(fromGeometry(torus()), [
      { target: '1', axis: 'x', position: 0.5 },
      { target: '1.2', axis: 'x', position: 0.4 },
    ])
    expect(pieces.map(({ id }) => id)).toEqual(['1.1', '1.2.1', '1.2.2', '1.2.3'])
  })

  it('ignores splits of submeshes that no longer exist', () => {
    const pieces = splitMesh(fromGeometry(torus()), [{ target: '7', axis: 'x', position: 0.5 }])
    expect(pieces.map(({ id }) => id)).toEqual(['1'])
  })

  it('names submeshes past Z', () => {
    expect([0, 25, 26, 52].map(submeshName)).toEqual(['A', 'Z', 'AA', 'BA'])
  })
})

describe('optionsFor', () => {
  it('inherits from the submesh a piece was split from', () => {
    const fallback: SubmeshOptions = { method: 'surface', triangles: 150, segments: 24, sides: 24 }
    const own: SubmeshOptions = { ...fallback, method: 'tube' }
    expect(optionsFor('1.2.1', { '1.2': own }, fallback)).toBe(own)
    expect(optionsFor('1.1', { '1.2': own }, fallback)).toBe(fallback)
    expect(optionsFor('12', { '1': own }, fallback)).toBe(fallback)
  })
})

describe('buildLayers with submeshes', () => {
  it('unwraps each submesh with its own method', () => {
    const [a, b] = splitMesh(join(torus(), box()), [])
    const result = buildLayers(a.mesh, {
      ...base,
      submeshes: [
        { name: 'A', mesh: a.mesh, tube },
        { name: 'B', mesh: b.mesh, surface },
      ],
    })
    expect(result.submeshes?.map(({ islandCount }) => islandCount)).toEqual([12, 1])
    expect(result.parts.map(({ name }) => name)).toEqual([
      ...Array.from({ length: 12 }, (_, i) => `A${i + 1}`),
      'B1',
    ])
    expect(result.parts.map(({ number }) => number)).toEqual(result.parts.map((_, i) => i + 1))
    expect(result.buffers.solidEnds).toHaveLength(14)
    expect(result.buffers.solidEnds.at(-1)).toBe(result.buffers.positions.length / 3)

    // Seam numbers never repeat between submeshes.
    const edges = result.parts.map((part) => part.edgeLabels?.map(({ text }) => Number(text)) ?? [])
    expect(Math.min(...edges[12])).toBeGreaterThan(Math.max(...edges.slice(0, 12).flat()))
  })

  it('unwraps a handle cut off a body as a tube', () => {
    const mesh = fromGeometry(torus())
    const [, handle] = splitMesh(mesh, [{ target: '1', axis: 'x', position: 0.5 }])
    const result = buildLayers(mesh, {
      ...base,
      submeshes: [{ name: 'B', mesh: handle.mesh, tube }],
    })
    expect(result.submeshes?.[0].tube?.closed).toBe(false)
    expect(result.submeshes?.[0].tube?.coverage).toBeGreaterThan(0.95)
    expect(result.parts).toHaveLength(12 + 2)
  })

  it('reports a failing submesh without losing the others', () => {
    const flat: MeshData = {
      positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
      indices: new Uint32Array([0, 1, 2]),
      min: [0, 0, 0],
      max: [10, 10, 0],
    }
    const good = fromGeometry(new CylinderGeometry(8, 8, 60, 24, 4))
    const result = buildLayers(good, {
      ...base,
      submeshes: [
        { name: 'A', mesh: flat, tube },
        { name: 'B', mesh: good, tube },
      ],
    })
    expect(result.submeshes?.[0].error).toMatch(/cross-section/)
    expect(result.parts.length).toBeGreaterThan(0)
    expect(() =>
      buildLayers(good, { ...base, submeshes: [{ name: 'A', mesh: flat, tube }] }),
    ).toThrow(/Part A/)
  })
})

describe('edge cuts', () => {
  it('extracts one face of a box along its closed surface edge loop', () => {
    const mesh = fromGeometry(new BoxGeometry(20, 20, 20))
    // Find the 4 vertices on the +Z face (z > 0), ordered around the face perimeter.
    const topVerts: number[] = []
    for (let v = 0; v < mesh.positions.length / 3; v++) {
      if (mesh.positions[v * 3 + 2] > 0) topVerts.push(v)
    }
    topVerts.sort((a, b) => {
      const angA = Math.atan2(mesh.positions[a * 3 + 1], mesh.positions[a * 3])
      const angB = Math.atan2(mesh.positions[b * 3 + 1], mesh.positions[b * 3])
      return angA - angB
    })
    expect(topVerts).toHaveLength(4)

    const path = resolveEdgeCutPath(mesh, topVerts, true)
    expect(path[0]).toBe(topVerts[0])
    expect(path.at(-1)).toBe(topVerts[0])

    const pieces = splitMesh(mesh, [
      { kind: 'edges', target: '1', vertices: topVerts, closed: true },
    ])
    expect(pieces.map(({ id, name }) => [id, name])).toEqual([
      ['1.1', 'A'],
      ['1.2', 'B'],
    ])
    // 10 triangles for the 5 remaining faces, 2 triangles for the extracted +Z face.
    expect(pieces.map(({ mesh: m }) => m.indices.length / 3)).toEqual([10, 2])
  })

  it('returns null when the specified edges do not separate the mesh', () => {
    const mesh = fromGeometry(new BoxGeometry(20, 20, 20))
    // A single edge on a closed box does not separate it.
    const path = shortestEdgePath(mesh, 0, 1)
    expect(path.length).toBeGreaterThanOrEqual(2)
    expect(cutMeshByEdges(mesh, [0, 1], false)).toBeNull()
    // splitMesh leaves the piece intact when an edge cut does not separate it.
    const pieces = splitMesh(mesh, [{ kind: 'edges', target: '1', vertices: [0, 1], closed: false }])
    expect(pieces).toHaveLength(1)
  })

  it('splits an open mesh along an open path from boundary to boundary', () => {
    // 2x1 quad strip (4 triangles, 6 vertices) in the XY plane.
    const strip: MeshData = {
      positions: new Float32Array([
        0, 0, 0, // 0
        10, 0, 0, // 1
        20, 0, 0, // 2
        0, 10, 0, // 3
        10, 10, 0, // 4
        20, 10, 0, // 5
      ]),
      indices: new Uint32Array([0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4]),
      min: [0, 0, 0],
      max: [20, 10, 0],
    }
    // Cut along the middle edge between vertex 1 and vertex 4.
    const parts = cutMeshByEdges(strip, [1, 4], false)
    expect(parts).not.toBeNull()
    expect(parts?.map((p) => p.indices.length / 3)).toEqual([2, 2])
  })

  it('diagnoses an open path ending in the middle of a closed surface', () => {
    const mesh = fromGeometry(new BoxGeometry(20, 20, 20))
    const diagnosis = analyzeEdgeCut(mesh, [0, 1], false)
    expect(diagnosis.parts).toBeNull()
    expect(diagnosis.reason).toBe('open-ends')
    expect(diagnosis.endpointsOnBoundary).toEqual([false, false])
  })

  it('diagnoses a cut that runs along boundary edges', () => {
    const strip: MeshData = {
      positions: new Float32Array([0, 0, 0, 10, 0, 0, 20, 0, 0, 0, 10, 0, 10, 10, 0, 20, 10, 0]),
      indices: new Uint32Array([0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4]),
      min: [0, 0, 0],
      max: [20, 10, 0],
    }
    // Along the top rim (3-4-5): both ends are on the boundary, but there is
    // no surface across those edges to separate.
    const diagnosis = analyzeEdgeCut(strip, [3, 4, 5], false)
    expect(diagnosis.parts).toBeNull()
    expect(diagnosis.reason).toBe('boundary-edges')
    expect(diagnosis.boundaryBlockedEdges).toBe(2)
    expect(diagnosis.endpointsOnBoundary).toEqual([true, true])
  })

  it('diagnoses a loop around a torus tube as non-separating', () => {
    const mesh = fromGeometry(new TorusGeometry(50, 20, 24, 64))
    // Vertices nearest a meridian ring (u=0, tube centre at (50,0,0)), in order.
    const anchors: number[] = []
    for (let k = 0; k < 8; k++) {
      const v = (k / 8) * Math.PI * 2
      const target = [50 + 20 * Math.cos(v), 0, 20 * Math.sin(v)]
      let best = -1
      let bestDist = Infinity
      for (let vertex = 0; vertex < mesh.positions.length / 3; vertex++) {
        const dist =
          (mesh.positions[vertex * 3] - target[0]) ** 2 +
          (mesh.positions[vertex * 3 + 1] - target[1]) ** 2 +
          (mesh.positions[vertex * 3 + 2] - target[2]) ** 2
        if (dist < bestDist) {
          bestDist = dist
          best = vertex
        }
      }
      anchors.push(best)
    }
    expect(new Set(anchors).size).toBe(anchors.length)
    const diagnosis = analyzeEdgeCut(mesh, anchors, true)
    expect(diagnosis.parts).toBeNull()
    expect(diagnosis.reason).toBe('non-separating')
    expect(diagnosis.repeatedVertices).toBe(0)
  })

  it('reports no failure reason when the cut separates', () => {
    const mesh = fromGeometry(new BoxGeometry(20, 20, 20))
    const strip: MeshData = {
      positions: new Float32Array([0, 0, 0, 10, 0, 0, 20, 0, 0, 0, 10, 0, 10, 10, 0, 20, 10, 0]),
      indices: new Uint32Array([0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4]),
      min: [0, 0, 0],
      max: [20, 10, 0],
    }
    expect(analyzeEdgeCut(strip, [1, 4], false).reason).toBeNull()
    expect(analyzeEdgeCut(mesh, [0], true).reason).toBe('too-short')
    expect(analyzeEdgeCut(mesh, [0], true).parts).toBeNull()
  })

  it('extracts the main loop when the path backtracks or pinches off a triangle', () => {
    // 6x6 grid of quads; vertex (x, y) is y * 7 + x, with diagonals from (x, y) to (x+1, y+1).
    const at = (x: number, y: number) => y * 7 + x
    const positions: number[] = []
    const indices: number[] = []
    for (let y = 0; y <= 6; y++) for (let x = 0; x <= 6; x++) positions.push(x, y, 0)
    for (let y = 0; y < 6; y++) {
      for (let x = 0; x < 6; x++) {
        indices.push(at(x, y), at(x + 1, y), at(x + 1, y + 1))
        indices.push(at(x, y), at(x + 1, y + 1), at(x, y + 1))
      }
    }
    const grid: MeshData = {
      positions: new Float32Array(positions),
      indices: new Uint32Array(indices),
      min: [0, 0, 0],
      max: [6, 6, 0],
    }
    const corners = [at(1, 1), at(4, 1), at(4, 4), at(1, 4)]
    const counts = (vertices: number[]) =>
      analyzeEdgeCut(grid, vertices, true).parts?.map((part) => part.indices.length / 3)
    expect(counts(corners)).toEqual([54, 18])
    // Spur from a corner out to (5, 1) and back.
    expect(counts([at(1, 1), at(4, 1), at(5, 1), at(4, 1), at(4, 4), at(1, 4)])).toEqual([54, 18])
    // Extra triangle (4,1) -> (5,1) -> (5,2) -> (4,1) pinched off at a corner.
    expect(
      counts([at(1, 1), at(4, 1), at(5, 1), at(5, 2), at(4, 1), at(4, 4), at(1, 4)]),
    ).toEqual([54, 18])
  })

  it('strips inward-facing inner walls from a thickened shell', () => {
    const outer = fromGeometry(new BoxGeometry(20, 20, 20))
    const innerRaw = fromGeometry(new BoxGeometry(16, 16, 16))
    // Flip inner box winding so its normals point inward (like a hollow shell's inner wall).
    const innerIndices = new Uint32Array(innerRaw.indices.length)
    for (let i = 0; i < innerRaw.indices.length; i += 3) {
      innerIndices[i] = innerRaw.indices[i]
      innerIndices[i + 1] = innerRaw.indices[i + 2]
      innerIndices[i + 2] = innerRaw.indices[i + 1]
    }
    const offset = outer.positions.length / 3
    const positions = new Float32Array(outer.positions.length + innerRaw.positions.length)
    positions.set(outer.positions, 0)
    positions.set(innerRaw.positions, outer.positions.length)
    const indices = new Uint32Array(outer.indices.length + innerIndices.length)
    indices.set(outer.indices, 0)
    for (let i = 0; i < innerIndices.length; i++) indices[outer.indices.length + i] = innerIndices[i] + offset
    const shell: MeshData = { positions, indices, min: outer.min, max: outer.max }

    const stripped = stripInnerWalls(shell)
    expect(stripped).not.toBeNull()
    expect(stripped!.indices.length / 3).toBe(outer.indices.length / 3)
  })
})
