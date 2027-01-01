import { strFromU8, unzipSync, unzlibSync } from 'fflate'
import { BoxGeometry } from 'three'
import { describe, expect, it } from 'vitest'
import { buildLayers } from './buildLayers'
import { exportFile } from './exportSheets'
import { fromGeometry } from './loadModel'
import { packSheets, type SheetSpec } from './packSheets'
import { buildParts } from './parts'
import { buildReferencePage } from './referencePage'

const LETTER: SheetSpec = { width: 215.9, height: 279.4, margin: 5, gap: 2, calibration: 'inch' }

const partsOf = (sizes: [number, number][]) =>
  buildParts(
    sizes.map(([w, h]) => ({ bottom: 0, plane: 0, closed: [[0, 0, w, 0, w, h, 0, h]], open: [] })),
  )
const svgOf = (sizes: [number, number][], spec = LETTER) =>
  exportFile(packSheets(partsOf(sizes), spec), 'box.stl', 'svg')
const pdfOf = (sizes: [number, number][], spec = LETTER) => {
  const { data } = exportFile(packSheets(partsOf(sizes), spec), 'box.stl', 'pdf')
  const bytes = data as Uint8Array
  const text = strFromU8(bytes, true)
  const pages = [...text.matchAll(/\/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/g)].map(
    (match) => {
      const start = match.index + match[0].length
      return strFromU8(unzlibSync(bytes.subarray(start, start + Number(match[1]))), true)
    },
  )
  return { text, pages }
}

/** Width and height of the box around a list of x, y pairs. */
const extent = (values: number[]) => {
  const xs = values.filter((_, i) => i % 2 === 0)
  const ys = values.filter((_, i) => i % 2 === 1)
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]
}

describe('calibration square', () => {
  it('keeps parts on the first sheet clear of the square', () => {
    const spec = { ...LETTER, gap: 0 }
    const { sheets, calibration } = packSheets(partsOf(Array(120).fill([30, 20])), spec)
    expect(calibration).toMatchObject({ x: 5, y: 5, size: 25.4 })
    expect(sheets.length).toBeGreaterThan(1)
    for (const { x, y } of sheets[0]) expect(Math.max(x, y)).toBeGreaterThanOrEqual(5 + 25.4 + 2)
    // Later sheets have no square and use the corner.
    expect(sheets[1].some(({ x, y }) => x === 5 && y === 5)).toBe(true)
  })

  it('moves a part that needs the whole sheet to the second one', () => {
    const { sheets, oversized } = packSheets(partsOf([[205, 269]]), LETTER)
    expect(sheets.map((sheet) => sheet.length)).toEqual([0, 1])
    expect(oversized).toHaveLength(0)
  })

  it('is left out when it does not fit', () => {
    const spec: SheetSpec = { width: 30, height: 100, margin: 5, gap: 2, calibration: 'inch' }
    expect(packSheets(partsOf([[10, 10]]), spec).calibration).toBeNull()
    expect(packSheets(partsOf([[10, 10]]), { ...spec, calibration: 'metric' }).calibration).toMatchObject({ size: 20 })
  })
})

describe('SVG export', () => {
  it('uses one user unit per mm', () => {
    const { name, data } = svgOf([[50, 30]])
    expect(name).toBe('box-sheet.svg')
    expect(data).toContain('width="215.9mm" height="279.4mm" viewBox="0 0 215.9 279.4"')
    expect(data).toContain('width="25.4" height="25.4"')
    const [, path] = (data as string).match(/<path d="M(.*?)Z"/)!
    const size = extent(path.split(/[L ]/).map(Number))
    expect(size.sort((a, b) => a - b)).toEqual([expect.closeTo(30, 3), expect.closeTo(50, 3)])
  })

  it('zips one file per sheet, with the square on the first only', () => {
    const { name, data } = svgOf([[180, 200], [180, 200]])
    expect(name).toBe('box-sheets-svg.zip')
    const files = unzipSync(data as Uint8Array)
    expect(Object.keys(files)).toEqual(['box-sheet-1.svg', 'box-sheet-2.svg'])
    const hasSquare = Object.values(files).map((file) => strFromU8(file).includes('calibration'))
    expect(hasSquare).toEqual([true, false])
  })
})

