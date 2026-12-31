import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { TorusKnotGeometry } from 'three'
import { Controls, DEFAULT_SETTINGS, type Settings } from './components/Controls'
import { DEFAULT_SHEET, toSheetSpec, type SheetSettings } from './components/SheetControls'
import type { CutDraft, SubmeshView } from './components/SubmeshControls'
import { SheetView } from './components/SheetView'
import { StageMessage } from './components/StageMessage'
import { Progress } from './components/ui/progress'
import { Viewer } from './components/Viewer'
import { useSlicer } from './hooks/useSlicer'
import { cropMesh } from './lib/cropMesh'
import { downloadSheets, type ExportFormat } from './lib/exportSheets'
import { fromGeometry, loadModel } from './lib/loadModel'
import { packSheets } from './lib/packSheets'
import {
  deserializeProjectState,
  downloadProjectState,
  isProjectFile,
} from './lib/projectState'
import { buildReferencePage } from './lib/referencePage'
import { PROJECTION_TRIANGLES } from './lib/projection'
import { rotateMesh } from './lib/rotateMesh'
import { simplifyMesh } from './lib/simplifyMesh'
import { optionsFor, splitMesh } from './lib/submeshes'
import { SURFACE_ISLAND_COLORS } from './lib/surface'
import {
  DEFAULT_CROP,
  UNIT_TO_MM,
  type CropBounds,
  type MeshData,
  type SliceParams,
  type SubmeshJob,
  type SubmeshOptions,
} from './lib/types'

interface Model {
  name: string
  mesh: MeshData
}

/** Simplified submeshes by target, so changing one part does not redo the others. */
const lowPolyCache = new WeakMap<MeshData, Map<number, Promise<MeshData>>>()

function simplifyCached(mesh: MeshData, target: number): Promise<MeshData> {
  let byTarget = lowPolyCache.get(mesh)
  if (!byTarget) lowPolyCache.set(mesh, (byTarget = new Map()))
  let simplified = byTarget.get(target)
  if (!simplified) byTarget.set(target, (simplified = simplifyMesh(mesh, target)))
  return simplified
}

