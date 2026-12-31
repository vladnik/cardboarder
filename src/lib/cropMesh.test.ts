import { BoxGeometry, TorusKnotGeometry } from 'three'
import { describe, expect, it } from 'vitest'
import { cropMesh, isCropped } from './cropMesh'
import { fromGeometry } from './loadModel'
import { sliceMesh } from './sliceMesh'
import { DEFAULT_CROP } from './types'

describe('cropMesh', () => {
  it('returns the original mesh when uncropped', () => {
    const mesh = fromGeometry(new BoxGeometry(20, 30, 40))
    expect(isCropped(DEFAULT_CROP)).toBe(false)
    expect(cropMesh(mesh, DEFAULT_CROP)).toBe(mesh)
  })

  it('crops a box along X, Y, and Z and keeps slices closed', () => {
    const mesh = fromGeometry(new BoxGeometry(20, 30, 40))
    const cropped = cropMesh(mesh, {
      x: [0.25, 0.75],
      y: [0.1, 0.9],
      z: [0.2, 0.8],
    })

    expect(cropped.min[0]).toBeCloseTo(-5, 4)
    expect(cropped.max[0]).toBeCloseTo(5, 4)
    expect(cropped.min[1]).toBeCloseTo(-12, 4)
    expect(cropped.max[1]).toBeCloseTo(12, 4)
    expect(cropped.min[2]).toBeCloseTo(-12, 4)
    expect(cropped.max[2]).toBeCloseTo(12, 4)

    for (const axis of ['x', 'y', 'z'] as const) {
      const layers = sliceMesh(cropped, { axis, thickness: 2, scale: 1 })
      expect(layers.length).toBeGreaterThan(0)
      for (const layer of layers) {
        expect(layer.open).toHaveLength(0)
        expect(layer.closed.length).toBeGreaterThan(0)
      }
    }
  })

  it('crops a torus knot along all three axes with closed slices', () => {
    const mesh = fromGeometry(new TorusKnotGeometry(20, 6, 80, 16))
    const cropped = cropMesh(mesh, {
      x: [0.2, 0.8],
      y: [0.15, 0.85],
      z: [0.25, 0.75],
    })

    const origSpanX = mesh.max[0] - mesh.min[0]
    expect(cropped.max[0] - cropped.min[0]).toBeCloseTo(origSpanX * 0.6, 1)

    const layers = sliceMesh(cropped, { axis: 'z', thickness: 3, scale: 1 })
    expect(layers.length).toBeGreaterThan(0)
    const openCount = layers.reduce((sum, l) => sum + l.open.length, 0)
    expect(openCount).toBe(0)
  })
})
