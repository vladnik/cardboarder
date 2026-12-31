import { BoxGeometry } from 'three'
import { describe, expect, it } from 'vitest'
import { fromGeometry } from './loadModel'
import { repairMesh } from './repairMesh'
import type { MeshData } from './types'

function boxMesh(): MeshData {
  return fromGeometry(new BoxGeometry(10, 10, 10))
}

describe('repairMesh', () => {
  it('reports a clean watertight box as healthy with no repairs', () => {
    const mesh = repairMesh(boxMesh())
    expect(mesh.health).toEqual({
      watertight: true,
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      duplicatesRemoved: 0,
      holesFilled: 0,
      facesFlipped: 0,
    })
  })

  it('fixes flipped and inside-out triangle winding', () => {
    const clean = boxMesh()
    // Flip every triangle so the entire box is inside-out.
    const inverted = new Uint32Array(clean.indices)
    for (let i = 0; i < inverted.length; i += 3) {
      const tmp = inverted[i + 1]
      inverted[i + 1] = inverted[i + 2]
      inverted[i + 2] = tmp
    }
    const repaired = repairMesh({ ...clean, indices: inverted })
    expect(repaired.health?.watertight).toBe(true)
    expect(repaired.health?.facesFlipped).toBe(12)
  })

  it('fixes a single inverted face among outward faces', () => {
    const clean = boxMesh()
    const indices = new Uint32Array(clean.indices)
    ;[indices[1], indices[2]] = [indices[2], indices[1]]
    const repaired = repairMesh({ ...clean, indices })
    expect(repaired.health?.watertight).toBe(true)
    expect(repaired.health?.facesFlipped).toBe(1)
  })

  it('removes duplicate triangles', () => {
    const clean = boxMesh()
    const withDup = new Uint32Array(clean.indices.length + 3)
    withDup.set(clean.indices)
    withDup.set(clean.indices.subarray(0, 3), clean.indices.length)
    const repaired = repairMesh({ ...clean, indices: withDup })
    expect(repaired.health?.duplicatesRemoved).toBe(1)
    expect(repaired.health?.watertight).toBe(true)
    expect(repaired.indices.length).toBe(clean.indices.length)
  })

  it('patches a missing triangle hole on a closed mesh', () => {
    const clean = boxMesh()
    // Drop the last triangle to create a 3-edge hole.
    const holed = clean.indices.subarray(0, clean.indices.length - 3)
    const repaired = repairMesh({ ...clean, indices: holed })
    expect(repaired.health?.holesFilled).toBe(1)
    expect(repaired.health?.watertight).toBe(true)
    expect(repaired.indices.length).toBe(clean.indices.length)
  })

  it('detects non-manifold edges shared by 3 triangles', () => {
    const positions = new Float32Array([
      0, 0, 0,
      10, 0, 0,
      5, 10, 0,
      5, 0, 10,
      5, -10, 0,
    ])
    // Edge (0, 1) is shared by 3 triangles.
    const indices = new Uint32Array([0, 1, 2, 0, 1, 3, 0, 1, 4])
    const repaired = repairMesh({
      positions,
      indices,
      min: [0, -10, 0],
      max: [10, 10, 10],
    })
    expect(repaired.health?.watertight).toBe(false)
    expect(repaired.health?.nonManifoldEdges).toBe(1)
  })
})
