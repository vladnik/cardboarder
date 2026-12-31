import { describe, expect, it } from 'vitest'
import { exportFile } from './exportSheets'
import { packSheets, type SheetSpec } from './packSheets'
import { buildParts } from './parts'
import { splitOversizedPart } from './splitPart'
import type { Part, SliceLayer } from './types'

const layerOf = (...closed: number[][]): SliceLayer => ({ bottom: 0, plane: 0, closed, open: [] })
const rectangle = (width: number, height: number, x = 0, y = 0) => [
  x, y, x + width, y, x + width, y + height, x, y + height,
]

describe('splitOversizedPart', () => {
  it('splits a wide part into tiles with interlocking jigsaw tabs that fit the bed', () => {
    const [part] = buildParts([layerOf(rectangle(300, 100))])
    const tiles = splitOversizedPart(part, 180, 120)
    expect(tiles).not.toBeNull()
    expect(tiles!).toHaveLength(2)
    expect(tiles!.map((t) => t.tileLabel)).toEqual(['1A', '1B'])

    // Left tile has a protruding male tab (+8mm), right tile has a recessed female socket.
    expect(tiles![0].width).toBeCloseTo(158, 3)
    expect(tiles![1].width).toBeCloseTo(150, 3)
    // Both tiles have extra vertices from the jigsaw tab along the seam.
    expect(tiles![0].contours[0].length).toBeGreaterThan(8)
    expect(tiles![1].contours[0].length).toBeGreaterThan(8)
    // Every tile fits inside the printable bed.
    for (const tile of tiles!) {
      expect(tile.width).toBeLessThanOrEqual(180 + 1e-4)
      expect(tile.height).toBeLessThanOrEqual(120 + 1e-4)
    }
  })

  it('splits a part oversized in both dimensions into a 2D grid', () => {
    const [part] = buildParts([layerOf(rectangle(320, 260))])
    const tiles = splitOversizedPart(part, 180, 150)
    expect(tiles).not.toBeNull()
    expect(tiles!).toHaveLength(4)
    expect(tiles!.map((t) => t.tileLabel)).toEqual(['1A', '1B', '1C', '1D'])
  })

  it('keeps fold lines on the tiles, clipped at the seam', () => {
    const [part] = buildParts([layerOf(rectangle(300, 100))])
    // One fold crosses the tile seam at x=150; the other ends exactly on it.
    const withFolds: Part = {
      ...part,
      folds: [
        { seg: [10, 10, 290, 90], kind: 'valley' },
        { seg: [10, 90, 150, 10], kind: 'mountain' },
      ],
    }
    const tiles = splitOversizedPart(withFolds, 180, 120)!
    expect(tiles).toHaveLength(2)
    for (const tile of tiles) {
      expect(tile.folds?.length).toBeGreaterThan(0)
      for (const { seg: [x1, y1, x2, y2] } of tile.folds!) {
        expect(Math.min(x1, x2)).toBeGreaterThanOrEqual(-1e-4)
        expect(Math.max(x1, x2)).toBeLessThanOrEqual(tile.width + 1e-4)
        expect(Math.min(y1, y2)).toBeGreaterThanOrEqual(-1e-4)
        expect(Math.max(y1, y2)).toBeLessThanOrEqual(tile.height + 1e-4)
      }
    }
    expect(tiles[0].folds!.map((fold) => fold.kind)).toEqual(['valley', 'mountain'])
    expect(tiles[1].folds!.map((fold) => fold.kind)).toEqual(['valley'])
    // The crossing fold continues on the right tile, starting at its left edge.
    expect(Math.min(...tiles[1].folds!.flatMap(({ seg }) => [seg[0], seg[2]]))).toBeCloseTo(0, 3)
  })

  it('preserves holes inside the tile that contains them', () => {
    const [part] = buildParts([layerOf(rectangle(300, 100), rectangle(20, 20, 30, 40))])
    const tiles = splitOversizedPart(part, 180, 120)!
    expect(tiles[0].contours).toHaveLength(2)
    expect(tiles[1].contours).toHaveLength(1)
  })

  it('splits with straight seams and alignment marks without wasting space for tabs', () => {
    // 360mm wide on a 180mm bed: fits in 2 tiles with straight seams (180mm each),
    // whereas jigsaw tabs would need 3 tiles because of the 8mm tab protrusion.
    const [part] = buildParts([layerOf(rectangle(360, 100))])
    const jigsawTiles = splitOversizedPart(part, 180, 120, 'jigsaw')!
    const markTiles = splitOversizedPart(part, 180, 120, 'marks')!
    expect(jigsawTiles).toHaveLength(3)
    expect(markTiles).toHaveLength(2)

    for (const tile of markTiles) {
      expect(tile.width).toBeCloseTo(180, 3)
      expect(tile.height).toBeCloseTo(100, 3)
      // Straight rectangle contour (4 vertices = 8 numbers), no jigsaw protrusions.
      expect(tile.contours[0]).toHaveLength(8)
      // Inward alignment ticks and matching seam label S1.
      expect(tile.marks?.length).toBeGreaterThan(0)
      expect(tile.edgeLabels?.map((l) => l.text)).toEqual(['S1'])
    }
  })
})

describe('packSheets with splitOversized', () => {
  it('splits and packs oversized parts across multiple sheets and exports SVG labels', () => {
    const spec: SheetSpec = {
      width: 215.9,
      height: 279.4,
      margin: 5,
      gap: 2,
      calibration: 'inch',
      splitOversized: true,
    }
    const parts = buildParts([layerOf(rectangle(400, 150))])
    const packing = packSheets(parts, spec)
    expect(packing.oversized).toHaveLength(0)
    expect(packing.splitCount).toBe(1)
    expect(packing.sheets.flat().map((p) => p.part.tileLabel)).toEqual(
      expect.arrayContaining(['1A', '1B']),
    )

    const exported = exportFile(packing, 'big.stl', 'pdf')
    expect(exported.name).toBe('big-sheets.pdf')
    expect((exported.data as Uint8Array).byteLength).toBeGreaterThan(200)
  })
})
