import { useRef, type ChangeEvent, type ComponentProps, type ReactNode } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { LicenseFooter } from './LicenseDialog'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldLabel, FieldSet, FieldTitle } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { Separator } from '@/components/ui/separator'
import { Slider } from '@/components/ui/slider'
import { isCropped } from '../lib/cropMesh'
import type { ExportFormat } from '../lib/exportSheets'
import type { PackResult } from '../lib/packSheets'
import { partLabel } from '../lib/parts'
import {
  DEFAULT_CROP,
  type Axis,
  type CropBounds,
  type SubmeshCut,
  type SubmeshOptions,
  type SurfaceStats,
  type TubeStats,
  type ReferenceObjectKind,
  type Rotation,
  type SliceProgress,
  type Unit,
  type ViewMode,
  type WaffleOffset,
  type WaffleStats,
} from '../lib/types'
import { FieldHead, ResetButton, Segmented, SelectField, SliderField, type Option } from './fields'
import { REFERENCE_OBJECTS } from './ReferenceObject'
import { SubmeshControls } from './SubmeshControls'
import { SheetControls, type SheetSettings } from './SheetControls'

export type BuildStyle = 'stacked' | 'waffle' | 'surface'

export interface Settings {
  style: BuildStyle
  thickness: number
  axis: Axis
  unit: Unit
  /** Uniform model scale multiplier (1 = 100%). */
  modelScale: number
  /** Model rotation in degrees around [X, Y, Z] axes. */
  rotation: Rotation
  /** Optional real-world reference object shown beside the model in 3D view. */
  referenceObject: ReferenceObjectKind
  mode: ViewMode
  dowelCount: number
  dowelDiameter: number
  /** Distance between rib centres in mm. */
  ribSpacing: number
  /** Per-axis offset of waffle ribs in mm. */
  ribOffset: WaffleOffset
  /** Extra notch width in mm. */
  notchClearance: number
  /** Target triangle count for the low-poly surface unwrap. */
  surfaceTargetTriangles: number
  /** Number of bands along the spine in tube mode. */
  tubeSegments: number
  /** Number of flat sides around the tube in tube mode. */
  tubeSides: number
  /** Splits made in parts mode, in order. */
  submeshCuts: SubmeshCut[]
  /** Unwrap options by submesh id in parts mode. */
  submeshOptions: Record<string, SubmeshOptions>
  /** Glue tab width in mm for the surface and tube unwraps (0 disables tabs). */
  surfaceTabWidth: number
  /** Minimum dihedral angle in degrees to draw a fold line in surface mode. */
  surfaceMinFoldAngle: number
  /** Maximum unfolded island span in mm (0 = unlimited). */
  surfaceMaxIslandSize: number
  /** Color each unfolded island distinctly in the 3D view. */
  surfaceColorIslands: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  style: 'stacked',
  thickness: 3,
  axis: 'z',
  unit: 'mm',
  modelScale: 1,
  rotation: { horizontal: 0, vertical: 0 },
  referenceObject: 'none',
  mode: 'both',
  dowelCount: 0,
  dowelDiameter: 6,
  ribSpacing: 20,
  ribOffset: { x: 0, y: 0, z: 0 },
  notchClearance: 0.2,
  surfaceTargetTriangles: 150,
  tubeSegments: 24,
  tubeSides: 24,
  submeshCuts: [],
  submeshOptions: {},
  surfaceTabWidth: 8,
  surfaceMinFoldAngle: 5,
  surfaceMaxIslandSize: 0,
  surfaceColorIslands: true,
}

