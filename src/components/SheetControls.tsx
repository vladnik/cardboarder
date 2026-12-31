import { useState } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  CALIBRATION_SIZES,
  SHEET_PRESETS,
  type CalibrationSize,
  type SheetPreset,
  type SheetSpec,
} from '../lib/packSheets'
import type { OversizedSplitMode } from '../lib/splitPart'
import { SelectField, type Option } from './fields'

export interface SheetSettings {
  preset: SheetPreset
  customWidth: number
  customHeight: number
  margin: number
  gap: number
  calibration: CalibrationSize
  splitOversized: OversizedSplitMode
  includeReference: boolean
}

export const DEFAULT_SHEET: SheetSettings = {
  preset: 'letter',
  customWidth: 600,
  customHeight: 400,
  margin: 5,
  gap: 2,
  calibration: 'inch',
  splitOversized: 'marks',
  includeReference: true,
}

export function toSheetSpec(settings: SheetSettings): SheetSpec {
  const { preset, customWidth, customHeight, margin, gap, calibration, splitOversized } = settings
  const { width, height } =
    preset === 'custom' ? { width: customWidth, height: customHeight } : SHEET_PRESETS[preset]
  return { width, height, margin, gap, calibration, splitOversized }
}

const PRESET_OPTIONS: Option<SheetPreset>[] = [
  ...Object.entries(SHEET_PRESETS).map(([value, { label, width, height }]) => ({
    value: value as SheetPreset,
    label: `${label} (${width} × ${height} mm)`,
  })),
  { value: 'custom', label: 'Custom' },
]

const CALIBRATION_OPTIONS = Object.entries(CALIBRATION_SIZES).map(([value, { label }]) => ({
  value: value as CalibrationSize,
  label,
}))

const SPLIT_OPTIONS: Option<OversizedSplitMode>[] = [
  { value: 'marks', label: 'Straight seams (alignment marks)' },
  { value: 'jigsaw', label: 'Jigsaw tabs' },
  { value: 'none', label: "Don't split" },
]

function NumberField(props: {
  id: string
  label: string
  value: number
  min: number
  max: number
  onChange: (value: number) => void
}) {
  // A draft lets the field be empty or out of range while typing.
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <Field>
      <FieldLabel htmlFor={props.id}>{props.label}</FieldLabel>
      <Input
        id={props.id}
        type="number"
        min={props.min}
        max={props.max}
        step="any"
        value={draft ?? props.value}
        onChange={(event) => {
          setDraft(event.target.value)
          const value = event.target.valueAsNumber
          if (value >= props.min && value <= props.max) props.onChange(value)
        }}
        onBlur={() => setDraft(null)}
      />
    </Field>
  )
}

interface Props {
  settings: SheetSettings
  onChange: (change: Partial<SheetSettings>) => void
}

export function SheetControls({ settings, onChange }: Props) {
  return (
    <>
      <SelectField
        id="sheet"
        label="Sheet size"
        value={settings.preset}
        options={PRESET_OPTIONS}
        onChange={(preset) => onChange({ preset })}
      />
      {settings.preset === 'custom' && (
        <div className="grid grid-cols-2 gap-3">
          <NumberField
            id="sheet-width"
            label="Width (mm)"
            value={settings.customWidth}
            min={10}
            max={5000}
            onChange={(customWidth) => onChange({ customWidth })}
          />
          <NumberField
            id="sheet-height"
            label="Height (mm)"
            value={settings.customHeight}
            min={10}
            max={5000}
            onChange={(customHeight) => onChange({ customHeight })}
          />
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <NumberField
          id="sheet-margin"
          label="Margin (mm)"
          value={settings.margin}
          min={0}
          max={100}
          onChange={(margin) => onChange({ margin })}
        />
        <NumberField
          id="sheet-gap"
          label="Part gap (mm)"
          value={settings.gap}
          min={0}
          max={100}
          onChange={(gap) => onChange({ gap })}
        />
      </div>
      <SelectField
        id="calibration"
        label="Calibration square"
        value={settings.calibration}
        options={CALIBRATION_OPTIONS}
        onChange={(calibration) => onChange({ calibration })}
      />
      <SelectField
        id="split-oversized"
        label="Oversized parts"
        value={settings.splitOversized}
        options={SPLIT_OPTIONS}
        onChange={(splitOversized) => onChange({ splitOversized })}
      />
      <Field orientation="horizontal">
        <Checkbox
          id="include-reference"
          checked={settings.includeReference}
          onCheckedChange={(checked) => onChange({ includeReference: checked === true })}
        />
        <FieldLabel htmlFor="include-reference">Include 3D assembly reference page</FieldLabel>
      </Field>
    </>
  )
}
