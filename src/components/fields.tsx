import { useId, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel, FieldTitle } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

export interface Option<T extends string> {
  value: T
  label: string
}

export function FieldHead({ children }: { children: ReactNode }) {
  return <div className="flex min-h-6 items-center justify-between gap-2">{children}</div>
}

export function ResetButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="link"
      size="xs"
      className="px-0.5"
      aria-label={label}
      onClick={onClick}
    >
      Reset
    </Button>
  )
}

export function Segmented<T extends string>(props: {
  legend: string
  value: T
  options: Option<T>[]
  onChange: (value: T) => void
}) {
  const labelId = useId()
  return (
    <Field>
      <FieldTitle id={labelId}>{props.legend}</FieldTitle>
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={0}
        aria-labelledby={labelId}
        value={props.value}
        // Radix reports '' when the active item is pressed again; one must stay selected.
        onValueChange={(value) => value && props.onChange(value as T)}
      >
        {props.options.map(({ value, label }) => (
          <ToggleGroupItem
            key={value}
            value={value}
            className="flex-1 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
          >
            {label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </Field>
  )
}

export function SelectField<T extends string>(props: {
  id: string
  label: string
  value: T
  options: Option<T>[]
  onChange: (value: T) => void
}) {
  return (
    <Field>
      <FieldLabel htmlFor={props.id}>{props.label}</FieldLabel>
      <Select value={props.value} onValueChange={(value) => props.onChange(value as T)}>
        <SelectTrigger id={props.id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {props.options.map(({ value, label }) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}

export function SliderField(props: {
  label: string
  /** Formatted value, also announced by screen readers. */
  display: string
  value: number
  min: number
  max: number
  step: number
  onChange: (value: number) => void
  hint?: ReactNode
}) {
  return (
    <Field>
      <FieldHead>
        <FieldTitle>{props.label}</FieldTitle>
        <span className="text-sm tabular-nums">{props.display}</span>
      </FieldHead>
      <Slider
        min={props.min}
        max={props.max}
        step={props.step}
        value={[props.value]}
        onValueChange={([value]) => props.onChange(value)}
        thumbProps={[{ 'aria-label': props.label, 'aria-valuetext': props.display }]}
      />
      {props.hint && <FieldDescription>{props.hint}</FieldDescription>}
    </Field>
  )
}