interface Props {
  fileName: string | null
  settings: Settings
  dimensions: [number, number, number] | null
  uncroppedDimensions: [number, number, number] | null
  layerCount: number | null
  /** Triangles in the working mesh, or null when no model is loaded. */
  triangleCount: number | null
  /** Triangle count before automatic simplification on load, or null if untouched. */
  originalTriangleCount: number | null
  dowelCount: number | null
  /** Null unless the result is a waffle grid. */
  waffle: WaffleStats | null
  /** Null unless the result is a surface or tube unwrap. */
  surface: SurfaceStats | null
  /** Null unless the result is a tube unwrap. */
  tube: TubeStats | null
  /** Null unless a model is open in parts mode. */
  parts: ComponentProps<typeof SubmeshControls> | null
  crop: CropBounds
  busy: boolean
  progress: SliceProgress | null
  error: string | null
  warning: string | null
  onFile: (file: File) => void
  onSample: () => void
  onSaveState: () => void
  onLoadState: (file: File) => void
  onSettings: (change: Partial<Settings>) => void
  onCrop: (crop: CropBounds) => void
  sheet: SheetSettings
  /** Null unless the sheet view is open. */
  packing: PackResult | null
  onSheet: (change: Partial<SheetSettings>) => void
  onExport: (format: ExportFormat) => void
}

const STYLES: Option<BuildStyle>[] = [
  { value: 'stacked', label: 'Stacked' },
  { value: 'waffle', label: 'Waffle' },
  { value: 'surface', label: 'Surface' },
]
const MODES: Option<ViewMode>[] = [
  { value: 'model', label: 'Model' },
  { value: 'slices', label: 'Slices' },
  { value: 'both', label: 'Both' },
  { value: 'sheets', label: 'Sheets' },
]
const AXES: Option<Axis>[] = [
  { value: 'x', label: 'X' },
  { value: 'y', label: 'Y' },
  { value: 'z', label: 'Z' },
]
const UNITS: Option<Unit>[] = [
  { value: 'mm', label: 'Millimetres' },
  { value: 'cm', label: 'Centimetres' },
  { value: 'in', label: 'Inches' },
]
const DOWEL_COUNTS: Option<string>[] = [
  { value: '0', label: 'Off' },
  { value: '1', label: '1' },
  { value: '2', label: '2' },
  { value: '3', label: '3' },
]
const REFERENCE_OPTIONS: Option<ReferenceObjectKind>[] = REFERENCE_OBJECTS.map(({ id, label }) => ({
  value: id,
  label,
}))

function Warning({ children }: { children: ReactNode }) {
  return (
    <Alert variant="warning" role="status">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  )
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{children}</dd>
    </div>
  )
}

/** Joins runs of numbers, e.g. "1–4, 7". */
function summarise(numbers: number[]): string {
  const runs: [number, number][] = []
  for (const n of numbers) {
    const last = runs.at(-1)
    if (last && last[1] === n - 1) last[1] = n
    else runs.push([n, n])
  }
  return runs.map(([from, to]) => (from === to ? `${from}` : `${from}–${to}`)).join(', ')
}

/** Wraps an angle in degrees into (-180, 180]. */
function wrapDegrees(deg: number): number {
  const wrapped = ((((deg + 180) % 360) + 360) % 360) - 180
  return wrapped === -180 ? 180 : wrapped
}

