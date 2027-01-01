import type { SheetSpec } from './packSheets'

/** Height of Helvetica capitals relative to the font size. */
const CAP_HEIGHT = 0.72
/** Approximate width of "Cardboarder" relative to font size in Helvetica. */
const WORDMARK_WIDTH_RATIO = 6.1

export const APP_NAME = 'Cardboarder'

export interface LogoPolygon {
  points: readonly [number, number][]
  fill: string
  /** RGB components in [0, 1] for PDF `rg` operator. */
  rgb: readonly [number, number, number]
}

export interface LogoPlacement {
  iconX: number
  iconY: number
  iconSize: number
  textX: number
  textY: number
  fontSize: number
}

interface NormalizedPolygon {
  points: readonly [number, number][]
  fill: string
  rgb: readonly [number, number, number]
}

const TAN_TOP = { fill: '#e6b877', rgb: [0.902, 0.722, 0.467] as const }
const TAN_LEFT = { fill: '#c9934f', rgb: [0.788, 0.576, 0.31] as const }
const TAN_RIGHT = { fill: '#9f6c32', rgb: [0.624, 0.424, 0.196] as const }
const TEAL_LEFT = { fill: '#3f8f97', rgb: [0.247, 0.561, 0.592] as const }
const TEAL_RIGHT = { fill: '#2a6a72', rgb: [0.165, 0.416, 0.447] as const }

/**
 * Simplified isometric stacked-slice icon matching `public/logo.png`,
 * defined in normalized [0, 1] x [0, 1] coordinates (y down).
 */
function buildNormalizedIcon(): NormalizedPolygon[] {
  const polys: NormalizedPolygon[] = []
  // 4 stacked isometric slabs from bottom (index 3) to top (index 0).
  const layers = [
    { topY: 0.64, h: 0.11, inset: 0.06, accent: false },
    { topY: 0.48, h: 0.11, inset: 0.02, accent: true },
    { topY: 0.32, h: 0.11, inset: 0.06, accent: false },
    { topY: 0.16, h: 0.11, inset: 0.12, accent: false },
  ]
  for (const { topY, h, inset, accent } of layers) {
    const leftX = inset
    const rightX = 1 - inset
    const midX = 0.5
    const halfH = (rightX - leftX) * 0.28
    const sideY = topY + halfH
    const frontY = topY + 2 * halfH

    const leftColor = accent ? TEAL_LEFT : TAN_LEFT
    const rightColor = accent ? TEAL_RIGHT : TAN_RIGHT

    // Top diamond
    polys.push({
      points: [
        [midX, topY],
        [rightX, sideY],
        [midX, frontY],
        [leftX, sideY],
      ],
      ...TAN_TOP,
    })
    // Left face
    polys.push({
      points: [
        [leftX, sideY],
        [midX, frontY],
        [midX, frontY + h],
        [leftX, sideY + h],
      ],
      ...leftColor,
    })
    // Right face
    polys.push({
      points: [
        [midX, frontY],
        [rightX, sideY],
        [rightX, sideY + h],
        [midX, frontY + h],
      ],
      ...rightColor,
    })
  }
  return polys
}

const ICON_POLYGONS = buildNormalizedIcon()

/** Places the logo in the bottom-right margin strip of a cut sheet. */
export function sheetLogo(spec: SheetSpec): LogoPlacement | null {
  if (spec.margin < 3.5) return null
  const fontSize = 2.4
  const iconSize = Math.min(spec.margin * 0.72, 3.8)
  const gap = 1.2
  const wordmarkW = fontSize * WORDMARK_WIDTH_RATIO
  const totalW = iconSize + gap + wordmarkW
  if (totalW > spec.width - 2 * spec.margin) return null

  const centerY = spec.height - spec.margin / 2
  const rightX = spec.width - spec.margin
  const iconX = rightX - totalW
  return {
    iconX,
    iconY: centerY - iconSize / 2,
    iconSize,
    textX: iconX + iconSize + gap,
    textY: centerY + (CAP_HEIGHT * fontSize) / 2,
    fontSize,
  }
}

/** Places the logo in the top-right header area of the Assembly Reference page. */
export function referenceLogo(width: number, pad: number): LogoPlacement | null {
  const fontSize = 3.0
  const iconSize = 5.2
  const gap = 1.5
  const wordmarkW = fontSize * WORDMARK_WIDTH_RATIO
  const totalW = iconSize + gap + wordmarkW
  if (totalW > width - 2 * pad) return null

  const centerY = pad + 4.5
  const rightX = width - pad
  const iconX = rightX - totalW
  return {
    iconX,
    iconY: centerY - iconSize / 2,
    iconSize,
    textX: iconX + iconSize + gap,
    textY: centerY + (CAP_HEIGHT * fontSize) / 2,
    fontSize,
  }
}

/** Transforms the normalized icon polygons into sheet-space mm coordinates. */
export function logoPolygons(logo: LogoPlacement): LogoPolygon[] {
  const { iconX, iconY, iconSize } = logo
  return ICON_POLYGONS.map(({ points, fill, rgb }) => ({
    points: points.map(([u, v]) => [iconX + u * iconSize, iconY + v * iconSize]),
    fill,
    rgb,
  }))
}

const fmt = (value: number) => String(Number(value.toFixed(4)))

/** Renders the logo as an SVG `<g id="logo">` group in mm coordinates. */
export function logoToSvg(logo: LogoPlacement): string {
  const polys = logoPolygons(logo).map(
    ({ points, fill }) =>
      `<polygon points="${points.map(([x, y]) => `${fmt(x)},${fmt(y)}`).join(' ')}" fill="${fill}"/>`,
  )
  const text =
    `<text x="${fmt(logo.textX)}" y="${fmt(logo.textY)}" font-size="${fmt(logo.fontSize)}" ` +
    `fill="#555" font-family="Helvetica, Arial, sans-serif" font-weight="600">${APP_NAME}</text>`
  return ['<g id="logo">', ...polys, text, '</g>'].join('\n')
}

/** Renders the logo as PDF vector commands in the current mm coordinate system. */
export function logoToPdf(logo: LogoPlacement): string {
  const lines = ['q']
  for (const { points, rgb } of logoPolygons(logo)) {
    lines.push(`${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg`)
    const path = points
      .map(([x, y], i) => `${fmt(x)} ${fmt(y)} ${i === 0 ? 'm' : 'l'}`)
      .join(' ')
    lines.push(`${path} h f`)
  }
  lines.push(
    '0.33 g BT',
    `/F1 ${fmt(logo.fontSize)} Tf 1 0 0 -1 ${fmt(logo.textX)} ${fmt(logo.textY)} Tm (${APP_NAME}) Tj`,
    'ET',
    'Q',
  )
  return lines.join('\n')
}

/** Renders the logo onto a 2D canvas scaled to 1 unit = 1 mm. */
export function drawLogoCanvas(context: CanvasRenderingContext2D, logo: LogoPlacement): void {
  context.save()
  for (const { points, fill } of logoPolygons(logo)) {
    context.fillStyle = fill
    context.beginPath()
    points.forEach(([x, y], i) => {
      if (i === 0) context.moveTo(x, y)
      else context.lineTo(x, y)
    })
    context.closePath()
    context.fill()
  }
  context.fillStyle = '#555555'
  context.textAlign = 'left'
  context.font = `600 ${logo.fontSize}px Helvetica, Arial, sans-serif`
  context.fillText(APP_NAME, logo.textX, logo.textY)
  context.restore()
}
