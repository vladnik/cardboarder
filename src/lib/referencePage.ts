import { referenceLogo, type LogoPlacement } from './logoMark'
import type { PackResult } from './packSheets'
import { partLabel } from './parts'
import { AXIS_ORDER } from './sliceMesh'
import type { Axis, SliceResult } from './types'

export interface ReferenceSegment {
  x1: number
  y1: number
  x2: number
  y2: number
  /** 'outline' for 3D model edges, 'leader' for callout lines, 'frame' for view borders. */
  kind: 'outline' | 'leader' | 'frame'
}

export interface ReferenceText {
  text: string
  x: number
  y: number
  size: number
  align: 'left' | 'center' | 'right'
  bold?: boolean
}

export interface ReferencePageDrawing {
  width: number
  height: number
  segments: ReferenceSegment[]
  texts: ReferenceText[]
  logo: LogoPlacement | null
}

interface Vec3 {
  x: number
  y: number
  z: number
}

interface ViewSpec {
  title: string
  dir: Vec3
  x: number
  y: number
  w: number
  h: number
}

interface LayerAnchor {
  label: string
  center: Vec3
}

const MAX_SEGMENTS_PER_VIEW = 2400
const MAX_CALLOUTS_PER_VIEW = 18
const CALLOUT_MIN_GAP_MM = 3.4
const CAP_HEIGHT = 0.72

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z)
  return len > 0 ? { x: v.x / len, y: v.y / len, z: v.z / len } : { x: 0, y: 0, z: 1 }
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  }
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z
}

function toModel(u: number, v: number, w: number, axis: Axis): Vec3 {
  const order = AXIS_ORDER[axis]
  const out = [0, 0, 0]
  out[order[0]] = u
  out[order[1]] = v
  out[order[2]] = w
  return { x: out[0], y: out[1], z: out[2] }
}

function buildBasis(dir: Vec3): { right: Vec3; up: Vec3 } {
  const d = normalize(dir)
  const forward = { x: -d.x, y: -d.y, z: -d.z }
  const worldUp = Math.abs(d.z) > 0.98 ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 }
  const right = normalize(cross(forward, worldUp))
  const up = normalize(cross(right, forward))
  return { right, up }
}

function formatLayerLabel(labels: string[]): string {
  if (labels.length === 0) return ''
  if (labels.length === 1) return labels[0]
  if (labels.length === 2) return `${labels[0]}, ${labels[1]}`
  return `${labels[0]}..${labels[labels.length - 1]}`
}

function collectLayerAnchors(result: SliceResult): LayerAnchor[] {
  const { buffers, parts, params } = result
  const { positions, solidEnds, outlines, outlineEnds } = buffers
  const byLayer = new Map<number, string[]>()
  for (const part of parts) {
    const list = byLayer.get(part.layer)
    const lbl = partLabel(part)
    if (list) list.push(lbl)
    else byLayer.set(part.layer, [lbl])
  }

  const anchors: LayerAnchor[] = []
  const layerCount = Math.max(0, solidEnds.length - 1)
  for (let layer = 1; layer <= layerCount; layer++) {
    const labels = byLayer.get(layer)
    if (!labels || labels.length === 0) continue

    const start = solidEnds[layer - 1] * 3
    const end = solidEnds[layer] * 3
    let sx = 0
    let sy = 0
    let sz = 0
    let count = 0

    if (end > start) {
      const stride = Math.max(1, Math.floor((end - start) / 3 / 120)) * 3
      for (let i = start; i < end; i += stride) {
        const p = toModel(positions[i], positions[i + 1], positions[i + 2], params.axis)
        sx += p.x
        sy += p.y
        sz += p.z
        count++
      }
    } else if (outlineEnds.length > layer) {
      const oStart = outlineEnds[layer - 1] * 3
      const oEnd = outlineEnds[layer] * 3
      for (let i = oStart; i < oEnd; i += 3) {
        const p = toModel(outlines[i], outlines[i + 1], outlines[i + 2], params.axis)
        sx += p.x
        sy += p.y
        sz += p.z
        count++
      }
    }

    if (count > 0) {
      anchors.push({
        label: formatLayerLabel(labels),
        center: { x: sx / count, y: sy / count, z: sz / count },
      })
    }
  }
  return anchors
}

