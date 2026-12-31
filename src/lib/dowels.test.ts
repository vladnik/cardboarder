import { BoxGeometry } from 'three'
import { describe, expect, it } from 'vitest'
import { buildLayers } from './buildLayers'
import type { Region } from './contours'
import { addDowelHoles } from './dowels'
import { fromGeometry } from './loadModel'

function rect(x: number, y: number, w: number, h: number): number[] {
  return [x, y, x + w, y, x + w, y + h, x, y + h]
}

describe('addDowelHoles', () => {
  it('does nothing when disabled or with fewer than two layers', () => {
    const regions: Region[][] = [[{ outer: rect(0, 0, 50, 50), holes: [] }]]
    expect(addDowelHoles(regions, { count: 2, diameter: 6 })).toEqual([])
    expect(regions[0][0].holes).toHaveLength(0)

    const twoLayers: Region[][] = [
      [{ outer: rect(0, 0, 50, 50), holes: [] }],
      [{ outer: rect(0, 0, 50, 50), holes: [] }],
    ]
    expect(addDowelHoles(twoLayers, { count: 0, diameter: 6 })).toEqual([])
    expect(addDowelHoles(twoLayers, undefined)).toEqual([])
    expect(twoLayers[0][0].holes).toHaveLength(0)
  })

  it('places aligned, well-spaced dowel holes across stacked layers', () => {
    const layers: Region[][] = Array.from({ length: 4 }, () => [
      { outer: rect(0, 0, 80, 40), holes: [] },
    ])

    const dowels = addDowelHoles(layers, { count: 2, diameter: 6 })
    expect(dowels).toHaveLength(2)
    expect(dowels[0].layerHits).toBe(4)
    expect(dowels[1].layerHits).toBe(4)

    // Two dowels should be spaced well apart to prevent rotation.
    const spacing = Math.hypot(dowels[0].u - dowels[1].u, dowels[0].v - dowels[1].v)
    expect(spacing).toBeGreaterThan(20)

    for (const regions of layers) {
      expect(regions[0].holes).toHaveLength(2)
    }
  })

  it('avoids existing holes and regions too narrow for the dowel', () => {
    // 40x40 square with a large 26x26 center hole leaves 7mm walls, too thin for a 6mm dowel + margin.
    const narrowWalls: Region[][] = [
      [{ outer: rect(0, 0, 40, 40), holes: [rect(7, 7, 26, 26)] }],
      [{ outer: rect(0, 0, 40, 40), holes: [rect(7, 7, 26, 26)] }],
    ]
    expect(addDowelHoles(narrowWalls, { count: 2, diameter: 6 })).toEqual([])
    expect(narrowWalls[0][0].holes).toHaveLength(1)
  })

  it('integrates with buildLayers to add dowel holes to parts and 3D buffers', () => {
    const mesh = fromGeometry(new BoxGeometry(60, 40, 12))
    const withoutDowels = buildLayers(mesh, { axis: 'z', thickness: 3, scale: 1 })
    const withDowels = buildLayers(mesh, {
      axis: 'z',
      thickness: 3,
      scale: 1,
      dowels: { count: 2, diameter: 6 },
    })

    expect(withoutDowels.dowelCount).toBe(0)
    expect(withDowels.dowelCount).toBe(2)
    expect(withoutDowels.parts[0].contours).toHaveLength(1)
    expect(withDowels.parts[0].contours).toHaveLength(3)
    expect(withDowels.buffers.outlines.length).toBeGreaterThan(withoutDowels.buffers.outlines.length)
  })
})
