import { intersectRegion, rectangle } from './clip'
import { materialAlong, regionArea } from './contours'
import { findLabelSpot, partLabel } from './parts'
import type { Contour, Fold, Part } from './types'

const EPSILON = 1e-5
const DEFAULT_TAB_DEPTH = 8
const TAB_SPACING = 60
const TAB_EDGE_MARGIN = 4
const TICK_LENGTH = 4
const TICK_LABEL_INSET = 6.5
const TICK_LABEL_SIZE = 2.5
/** How close a point must be to a seam to lie on it. Clipping rounds to 0.0001 mm. */
const SEAM_TOLERANCE = 1e-3

export type OversizedSplitMode = 'none' | 'marks' | 'jigsaw'

interface GridChoice {
  cols: number
  rows: number
}

/**
 * Splits an oversized part into a grid of printable tiles.
 * - `'marks'`: straight butt-joint seams with inward alignment ticks and matching seam labels (no wasted space).
 * - `'jigsaw'`: interlocking jigsaw-style alignment tabs along every internal seam.
 * Returns null if the printable bed is too small to split the part safely.
 */
export function splitOversizedPart(
  part: Part,
  bedWidth: number,
  bedHeight: number,
  mode: Exclude<OversizedSplitMode, 'none'> = 'jigsaw',
): Part[] | null {
  const minBed = Math.min(bedWidth, bedHeight)
  const useJigsaw = mode === 'jigsaw'
  const tabDepth = useJigsaw ? Math.min(DEFAULT_TAB_DEPTH, minBed * 0.15) : 0
  const tabWidth = tabDepth * 2
  if (useJigsaw && tabDepth < 1) return null

  const grid = chooseGrid(part.width, part.height, bedWidth, bedHeight, tabDepth)
  if (!grid) return null

  const { cols, rows } = grid
  const cellW = part.width / cols
  const cellH = part.height / rows

  // Verify every tile will have room for its recessed female socket without crossing the cell.
  if (useJigsaw && ((cols > 1 && cellW <= tabDepth * 2.2) || (rows > 1 && cellH <= tabDepth * 2.2))) {
    return null
  }

  // Both tiles along a seam take their tabs/marks from the same list, so they always match.
  const seamTabs = (fixed: 0 | 1, seam: number, from: number, to: number) =>
    findTabCenters(part.contours, fixed, seam, from, to, tabDepth, tabWidth)

  const seamMarks = new Map<string, { id: number; positions: number[] }>()
  let nextSeamId = 1
  const getSeamMarks = (fixed: 0 | 1, seam: number, from: number, to: number) => {
    const key = `${fixed}:${seam.toFixed(4)}:${from.toFixed(4)}:${to.toFixed(4)}`
    let entry = seamMarks.get(key)
    if (!entry) {
      const positions = findMarkPositions(part.contours, fixed, seam, from, to)
      entry = { id: positions.length > 0 ? nextSeamId++ : 0, positions }
      seamMarks.set(key, entry)
    }
    return entry
  }

  const [outer, ...holes] = part.contours
  const tiles: Part[] = []

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x0 = col * cellW
      const x1 = (col + 1) * cellW
      const y0 = row * cellH
      const y1 = (row + 1) * cellH
      const seams: Seam[] = []
      const cellMarks: [number, number, number, number][] = []
      const cellEdgeLabels: NonNullable<Part['edgeLabels']> = []

      if (useJigsaw) {
        if (col > 0) seams.push({ fixed: 0, at: x0, tabs: seamTabs(0, x0, y0, y1) })
        if (col < cols - 1) seams.push({ fixed: 0, at: x1, tabs: seamTabs(0, x1, y0, y1) })
        if (row > 0) seams.push({ fixed: 1, at: y0, tabs: seamTabs(1, y0, x0, x1) })
        if (row < rows - 1) seams.push({ fixed: 1, at: y1, tabs: seamTabs(1, y1, x0, x1) })
      } else {
        const addMarks = (fixed: 0 | 1, at: number, from: number, to: number, inward: 1 | -1) => {
          const { id, positions } = getSeamMarks(fixed, at, from, to)
          if (positions.length === 0) return
          for (const pos of positions) {
            cellMarks.push(
              fixed === 0
                ? [at, pos, at + inward * TICK_LENGTH, pos]
                : [pos, at, pos, at + inward * TICK_LENGTH],
            )
          }
          const mid = positions[Math.floor(positions.length / 2)]
          cellEdgeLabels.push({
            text: `S${id}`,
            x: fixed === 0 ? at + inward * TICK_LABEL_INSET : mid,
            y: fixed === 0 ? mid : at + inward * TICK_LABEL_INSET,
            size: TICK_LABEL_SIZE,
          })
        }
        if (col > 0) addMarks(0, x0, y0, y1, 1)
        if (col < cols - 1) addMarks(0, x1, y0, y1, -1)
        if (row > 0) addMarks(1, y0, x0, x1, 1)
        if (row < rows - 1) addMarks(1, y1, x0, x1, -1)
      }

      // Fold lines crossing this cell survive the split, clipped to the cell;
      // normalizeTile then keeps only the pieces that land on this tile's material.
      const cellFolds = clipFoldsToRect(part.folds ?? [], x0, y0, x1, y1)
      for (const region of intersectRegion({ outer, holes }, rectangle(x0, y0, x1, y1))) {
        if (regionArea(region) < 1e-3) continue
        const contours = useJigsaw
          ? [region.outer, ...region.holes].map((contour) =>
              addJigsawTabs(contour, seams, tabDepth, tabWidth),
            )
          : [region.outer, ...region.holes]
        tiles.push(normalizeTile(part, contours, tiles.length, cellFolds, cellMarks, cellEdgeLabels))
      }
    }
  }

  return tiles.length > 0 ? tiles : null
}