function selectCallouts(anchors: LayerAnchor[]): LayerAnchor[] {
  if (anchors.length <= MAX_CALLOUTS_PER_VIEW) return anchors
  const selected: LayerAnchor[] = []
  const last = anchors.length - 1
  for (let i = 0; i < MAX_CALLOUTS_PER_VIEW; i++) {
    const idx = Math.round((i / (MAX_CALLOUTS_PER_VIEW - 1)) * last)
    if (selected.length === 0 || selected[selected.length - 1] !== anchors[idx]) {
      selected.push(anchors[idx])
    }
  }
  return selected
}

function spreadVertical(ys: number[], minY: number, maxY: number, minGap: number): number[] {
  if (ys.length === 0) return []
  const out = ys.map((y) => Math.max(minY, Math.min(maxY, y)))
  // Push downward to enforce minGap.
  for (let i = 1; i < out.length; i++) {
    if (out[i] - out[i - 1] < minGap) out[i] = out[i - 1] + minGap
  }
  // If we overflowed the bottom, pull upward.
  if (out[out.length - 1] > maxY) {
    out[out.length - 1] = maxY
    for (let i = out.length - 2; i >= 0; i--) {
      if (out[i + 1] - out[i] < minGap) out[i] = Math.max(minY, out[i + 1] - minGap)
    }
  }
  return out
}

