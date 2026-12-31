import { splitOversizedPart, type OversizedSplitMode } from './splitPart'
import type { Part } from './types'

export type SheetPreset = 'letter' | 'legal' | 'a4' | 'a3' | 'custom'

export const SHEET_PRESETS: Record<
  Exclude<SheetPreset, 'custom'>,
  { label: string; width: number; height: number }
> = {
  letter: { label: 'US Letter', width: 215.9, height: 279.4 },
  legal: { label: 'US Legal', width: 215.9, height: 355.6 },
  a4: { label: 'A4', width: 210, height: 297 },
  a3: { label: 'A3', width: 297, height: 420 },
}

export type CalibrationSize = 'inch' | 'metric'

export const CALIBRATION_SIZES: Record<CalibrationSize, { label: string; size: number }> = {
  inch: { label: '1 in × 1 in', size: 25.4 },
  metric: { label: '20 mm × 20 mm', size: 20 },
}

/** Keeps parts visibly apart from the calibration square, even with no part gap. */
const MIN_CALIBRATION_GAP = 2

/** All sizes in mm. */
export interface SheetSpec {
  width: number
  height: number
  /** Unused border on every side. */
  margin: number
  /** Minimum space between the bounding boxes of two parts. */
  gap: number
  /** Reserves room on the first sheet for a square to check the print scale with. */
  calibration?: CalibrationSize
  /** Split oversized parts across multiple sheets (`'marks'` for straight seams with alignment marks, `'jigsaw'` or `true` for interlocking tabs). */
  splitOversized?: boolean | OversizedSplitMode
}

/** Square of known size, in sheet space. */
export interface CalibrationSquare {
  x: number
  y: number
  size: number
  label: string
}

export interface Placement {
  part: Part
  /** Top left corner of the placed bounding box on the sheet. */
  x: number
  y: number
  /** Turned 90 degrees clockwise. */
  rotated: boolean
}

export interface PackResult {
  spec: SheetSpec
  /** The first sheet is empty if no part fits beside the calibration square. */
  sheets: Placement[][]
  /** On the first sheet. Null if not requested or if it does not fit inside the margins. */
  calibration: CalibrationSquare | null
  /** Parts too large for an empty sheet in either orientation. */
  oversized: Part[]
  /** Number of oversized parts that were split into jigsaw-tabbed tiles. */
  splitCount: number
}

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

const EPSILON = 1e-6

/**
 * Packs part bounding boxes with the max-rects method: each sheet keeps its maximal
 * free rectangles, and a part goes where it leaves the smallest strip of waste.
 */
export function packSheets(parts: Part[], spec: SheetSpec): PackResult {
  const { margin, gap } = spec
  // Every part carries one gap on its right and bottom, so the bed grows by one gap too.
  const bedWidth = spec.width - 2 * margin
  const bedHeight = spec.height - 2 * margin
  const bed: Rect = {
    x: margin,
    y: margin,
    width: bedWidth + gap,
    height: bedHeight + gap,
  }
  const calibration = placeCalibration(spec)

  const splitMode: OversizedSplitMode =
    spec.splitOversized === true
      ? 'jigsaw'
      : spec.splitOversized === false || !spec.splitOversized
        ? 'none'
        : spec.splitOversized

  let splitCount = 0
  const expanded: Part[] = []
  for (const part of parts) {
    if (splitMode !== 'none' && !findSpot([bed], part, gap)) {
      const tiles = splitOversizedPart(part, bedWidth, bedHeight, splitMode)
      if (tiles) {
        splitCount++
        expanded.push(...tiles)
        continue
      }
    }
    expanded.push(part)
  }

  const longSide = (part: Part) => Math.max(part.width, part.height)
  const order = expanded.sort(
    (a, b) =>
      longSide(b) - longSide(a) || b.width * b.height - a.width * a.height || a.number - b.number,
  )

  const sheets: Placement[][] = []
  const freeBySheet: Rect[][] = []
  const oversized: Part[] = []

  for (const part of order) {
    let sheet = 0
    let spot: Spot | null = null
    while (sheet < sheets.length && !spot) {
      spot = findSpot(freeBySheet[sheet], part, gap)
      if (!spot) sheet++
    }
    if (!spot) {
      const fresh = findSpot([bed], part, gap)
      if (!fresh) {
        oversized.push(part)
        continue
      }
      if (calibration && sheets.length === 0) {
        const side = calibration.size + Math.max(gap, MIN_CALIBRATION_GAP)
        const used = { x: calibration.x, y: calibration.y, width: side, height: side }
        sheets.push([])
        freeBySheet.push(subtract([bed], used))
        spot = findSpot(freeBySheet[0], part, gap)
      }
      if (!spot) {
        spot = fresh
        sheet = sheets.length
        sheets.push([])
        freeBySheet.push([bed])
      }
    }
    sheets[sheet].push({ part, x: spot.x, y: spot.y, rotated: spot.rotated })
    freeBySheet[sheet] = subtract(freeBySheet[sheet], spot)
  }

  for (const sheet of sheets) sheet.sort((a, b) => a.part.number - b.part.number)
  oversized.sort((a, b) => a.number - b.number)
  return { spec, sheets, calibration, oversized, splitCount }
}

