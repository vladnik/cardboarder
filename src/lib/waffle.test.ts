import { BoxGeometry, SphereGeometry, TorusGeometry, TorusKnotGeometry, type BufferGeometry } from 'three'
import { describe, expect, it } from 'vitest'
import { buildLayers } from './buildLayers'
import { materialAlong, regionArea } from './contours'
import { fromGeometry } from './loadModel'
import { buildParts } from './parts'
import { splitOversizedPart } from './splitPart'
import type { Axis } from './types'
import { buildWaffle, type Rib } from './waffle'

const waffle = (geometry: BufferGeometry, axis: Axis = 'z', spacing = 25, clearance = 0) =>
  buildWaffle(fromGeometry(geometry), { axis, thickness: 3, scale: 1 }, { spacing, clearance })
const areaOf = (rib: Rib) => rib.regions.reduce((sum, region) => sum + regionArea(region), 0)
const contoursOf = (rib: Rib) => rib.regions.flatMap(({ outer, holes }) => [outer, ...holes])

/** Material of two perpendicular ribs along the line where they cross. */
function alongCrossing(a: Rib, b: Rib) {
  return {
    a: materialAlong(contoursOf(a), 0, b.plane),
    b: materialAlong(contoursOf(b), 1, a.plane),
  }
}

describe('buildWaffle', () => {
  it('notches a box to half height at every crossing, on every axis', () => {
    for (const axis of ['x', 'y', 'z'] as const) {
      const { ribs, stats } = waffle(new BoxGeometry(100, 100, 100), axis, 25, 0.2)
      expect(stats).toMatchObject({ joints: 16, loosePieces: 0, brokenPieces: 0 })
      expect(ribs).toHaveLength(8)
      for (const rib of ribs) {
        expect(rib.axis).not.toBe(axis)
        expect(rib.regions).toHaveLength(1)
        // Four open notches add four corners each to the rectangle.
        expect(rib.regions[0].outer).toHaveLength(2 * (4 + 4 * 4))
        expect(areaOf(rib)).toBeCloseTo(100 * 100 - 4 * 3.2 * 50, 1)
      }
      for (const a of ribs.slice(0, 4)) {
        for (const b of ribs.slice(4)) {
          const spans = alongCrossing(a, b)
          expect(spans.a[0][0]).toBeCloseTo(-50, 3)
          expect(spans.a[0][1]).toBeCloseTo(0, 3)
          expect(spans.b[0][0]).toBeCloseTo(0, 3)
          expect(spans.b[0][1]).toBeCloseTo(50, 3)
        }
      }
    }
  })

  it('leaves the way in open across the whole notch width on curved outlines', () => {
    const { ribs, stats } = waffle(new SphereGeometry(50, 64, 48), 'z', 20)
    expect(stats.brokenPieces).toBe(0)
    const first = ribs.filter((rib) => rib.axis === 'x')
    const second = ribs.filter((rib) => rib.axis === 'y')
    for (const a of first) {
      for (const b of second) {
        for (const offset of [-1.49, 0, 1.49]) {
          for (const [, high] of materialAlong(contoursOf(a), 0, b.plane + offset)) {
            expect(high).toBeLessThan(0.01)
          }
          for (const [low] of materialAlong(contoursOf(b), 1, a.plane + offset)) {
            expect(low).toBeGreaterThan(-0.01)
          }
        }
      }
    }
  })

  it('never makes ribs overlap, and lets ring shaped ribs slide together', () => {
    // Upright ring: its ribs cross the same line at the top and at the bottom.
    const { ribs, stats } = waffle(new TorusGeometry(40, 12, 32, 96), 'y', 10)
    expect(stats.joints).toBeGreaterThan(0)
    const [first, second] = [ribs[0].axis, ribs.at(-1)!.axis]
    for (const a of ribs.filter((rib) => rib.axis === first)) {
      for (const b of ribs.filter((rib) => rib.axis === second)) {
        const spans = alongCrossing(a, b)
        for (const [aLow, aHigh] of spans.a) {
          for (const [bLow, bHigh] of spans.b) {
            expect(Math.min(aHigh, bHigh) - Math.max(aLow, bLow)).toBeLessThan(0.02)
          }
        }
      }
    }
  })

  it('reports pieces that nothing holds', () => {
    // One rib each way still makes a joint; the sample must survive as well.
    expect(waffle(new BoxGeometry(20, 20, 20)).stats).toMatchObject({ joints: 1, loosePieces: 0 })
    const { ribs } = waffle(new TorusKnotGeometry(40, 12, 240, 40), 'z', 20)
    for (const rib of ribs) {
      expect(rib.open).toHaveLength(0)
      expect(areaOf(rib)).toBeGreaterThan(0)
    }
  })

  it('rejects ribs that are too close together and flat models', () => {
    expect(() => waffle(new BoxGeometry(50, 50, 50), 'z', 5)).toThrow('twice')
    expect(() => waffle(new BoxGeometry(50, 0, 50))).toThrow('flat along Y')
  })

  it('offsets rib planes along each active axis and keeps them inside the model', () => {
    const mesh = fromGeometry(new BoxGeometry(100, 100, 100))
    const shifted = buildWaffle(
      mesh,
      { axis: 'z', thickness: 3, scale: 1 },
      { spacing: 25, clearance: 0, offset: { x: 5, y: -7.5, z: 10 } },
    )
    const xPlanes = shifted.ribs.filter((rib) => rib.axis === 'x').map((rib) => rib.plane)
    const yPlanes = shifted.ribs.filter((rib) => rib.axis === 'y').map((rib) => rib.plane)
    expect(xPlanes).toEqual([-32.5, -7.5, 17.5, 42.5])
    expect(yPlanes).toEqual([-45, -20, 5, 30])

    // Half-spacing offset drops grazing boundary planes instead of slicing on the face.
    const halfShifted = buildWaffle(
      mesh,
      { axis: 'x', thickness: 3, scale: 1 },
      { spacing: 25, clearance: 0, offset: { x: 0, y: 12.5, z: -12.5 } },
    )
    expect(halfShifted.ribs.filter((rib) => rib.axis === 'y').map((rib) => rib.plane)).toEqual([
      -25, 0, 25,
    ])
    expect(halfShifted.ribs.filter((rib) => rib.axis === 'z').map((rib) => rib.plane)).toEqual([
      -25, 0, 25,
    ])
  })
})

