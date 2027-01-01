import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { drawLogoCanvas, sheetLogo } from '../lib/logoMark'
import {
  placePoint,
  type CalibrationSquare,
  type PackResult,
  type Placement,
  type SheetSpec,
} from '../lib/packSheets'
import { partLabel } from '../lib/parts'
import type { ReferencePageDrawing } from '../lib/referencePage'
import {
  FOLD_WIDTH_MM,
  MOUNTAIN_FOLD_DASH_MM,
  VALLEY_FOLD_DASH_MM,
  calibrationTexts,
  edgeLabelTexts,
  foldLegend,
  labelText,
  placeFolds,
  placeMarks,
  type FoldSegment,
} from '../lib/sheetDrawing'
import { StageMessage } from './StageMessage'

const PADDING = 24

export function SheetView({
  packing,
  reference = null,
}: {
  packing: PackResult | null
  reference?: ReferencePageDrawing | null
}) {
  const [selected, setSelected] = useState(0)
  const sheetCount = packing?.sheets.length ?? 0
  const hasReference = reference !== null && sheetCount > 0
  const totalPages = sheetCount + (hasReference ? 1 : 0)
  const pageIndex = Math.max(0, Math.min(selected, totalPages - 1))
  const showingReference = hasReference && pageIndex === 0
  const sheetIndex = hasReference ? pageIndex - 1 : pageIndex
  const sheet = packing?.sheets[sheetIndex]

  if (!packing || totalPages === 0) {
    return (
      <div className="absolute inset-0 bg-stage">
        {packing && <StageMessage>No parts fit on this sheet</StageMessage>}
      </div>
    )
  }

  return (
    <div className="absolute inset-0 grid grid-rows-[minmax(0,1fr)_auto] bg-stage">
      {showingReference && reference ? (
        <ReferenceCanvas reference={reference} />
      ) : (
        sheet && (
          <SheetCanvas
            spec={packing.spec}
            placements={sheet}
            calibration={sheetIndex === 0 ? packing.calibration : null}
            label={
              `Sheet ${sheetIndex + 1} of ${sheetCount}, ` +
              (sheet.length > 0
                ? `parts ${sheet.map(({ part }) => partLabel(part)).join(', ')}`
                : 'calibration square only')
            }
          />
        )
      )}
      <nav className="flex items-center justify-center gap-4 px-4 pb-4" aria-label="Sheets">
        <Button
          type="button"
          variant="outline"
          disabled={pageIndex === 0}
          onClick={() => setSelected(pageIndex - 1)}
        >
          Previous
        </Button>
        <output className="text-sm tabular-nums">
          {showingReference
            ? `Assembly Reference (Page 1 of ${totalPages})`
            : `Sheet ${sheetIndex + 1} of ${sheetCount} (${sheet?.length ?? 0} ${
                sheet?.length === 1 ? 'part' : 'parts'
              })`}
        </output>
        <Button
          type="button"
          variant="outline"
          disabled={pageIndex === totalPages - 1}
          onClick={() => setSelected(pageIndex + 1)}
        >
          Next
        </Button>
      </nav>
    </div>
  )
}

function ReferenceCanvas({ reference }: { reference: ReferencePageDrawing }) {
  const frameRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const frame = frameRef.current
    const canvas = canvasRef.current
    if (!frame || !canvas) return
    const draw = () => {
      const { clientWidth, clientHeight } = frame
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.round(clientWidth * ratio)
      canvas.height = Math.round(clientHeight * ratio)
      const context = canvas.getContext('2d')
      if (!context) return
      context.scale(ratio, ratio)
      drawReferencePage(context, reference, clientWidth, clientHeight)
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [reference])

  return (
    <div className="relative min-h-0 min-w-0" ref={frameRef}>
      <canvas
        ref={canvasRef}
        className="absolute inset-0 size-full"
        role="img"
        aria-label="3D Assembly Reference page"
      />
    </div>
  )
}

function drawReferencePage(
  context: CanvasRenderingContext2D,
  reference: ReferencePageDrawing,
  viewWidth: number,
  viewHeight: number,
) {
  const scale = Math.min(
    (viewWidth - 2 * PADDING) / reference.width,
    (viewHeight - 2 * PADDING) / reference.height,
  )
  if (!(scale > 0)) return

  context.translate(
    (viewWidth - reference.width * scale) / 2,
    (viewHeight - reference.height * scale) / 2,
  )
  context.scale(scale, scale)
  const pixel = 1 / scale

  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, reference.width, reference.height)
  context.lineWidth = pixel
  context.strokeStyle = '#8d948f'
  context.strokeRect(0, 0, reference.width, reference.height)

  const drawKind = (
    kind: 'frame' | 'outline' | 'leader',
    color: string,
    widthMm: number,
    dash: number[] = [],
  ) => {
    context.save()
    context.strokeStyle = color
    context.lineWidth = Math.max(widthMm, 0.9 * pixel)
    context.setLineDash(dash)
    context.lineCap = 'round'
    context.beginPath()
    for (const seg of reference.segments) {
      if (seg.kind !== kind) continue
      context.moveTo(seg.x1, seg.y1)
      context.lineTo(seg.x2, seg.y2)
    }
    context.stroke()
    context.restore()
  }

  drawKind('frame', '#b0b5b2', 0.25)
  drawKind('outline', '#26302c', 0.18)
  drawKind('leader', '#777777', 0.16, [1.2, 1])

  context.fillStyle = '#26302c'
  for (const { text, x, y, size, align, bold } of reference.texts) {
    context.textAlign = align
    context.font = `${bold ? 600 : 400} ${size}px Helvetica, Arial, sans-serif`
    context.fillText(text, x, y)
  }
  if (reference.logo) drawLogoCanvas(context, reference.logo)
}