function chooseGrid(
  partW: number,
  partH: number,
  bedW: number,
  bedH: number,
  tabDepth: number,
): GridChoice | null {
  let best: GridChoice | null = null
  for (const [maxW, maxH] of [
    [bedW, bedH],
    [bedH, bedW],
  ]) {
    const needsX = partW > maxW + EPSILON
    const needsY = partH > maxH + EPSILON
    const usableW = needsX ? maxW - tabDepth : maxW
    const usableH = needsY ? maxH - tabDepth : maxH
    const minUsable = Math.max(EPSILON, tabDepth * 2)
    if (usableW <= minUsable || usableH <= minUsable) continue
    const cols = needsX ? Math.ceil(partW / usableW - EPSILON) : 1
    const rows = needsY ? Math.ceil(partH / usableH - EPSILON) : 1
    if (!best || cols * rows < best.cols * best.rows) {
      best = { cols, rows }
    }
  }
  return best
}

/** Clips fold segments to a rectangle (Liang-Barsky), keeping the parts inside it. */
function clipFoldsToRect(
  folds: Fold[],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): Fold[] {
  const clipped: Fold[] = []
  for (const { seg, kind } of folds) {
    const [x1, y1, x2, y2] = seg
    const dx = x2 - x1
    const dy = y2 - y1
    let t0 = 0
    let t1 = 1
    let ok = true
    for (const [p, q] of [
      [-dx, x1 - minX],
      [dx, maxX - x1],
      [-dy, y1 - minY],
      [dy, maxY - y1],
    ]) {
      if (p === 0) {
        if (q < 0) ok = false
        continue
      }
      const r = q / p
      if (p < 0) {
        if (r > t1) ok = false
        else if (r > t0) t0 = r
      } else {
        if (r < t0) ok = false
        else if (r < t1) t1 = r
      }
    }
    if (!ok || t1 - t0 < 1e-9) continue
    clipped.push({ seg: [x1 + dx * t0, y1 + dy * t0, x1 + dx * t1, y1 + dy * t1], kind })
  }
  return clipped
}

