import { strToU8, zipSync, zlibSync } from 'fflate'
import { logoToPdf, logoToSvg } from './logoMark'
import type { PackResult } from './packSheets'
import type { ReferencePageDrawing, ReferenceText } from './referencePage'
import {
  FOLD_WIDTH_MM,
  MOUNTAIN_FOLD_DASH_MM,
  VALLEY_FOLD_DASH_MM,
  drawSheets,
  type FoldSegment,
  type SheetDrawing,
  type SheetText,
} from './sheetDrawing'
import type { Contour } from './types'

export type ExportFormat = 'svg' | 'pdf'

const POINTS_PER_MM = 72 / 25.4
const LINE_WIDTH_MM = 0.2
/** Width of every Helvetica digit relative to the font size. */
const DIGIT_WIDTH = 0.556

/** Rounds to 0.0001 and drops trailing zeros. */
const format = (value: number) => String(Number(value.toFixed(4)))

/** One SVG at physical size: the page is sized in mm and one user unit is one mm. */
export function toSvg({
  width,
  height,
  cuts,
  mountainFolds,
  valleyFolds,
  marks,
  labels,
  calibration,
  logo,
}: SheetDrawing): string {
  const [w, h] = [format(width), format(height)]
  const line = `fill="none" stroke="#000" stroke-width="${LINE_WIDTH_MM}" stroke-linejoin="round"`
  const mountainLine = `fill="none" stroke="#b91c1c" stroke-width="${FOLD_WIDTH_MM}" stroke-dasharray="${MOUNTAIN_FOLD_DASH_MM.join(' ')}" stroke-linecap="round"`
  const valleyLine = `fill="none" stroke="#1d4ed8" stroke-width="${FOLD_WIDTH_MM}" stroke-dasharray="${VALLEY_FOLD_DASH_MM.join(' ')}" stroke-linecap="round"`
  const font = 'fill="#555" font-family="Helvetica, Arial, sans-serif"'
  const text = ({ text, x, y, size, centered }: SheetText) =>
    `<text x="${format(x)}" y="${format(y)}" font-size="${format(size)}"` +
    `${centered ? ' text-anchor="middle"' : ''}>${text}</text>`
  const path = (contour: Contour) => {
    const points: string[] = []
    for (let i = 0; i < contour.length; i += 2) {
      points.push(`${format(contour[i])} ${format(contour[i + 1])}`)
    }
    return `<path d="M${points.join('L')}Z"/>`
  }

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">`,
  ]
  if (calibration) {
    const { x, y, size } = calibration.square
    const side = format(size)
    lines.push(
      '<g id="calibration">',
      `<rect x="${format(x)}" y="${format(y)}" width="${side}" height="${side}" ${line}/>`,
      `<g ${font}>`,
      ...calibration.texts.map(text),
      '</g>',
      '</g>',
    )
  }
  lines.push(`<g id="cuts" ${line}>`, ...cuts.map(path), '</g>')
  const segment = ([x1, y1, x2, y2]: [number, number, number, number]) =>
    `<line x1="${format(x1)}" y1="${format(y1)}" x2="${format(x2)}" y2="${format(y2)}"/>`
  if (mountainFolds.length > 0) {
    lines.push(`<g id="mountain-folds" ${mountainLine}>`, ...mountainFolds.map(segment), '</g>')
  }
  if (valleyFolds.length > 0) {
    lines.push(`<g id="valley-folds" ${valleyLine}>`, ...valleyFolds.map(segment), '</g>')
  }
  if (marks.length > 0) {
    lines.push(
      '<g id="alignment-marks" fill="none" stroke="#26302c" stroke-width="0.25" stroke-linecap="round">',
      ...marks.map(segment),
      '</g>',
    )
  }
  lines.push(`<g id="labels" ${font}>`, ...labels.map(text), '</g>')
  if (logo) lines.push(logoToSvg(logo))
  lines.push('</svg>', '')
  return lines.join('\n')
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** One SVG for the 3D Assembly Reference page, sized in mm. */
export function referenceToSvg({
  width,
  height,
  segments,
  texts,
  logo,
}: ReferencePageDrawing): string {
  const [w, h] = [format(width), format(height)]
  const segment = ({ x1, y1, x2, y2 }: { x1: number; y1: number; x2: number; y2: number }) =>
    `<line x1="${format(x1)}" y1="${format(y1)}" x2="${format(x2)}" y2="${format(y2)}"/>`
  const frames = segments.filter((s) => s.kind === 'frame')
  const outlines = segments.filter((s) => s.kind === 'outline')
  const leaders = segments.filter((s) => s.kind === 'leader')
  const anchor = (align: ReferenceText['align']) =>
    align === 'center' ? ' text-anchor="middle"' : align === 'right' ? ' text-anchor="end"' : ''
  const textEl = ({ text, x, y, size, align, bold }: ReferenceText) =>
    `<text x="${format(x)}" y="${format(y)}" font-size="${format(size)}"` +
    `${anchor(align)}${bold ? ' font-weight="600"' : ''}>${escapeXml(text)}</text>`

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">`,
    '<g id="frames" fill="none" stroke="#b0b5b2" stroke-width="0.25">',
    ...frames.map(segment),
    '</g>',
    '<g id="outlines" fill="none" stroke="#222" stroke-width="0.18" stroke-linecap="round">',
    ...outlines.map(segment),
    '</g>',
    '<g id="leaders" fill="none" stroke="#777" stroke-width="0.16" stroke-dasharray="1.2 1">',
    ...leaders.map(segment),
    '</g>',
    '<g id="labels" fill="#222" font-family="Helvetica, Arial, sans-serif">',
    ...texts.map(textEl),
    '</g>',
    ...(logo ? [logoToSvg(logo)] : []),
    '</svg>',
    '',
  ]
  return lines.join('\n')
}