function renderView(
  view: ViewSpec,
  result: SliceResult,
  anchors: LayerAnchor[],
  segments: ReferenceSegment[],
  texts: ReferenceText[],
) {
  const { outlines } = result.buffers
  const { axis } = result.params
  const { right, up } = buildBasis(view.dir)

  // Frame border
  segments.push(
    { x1: view.x, y1: view.y, x2: view.x + view.w, y2: view.y, kind: 'frame' },
    { x1: view.x + view.w, y1: view.y, x2: view.x + view.w, y2: view.y + view.h, kind: 'frame' },
    { x1: view.x + view.w, y1: view.y + view.h, x2: view.x, y2: view.y + view.h, kind: 'frame' },
    { x1: view.x, y1: view.y + view.h, x2: view.x, y2: view.y, kind: 'frame' },
  )

  const titleSize = 2.8
  texts.push({
    text: view.title,
    x: view.x + 2.5,
    y: view.y + 4.2,
    size: titleSize,
    align: 'left',
    bold: true,
  })

  const totalSegs = Math.floor(outlines.length / 6)
  if (totalSegs === 0) return

  const stride = Math.max(1, Math.ceil(totalSegs / MAX_SEGMENTS_PER_VIEW))
  const projSegs: [number, number, number, number][] = []
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity

  for (let s = 0; s < totalSegs; s += stride) {
    const i = s * 6
    const p1 = toModel(outlines[i], outlines[i + 1], outlines[i + 2], axis)
    const p2 = toModel(outlines[i + 3], outlines[i + 4], outlines[i + 5], axis)
    const x1 = dot(p1, right)
    const y1 = -dot(p1, up)
    const x2 = dot(p2, right)
    const y2 = -dot(p2, up)
    projSegs.push([x1, y1, x2, y2])
    if (x1 < minX) minX = x1
    if (x1 > maxX) maxX = x1
    if (x2 < minX) minX = x2
    if (x2 > maxX) maxX = x2
    if (y1 < minY) minY = y1
    if (y1 > maxY) maxY = y1
    if (y2 < minY) minY = y2
    if (y2 > maxY) maxY = y2
  }

  const gutter = Math.min(16, view.w * 0.16)
  const topPad = 7
  const botPad = 3.5
  const innerW = Math.max(1, view.w - 2 * gutter)
  const innerH = Math.max(1, view.h - topPad - botPad)
  const spanX = Math.max(1e-3, maxX - minX)
  const spanY = Math.max(1e-3, maxY - minY)
  const scale = Math.min(innerW / spanX, innerH / spanY)
  const ox = view.x + gutter + (innerW - spanX * scale) / 2 - minX * scale
  const oy = view.y + topPad + (innerH - spanY * scale) / 2 - minY * scale

  for (const [x1, y1, x2, y2] of projSegs) {
    segments.push({
      x1: ox + x1 * scale,
      y1: oy + y1 * scale,
      x2: ox + x2 * scale,
      y2: oy + y2 * scale,
      kind: 'outline',
    })
  }

  // Callout labels with leader lines in left/right gutters
  const chosen = selectCallouts(anchors)
  const midX = view.x + view.w / 2
  const leftItems: { label: string; px: number; py: number }[] = []
  const rightItems: { label: string; px: number; py: number }[] = []

  for (const anchor of chosen) {
    const px = ox + dot(anchor.center, right) * scale
    const py = oy - dot(anchor.center, up) * scale
    if (px < midX) leftItems.push({ label: anchor.label, px, py })
    else rightItems.push({ label: anchor.label, px, py })
  }

  leftItems.sort((a, b) => a.py - b.py)
  rightItems.sort((a, b) => a.py - b.py)

  const labelSize = 2.4
  const labelMinY = view.y + topPad + 1.5
  const labelMaxY = view.y + view.h - botPad - 1
  const leftYs = spreadVertical(
    leftItems.map((item) => item.py),
    labelMinY,
    labelMaxY,
    CALLOUT_MIN_GAP_MM,
  )
  const rightYs = spreadVertical(
    rightItems.map((item) => item.py),
    labelMinY,
    labelMaxY,
    CALLOUT_MIN_GAP_MM,
  )

  leftItems.forEach((item, i) => {
    const ly = leftYs[i]
    const lx = view.x + gutter - 2
    segments.push({ x1: lx + 0.8, y1: ly, x2: item.px, y2: item.py, kind: 'leader' })
    texts.push({
      text: item.label,
      x: lx,
      y: ly + (CAP_HEIGHT * labelSize) / 2,
      size: labelSize,
      align: 'right',
      bold: true,
    })
  })

  rightItems.forEach((item, i) => {
    const ly = rightYs[i]
    const lx = view.x + view.w - gutter + 2
    segments.push({ x1: lx - 0.8, y1: ly, x2: item.px, y2: item.py, kind: 'leader' })
    texts.push({
      text: item.label,
      x: lx,
      y: ly + (CAP_HEIGHT * labelSize) / 2,
      size: labelSize,
      align: 'left',
      bold: true,
    })
  })
}

function buildSheetIndexLines(packing: PackResult, maxChars: number): string[] {
  const entries = packing.sheets.map((sheet, i) => {
    const labels = sheet.map(({ part }) => partLabel(part))
    const summary =
      labels.length === 0
        ? 'calibration'
        : labels.length <= 3
          ? labels.join(', ')
          : `${labels[0]}..${labels[labels.length - 1]} (${labels.length})`
    return `Sheet ${i + 1}: ${summary}`
  })

  const lines: string[] = []
  let current = ''
  for (const entry of entries) {
    const next = current ? `${current}  |  ${entry}` : entry
    if (next.length > maxChars && current) {
      lines.push(current)
      current = entry
    } else {
      current = next
    }
  }
  if (current) lines.push(current)
  return lines.slice(0, 4)
}

/**
 * Builds a printable 3D Assembly Reference page with labeled 3D views and a
 * sheet index, sized to match the user's sheet dimensions.
 */
