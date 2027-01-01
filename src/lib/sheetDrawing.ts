import { sheetLogo, type LogoPlacement } from './logoMark'
import {
  placePoint,
  type CalibrationSquare,
  type PackResult,
  type Placement,
  type SheetSpec,
} from './packSheets'
import { partLabel } from './parts'
import type { Contour } from './types'

const MIN_LABEL_MM = 2.5
const MAX_LABEL_MM = 9
/** Height of Helvetica capitals and digits relative to the font size. */
const CAP_HEIGHT = 0.72

/**
 * Fold/score lines are much heavier than the 0.2 mm cut lines, and each kind has
 * its own dash pattern, so they stay distinguishable on a greyscale printout.
 * Shared by the SVG/PDF exporters and the on-screen sheet preview.
 */
export const FOLD_WIDTH_MM = 0.45
/** Mountain (convex) fold: dashed line. */
export const MOUNTAIN_FOLD_DASH_MM = [4.5, 2] as const
/** Valley (concave) fold: dash-dot-dot line. */
export const VALLEY_FOLD_DASH_MM = [4.5, 1.5, 1, 1.5, 1, 1.5] as const

/** A fold segment in sheet space: [x1, y1, x2, y2], in mm. */
export type FoldSegment = [number, number, number, number]

export interface FoldLegend {
  /** Solid sample line, drawn like a cut. */
  cut: FoldSegment
  /** Dashed sample line for mountain folds. */
  mountain: FoldSegment
  /** Dash-dot-dot sample line for valley folds. */
  valley: FoldSegment
  texts: SheetText[]
}

/**
 * Legend for the bottom margin strip, which the packer always leaves empty.
 * Returns null when the margin is too thin for legible text or the sheet too narrow.
 */
export function foldLegend(spec: SheetSpec): FoldLegend | null {
  if (spec.margin < 3.5) return null
  const size = 2.4
  const y = spec.height - spec.margin / 2
  const baseline = y + (CAP_HEIGHT * size) / 2
  const cutX = spec.margin
  const mountainX = cutX + 22
  const valleyX = mountainX + 32
  if (valleyX + 26 > spec.width - spec.margin) return null
  const text = (text: string, x: number): SheetText => ({ text, x, y: baseline, size, centered: false })
  return {
    cut: [cutX, y, cutX + 10, y],
    mountain: [mountainX, y, mountainX + 10, y],
    valley: [valleyX, y, valleyX + 10, y],
    texts: [
      text('CUT', cutX + 12),
      text('MOUNTAIN', mountainX + 12),
      text('VALLEY', valleyX + 12),
    ],
  }
}

/** All sizes in mm, in sheet space: origin top left, y down. */
export interface SheetText {
  text: string
  /** Centre of the text if centered, otherwise its left edge. */
  x: number
  /** Baseline. */
  y: number
  size: number
  centered: boolean
}

export interface SheetDrawing {
  width: number
  height: number
  cuts: Contour[]
  /** Mountain (convex) fold segments. */
  mountainFolds: FoldSegment[]
  /** Valley (concave) fold segments. */
  valleyFolds: FoldSegment[]
  /** Alignment/registration mark segments for straight-seam tiles. */
  marks: FoldSegment[]
  labels: SheetText[]
  calibration: { square: CalibrationSquare; texts: SheetText[] } | null
  logo: LogoPlacement | null
}

/** The part number (or a label like "1A" or "X3"), as large as fits in the clear circle. */
export function labelText(placement: Placement): SheetText {
  const { label } = placement.part
  const text = partLabel(placement.part)
  const fitted = (2 * label.clearance) / Math.hypot(0.6 * text.length, 0.75)
  const size = Math.min(MAX_LABEL_MM, Math.max(MIN_LABEL_MM, fitted))
  const [x, y] = placePoint(placement, label.x, label.y)
  return { text, x, y: y + (CAP_HEIGHT * size) / 2, size, centered: true }
}

export function calibrationTexts({ x, y, label }: CalibrationSquare): SheetText[] {
  const line = { x: x + 1.5, size: 2.2, centered: false }
  return [
    { ...line, text: label, y: y + 4 },
    { ...line, text: 'Print at 100%', y: y + 7.5 },
  ]
}

/** Extra labels on a part (e.g. numbered glue tabs), placed in sheet space. */
export function edgeLabelTexts(placement: Placement): SheetText[] {
  return (placement.part.edgeLabels ?? []).map(({ text, x, y, size }) => {
    const [px, py] = placePoint(placement, x, y)
    return { text, x: px, y: py + (CAP_HEIGHT * size) / 2, size, centered: true }
  })
}

/** The fold lines of all parts in sheet space, grouped by kind. */
export function placeFolds(placements: Placement[]) {
  const mountainFolds: FoldSegment[] = []
  const valleyFolds: FoldSegment[] = []
  for (const placement of placements) {
    for (const { seg, kind } of placement.part.folds ?? []) {
      const [x1, y1] = placePoint(placement, seg[0], seg[1])
      const [x2, y2] = placePoint(placement, seg[2], seg[3])
      const target = kind === 'mountain' ? mountainFolds : valleyFolds
      target.push([x1, y1, x2, y2])
    }
  }
  return { mountainFolds, valleyFolds }
}

/** Alignment/registration mark segments of all parts in sheet space. */
export function placeMarks(placements: Placement[]): FoldSegment[] {
  const marks: FoldSegment[] = []
  for (const placement of placements) {
    for (const seg of placement.part.marks ?? []) {
      const [x1, y1] = placePoint(placement, seg[0], seg[1])
      const [x2, y2] = placePoint(placement, seg[2], seg[3])
      marks.push([x1, y1, x2, y2])
    }
  }
  return marks
}

/** Everything the exporters draw, one entry per sheet. */
export function drawSheets({ spec, sheets, calibration }: PackResult): SheetDrawing[] {
  return sheets.map((placements, i) => {
    const cuts = placements.flatMap((placement) =>
      placement.part.contours.map((contour) => placeContour(placement, contour)),
    )
    const { mountainFolds, valleyFolds } = placeFolds(placements)
    const marks = placeMarks(placements)
    const labels = placements.flatMap((placement) => [
      labelText(placement),
      ...edgeLabelTexts(placement),
    ])
    // Repeat the legend on every sheet that has fold lines, so a single printed
    // sheet is self-explaining. Its sample lines reuse the cut/fold styles.
    const legend = mountainFolds.length + valleyFolds.length > 0 ? foldLegend(spec) : null
    if (legend) {
      cuts.push([legend.cut[0], legend.cut[1], legend.cut[2], legend.cut[3]])
      mountainFolds.push(legend.mountain)
      valleyFolds.push(legend.valley)
      labels.push(...legend.texts)
    }
    return {
      width: spec.width,
      height: spec.height,
      cuts,
      mountainFolds,
      valleyFolds,
      marks,
      labels,
      calibration:
        i === 0 && calibration
          ? { square: calibration, texts: calibrationTexts(calibration) }
          : null,
      logo: sheetLogo(spec),
    }
  })
}

function placeContour(placement: Placement, contour: Contour): Contour {
  const placed: Contour = []
  for (let i = 0; i < contour.length; i += 2) {
    placed.push(...placePoint(placement, contour[i], contour[i + 1]))
  }
  return placed
}