function placeCalibration({ width, height, margin, calibration }: SheetSpec) {
  if (!calibration) return null
  const { size, label } = CALIBRATION_SIZES[calibration]
  if (size > Math.min(width, height) - 2 * margin + EPSILON) return null
  return { x: margin, y: margin, size, label }
}

interface Spot extends Rect {
  rotated: boolean
}

function findSpot(free: Rect[], part: Part, gap: number): Spot | null {
  let best: Spot | null = null
  let bestShort = Infinity
  let bestLong = Infinity
  for (const rotated of [false, true]) {
    const width = (rotated ? part.height : part.width) + gap
    const height = (rotated ? part.width : part.height) + gap
    for (const rect of free) {
      const spareX = rect.width - width
      const spareY = rect.height - height
      if (spareX < -EPSILON || spareY < -EPSILON) continue
      const short = Math.min(spareX, spareY)
      const long = Math.max(spareX, spareY)
      if (short < bestShort || (short === bestShort && long < bestLong)) {
        best = { x: rect.x, y: rect.y, width, height, rotated }
        bestShort = short
        bestLong = long
      }
    }
  }
  return best
}

/** Removes a used area from the free rectangles, keeping only maximal ones. */
function subtract(free: Rect[], used: Rect): Rect[] {
  const kept: Rect[] = []
  const pieces: Rect[] = []
  const usedRight = used.x + used.width
  const usedBottom = used.y + used.height
  for (const rect of free) {
    const right = rect.x + rect.width
    const bottom = rect.y + rect.height
    const apart =
      used.x >= right - EPSILON ||
      usedRight <= rect.x + EPSILON ||
      used.y >= bottom - EPSILON ||
      usedBottom <= rect.y + EPSILON
    if (apart) {
      kept.push(rect)
      continue
    }
    pieces.push(
      { ...rect, width: used.x - rect.x },
      { ...rect, x: usedRight, width: right - usedRight },
      { ...rect, height: used.y - rect.y },
      { ...rect, y: usedBottom, height: bottom - usedBottom },
    )
  }
  // Untouched rectangles stay maximal, so only the new pieces can be redundant.
  pieces
    .filter((piece) => piece.width > EPSILON && piece.height > EPSILON)
    .sort((a, b) => b.width * b.height - a.width * a.height)
    .forEach((piece) => {
      if (!kept.some((rect) => contains(rect, piece))) kept.push(piece)
    })
  return kept
}

function contains(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x - EPSILON &&
    inner.y >= outer.y - EPSILON &&
    inner.x + inner.width <= outer.x + outer.width + EPSILON &&
    inner.y + inner.height <= outer.y + outer.height + EPSILON
  )
}

/** Maps a point from part space to sheet space. */
export function placePoint(
  { part, x, y, rotated }: Placement,
  px: number,
  py: number,
): [number, number] {
  return rotated ? [x + part.height - py, y + px] : [x + px, y + py]
}
