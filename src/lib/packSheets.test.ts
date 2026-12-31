import { BoxGeometry, TorusGeometry } from 'three'
import { describe, expect, it } from 'vitest'
import { buildLayers } from './buildLayers'
import { signedArea } from './contours'
import { fromGeometry } from './loadModel'
import { packSheets, placePoint, type Placement, type SheetSpec } from './packSheets'
import { buildParts } from './parts'
import type { Part, SliceLayer } from './types'

const layerOf = (...closed: number[][]): SliceLayer => ({ bottom: 0, plane: 0, closed, open: [] })
const rectangle = (width: number, height: number, x = 0, y = 0) => [
  x, y, x + width, y, x + width, y + height, x, y + height,
]
const partsOf = (sizes: [number, number][]): Part[] =>
  buildParts(sizes.map(([width, height]) => layerOf(rectangle(width, height))))

const boxOf = ({ part, x, y, rotated }: Placement) => ({
  left: x,
  top: y,
  right: x + (rotated ? part.height : part.width),
  bottom: y + (rotated ? part.width : part.height),
})

function expectValid(sheets: Placement[][], { width, height, margin, gap }: SheetSpec) {
  const slack = 1e-4
  for (const sheet of sheets) {
    const boxes = sheet.map(boxOf)
    boxes.forEach((a, i) => {
      expect(a.left).toBeGreaterThanOrEqual(margin - slack)
      expect(a.top).toBeGreaterThanOrEqual(margin - slack)
      expect(a.right).toBeLessThanOrEqual(width - margin + slack)
      expect(a.bottom).toBeLessThanOrEqual(height - margin + slack)
      for (const b of boxes.slice(i + 1)) {
        const separation = Math.max(
          b.left - a.right,
          a.left - b.right,
          b.top - a.bottom,
          a.top - b.bottom,
        )
        expect(separation).toBeGreaterThanOrEqual(gap - slack)
      }
    })
  }
}

describe('buildParts', () => {
  it('numbers parts in sequence from the bottom layer up', () => {
    const parts = buildParts([
      layerOf(rectangle(1, 1), rectangle(5, 5, 10, 10)),
      layerOf(rectangle(2, 2)),
    ])
    expect(parts.map(({ number, layer, width }) => [number, layer, width])).toEqual([
      [1, 1, 5],
      [2, 1, 1],
      [3, 2, 2],
    ])
  })

  it('moves parts to their own origin with v pointing up on the sheet', () => {
    const [part] = buildParts([layerOf([10, 20, 14, 20, 10, 23])])
    expect(part.contours[0]).toEqual([0, 3, 4, 3, 0, 0])
  })

  it('keeps holes and puts the label on material', () => {
    const [ring] = buildParts([layerOf(rectangle(30, 30), rectangle(20, 20, 5, 5))])
    expect(ring.contours).toHaveLength(2)
    const { x, y, clearance } = ring.label
    expect(clearance).toBeGreaterThan(1)
    expect(x > 5 && x < 25 && y > 5 && y < 25).toBe(false)
  })
})

describe('packSheets', () => {
  it('places every part once, inside the margins and without overlap', () => {
    const sizes = Array.from({ length: 150 }, (_, i): [number, number] => [
      5 + ((i * 37) % 83),
      5 + ((i * 53) % 71),
    ])
    const spec = { width: 210, height: 297, margin: 5, gap: 2 }
    const { sheets, oversized } = packSheets(partsOf(sizes), spec)
    expect(oversized).toHaveLength(0)
    const numbers = sheets.flat().map(({ part }) => part.number)
    expect(numbers.sort((a, b) => a - b)).toEqual(sizes.map((_, i) => i + 1))
    expectValid(sheets, spec)
  })

  it('fills a sheet exactly and then starts another', () => {
    const spec = { width: 100, height: 100, margin: 0, gap: 0 }
    const { sheets } = packSheets(partsOf(Array(5).fill([50, 50])), spec)
    expect(sheets.map((sheet) => sheet.length)).toEqual([4, 1])
  })

  it('needs no gap at the edge of the sheet', () => {
    const spec = { width: 110, height: 60, margin: 5, gap: 10 }
    const { sheets } = packSheets(partsOf([[45, 50], [45, 50]]), spec)
    expect(sheets).toHaveLength(1)
    expectValid(sheets, spec)
  })

  it('rotates a part that only fits sideways, without mirroring it', () => {
    const [part] = partsOf([[90, 40]])
    const { sheets } = packSheets([part], { width: 50, height: 100, margin: 2, gap: 0 })
    const placement = sheets[0][0]
    expect(placement.rotated).toBe(true)
    const placed: number[] = []
    const [outer] = part.contours
    for (let i = 0; i < outer.length; i += 2) {
      placed.push(...placePoint(placement, outer[i], outer[i + 1]))
    }
    expect(signedArea(placed)).toBeCloseTo(signedArea(outer), 6)
    expect(Math.min(...placed)).toBeCloseTo(2, 6)
  })

  it('reports parts that are too large and still packs the rest', () => {
    const spec = { width: 100, height: 100, margin: 5, gap: 2 }
    const { sheets, oversized } = packSheets(partsOf([[95, 10], [20, 20]]), spec)
    expect(oversized.map(({ number }) => number)).toEqual([1])
    expect(sheets.flat().map(({ part }) => part.number)).toEqual([2])
  })

  it('packs sliced models', () => {
    const spec = { width: 215.9, height: 279.4, margin: 5, gap: 2 }
    const box = buildLayers(fromGeometry(new BoxGeometry(50, 50, 30)), {
      axis: 'z',
      thickness: 3,
      scale: 1,
    })
    expect(box.parts).toHaveLength(10)
    const torus = buildLayers(fromGeometry(new TorusGeometry(40, 10, 24, 64)), {
      axis: 'x',
      thickness: 3,
      scale: 1,
    })
    expect(torus.parts.length).toBeGreaterThan(torus.layerCount)
    for (const { parts } of [box, torus]) {
      const { sheets, oversized } = packSheets(parts, spec)
      expect(oversized).toHaveLength(0)
      expect(sheets.flat()).toHaveLength(parts.length)
      expectValid(sheets, spec)
    }
  })
})