/** Even-odd point-in-contours test, used to keep a clipped fold only on the tile holding its midpoint. */
function pointInContours(contours: Contour[], x: number, y: number): boolean {
  let inside = false
  for (const contour of contours) {
    for (let i = 0, j = contour.length - 2; i < contour.length; j = i, i += 2) {
      const xi = contour[i]
      const yi = contour[i + 1]
      const xj = contour[j]
      const yj = contour[j + 1]
      if (yi > y !== yj > y && x < xi + ((y - yi) / (yj - yi)) * (xj - xi)) inside = !inside
    }
  }
  return inside
}

function normalizeTile(
  source: Part,
  rawContours: Contour[],
  tileIndex: number,
  cellFolds: Fold[] = [],
  cellMarks: [number, number, number, number][] = [],
  cellEdgeLabels: NonNullable<Part['edgeLabels']> = [],
): Part {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const contour of rawContours) {
    for (let i = 0; i < contour.length; i += 2) {
      if (contour[i] < minX) minX = contour[i]
      if (contour[i] > maxX) maxX = contour[i]
      if (contour[i + 1] < minY) minY = contour[i + 1]
      if (contour[i + 1] > maxY) maxY = contour[i + 1]
    }
  }
  const contours = rawContours.map((contour) =>
    contour.map((value, i) => (i % 2 === 0 ? value - minX : value - minY)),
  )
  const width = maxX - minX
  const height = maxY - minY
  const folds = cellFolds
    .map(({ seg: [x1, y1, x2, y2], kind }): Fold => ({
      seg: [x1 - minX, y1 - minY, x2 - minX, y2 - minY],
      kind,
    }))
    .filter(({ seg: [x1, y1, x2, y2] }) =>
      pointInContours(contours, (x1 + x2) / 2, (y1 + y2) / 2),
    )
  const marks = cellMarks
    .map(([x1, y1, x2, y2]): [number, number, number, number] => [
      x1 - minX,
      y1 - minY,
      x2 - minX,
      y2 - minY,
    ])
    .filter(([x1, y1, x2, y2]) => pointInContours(contours, (x1 + x2) / 2, (y1 + y2) / 2))
  const edgeLabels = cellEdgeLabels
    .map(({ text, x, y, size }) => ({ text, x: x - minX, y: y - minY, size }))
    .filter(({ x, y }) => pointInContours(contours, x, y))
  return {
    number: source.number,
    layer: source.layer,
    width,
    height,
    contours,
    label: findLabelSpot(contours, width, height),
    tileLabel: `${partLabel(source)}${tileSuffix(tileIndex)}`,
    ...(folds.length > 0 && { folds }),
    ...(marks.length > 0 && { marks }),
    ...(edgeLabels.length > 0 && { edgeLabels }),
  }
}