export function Controls(props: Props) {
  const { settings, dimensions, uncroppedDimensions, layerCount, crop, packing, onSettings } = props
  const fileInput = useRef<HTMLInputElement>(null)
  const stateInput = useRef<HTMLInputElement>(null)
  const showSheets = settings.mode === 'sheets'
  const hasModel = dimensions !== null && uncroppedDimensions !== null
  const isWaffle = settings.style === 'waffle'
  const isSurface = settings.style === 'surface'
  const cropped = isCropped(crop)

  const pickFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // Clear the input so choosing the same file again still fires a change.
    event.target.value = ''
    if (file) props.onFile(file)
  }

  const pickStateFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) props.onLoadState(file)
  }

  return (
    <aside className="flex flex-col gap-5 overflow-y-auto border-t bg-background p-5 md:border-t-0 md:border-r">
      <div className="flex items-center gap-2.5">
        <img
          src={`${import.meta.env.BASE_URL}logo.png`}
          alt="Cardboarder logo"
          className="size-8 rounded-md object-cover ring-1 ring-border"
        />
        <h1 className="text-xl font-semibold tracking-tight">Cardboarder</h1>
      </div>

      <div className="grid gap-2">
        <input
          ref={fileInput}
          type="file"
          accept=".stl,.obj"
          aria-label="Model file"
          className="hidden"
          onChange={pickFile}
        />
        <input
          ref={stateInput}
          type="file"
          accept=".cardboarder"
          aria-label="Saved state file"
          className="hidden"
          onChange={pickStateFile}
        />
        <Button type="button" onClick={() => fileInput.current?.click()}>
          Open STL or OBJ
        </Button>
        <Button type="button" variant="outline" onClick={props.onSample}>
          Load sample
        </Button>
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="outline" onClick={props.onSaveState}>
            Save state
          </Button>
          <Button type="button" variant="outline" onClick={() => stateInput.current?.click()}>
            Load state
          </Button>
        </div>
        {props.fileName && (
          <p className="text-sm wrap-anywhere text-muted-foreground">{props.fileName}</p>
        )}
      </div>

      {props.error && (
        <Alert variant="destructive">
          <AlertDescription>{props.error}</AlertDescription>
        </Alert>
      )}
      {props.warning && <Warning>{props.warning}</Warning>}

      <Segmented
        legend="Build style"
        value={settings.style}
        options={STYLES}
        onChange={(style) => onSettings({ style })}
      />

      <SliderField
        label="Thickness"
        display={`${settings.thickness.toFixed(1)} mm`}
        min={1}
        max={10}
        step={0.1}
        value={settings.thickness}
        onChange={(thickness) => onSettings({ thickness })}
      />
      {!isSurface && (
        <Segmented
          legend={isWaffle ? 'Vertical axis' : 'Slice axis'}
          value={settings.axis}
          options={AXES}
          onChange={(axis) => onSettings({ axis })}
        />
      )}

      <SelectField
        id="unit"
        label="File units"
        value={settings.unit}
        options={UNITS}
        onChange={(unit) => onSettings({ unit })}
      />

      <Field>
        <FieldHead>
          <FieldLabel htmlFor="model-scale-pct">Scale</FieldLabel>
          <div className="flex items-center gap-1 text-sm">
            {settings.modelScale !== 1 && (
              <ResetButton label="Reset scale" onClick={() => onSettings({ modelScale: 1 })} />
            )}
            <Input
              id="model-scale-pct"
              type="number"
              className="h-7 w-18 px-1.5 text-right tabular-nums"
              min={1}
              max={10000}
              step={5}
              value={Math.round(settings.modelScale * 100)}
              onChange={(event) => {
                const pct = event.target.valueAsNumber
                if (Number.isFinite(pct) && pct > 0) {
                  onSettings({ modelScale: Math.min(100, Math.max(0.01, pct / 100)) })
                }
              }}
            />
            <span>%</span>
          </div>
        </FieldHead>
        <Slider
          min={-1}
          max={1}
          step={0.01}
          value={[Math.max(-1, Math.min(1, Math.log10(settings.modelScale)))]}
          onValueChange={([value]) => {
            const raw = 10 ** value
            // Snap to clean 1% increments (and exact 100% near 0).
            const snapped = Math.abs(raw - 1) < 0.02 ? 1 : Math.round(raw * 100) / 100
            onSettings({ modelScale: snapped })
          }}
          thumbProps={[
            {
              'aria-label': 'Scale',
              'aria-valuetext': `${Math.round(settings.modelScale * 100)}%`,
            },
          ]}
        />
      </Field>

      <FieldSet className="gap-2" aria-label="Rotate">
        <FieldHead>
          <FieldTitle>Rotate</FieldTitle>
          {(settings.rotation.horizontal !== 0 || settings.rotation.vertical !== 0) && (
            <ResetButton
              label="Reset rotation"
              onClick={() => onSettings({ rotation: { horizontal: 0, vertical: 0 } })}
            />
          )}
        </FieldHead>
        {(
          [
            { key: 'horizontal', label: 'Horizontal' },
            { key: 'vertical', label: 'Vertical' },
          ] as const
        ).map(({ key, label }) => {
          const angle = settings.rotation[key]
          const setAngle = (next: number) =>
            onSettings({ rotation: { ...settings.rotation, [key]: next } })
          return (
            <div
              key={key}
              className="grid grid-cols-[4.25rem_minmax(0,1fr)_3.5rem_auto] items-center gap-2"
            >
              <span className="text-xs text-muted-foreground">{label}</span>
              <Slider
                min={-180}
                max={180}
                step={1}
                value={[angle]}
                onValueChange={([value]) => setAngle(value)}
                thumbProps={[
                  { 'aria-label': `${label} rotation`, 'aria-valuetext': `${angle} degrees` },
                ]}
              />
              <Input
                aria-label={`${label} rotation degrees`}
                type="number"
                className="h-7 px-1.5 text-right tabular-nums"
                min={-180}
                max={180}
                step={1}
                value={angle}
                onChange={(event) => {
                  const val = event.target.valueAsNumber
                  if (Number.isFinite(val)) {
                    setAngle(Math.max(-180, Math.min(180, val)))
                  }
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="xs"
                title={`Rotate ${label.toLowerCase()} by +90°`}
                onClick={() => setAngle(wrapDegrees(angle + 90))}
              >
                +90°
              </Button>
            </div>
          )
        })}
      </FieldSet>

      <SelectField
        id="reference-object"
        label="Reference object"
        value={settings.referenceObject}
        options={REFERENCE_OPTIONS}
        onChange={(referenceObject) => onSettings({ referenceObject })}
      />

      {isSurface ? (
        <>
          {props.surface && (
            <div className="flex items-center justify-between rounded-md border bg-muted/40 px-3 py-2 text-sm">
              <span className="text-muted-foreground">Generated pieces</span>
              <span className="font-semibold tabular-nums">{props.surface.islandCount}</span>
            </div>
          )}
          {props.parts && <SubmeshControls {...props.parts} />}
          <SliderField
            label="Glue tabs"
            display={settings.surfaceTabWidth === 0 ? 'Off' : `${settings.surfaceTabWidth} mm`}
            min={0}
            max={15}
            step={1}
            value={settings.surfaceTabWidth}
            onChange={(surfaceTabWidth) => onSettings({ surfaceTabWidth })}
            hint="Adds beveled glue tabs and numbered matching seam edges on sheets."
          />
          <SliderField
            label="Hide flat folds"
            display={`${settings.surfaceMinFoldAngle}°`}
            min={0}
            max={30}
            step={1}
            value={settings.surfaceMinFoldAngle}
            onChange={(surfaceMinFoldAngle) => onSettings({ surfaceMinFoldAngle })}
            hint="Omits mountain/valley fold lines on nearly-flat seams below this angle."
          />
          <SliderField
            label="Max piece size"
            display={
              settings.surfaceMaxIslandSize === 0
                ? 'Unlimited'
                : `${settings.surfaceMaxIslandSize} mm`
            }
            min={0}
            max={400}
            step={10}
            value={settings.surfaceMaxIslandSize}
            onChange={(surfaceMaxIslandSize) => onSettings({ surfaceMaxIslandSize })}
            hint="Splits large unfolded islands so pieces stay compact on printable sheets."
          />
          <Field orientation="horizontal">
            <Checkbox
              id="surface-color-islands"
              checked={settings.surfaceColorIslands}
              onCheckedChange={(checked) =>
                onSettings({ surfaceColorIslands: checked === true })
              }
            />
            <FieldLabel htmlFor="surface-color-islands">
              Color unfolded islands in 3D view
            </FieldLabel>
          </Field>
        </>
      ) : isWaffle ? (
        <>
          <SliderField
            label="Rib spacing"
            display={`${settings.ribSpacing} mm`}
            min={5}
            max={100}
            step={1}
            value={settings.ribSpacing}
            onChange={(ribSpacing) => onSettings({ ribSpacing })}
          />
          <SliderField
            label="Notch clearance"
            display={`${settings.notchClearance.toFixed(1)} mm`}
            min={-0.5}
            max={1}
            step={0.1}
            value={settings.notchClearance}
            onChange={(notchClearance) => onSettings({ notchClearance })}
            hint={`Notches are ${(settings.thickness + settings.notchClearance).toFixed(1)} mm wide. Lower the clearance for a tighter fit.`}
          />
          <FieldSet className="gap-3" aria-label="Rib offset">
            <FieldHead>
              <FieldTitle>Rib offset (X, Y, Z)</FieldTitle>
              {(settings.ribOffset.x !== 0 ||
                settings.ribOffset.y !== 0 ||
                settings.ribOffset.z !== 0) && (
                <ResetButton
                  label="Reset rib offset"
                  onClick={() => onSettings({ ribOffset: { x: 0, y: 0, z: 0 } })}
                />
              )}
            </FieldHead>
            {AXES.map(({ value: axis, label }) => {
              const isVertical = axis === settings.axis
              const half = settings.ribSpacing / 2
              const offset = Math.max(-half, Math.min(half, settings.ribOffset[axis]))
              return (
                <div key={axis} className="grid gap-2">
                  <div className="flex justify-between text-sm">
                    <span className={isVertical ? 'text-muted-foreground' : undefined}>
                      {label}
                      {isVertical ? ' (vertical)' : ''}
                    </span>
                    <span className="tabular-nums text-muted-foreground">
                      {isVertical ? '—' : `${offset > 0 ? '+' : ''}${offset.toFixed(1)} mm`}
                    </span>
                  </div>
                  <Slider
                    min={-half}
                    max={half}
                    step={0.5}
                    value={[isVertical ? 0 : offset]}
                    disabled={isVertical}
                    onValueChange={([value]) =>
                      onSettings({ ribOffset: { ...settings.ribOffset, [axis]: value } })
                    }
                    thumbProps={[
                      {
                        'aria-label': `${label} rib offset`,
                        'aria-valuetext': `${offset.toFixed(1)} mm`,
                      },
                    ]}
                  />
                </div>
              )
            })}
          </FieldSet>
        </>
      ) : (
        <>
          <Segmented
            legend="Alignment dowels"
            value={String(settings.dowelCount)}
            options={DOWEL_COUNTS}
            onChange={(value) => onSettings({ dowelCount: Number(value) })}
          />
          {settings.dowelCount > 0 && (
            <SliderField
              label="Dowel diameter"
              display={`${settings.dowelDiameter.toFixed(1)} mm`}
              min={2}
              max={12}
              step={0.5}
              value={settings.dowelDiameter}
              onChange={(dowelDiameter) => onSettings({ dowelDiameter })}
            />
          )}
        </>
      )}

      <Segmented
        legend="View"
        value={settings.mode}
        options={MODES}
        onChange={(mode) => onSettings({ mode })}
      />

      {showSheets && <SheetControls settings={props.sheet} onChange={props.onSheet} />}
      {packing && packing.splitCount > 0 && (
        <p className="text-sm text-muted-foreground" role="status">
          Split {packing.splitCount} oversized {packing.splitCount === 1 ? 'slice' : 'slices'} into
          tiled pieces with{' '}
          {props.sheet.splitOversized === 'jigsaw' ? 'jigsaw alignment tabs' : 'alignment marks'}.
        </p>
      )}
      {packing && packing.oversized.length > 0 && (
        <Warning>
          Too large for this sheet: {packing.oversized.length === 1 ? 'part' : 'parts'}{' '}
          {isWaffle || isSurface
            ? packing.oversized.map(partLabel).join(', ')
            : summarise(packing.oversized.map((part) => part.number))}
          . Use a larger sheet or another axis, or they will be missing from the export.
        </Warning>
      )}
      {packing && packing.sheets.length > 0 && (
        <div className="grid gap-2">
          <div className="grid grid-cols-2 gap-3">
            <Button type="button" disabled={props.busy} onClick={() => props.onExport('pdf')}>
              Export PDF
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={props.busy}
              onClick={() => props.onExport('svg')}
            >
              Export SVG
            </Button>
          </div>
          {packing.calibration ? (
            <p className="text-sm text-muted-foreground">
              Print at 100% (“Actual size”), then check that the square on sheet 1 measures{' '}
              {packing.calibration.label}.
              {packing.sheets.length > 1 && ' SVG exports as a ZIP with one file per sheet.'}
            </p>
          ) : (
            <Warning>
              The calibration square does not fit inside the margins, so the export will not have
              one.
            </Warning>
          )}
        </div>
      )}

      {hasModel && (
        <FieldSet className="gap-3" aria-label="Crop">
          <FieldHead>
            <FieldTitle>Crop (X, Y, Z)</FieldTitle>
            {cropped && (
              <ResetButton label="Reset crop" onClick={() => props.onCrop(DEFAULT_CROP)} />
            )}
          </FieldHead>
          {AXES.map(({ value: axis, label }, index) => {
            const total = uncroppedDimensions[index]
            const [lo, hi] = crop[axis]
            const minMm = (lo * total).toFixed(1)
            const maxMm = (hi * total).toFixed(1)
            return (
              <div key={axis} className="grid gap-2">
                <div className="flex justify-between text-sm">
                  <span>{label}</span>
                  <span className="tabular-nums">
                    {minMm}–{maxMm} mm
                  </span>
                </div>
                <Slider
                  min={0}
                  max={1}
                  step={0.005}
                  minStepsBetweenThumbs={2}
                  value={[lo, hi]}
                  disabled={total <= 0}
                  onValueChange={([min, max]) => props.onCrop({ ...crop, [axis]: [min, max] })}
                  thumbProps={[
                    { 'aria-label': `${label} crop minimum`, 'aria-valuetext': `${minMm} mm` },
                    { 'aria-label': `${label} crop maximum`, 'aria-valuetext': `${maxMm} mm` },
                  ]}
                />
              </div>
            )
          })}
          {cropped && (
            <FieldDescription>
              Everything outside these X, Y, Z offsets is cropped from the model, slices, and
              exported sheets.
            </FieldDescription>
          )}
        </FieldSet>
      )}

      {hasModel && (
        <>
          <Separator />
          <dl className="grid gap-2 text-sm" aria-busy={props.busy}>
            <Stat label="Size (X × Y × Z)">
              {dimensions.map((value) => value.toFixed(1)).join(' × ')} mm
            </Stat>
            {props.triangleCount !== null && (
              <Stat label="Triangles">
                {props.triangleCount.toLocaleString('en-US')}
                {props.originalTriangleCount !== null && (
                  <>
                    {' '}
                    <span className="text-muted-foreground">
                      (simplified from {props.originalTriangleCount.toLocaleString('en-US')})
                    </span>
                  </>
                )}
              </Stat>
            )}
            <Stat label={isSurface ? 'Generated pieces' : isWaffle ? 'Ribs' : 'Layers'}>
              {props.busy && props.progress
                ? `${props.progress.label} (${Math.round(props.progress.fraction * 100)}%)`
                : props.surface
                  ? `${props.surface.islandCount} (${props.surface.faceCount} faces)`
                  : props.waffle
                    ? props.waffle.ribs
                        .map(({ axis, count }) => `${count} ${axis.toUpperCase()}`)
                        .join(' + ')
                    : (layerCount ?? (props.busy ? 'Slicing…' : 'None'))}
            </Stat>
            {props.busy && props.progress && (
              <Progress value={Math.round(props.progress.fraction * 100)} className="h-1.5" />
            )}
            {props.surface && (
              <Stat label="Folds / Seams">
                {props.surface.mountainFolds} mountain, {props.surface.valleyFolds} valley,{' '}
                {props.surface.seamEdges} seams
              </Stat>
            )}
            {props.tube && (
              <Stat label="Spine">
                {props.tube.length.toFixed(1)} mm, {props.tube.closed ? 'closed loop' : 'open ended'}
              </Stat>
            )}
            {props.waffle && <Stat label="Notched joints">{props.waffle.joints}</Stat>}
            {!isWaffle && !isSurface && layerCount !== null && (
              <Stat label="Stacked height">
                {(layerCount * settings.thickness).toFixed(1)} mm
              </Stat>
            )}
            {!isWaffle &&
              !isSurface &&
              settings.dowelCount > 0 &&
              props.dowelCount !== null && (
                <Stat label="Alignment dowels">
                  {props.dowelCount} × ⌀{settings.dowelDiameter.toFixed(1)} mm
                </Stat>
              )}
            {packing && (
              <>
                <Stat label="Parts placed">
                  {packing.sheets.reduce((sum, sheet) => sum + sheet.length, 0)}
                </Stat>
                <Stat label="Sheets">{packing.sheets.length}</Stat>
              </>
            )}
          </dl>
        </>
      )}
      <LicenseFooter />
    </aside>
  )
}
