import { describe, expect, it } from 'vitest'
import { rotateMesh } from './rotateMesh'
import type { MeshData } from './types'

function makeBox(sx: number, sy: number, sz: number): MeshData {
  const positions = new Float32Array([
    0, 0, 0,
    sx, 0, 0,
    sx, sy, 0,
    0, sy, 0,
    0, 0, sz,
    sx, 0, sz,
    sx, sy, sz,
    0, sy, sz,
  ])
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3])
  return {
    positions,
    indices,
    min: [0, 0, 0],
    max: [sx, sy, sz],
  }
}

describe('rotateMesh', () => {
  it('returns the same mesh reference for zero rotation', () => {
    const box = makeBox(10, 20, 30)
    expect(rotateMesh(box, { horizontal: 0, vertical: 0 })).toBe(box)
  })

  it('swaps X and Y dimensions when rotated 90 degrees horizontally', () => {
    const box = makeBox(10, 20, 30)
    const rotated = rotateMesh(box, { horizontal: 90, vertical: 0 })
    expect(rotated.max[0] - rotated.min[0]).toBeCloseTo(20, 5)
    expect(rotated.max[1] - rotated.min[1]).toBeCloseTo(10, 5)
    expect(rotated.max[2] - rotated.min[2]).toBeCloseTo(30, 5)
  })

  it('swaps Y and Z dimensions when rotated 90 degrees vertically', () => {
    const box = makeBox(10, 20, 30)
    const rotated = rotateMesh(box, { horizontal: 0, vertical: 90 })
    expect(rotated.max[0] - rotated.min[0]).toBeCloseTo(10, 5)
    expect(rotated.max[1] - rotated.min[1]).toBeCloseTo(30, 5)
    expect(rotated.max[2] - rotated.min[2]).toBeCloseTo(20, 5)
  })

  it('preserves indices and health metadata', () => {
    const box: MeshData = {
      ...makeBox(10, 20, 30),
      health: {
        watertight: true,
        boundaryEdges: 0,
        nonManifoldEdges: 0,
        duplicatesRemoved: 0,
        holesFilled: 0,
        facesFlipped: 0,
      },
    }
    const rotated = rotateMesh(box, { horizontal: 45, vertical: 30 })
    expect(rotated.indices).toBe(box.indices)
    expect(rotated.health).toBe(box.health)
  })
})