describe('PDF export', () => {
  it('has a page of physical size per sheet and turns off print scaling', () => {
    const { text, pages } = pdfOf([[180, 200], [180, 200]])
    expect(text.match(/\/MediaBox \[0 0 612 792\]/g)).toHaveLength(2)
    expect(text).toContain('/PrintScaling /None')
    expect(pages.map((page) => page.includes(' re S'))).toEqual([true, false])
  })

  it('draws the square and the parts at 72 points per inch', () => {
    const [page] = pdfOf([[50.8, 25.4]]).pages
    const scale = Number(page.split(' ')[0])
    const [, , , width, height] = page.match(/^(\S+) (\S+) (\S+) (\S+) re S$/m)!
    expect(Number(width) * scale).toBeCloseTo(72, 4)
    expect(Number(height) * scale).toBeCloseTo(72, 4)
    const points = [...page.matchAll(/^(\S+) (\S+) [ml]$/gm)].flatMap(([, x, y]) => [+x, +y])
    const size = extent(points).map((value) => value * scale)
    expect(size.sort((a, b) => a - b)).toEqual([expect.closeTo(72, 2), expect.closeTo(144, 2)])
  })

  it('has a cross-reference table that points at every object', () => {
    const { text } = pdfOf([[50, 30]])
    const xref = Number(text.match(/startxref\n(\d+)/)![1])
    expect(text.slice(xref, xref + 4)).toBe('xref')
    const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map(([, at]) => +at)
    expect(offsets).toHaveLength(5)
    offsets.forEach((at, i) => expect(text.slice(at).startsWith(`${i + 1} 0 obj\n`)).toBe(true))
  })
})

describe('3D assembly reference page', () => {
  it('prepends a labeled 3D reference page to PDF and SVG exports', () => {
    const mesh = fromGeometry(new BoxGeometry(40, 30, 20))
    const result = buildLayers(mesh, { axis: 'z', thickness: 4, scale: 1 })
    const packing = packSheets(result.parts, LETTER)
    const ref = buildReferencePage(result, packing, 'cube.stl')

    expect(ref.segments.some((s) => s.kind === 'outline')).toBe(true)
    expect(ref.segments.some((s) => s.kind === 'leader')).toBe(true)
    expect(ref.texts.some((t) => t.text.includes('Assembly Reference - cube.stl'))).toBe(true)
    expect(ref.texts.some((t) => t.text === '1')).toBe(true)

    const pdf = exportFile(packing, 'cube.stl', 'pdf', ref)
    const pdfText = strFromU8(pdf.data as Uint8Array, true)
    expect(pdfText.match(/\/MediaBox \[0 0 612 792\]/g)).toHaveLength(packing.sheets.length + 1)

    const svgZip = exportFile(packing, 'cube.stl', 'svg', ref)
    const files = unzipSync(svgZip.data as Uint8Array)
    expect(Object.keys(files)[0]).toBe('cube-reference.svg')
    expect(strFromU8(files['cube-reference.svg'])).toContain('Assembly Reference - cube.stl')
    expect(strFromU8(files['cube-reference.svg'])).toContain('<g id="logo">')
    expect(strFromU8(files['cube-reference.svg'])).toContain('Cardboarder')
  })
})

describe('app logo on printable pages', () => {
  it('renders the logo on SVG and PDF cut sheets', () => {
    const svg = svgOf([[50, 30]]).data as string
    expect(svg).toContain('<g id="logo">')
    expect(svg).toContain('Cardboarder')

    const { pages } = pdfOf([[50, 30]])
    expect(pages[0]).toContain('(Cardboarder) Tj')
  })

  it('omits the logo when the sheet margin is too thin', () => {
    const tight: SheetSpec = { ...LETTER, margin: 2 }
    const svg = svgOf([[50, 30]], tight).data as string
    expect(svg).not.toContain('<g id="logo">')
  })
})
