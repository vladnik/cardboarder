import { Eye, EyeOff, Trash2 } from 'lucide-react'
import { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { FieldDescription, FieldSet, FieldTitle } from '@/components/ui/field'
import { analyzeEdgeCut, type Submesh } from '../lib/submeshes'
import type { Axis, SubmeshOptions, SubmeshResult, UnwrapMethod } from '../lib/types'
import { FieldHead, ResetButton, Segmented, SliderField, type Option } from './fields'

export type CutDraft =
  | {
      kind: 'plane'
      axis: Axis
      /** Position between the submesh's bounds, in (0, 1). */
      position: number
    }
  | {
      kind: 'edges'
      /** Ordered anchor vertex indices on the selected submesh. */
      vertices: number[]
      /** Whether the last vertex connects back to the first. */
      closed: boolean
    }

export interface SubmeshView extends Submesh {
  options: SubmeshOptions
  color: string
}

interface Props {
  submeshes: SubmeshView[]
  results: SubmeshResult[]
  /** Multiplier from file units to mm. */
  scale: number
  selectedId: string | null
  /** The plane being placed, or null when the split tool is closed. */
  draft: CutDraft | null
  cutCount: number
  removedCount: number
  onSelect: (id: string) => void
  onOptions: (id: string, options: SubmeshOptions) => void
  onRemove: (id: string) => void
  onRestoreRemoved: () => void
  onDraft: (draft: CutDraft | null) => void
  onSplit: (id: string, draft: CutDraft | { kind: 'outer' }) => void
  onUndo: () => void
  onReset: () => void
}

const METHODS: Option<UnwrapMethod>[] = [
  { value: 'surface', label: 'Tri' },
  { value: 'projection', label: 'Proj' },
  { value: 'tube', label: 'Tube' },
  { value: 'skip', label: 'Skip' },
]
const METHOD_LABELS: Record<UnwrapMethod, string> = {
  surface: 'Triangles',
  projection: 'Projection',
  tube: 'Tube',
  skip: 'Skipped',
}
const AXES: Option<Axis>[] = [
  { value: 'x', label: 'X' },
  { value: 'y', label: 'Y' },
  { value: 'z', label: 'Z' },
]
const CUT_MODES: Option<CutDraft['kind']>[] = [
  { value: 'plane', label: 'Plane' },
  { value: 'edges', label: 'Surface edges' },
]
const LOOP_MODES: Option<'closed' | 'open'>[] = [
  { value: 'closed', label: 'Closed loop' },
  { value: 'open', label: 'Open path' },
]

export function SubmeshControls(props: Props) {
  const { submeshes, results, scale, draft, onOptions, onDraft } = props
  const selected = submeshes.find(({ id }) => id === props.selectedId)
  const change = (options: Partial<SubmeshOptions>) =>
    selected && onOptions(selected.id, { ...selected.options, ...options })
  const projection = results.find(({ name }) => name === selected?.name)?.projection
  const axisIndex =
    draft?.kind === 'plane' ? AXES.findIndex(({ value }) => value === draft.axis) : 0
  const span = selected ? (selected.mesh.max[axisIndex] - selected.mesh.min[axisIndex]) * scale : 0
  const edgeDiagnosis = useMemo(
    () =>
      selected && draft?.kind === 'edges'
        ? analyzeEdgeCut(selected.mesh, draft.vertices, draft.closed)
        : null,
    [selected, draft],
  )
  const edgeParts = edgeDiagnosis?.parts ?? null
  const pointCount = draft?.kind === 'edges' ? draft.vertices.length : 0
  const edgeFailureMessage =
    !edgeDiagnosis || !edgeDiagnosis.reason
      ? null
      : edgeDiagnosis.reason === 'open-ends'
        ? `${pointCount} points placed — the ends of this open path are in the middle of the surface, so the surface connects around them. Extend each end to a rim or hole edge, or switch to Closed loop.`
        : edgeDiagnosis.reason === 'self-touching'
          ? `${pointCount} points placed — the red cut touches itself, so it does not bound one clean piece. Drag the dots so the red line is one simple loop (or one line from rim to rim).`
          : edgeDiagnosis.reason === 'boundary-edges'
            ? `${pointCount} points placed — ${edgeDiagnosis.boundaryBlockedEdges} edge${edgeDiagnosis.boundaryBlockedEdges === 1 ? '' : 's'} of the cut lie along a rim or hole, where there is no surface across them to separate. Move those dots onto the surface next to the rim.`
            : edgeDiagnosis.reason === 'non-separating'
              ? `${pointCount} points placed — this loop does not enclose a separate patch on this surface: the surface connects around it (for example around a vent, hole or handle). Try a loop around a smaller patch, an open path from rim to rim, or a plane split.`
              : `${pointCount} points placed — edges do not separate the part yet. Drag dots to adjust.`

  return (
    <>
      <FieldSet className="gap-2" aria-label="Parts">
        <FieldHead>
          <FieldTitle>Parts ({submeshes.length})</FieldTitle>
          <div className="flex items-center gap-2">
            {props.removedCount > 0 && (
              <Button
                type="button"
                variant="link"
                size="xs"
                className="px-0.5"
                onClick={props.onRestoreRemoved}
              >
                Restore ({props.removedCount})
              </Button>
            )}
            {props.cutCount > 0 && <ResetButton label="Reset splits" onClick={props.onReset} />}
          </div>
        </FieldHead>
        <ul className="grid max-h-64 gap-1 overflow-y-auto">
          {submeshes.map(({ id, name, mesh, options, color }) => {
            const result = results.find((entry) => entry.name === name)
            const size = mesh.max.map((value, k) => ((value - mesh.min[k]) * scale).toFixed(0))
            const isHidden = Boolean(options.hidden)
            return (
              <li key={id} className="flex items-center gap-1">
                <button
                  type="button"
                  aria-pressed={id === selected?.id}
                  onClick={() => props.onSelect(id)}
                  className={`flex min-w-0 flex-1 items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-sm hover:bg-muted/60 aria-pressed:border-primary aria-pressed:bg-muted ${isHidden ? 'opacity-50' : ''}`}
                >
                  <span
                    className="size-3 shrink-0 rounded-full"
                    style={{ backgroundColor: color }}
                    aria-hidden
                  />
                  <span className="font-medium">{name}</span>
                  <span className="truncate text-xs tabular-nums text-muted-foreground">
                    {size.join(' × ')} mm
                  </span>
                  <span
                    className={`ml-auto shrink-0 text-xs ${result?.error ? 'text-destructive' : 'text-muted-foreground'}`}
                  >
                    {result?.error ? 'Failed' : METHOD_LABELS[options.method]}
                  </span>
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={isHidden ? `Show part ${name}` : `Hide part ${name}`}
                  title={isHidden ? 'Show part in 3D view' : 'Hide part in 3D view'}
                  onClick={() => onOptions(id, { ...options, hidden: !isHidden })}
                >
                  {isHidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Remove part ${name}`}
                  title="Remove part"
                  onClick={() => props.onRemove(id)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </li>
            )
          })}
        </ul>
        <FieldDescription>
          Separate bodies are found automatically. Click a part here or in the 3D view to set it up.
        </FieldDescription>
      </FieldSet>

      {selected && (
        <>
          <Segmented
            legend={`Unwrap part ${selected.name} as`}
            value={selected.options.method}
            options={METHODS}
            onChange={(method) => change({ method })}
          />
          {selected.options.method === 'surface' && (
            <SliderField
              label="Target triangles"
              display={`${selected.options.triangles}`}
              min={20}
              max={1000}
              step={10}
              value={selected.options.triangles}
              onChange={(triangles) => change({ triangles })}
            />
          )}
          {selected.options.method === 'projection' && (
            <FieldDescription>
              Projects this part onto one flat plane and enlarges it to match the surface.
              {projection ? ` Largest distance from plane: ${projection.maxDeviation.toFixed(1)} mm.` : ''}
            </FieldDescription>
          )}
          {selected.options.method === 'tube' && (
            <>
              <SliderField
                label="Segments"
                display={`${selected.options.segments}`}
                min={3}
                max={100}
                step={1}
                value={selected.options.segments}
                onChange={(segments) => change({ segments })}
              />
              <SliderField
                label="Sides"
                display={`${selected.options.sides}`}
                min={3}
                max={64}
                step={1}
                value={selected.options.sides}
                onChange={(sides) => change({ sides })}
              />
            </>
          )}

          {draft ? (
            <FieldSet className="gap-3 rounded-md border p-3" aria-label="Split">
              <Segmented
                legend={`Split part ${selected.name} by`}
                value={draft.kind}
                options={CUT_MODES}
                onChange={(kind) =>
                  onDraft(
                    kind === 'plane'
                      ? { kind: 'plane', axis: 'x', position: 0.5 }
                      : { kind: 'edges', vertices: [], closed: true },
                  )
                }
              />
              {draft.kind === 'plane' ? (
                <>
                  <Segmented
                    legend="Axis"
                    value={draft.axis}
                    options={AXES}
                    onChange={(axis) => onDraft({ ...draft, axis })}
                  />
                  <SliderField
                    label="Position"
                    display={`${(draft.position * span).toFixed(1)} mm`}
                    min={0.01}
                    max={0.99}
                    step={0.005}
                    value={draft.position}
                    onChange={(position) => onDraft({ ...draft, position })}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      disabled={!(span > 0)}
                      onClick={() => props.onSplit(selected.id, draft)}
                    >
                      Split
                    </Button>
                    <Button type="button" variant="outline" onClick={() => onDraft(null)}>
                      Cancel
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <Segmented
                    legend="Path"
                    value={draft.closed ? 'closed' : 'open'}
                    options={LOOP_MODES}
                    onChange={(mode) => onDraft({ ...draft, closed: mode === 'closed' })}
                  />
                  <FieldDescription>
                    {draft.vertices.length === 0
                      ? `Click points on part ${selected.name} in the 3D view to trace a cut along its surface edges. Drag any dot to move it.`
                      : edgeParts
                        ? `${draft.vertices.length} points placed — red surface ready to extract (${edgeParts.length} parts). Drag dots or switch path mode to adjust, then click Extract.`
                        : draft.closed && draft.vertices.length < 3
                          ? `${draft.vertices.length} ${draft.vertices.length === 1 ? 'point' : 'points'} placed — click at least 3 points to close a loop.`
                          : (edgeFailureMessage ??
                            `${draft.vertices.length} points placed — edges do not separate the part yet. Drag dots to adjust.`)}
                  </FieldDescription>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={draft.vertices.length === 0}
                      onClick={() => onDraft({ ...draft, vertices: draft.vertices.slice(0, -1) })}
                    >
                      Undo point
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={draft.vertices.length === 0}
                      onClick={() => onDraft({ ...draft, vertices: [] })}
                    >
                      Clear
                    </Button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      disabled={!edgeParts}
                      onClick={() => props.onSplit(selected.id, draft)}
                    >
                      Extract
                    </Button>
                    <Button type="button" variant="outline" onClick={() => onDraft(null)}>
                      Cancel
                    </Button>
                  </div>
                </>
              )}
            </FieldSet>
          ) : (
            <div className="grid gap-2">
              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onDraft({ kind: 'plane', axis: 'x', position: 0.5 })}
                >
                  Split part {selected.name}…
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={props.cutCount === 0}
                  onClick={props.onUndo}
                >
                  Undo split
                </Button>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => props.onSplit(selected.id, { kind: 'outer' })}
              >
                Remove inner walls
              </Button>
            </div>
          )}
          <FieldDescription>Rotating the model clears all splits.</FieldDescription>
        </>
      )}
    </>
  )
}