describe('buildLayers with a waffle grid', () => {
  it('names parts after their ribs and keeps the preview inside the model', () => {
    const mesh = fromGeometry(new BoxGeometry(60, 40, 30))
    const { parts, buffers, layerCount } = buildLayers(mesh, {
      axis: 'z',
      thickness: 3,
      scale: 1,
      waffle: { spacing: 20, clearance: 0 },
    })
    expect(layerCount).toBe(5)
    expect(parts.map((part) => part.name)).toEqual(['X1', 'X2', 'X3', 'Y1', 'Y2'])
    const limits = [30, 20, 15]
    for (let i = 0; i < buffers.positions.length; i++) {
      expect(Math.abs(buffers.positions[i])).toBeLessThanOrEqual(limits[i % 3] + 1e-3)
    }
    expect(buffers.solidEnds.at(-1)).toBe(buffers.positions.length / 3)
  })
  it('colors loose and broken waffle pieces differently from attached pieces', () => {
    const mesh = fromGeometry(new TorusKnotGeometry(40, 12, 240, 40))
    const { ribs, stats } = buildWaffle(
      mesh,
      { axis: 'z', thickness: 3, scale: 1 },
      { spacing: 20, clearance: 0 },
    )
    const statuses = ribs.flatMap((rib) => rib.regionStatuses ?? [])
    expect(statuses.filter((status) => status === 'loose').length).toBe(stats.loosePieces)
    expect(statuses.includes('attached')).toBe(true)

    const { buffers } = buildLayers(mesh, {
      axis: 'z',
      thickness: 3,
      scale: 1,
      waffle: { spacing: 20, clearance: 0 },
    })
    const uniqueColors = new Set<string>()
    for (let i = 0; i < buffers.colors.length; i += 3) {
      uniqueColors.add(
        `${buffers.colors[i].toFixed(2)},${buffers.colors[i + 1].toFixed(2)},${buffers.colors[i + 2].toFixed(2)}`,
      )
    }
    // Attached pieces alone have 2 colors (face + edge); loose/broken pieces add more.
    if (stats.loosePieces > 0 || stats.brokenPieces > 0) {
      expect(uniqueColors.size).toBeGreaterThan(2)
    }
  })
})

describe('splitting a notched rib', () => {
  it('keeps tabs off the notches and loses no material', () => {
    const { ribs } = waffle(new BoxGeometry(300, 300, 300), 'z', 30)
    const [part] = buildParts([], [ribs[0].regions])
    const tiles = splitOversizedPart(part, 205, 269)!
    const area = (contours: number[][]) =>
      regionArea({ outer: contours[0], holes: contours.slice(1) })
    const total = tiles.reduce((sum, tile) => sum + area(tile.contours), 0)
    // Every tab adds to one tile exactly what it takes from the other.
    expect(total).toBeCloseTo(area(part.contours), 0)
    expect(tiles.some((tile) => tile.contours[0].length > 60)).toBe(true)
  })
})