export function buildReferencePage(
  result: SliceResult,
  packing: PackResult,
  modelName: string,
): ReferencePageDrawing {
  const { width, height, margin } = packing.spec
  const segments: ReferenceSegment[] = []
  const texts: ReferenceText[] = []

  const pad = Math.max(margin, 6)
  const contentW = Math.max(20, width - 2 * pad)
  const headerH = 12
  const styleLabel = result.submeshes
    ? 'Unwrap by part'
    : result.tube
      ? 'Curved tube unwrap'
      : result.surface
        ? 'Surface unwrap'
        : result.waffle
          ? 'Waffle grid'
          : 'Stacked slices'

  texts.push(
    {
      text: `Assembly Reference - ${modelName}`,
      x: pad,
      y: pad + 4.5,
      size: 4.5,
      align: 'left',
      bold: true,
    },
    {
      text:
        `${styleLabel}  |  ${result.parts.length} parts across ${packing.sheets.length} ` +
        `${packing.sheets.length === 1 ? 'sheet' : 'sheets'}  |  ` +
        `Thickness: ${result.params.thickness} mm`,
      x: pad,
      y: pad + 9.2,
      size: 2.6,
      align: 'left',
    },
  )

  const indexSize = 2.4
  const maxChars = Math.max(30, Math.floor(contentW / (0.55 * indexSize)))
  const indexLines = buildSheetIndexLines(packing, maxChars)
  const footerH = indexLines.length > 0 ? 4 + indexLines.length * 3.4 : 0

  const areaX = pad
  const areaY = pad + headerH
  const areaW = contentW
  const areaH = Math.max(30, height - 2 * pad - headerH - footerH)
  const gap = 4

  const isPortrait = areaH >= areaW
  const views: ViewSpec[] = isPortrait
    ? [
        {
          title: 'Isometric (Front)',
          dir: { x: 1, y: -1.4, z: 0.9 },
          x: areaX,
          y: areaY,
          w: areaW,
          h: (areaH - gap) * 0.54,
        },
        {
          title: 'Isometric (Back)',
          dir: { x: -1, y: 1.4, z: 0.9 },
          x: areaX,
          y: areaY + (areaH - gap) * 0.54 + gap,
          w: (areaW - gap) / 2,
          h: (areaH - gap) * 0.46,
        },
        {
          title: 'Front Elevation',
          dir: { x: 0, y: -1, z: 0.18 },
          x: areaX + (areaW - gap) / 2 + gap,
          y: areaY + (areaH - gap) * 0.54 + gap,
          w: (areaW - gap) / 2,
          h: (areaH - gap) * 0.46,
        },
      ]
    : [
        {
          title: 'Isometric (Front)',
          dir: { x: 1, y: -1.4, z: 0.9 },
          x: areaX,
          y: areaY,
          w: (areaW - gap) * 0.54,
          h: areaH,
        },
        {
          title: 'Isometric (Back)',
          dir: { x: -1, y: 1.4, z: 0.9 },
          x: areaX + (areaW - gap) * 0.54 + gap,
          y: areaY,
          w: (areaW - gap) * 0.46,
          h: (areaH - gap) / 2,
        },
        {
          title: 'Front Elevation',
          dir: { x: 0, y: -1, z: 0.18 },
          x: areaX + (areaW - gap) * 0.54 + gap,
          y: areaY + (areaH - gap) / 2 + gap,
          w: (areaW - gap) * 0.46,
          h: (areaH - gap) / 2,
        },
      ]

  const anchors = collectLayerAnchors(result)
  for (const view of views) {
    renderView(view, result, anchors, segments, texts)
  }

  if (indexLines.length > 0) {
    const baseY = height - pad - (indexLines.length - 1) * 3.4
    indexLines.forEach((line, i) => {
      texts.push({
        text: line,
        x: pad,
        y: baseY + i * 3.4,
        size: indexSize,
        align: 'left',
      })
    })
  }

  return { width, height, segments, texts, logo: referenceLogo(width, pad) }
}