/** 0 -> "A", 1 -> "B", ..., 25 -> "Z", 26 -> "AA". */
function tileSuffix(index: number): string {
  let result = ''
  let n = index
  do {
    result = String.fromCharCode(65 + (n % 26)) + result
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return result
}

interface Seam {
  /** 0 for a vertical seam (fixed x), 1 for a horizontal one (fixed y). */
  fixed: 0 | 1
  at: number
  tabs: number[]
}

/**
 * Splices interlocking dovetail/jigsaw tabs into any contour edges lying on internal tile seams.
 * Vertical seams always bulge in +x (male on left tile's right edge, female on right tile's left edge);
 * horizontal seams always bulge in +y (male on top tile's bottom edge, female on bottom tile's top edge).
 */
function addJigsawTabs(contour: Contour, seams: Seam[], depth: number, width: number): Contour {
  const out: number[] = []
  const n = contour.length
  for (let i = 0; i < n; i += 2) {
    const next = (i + 2) % n
    out.push(contour[i], contour[i + 1])
    const seam = seams.find(
      ({ fixed, at }) =>
        Math.abs(contour[i + fixed] - at) < SEAM_TOLERANCE &&
        Math.abs(contour[next + fixed] - at) < SEAM_TOLERANCE,
    )
    if (!seam) continue
    const start = contour[i + 1 - seam.fixed]
    const end = contour[next + 1 - seam.fixed]
    const centers = seam.tabs.filter(
      (center) =>
        center - width / 2 >= Math.min(start, end) && center + width / 2 <= Math.max(start, end),
    )
    if (start > end) centers.reverse()
    const splice = seam.fixed === 0 ? spliceVerticalTabs : spliceHorizontalTabs
    splice(out, seam.at, centers, end > start ? 1 : -1, depth, width)
  }
  return out
}

/** Alignment tick positions along a straight seam, where solid material exists on both sides. */
function findMarkPositions(
  contours: Contour[],
  fixed: 0 | 1,
  seam: number,
  from: number,
  to: number,
): number[] {
  let solid: [number, number][] = [[from, to]]
  for (const offset of [-0.5, 0.5]) {
    const spans = materialAlong(contours, fixed, seam + offset)
    solid = solid.flatMap(([a, b]) =>
      spans.flatMap(([c, d]): [number, number][] =>
        Math.min(b, d) > Math.max(a, c) ? [[Math.max(a, c), Math.min(b, d)]] : [],
      ),
    )
  }
  return solid.flatMap(([a, b]) => tabCenters(a, b, 2))
}

/** Tab positions along a seam, only where solid material surrounds the whole tab. */
function findTabCenters(
  contours: Contour[],
  fixed: 0 | 1,
  seam: number,
  from: number,
  to: number,
  depth: number,
  width: number,
): number[] {
  const start = seam - 0.5
  const end = seam + depth + 0.5
  const steps = Math.ceil(end - start)
  let solid: [number, number][] = [[from, to]]
  for (let step = 0; step <= steps; step++) {
    const spans = materialAlong(contours, fixed, start + ((end - start) * step) / steps)
    solid = solid.flatMap(([a, b]) =>
      spans.flatMap(([c, d]): [number, number][] =>
        Math.min(b, d) > Math.max(a, c) ? [[Math.max(a, c), Math.min(b, d)]] : [],
      ),
    )
  }
  return solid.flatMap(([a, b]) => tabCenters(a, b, width))
}

function tabCenters(start: number, end: number, tabWidth: number): number[] {
  const length = end - start
  const minSpan = tabWidth + 2 * TAB_EDGE_MARGIN
  if (length < minSpan) return []

  const count = Math.max(1, Math.floor((length - 2 * TAB_EDGE_MARGIN) / TAB_SPACING))
  const step = length / (count + 1)
  const centers: number[] = []
  for (let k = 1; k <= count; k++) {
    centers.push(start + k * step)
  }
  return centers
}

function spliceVerticalTabs(
  out: number[],
  seamX: number,
  centers: number[],
  dir: 1 | -1,
  depth: number,
  width: number,
) {
  const neck = width * 0.32
  const head = width * 0.5
  for (const cy of centers) {
    out.push(
      seamX,
      cy - dir * neck,
      seamX + depth * 0.3,
      cy - dir * neck,
      seamX + depth * 0.45,
      cy - dir * head,
      seamX + depth,
      cy - dir * (head * 0.85),
      seamX + depth,
      cy + dir * (head * 0.85),
      seamX + depth * 0.45,
      cy + dir * head,
      seamX + depth * 0.3,
      cy + dir * neck,
      seamX,
      cy + dir * neck,
    )
  }
}

function spliceHorizontalTabs(
  out: number[],
  seamY: number,
  centers: number[],
  dir: 1 | -1,
  depth: number,
  width: number,
) {
  const neck = width * 0.32
  const head = width * 0.5
  for (const cx of centers) {
    out.push(
      cx - dir * neck,
      seamY,
      cx - dir * neck,
      seamY + depth * 0.3,
      cx - dir * head,
      seamY + depth * 0.45,
      cx - dir * (head * 0.85),
      seamY + depth,
      cx + dir * (head * 0.85),
      seamY + depth,
      cx + dir * head,
      seamY + depth * 0.45,
      cx + dir * neck,
      seamY + depth * 0.3,
      cx + dir * neck,
      seamY,
    )
  }
}