export default function App() {
  const [model, setModel] = useState<Model | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  const [sheet, setSheet] = useState<SheetSettings>(DEFAULT_SHEET)
  const [crop, setCrop] = useState<CropBounds>(DEFAULT_CROP)
  const loadToken = useRef(0)

  const rawMesh = model?.mesh ?? null
  const rotatedMesh = useMemo(
    () => (rawMesh ? rotateMesh(rawMesh, settings.rotation) : null),
    [rawMesh, settings.rotation],
  )
  const mesh = useMemo(
    () => (rotatedMesh ? cropMesh(rotatedMesh, crop) : null),
    [rotatedMesh, crop],
  )
  const isSurface = settings.style === 'surface'
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<CutDraft | null>(null)
  const { submeshCuts, submeshOptions } = settings
  const pieces = useMemo(
    () => (isSurface && mesh && mesh.indices.length > 0 ? splitMesh(mesh, submeshCuts) : null),
    [isSurface, mesh, submeshCuts],
  )
  const allSubmeshes = useMemo<SubmeshView[] | null>(() => {
    const fallback: SubmeshOptions = {
      method: 'surface',
      triangles: settings.surfaceTargetTriangles,
      segments: settings.tubeSegments,
      sides: settings.tubeSides,
    }
    return (
      pieces?.map((piece, i) => ({
        ...piece,
        options: optionsFor(piece.id, submeshOptions, fallback),
        color: `#${SURFACE_ISLAND_COLORS[i % SURFACE_ISLAND_COLORS.length].face.getHexString()}`,
      })) ?? null
    )
  }, [
    pieces,
    submeshOptions,
    settings.surfaceTargetTriangles,
    settings.tubeSegments,
    settings.tubeSides,
  ])
  const submeshes = useMemo<SubmeshView[] | null>(
    () => allSubmeshes?.filter(({ options }) => !options.removed) ?? null,
    [allSubmeshes],
  )
  const removedCount = allSubmeshes && submeshes ? allSubmeshes.length - submeshes.length : 0
  // Fall back to the first part when the selected one was split or is gone.
  const activeId = submeshes?.find(({ id }) => id === selectedId)?.id ?? submeshes?.[0]?.id ?? null
  const scale = UNIT_TO_MM[settings.unit] * settings.modelScale
  const {
    style,
    axis,
    thickness,
    dowelCount,
    dowelDiameter,
    ribSpacing,
    ribOffset,
    notchClearance,
    surfaceTabWidth,
    surfaceMinFoldAngle,
    surfaceMaxIslandSize,
    surfaceColorIslands,
  } = settings
  const surface = useMemo(
    () => ({
      tabWidth: surfaceTabWidth,
      minFoldAngle: surfaceMinFoldAngle,
      maxIslandSize: surfaceMaxIslandSize,
      colorIslands: surfaceColorIslands,
    }),
    [surfaceTabWidth, surfaceMinFoldAngle, surfaceMaxIslandSize, surfaceColorIslands],
  )
  // Jobs of the same model stay in use while the next ones are being simplified.
  const [prepared, setPrepared] = useState<{ mesh: MeshData; jobs: SubmeshJob[] } | null>(null)
  useEffect(() => {
    if (!submeshes || !mesh) {
      setPrepared(null)
      return
    }
    let cancelled = false
    void Promise.all(
      submeshes
        .filter(({ options }) => options.method !== 'skip')
        .map(async ({ name, mesh: part, options }): Promise<SubmeshJob> => {
          const { method, triangles, segments, sides } = options
          switch (method) {
            case 'tube':
              return { name, mesh: part, tube: { ...surface, segments, sides } }
            case 'projection':
              return {
                name,
                mesh: await simplifyCached(part, PROJECTION_TRIANGLES),
                projection: surface,
              }
            default:
              return { name, mesh: await simplifyCached(part, triangles), surface }
          }
        }),
    ).then((jobs) => {
      if (!cancelled) setPrepared({ mesh, jobs })
    })
    return () => {
      cancelled = true
    }
  }, [submeshes, mesh, surface])
  const jobs = prepared && prepared.mesh === mesh ? prepared.jobs : null
  const params = useMemo<SliceParams>(() => {
    const base = { axis, thickness, scale }
    switch (style) {
      case 'surface':
        return { ...base, submeshes: jobs ?? [] }
      case 'waffle':
        return {
          ...base,
          waffle: { spacing: ribSpacing, clearance: notchClearance, offset: ribOffset },
        }
      case 'stacked':
        return dowelCount > 0
          ? { ...base, dowels: { count: dowelCount, diameter: dowelDiameter } }
          : base
    }
  },
    [
      style,
      axis,
      thickness,
      scale,
      dowelCount,
      dowelDiameter,
      ribSpacing,
      ribOffset,
      notchClearance,
      jobs,
    ],
  )
  const slicer = useSlicer(isSurface && !jobs ? null : mesh, params)
  const { result } = slicer
  const showSheets = settings.mode === 'sheets'
  const layerCount = result?.layerCount ?? null
  const packing = useMemo(
    () => (showSheets && result ? packSheets(result.parts, toSheetSpec(sheet)) : null),
    [showSheets, result, sheet],
  )
  const referencePage = useMemo(
    () =>
      showSheets && sheet.includeReference && result && packing && model
        ? buildReferencePage(result, packing, model.name)
        : null,
    [showSheets, sheet.includeReference, result, packing, model],
  )

  const showModel = (next: Model) => {
    setModel(next)
    setLoadError(null)
    setCrop(DEFAULT_CROP)
    setSettings((previous) => ({
      ...previous,
      modelScale: 1,
      rotation: { horizontal: 0, vertical: 0 },
      submeshCuts: [],
      submeshOptions: {},
    }))
    setSelectedId(null)
    setDraft(null)
  }

  const loadState = async (file: File) => {
    const token = ++loadToken.current
    setLoading(true)
    setLoadError(null)
    try {
      const data = await file.arrayBuffer()
      await new Promise((resolve) => setTimeout(resolve, 30))
      if (token !== loadToken.current) return
      const restored = deserializeProjectState(data)
      setModel(restored.model)
      setSettings(restored.settings)
      setSheet(restored.sheet)
      setCrop(restored.crop)
      setSelectedId(null)
      setDraft(null)
    } catch (error) {
      if (token !== loadToken.current) return
      setLoadError(error instanceof Error ? error.message : 'Could not load saved state.')
    } finally {
      if (token === loadToken.current) setLoading(false)
    }
  }

  const saveState = () => {
    downloadProjectState({ model, settings, sheet, crop })
  }

  const openFile = async (file: File) => {
    if (isProjectFile(file.name)) {
      await loadState(file)
      return
    }
    const token = ++loadToken.current
    setLoading(true)
    setLoadError(null)
    try {
      const data = await file.arrayBuffer()
      // Let the loading message paint before parsing blocks the main thread.
      await new Promise((resolve) => setTimeout(resolve, 30))
      if (token !== loadToken.current) return
      showModel({ name: file.name, mesh: await loadModel(file.name, data) })
    } catch (error) {
      if (token !== loadToken.current) return
      setLoadError(error instanceof Error ? error.message : 'Could not open this file.')
    } finally {
      if (token === loadToken.current) setLoading(false)
    }
  }

  const openSample = () => {
    loadToken.current++
    setLoading(false)
    const mesh = fromGeometry(new TorusKnotGeometry(40, 12, 240, 40))
    showModel({ name: 'Sample: torus knot', mesh })
  }

  const changeSettings = (change: Partial<Settings>) => {
    setSettings((previous) => ({
      ...previous,
      ...change,
      // Splits follow the X, Y and Z axes, so they mean something else once the model turns.
      ...('rotation' in change && previous.submeshCuts.length > 0
        ? { submeshCuts: [], submeshOptions: {} }
        : {}),
    }))
    if ('rotation' in change) setCrop(DEFAULT_CROP)
    if ('style' in change) setDraft(null)
  }

  const selectSubmesh = (id: string) => {
    setSelectedId(id)
    if (id !== activeId) setDraft(null)
  }

  const pickSubmeshVertex = (vertex: number) => {
    setDraft((current) => {
      if (!current || current.kind !== 'edges') return current
      const { vertices, closed } = current
      if (vertices.at(-1) === vertex) return current
      if (vertices.length >= 3 && vertices[0] === vertex) {
        return closed ? current : { ...current, closed: true }
      }
      return { ...current, vertices: [...vertices, vertex] }
    })
  }

  const moveSubmeshVertex = (index: number, vertex: number) => {
    setDraft((current) => {
      if (!current || current.kind !== 'edges') return current
      if (index < 0 || index >= current.vertices.length) return current
      if (current.vertices[index] === vertex) return current
      const vertices = current.vertices.slice()
      vertices[index] = vertex
      return { ...current, vertices }
    })
  }

  const closeEdgeCut = () => {
    setDraft((current) => {
      if (!current || current.kind !== 'edges') return current
      if (current.closed || current.vertices.length < 3) return current
      return { ...current, closed: true }
    })
  }

  const splitSubmesh = (target: string, cut: CutDraft | { kind: 'outer' }) => {
    const isEdgeCut = cut.kind === 'edges'
    changeSettings({
      submeshCuts: [...submeshCuts, { target, ...cut }],
      // The low-poly unwrap would cover the pieces just cut from the original mesh.
      ...(isEdgeCut && settings.mode !== 'sheets' ? { mode: 'model' as const } : {}),
    })
    // Pieces are sorted largest first, so the patch cut out by a loop comes second.
    setSelectedId(isEdgeCut && cut.closed ? `${target}.2` : `${target}.1`)
    setDraft(null)
  }

  const undoSplit = () => {
    const last = submeshCuts.at(-1)
    if (!last) return
    changeSettings({
      submeshCuts: submeshCuts.slice(0, -1),
      submeshOptions: Object.fromEntries(
        Object.entries(submeshOptions).filter(([id]) => !id.startsWith(`${last.target}.`)),
      ),
    })
    setSelectedId(last.target)
    setDraft(null)
  }

  const removeSubmesh = (id: string) => {
    const target = submeshes?.find((item) => item.id === id)
    if (!target) return
    changeSettings({
      submeshOptions: { ...submeshOptions, [id]: { ...target.options, removed: true } },
    })
    if (id === activeId) setDraft(null)
  }

  const restoreRemovedSubmeshes = () => {
    const next: Record<string, SubmeshOptions> = {}
    for (const [id, opts] of Object.entries(submeshOptions)) {
      if (opts.removed) {
        const { removed: _, ...rest } = opts
        next[id] = rest
      } else {
        next[id] = opts
      }
    }
    changeSettings({ submeshOptions: next })
  }

  const resetSplits = () => {
    changeSettings({
      submeshCuts: [],
      submeshOptions: Object.fromEntries(
        Object.entries(submeshOptions).filter(([id]) => !id.includes('.')),
      ),
    })
    setDraft(null)
  }

  const exportSheets = (format: ExportFormat) => {
    if (packing && model) downloadSheets(packing, model.name, format, referencePage)
  }

  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    setDragging(false)
    const file = event.dataTransfer.files[0]
    if (file) void openFile(file)
  }

  const onDragLeave = (event: DragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
  }

  const uncroppedDimensions = rotatedMesh
    ? (rotatedMesh.max.map((value, i) => (value - rotatedMesh.min[i]) * scale) as [
        number,
        number,
        number,
      ])
    : null
  const dimensions = mesh
    ? (mesh.max.map((value, i) => (value - mesh.min[i]) * scale) as [number, number, number])
    : null
  const warning = (() => {
    const messages: string[] = []
    if (rawMesh?.originalTriangleCount) {
      messages.push(
        `Simplified automatically from ${rawMesh.originalTriangleCount.toLocaleString('en-US')} ` +
          `to ${(rawMesh.indices.length / 3).toLocaleString('en-US')} triangles so slicing stays responsive.`,
      )
    }
    const health = mesh?.health
    if (health) {
      const repairs: string[] = []
      if (health.facesFlipped > 0) repairs.push(`flipped ${health.facesFlipped} inverted faces`)
      if (health.holesFilled > 0) {
        repairs.push(`patched ${health.holesFilled} ${health.holesFilled === 1 ? 'hole' : 'holes'}`)
      }
      if (health.duplicatesRemoved > 0) {
        repairs.push(`removed ${health.duplicatesRemoved} duplicate faces`)
      }
      if (repairs.length > 0) {
        messages.push(`Mesh repaired: ${repairs.join(', ')}.`)
      }
      if (!health.watertight) {
        const issues: string[] = []
        if (health.boundaryEdges > 0) issues.push(`${health.boundaryEdges} open edges`)
        if (health.nonManifoldEdges > 0) issues.push(`${health.nonManifoldEdges} non-manifold edges`)
        messages.push(
          `Non-manifold mesh (${issues.join(', ')}). Use a watertight STL for best results.`,
        )
      }
    }
    if (result && result.openContourCount > 0) {
      messages.push(
        `The mesh has gaps: ${result.openContourCount} open outlines across ` +
          `${result.openLayerCount} ${result.waffle ? 'ribs' : 'layers'}. They are drawn in red, left unfilled and not placed on sheets.`,
      )
    }
    if (result?.tube && result.tube.coverage < 0.85) {
      messages.push(
        `The traced tube covers only ${Math.round(result.tube.coverage * 100)}% of the model. ` +
          'Branches, separate bodies and sudden width changes are left out. Try Surface style for these.',
      )
    }
    for (const { name, error, tube } of result?.submeshes ?? []) {
      if (error) messages.push(`Part ${name} could not be unwrapped: ${error}`)
      else if (tube && tube.coverage < 0.85) {
        messages.push(
          `The tube traced in part ${name} covers only ${Math.round(tube.coverage * 100)}% of it. ` +
            'Split off branches, or use Triangles for this part.',
        )
      }
    }
    if (result?.waffle) {
      const { loosePieces, brokenPieces } = result.waffle
      if (loosePieces > 0) {
        messages.push(
          `${loosePieces} ${loosePieces === 1 ? 'piece crosses' : 'pieces cross'} no other rib, ` +
            'so nothing holds them (shown in red). Try a smaller rib spacing or another vertical axis.',
        )
      }
      if (brokenPieces > 0) {
        messages.push(
          `Notches cut ${brokenPieces} ${brokenPieces === 1 ? 'piece' : 'pieces'} into separate ` +
            'parts, which may need glue (shown in purple). This happens where ribs cross a hollow or a gap.',
        )
      }
    }
    return messages.length > 0 ? messages.join(' ') : null
  })()

  return (
    <div
      className="grid h-dvh grid-rows-[45dvh_minmax(0,1fr)] md:grid-cols-[320px_minmax(0,1fr)] md:grid-rows-1"
      onDragEnter={(event) => {
        event.preventDefault()
        setDragging(true)
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <Controls
        fileName={model?.name ?? null}
        settings={settings}
        dimensions={dimensions}
        uncroppedDimensions={uncroppedDimensions}
        layerCount={layerCount}
        triangleCount={mesh ? mesh.indices.length / 3 : null}
        originalTriangleCount={rawMesh?.originalTriangleCount ?? null}
        dowelCount={result?.dowelCount ?? null}
        waffle={result?.waffle ?? null}
        surface={result?.surface ?? null}
        tube={result?.tube ?? null}
        parts={
          submeshes && {
            submeshes,
            results: result?.submeshes ?? [],
            scale,
            selectedId: activeId,
            draft,
            cutCount: submeshCuts.length,
            removedCount,
            onSelect: selectSubmesh,
            onOptions: (id, options) =>
              changeSettings({ submeshOptions: { ...submeshOptions, [id]: options } }),
            onRemove: removeSubmesh,
            onRestoreRemoved: restoreRemovedSubmeshes,
            onDraft: setDraft,
            onSplit: splitSubmesh,
            onUndo: undoSplit,
            onReset: resetSplits,
          }
        }
        crop={crop}
        busy={slicer.busy}
        progress={slicer.progress}
        error={loadError ?? slicer.error}
        warning={warning}
        onFile={(file) => void openFile(file)}
        onSample={openSample}
        onSaveState={saveState}
        onLoadState={(file) => void loadState(file)}
        onSettings={changeSettings}
        sheet={sheet}
        packing={packing}
        onSheet={(change) => setSheet((previous) => ({ ...previous, ...change }))}
        onExport={exportSheets}
        onCrop={setCrop}
      />
      <main className="relative row-start-1 min-h-0 min-w-0 md:col-start-2">
        {/* Display the loaded model (after rotate/crop) in the viewer even in
            Surface mode, where the slicer runs on the low-poly workingMesh.
            Both meshes share model coordinates, so the folded surface preview
            still aligns with the original model underneath it. */}
        <Viewer
          mesh={mesh}
          modelKey={rawMesh}
          scale={scale}
          result={result}
          mode={settings.mode}
          referenceObject={settings.referenceObject}
          submeshes={submeshes}
          selectedId={activeId}
          draft={draft}
          onSelect={selectSubmesh}
          onPickVertex={pickSubmeshVertex}
          onMoveVertex={moveSubmeshVertex}
          onCloseEdgeCut={closeEdgeCut}
        />
        {/* Covers the 3D view instead of replacing it, so the camera position is kept. */}
        {showSheets && model && <SheetView packing={packing} reference={referencePage} />}
        {!model && !loading && !dragging && (
          <StageMessage>Drop an STL or OBJ file here</StageMessage>
        )}
        {loading && !dragging && <StageMessage>Loading model…</StageMessage>}
        {slicer.busy && slicer.progress && !loading && !dragging && (
          <div className="pointer-events-none absolute inset-x-0 bottom-6 z-10 flex justify-center px-4">
            <div className="flex w-72 flex-col gap-2 rounded-lg border bg-background/90 px-4 py-3 shadow-md backdrop-blur-sm">
              <div className="flex items-center justify-between text-xs font-medium text-foreground">
                <span>{slicer.progress.label}</span>
                <span className="tabular-nums text-muted-foreground">
                  {Math.round(slicer.progress.fraction * 100)}%
                </span>
              </div>
              <Progress value={Math.round(slicer.progress.fraction * 100)} className="h-1.5" />
            </div>
          </div>
        )}
        {dragging && (
          <StageMessage className="inset-4 rounded-xl border-2 border-dashed border-primary bg-background/80 text-primary">
            Release to open the file
          </StageMessage>
        )}
      </main>
    </div>
  )
}