function referencePdfContent({ height, segments, texts, logo }: ReferencePageDrawing): string {
  const scale = POINTS_PER_MM.toFixed(10)
  const lines = [
    `${scale} 0 0 -${scale} 0 ${format(height * POINTS_PER_MM)} cm`,
    '1 J 1 j',
  ]
  const drawGroup = (
    items: ReferencePageDrawing['segments'],
    widthMm: number,
    gray: number,
    dash = '[] 0 d',
  ) => {
    if (items.length === 0) return
    lines.push(`${widthMm} w ${gray} G ${dash}`)
    for (const { x1, y1, x2, y2 } of items) {
      lines.push(`${format(x1)} ${format(y1)} m ${format(x2)} ${format(y2)} l S`)
    }
  }
  drawGroup(
    segments.filter((s) => s.kind === 'frame'),
    0.25,
    0.7,
  )
  drawGroup(
    segments.filter((s) => s.kind === 'outline'),
    0.18,
    0.15,
  )
  drawGroup(
    segments.filter((s) => s.kind === 'leader'),
    0.16,
    0.45,
    '[1.2 1] 0 d',
  )
  lines.push('0.15 g BT')
  for (const { text, x, y, size, align } of texts) {
    const estWidth = text.length * DIGIT_WIDTH * size
    const left = align === 'center' ? x - estWidth / 2 : align === 'right' ? x - estWidth : x
    const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
    lines.push(`/F1 ${format(size)} Tf 1 0 0 -1 ${format(left)} ${format(y)} Tm (${escaped}) Tj`)
  }
  lines.push('ET')
  if (logo) lines.push(logoToPdf(logo))
  return lines.join('\n')
}

