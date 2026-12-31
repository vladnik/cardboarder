import {
  BoxGeometry,
  OctahedronGeometry,
  SphereGeometry,
  TorusGeometry,
  type BufferGeometry,
} from 'three'
import { describe, expect, it } from 'vitest'
import { buildLayers } from './buildLayers'
import { nestContours, regionArea } from './contours'
import { fromGeometry } from './loadModel'
import { sliceMesh } from './sliceMesh'
import type { Axis, SliceLayer } from './types'

const slice = (geometry: BufferGeometry, thickness: number, axis: Axis = 'z', scale = 1) =>
  sliceMesh(fromGeometry(geometry), { axis, thickness, scale })
const areaOf = (layer: SliceLayer) =>
  nestContours(layer.closed).reduce((sum, region) => sum + regionArea(region), 0)

describe('sliceMesh', () => {
  it('slices a box into equal rectangles on every axis', () => {
    const cases: [Axis, number, number][] = [
      ['x', 5, 600],
      ['y', 10, 300],
      ['z', 15, 200],
    ]
    for (const [axis, count, area] of cases) {
      const layers = slice(new BoxGeometry(10, 20, 30), 2, axis)
      expect(layers).toHaveLength(count)
      for (const layer of layers) {
        expect(layer.open).toHaveLength(0)
        expect(layer.closed).toHaveLength(1)
        expect(layer.closed[0]).toHaveLength(8)
        expect(areaOf(layer)).toBeCloseTo(area, 3)
      }
    }
  })

  it('keeps a filled last layer when the height is not a multiple of thickness', () => {
    const layers = slice(new BoxGeometry(10, 10, 10), 3)
    expect(layers).toHaveLength(4)
    expect(areaOf(layers[3])).toBeCloseTo(100, 3)
  })

  it('applies the unit scale', () => {
    const layers = slice(new BoxGeometry(1, 1, 1), 5, 'z', 25.4)
    expect(layers).toHaveLength(6)
    expect(areaOf(layers[0])).toBeCloseTo(25.4 ** 2, 2)
  })

  it('matches the radius of a sphere at each height', () => {
    for (const layer of slice(new SphereGeometry(20, 128, 128), 4)) {
      const expected = Math.PI * (20 ** 2 - layer.plane ** 2)
      expect(Math.abs(areaOf(layer) - expected) / expected).toBeLessThan(0.01)
    }
  })

  it('finds the hole in a flat torus and two islands in an upright one', () => {
    const middle = (layers: SliceLayer[]) => nestContours(layers[2].closed)
    const flat = middle(slice(new TorusGeometry(20, 5, 32, 96), 2, 'z'))
    expect(flat).toHaveLength(1)
    expect(flat[0].holes).toHaveLength(1)

    const upright = nestContours(slice(new TorusGeometry(20, 5, 32, 96), 2, 'x')[12].closed)
    expect(upright).toHaveLength(2)
    expect(upright.every((region) => region.holes.length === 0)).toBe(true)
  })

  it('closes contours when vertices lie exactly on the plane', () => {
    // One layer of 20 puts the plane at 0, through four of the six vertices.
    const [layer] = slice(new OctahedronGeometry(10), 20)
    expect(layer.plane).toBe(0)
    expect(layer.open).toHaveLength(0)
    expect(layer.closed).toHaveLength(1)
    expect(areaOf(layer)).toBeCloseTo(200, 3)
  })

  it('reports an open mesh instead of closing it', () => {
    const geometry = new BoxGeometry(10, 10, 10)
    // The first six indices are the +X face.
    geometry.setIndex(Array.from(geometry.index!.array).slice(6))
    for (const layer of slice(geometry, 5)) {
      expect(layer.closed).toHaveLength(0)
      expect(layer.open).toHaveLength(1)
    }
  })

  it('rejects too many layers and flat models', () => {
    expect(() => slice(new BoxGeometry(1, 1, 1000), 1)).toThrow('limit 500')
    expect(() => slice(new BoxGeometry(10, 10, 0), 1)).toThrow('flat along Z')
  })
})

describe('nestContours', () => {
  it('treats an island inside a hole as a separate region', () => {
    const square = (r: number) => [-r, -r, r, -r, r, r, -r, r]
    const regions = nestContours([square(1), square(3), square(2)])
    expect(regions).toHaveLength(2)
    expect(regions.map(regionArea)).toEqual([20, 4])
  })
})

describe('buildLayers', () => {
  it('builds buffers whose ranges cover every layer', () => {
    const mesh = fromGeometry(new BoxGeometry(10, 10, 10))
    const { buffers, layerCount } = buildLayers(mesh, { axis: 'z', thickness: 3, scale: 1 })
    expect(layerCount).toBe(4)
    // Two caps and four walls, two triangles each.
    expect(buffers.solidEnds).toEqual([0, 36, 72, 108, 144])
    expect(buffers.positions.length).toBe(144 * 3)
    expect(buffers.outlineEnds.at(-1)).toBe(buffers.outlines.length / 3)
  })
})