interface CanvasProps {
  spec: SheetSpec
  placements: Placement[]
  calibration: CalibrationSquare | null
  label: string
}

function SheetCanvas({ spec, placements, calibration, label }: CanvasProps) {
  const frameRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const frame = frameRef.current
    const canvas = canvasRef.current
    if (!frame || !canvas) return
    const draw = () => {
      const { clientWidth, clientHeight } = frame
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.round(clientWidth * ratio)
      canvas.height = Math.round(clientHeight * ratio)
      const context = canvas.getContext('2d')
      if (!context) return
      context.scale(ratio, ratio)
      drawSheet(context, spec, placements, calibration, clientWidth, clientHeight)
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [spec, placements, calibration])

  return (
    <div className="relative min-h-0 min-w-0" ref={frameRef}>
      <canvas
        ref={canvasRef}
        className="absolute inset-0 size-full"
        role="img"
        aria-label={label}
      />
    </div>
  )
}

function drawSheet(
  context: CanvasRenderingContext2D,
  spec: SheetSpec,
  placements: Placement[],
  calibration: CalibrationSquare | null,
  viewWidth: number,
  viewHeight: number,
) {
  const scale = Math.min(
    (viewWidth - 2 * PADDING) / spec.width,
    (viewHeight - 2 * PADDING) / spec.height,
  )
  if (!(scale > 0)) return

  // From here on, one canvas unit is one millimetre.
  context.translate((viewWidth - spec.width * scale) / 2, (viewHeight - spec.height * scale) / 2)
  context.scale(scale, scale)
  const pixel = 1 / scale

  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, spec.width, spec.height)
  context.lineWidth = pixel
  context.strokeStyle = '#8d948f'
  context.strokeRect(0, 0, spec.width, spec.height)
  if (spec.margin > 0) {
    context.strokeStyle = '#cdd3ce'
    context.setLineDash([4 * pixel, 4 * pixel])
    context.strokeRect(
      spec.margin,
      spec.margin,
      spec.width - 2 * spec.margin,
      spec.height - 2 * spec.margin,
    )
    context.setLineDash([])
  }

  context.fillStyle = '#e6c79c'
  context.strokeStyle = '#5e3d1c'
  context.lineJoin = 'round'
  for (const placement of placements) {
    context.beginPath()
    for (const contour of placement.part.contours) {
      for (let i = 0; i < contour.length; i += 2) {
        const [x, y] = placePoint(placement, contour[i], contour[i + 1])
        if (i === 0) context.moveTo(x, y)
        else context.lineTo(x, y)
      }
      context.closePath()
    }
    context.fill('evenodd')
    context.stroke()
  }

  const { mountainFolds, valleyFolds } = placeFolds(placements)
  // Legend in the bottom margin, mirroring the printed export.
  const legend = mountainFolds.length + valleyFolds.length > 0 ? foldLegend(spec) : null
  if (legend) {
    mountainFolds.push(legend.mountain)
    valleyFolds.push(legend.valley)
  }
  const strokeSegments = (
    segments: FoldSegment[],
    color: string,
    lineWidth: number,
    dash: readonly number[] = [],
  ) => {
    context.save()
    context.strokeStyle = color
    context.lineWidth = lineWidth
    context.setLineDash([...dash])
    context.beginPath()
    for (const [x1, y1, x2, y2] of segments) {
      context.moveTo(x1, y1)
      context.lineTo(x2, y2)
    }
    context.stroke()
    context.restore()
  }
  // At least 1.4 screen pixels wide so folds stay visible when zoomed out.
  const foldWidth = Math.max(FOLD_WIDTH_MM, 1.4 * pixel)
  strokeSegments(mountainFolds, '#b91c1c', foldWidth, MOUNTAIN_FOLD_DASH_MM)
  strokeSegments(valleyFolds, '#1d4ed8', foldWidth, VALLEY_FOLD_DASH_MM)
  const marks = placeMarks(placements)
  if (marks.length > 0) strokeSegments(marks, '#26302c', Math.max(0.25, pixel))
  if (legend) strokeSegments([legend.cut], '#000', Math.max(0.2, pixel))

  // Labels go last so a neighbouring part never covers one that overhangs its part.
  context.fillStyle = '#26302c'
  const texts = placements.flatMap((placement) => [
    labelText(placement),
    ...edgeLabelTexts(placement),
  ])
  if (legend) texts.push(...legend.texts)
  if (calibration) {
    context.strokeStyle = '#26302c'
    context.strokeRect(calibration.x, calibration.y, calibration.size, calibration.size)
    texts.push(...calibrationTexts(calibration))
  }
  for (const { text, x, y, size, centered } of texts) {
    context.textAlign = centered ? 'center' : 'left'
    context.font = `600 ${size}px Helvetica, Arial, sans-serif`
    context.fillText(text, x, y)
  }
  const logo = sheetLogo(spec)
  if (logo) drawLogoCanvas(context, logo)
}