/** One PDF with a page per sheet, each page at the physical size of the sheet. */
export function toPdf(
  drawings: SheetDrawing[],
  reference?: ReferencePageDrawing | null,
): Uint8Array<ArrayBuffer> {
  const pages: { width: number; height: number; content: string }[] = [
    ...(reference
      ? [{ width: reference.width, height: reference.height, content: referencePdfContent(reference) }]
      : []),
    ...drawings.map((drawing) => ({
      width: drawing.width,
      height: drawing.height,
      content: pdfContent(drawing),
    })),
  ]
  const pageId = (i: number) => 4 + 2 * i
  const objects: (string | Uint8Array)[][] = [
    // Asks the print dialog to default to no scaling.
    ['<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None >> >>'],
    [
      `<< /Type /Pages /Count ${pages.length} ` +
        `/Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`,
    ],
    ['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'],
  ]
  pages.forEach((page, i) => {
    const width = format(page.width * POINTS_PER_MM)
    const height = format(page.height * POINTS_PER_MM)
    const content = zlibSync(strToU8(page.content, true))
    objects.push(
      [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] ` +
          `/Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId(i) + 1} 0 R >>`,
      ],
      [
        `<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`,
        content,
        '\nendstream',
      ],
    )
  })

  const chunks: Uint8Array[] = []
  let length = 0
  const write = (data: string | Uint8Array) => {
    const bytes = typeof data === 'string' ? strToU8(data, true) : data
    chunks.push(bytes)
    length += bytes.length
  }
  // The bytes above 127 tell file transfer tools that this is a binary file.
  write('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')
  const offsets = objects.map((parts, i) => {
    const offset = length
    write(`${i + 1} 0 obj\n`)
    parts.forEach(write)
    write('\nendobj\n')
    return offset
  })
  const xref = length
  write(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`)
  for (const offset of offsets) write(`${String(offset).padStart(10, '0')} 00000 n \n`)
  write(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)

  const file = new Uint8Array(length)
  let position = 0
  for (const chunk of chunks) {
    file.set(chunk, position)
    position += chunk.length
  }
  return file
}

function pdfContent({
  height,
  cuts,
  mountainFolds,
  valleyFolds,
  marks,
  labels,
  calibration,
  logo,
}: SheetDrawing): string {
  const scale = POINTS_PER_MM.toFixed(10)
  const lines = [
    // From here on, one unit is one mm, with the origin top left and y down.
    `${scale} 0 0 -${scale} 0 ${format(height * POINTS_PER_MM)} cm`,
    `${LINE_WIDTH_MM} w 1 j 0 G 0.33 g`,
  ]
  if (calibration) {
    const { x, y, size } = calibration.square
    lines.push(`${[x, y, size, size].map(format).join(' ')} re S`)
  }
  for (const contour of cuts) {
    for (let i = 0; i < contour.length; i += 2) {
      lines.push(`${format(contour[i])} ${format(contour[i + 1])} ${i === 0 ? 'm' : 'l'}`)
    }
    lines.push('h S')
  }
  // Round caps so the dots of the dash patterns print as dots.
  const drawFolds = (folds: FoldSegment[], color: string, dash: readonly number[]) => {
    if (folds.length === 0) return
    lines.push(`${FOLD_WIDTH_MM} w 1 J ${color} RG [${dash.join(' ')}] 0 d`)
    for (const [x1, y1, x2, y2] of folds) {
      lines.push(`${format(x1)} ${format(y1)} m ${format(x2)} ${format(y2)} l S`)
    }
  }
  drawFolds(mountainFolds, '0.72 0.11 0.11', MOUNTAIN_FOLD_DASH_MM)
  drawFolds(valleyFolds, '0.11 0.31 0.85', VALLEY_FOLD_DASH_MM)
  if (marks.length > 0) {
    lines.push('0.25 w 1 J 0.15 G [] 0 d')
    for (const [x1, y1, x2, y2] of marks) {
      lines.push(`${format(x1)} ${format(y1)} m ${format(x2)} ${format(y2)} l S`)
    }
  }
  lines.push('BT')
  for (const { text, x, y, size, centered } of [...(calibration?.texts ?? []), ...labels]) {
    // Only part numbers are centered, so digit widths are enough.
    const left = centered ? x - (text.length * DIGIT_WIDTH * size) / 2 : x
    const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
    // The negative scale undoes the flipped y axis, which would mirror the text.
    lines.push(`/F1 ${format(size)} Tf 1 0 0 -1 ${format(left)} ${format(y)} Tm (${escaped}) Tj`)
  }
  lines.push('ET')
  if (logo) lines.push(logoToPdf(logo))
  return lines.join('\n')
}

export interface ExportFile {
  name: string
  type: string
  data: string | Uint8Array<ArrayBuffer>
}

/** SVG has no pages, so several sheets become a ZIP with one SVG each. */
export function exportFile(
  packing: PackResult,
  modelName: string,
  exportFormat: ExportFormat,
  reference?: ReferencePageDrawing | null,
): ExportFile {
  const drawings = drawSheets(packing)
  const base =
    modelName
      .replace(/\.(stl|obj)$/i, '')
      .replace(/[^\p{L}\p{N}._-]+/gu, '-')
      .replace(/^[-.]+|[-.]+$/g, '') || 'model'
  if (exportFormat === 'pdf') {
    return {
      name: `${base}-sheets.pdf`,
      type: 'application/pdf',
      data: toPdf(drawings, reference),
    }
  }
  if (drawings.length === 1 && !reference) {
    return { name: `${base}-sheet.svg`, type: 'image/svg+xml', data: toSvg(drawings[0]) }
  }
  const digits = String(drawings.length).length
  const entries: [string, Uint8Array][] = [
    ...(reference
      ? [[`${base}-reference.svg`, strToU8(referenceToSvg(reference))] as [string, Uint8Array]]
      : []),
    ...drawings.map(
      (drawing, i) =>
        [
          `${base}-sheet-${String(i + 1).padStart(digits, '0')}.svg`,
          strToU8(toSvg(drawing)),
        ] as [string, Uint8Array],
    ),
  ]
  return {
    name: `${base}-sheets-svg.zip`,
    type: 'application/zip',
    data: new Uint8Array(zipSync(Object.fromEntries(entries))),
  }
}

export function downloadSheets(
  packing: PackResult,
  modelName: string,
  exportFormat: ExportFormat,
  reference?: ReferencePageDrawing | null,
) {
  const { name, type, data } = exportFile(packing, modelName, exportFormat, reference)
  const url = URL.createObjectURL(new Blob([data], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  // Some browsers start reading the file only after this task ends.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
