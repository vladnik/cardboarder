import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { DEFAULT_SETTINGS, type BuildStyle, type Settings } from '../components/Controls'
import { DEFAULT_SHEET, type SheetSettings } from '../components/SheetControls'
import { CALIBRATION_SIZES, SHEET_PRESETS } from './packSheets'
import {
  DEFAULT_CROP,
  type Axis,
  type CropBounds,
  type MeshData,
  type MeshHealth,
  type ReferenceObjectKind,
  type SubmeshCut,
  type SubmeshOptions,
  type Unit,
  type UnwrapMethod,
  type ViewMode,
} from './types'

export const PROJECT_EXTENSION = '.cardboarder'
const FORMAT_VERSION = 1

export interface SavedModel {
  name: string
  mesh: MeshData
}

export interface ProjectState {
  model: SavedModel | null
  settings: Settings
  sheet: SheetSettings
  crop: CropBounds
}

interface SerializedModelMeta {
  name: string
  min: [number, number, number]
  max: [number, number, number]
  health?: MeshHealth
  originalTriangleCount?: number
}

interface SerializedState {
  version: number
  settings: Settings
  sheet: SheetSettings
  crop: CropBounds
  model: SerializedModelMeta | null
}

const VALID_STYLES: ReadonlySet<string> = new Set<BuildStyle>([
  'stacked',
  'waffle',
  'surface',
])
/** Former or removed styles that now open as the surface unwrap. */
const LEGACY_SURFACE_STYLES: ReadonlySet<string> = new Set([
  'geometry',
  'pepakura',
  'interactive',
  'tube',
  'parts',
])
const VALID_METHODS: ReadonlySet<string> = new Set<UnwrapMethod>([
  'surface',
  'projection',
  'tube',
  'skip',
])
const VALID_AXES: ReadonlySet<string> = new Set<Axis>(['x', 'y', 'z'])
const VALID_UNITS: ReadonlySet<string> = new Set<Unit>(['mm', 'cm', 'in'])
const VALID_MODES: ReadonlySet<string> = new Set<ViewMode>(['model', 'slices', 'both', 'sheets'])
const VALID_REFERENCES: ReadonlySet<string> = new Set<ReferenceObjectKind>([
  'none',
  'can',
  'mug',
  'a4',
  'human',
])
const VALID_PRESETS: ReadonlySet<string> = new Set([...Object.keys(SHEET_PRESETS), 'custom'])
const VALID_CALIBRATIONS: ReadonlySet<string> = new Set(Object.keys(CALIBRATION_SIZES))

export function isProjectFile(fileName: string): boolean {
  return fileName.toLowerCase().endsWith(PROJECT_EXTENSION)
}

export function projectFileName(modelName: string | null): string {
  const base =
    (modelName ?? '')
      .replace(/\.(stl|obj|cardboarder)$/i, '')
      .replace(/[^\p{L}\p{N}._-]+/gu, '-')
      .replace(/^[-.]+|[-.]+$/g, '') || 'cardboarder-state'
  return `${base}${PROJECT_EXTENSION}`
}

export function serializeProjectState(state: ProjectState): Uint8Array<ArrayBuffer> {
  const payload: SerializedState = {
    version: FORMAT_VERSION,
    settings: state.settings,
    sheet: state.sheet,
    crop: state.crop,
    model: state.model
      ? {
          name: state.model.name,
          min: state.model.mesh.min,
          max: state.model.mesh.max,
          ...(state.model.mesh.health ? { health: state.model.mesh.health } : {}),
          ...(state.model.mesh.originalTriangleCount !== undefined
            ? { originalTriangleCount: state.model.mesh.originalTriangleCount }
            : {}),
        }
      : null,
  }

  const entries: Record<string, Uint8Array> = {
    'state.json': strToU8(JSON.stringify(payload)),
  }

  if (state.model) {
    const { positions, indices } = state.model.mesh
    entries['positions.bin'] = new Uint8Array(
      positions.buffer,
      positions.byteOffset,
      positions.byteLength,
    )
    entries['indices.bin'] = new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength)
  }

  return new Uint8Array(zipSync(entries))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function parseBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function isVec3(value: unknown): value is [number, number, number] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => typeof n === 'number' && Number.isFinite(n))
  )
}

function parseCropRange(value: unknown, fallback: [number, number]): [number, number] {
  if (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number' &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1])
  ) {
    const lo = Math.max(0, Math.min(1, value[0]))
    const hi = Math.max(0, Math.min(1, value[1]))
    if (lo < hi) return [lo, hi]
  }
  return fallback
}

function parseCuts(raw: unknown): SubmeshCut[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((cut): SubmeshCut[] => {
    if (!isRecord(cut) || typeof cut.target !== 'string') return []
    if (cut.kind === 'outer') {
      return [{ kind: 'outer', target: cut.target }]
    }
    if (cut.kind === 'edges') {
      if (!Array.isArray(cut.vertices) || cut.vertices.length < 2) return []
      const vertices: number[] = []
      for (const v of cut.vertices) {
        if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return []
        vertices.push(v)
      }
      return [{ kind: 'edges', target: cut.target, vertices, closed: parseBoolean(cut.closed, true) }]
    }
    if (typeof cut.axis !== 'string' || !VALID_AXES.has(cut.axis)) return []
    const position = finiteNumber(cut.position, 0)
    if (position <= 0 || position >= 1) return []
    return [{ target: cut.target, axis: cut.axis as Axis, position }]
  })
}

function parseSubmeshOptions(raw: unknown): Record<string, SubmeshOptions> {
  if (!isRecord(raw)) return {}
  const count = (value: unknown, least: number, fallback: number) =>
    Math.max(least, Math.round(finiteNumber(value, fallback)))
  const out: Record<string, SubmeshOptions> = {}
  for (const [id, options] of Object.entries(raw)) {
    if (!/^\d+(\.\d+)*$/.test(id) || !isRecord(options)) continue
    const { method } = options
    if (typeof method !== 'string' || !VALID_METHODS.has(method)) continue
    out[id] = {
      method: method as UnwrapMethod,
      triangles: count(options.triangles, 20, DEFAULT_SETTINGS.surfaceTargetTriangles),
      segments: count(options.segments, 3, DEFAULT_SETTINGS.tubeSegments),
      sides: count(options.sides, 3, DEFAULT_SETTINGS.tubeSides),
      ...(options.hidden === true ? { hidden: true } : {}),
      ...(options.removed === true ? { removed: true } : {}),
    }
  }
  return out
}

function parseSettings(raw: unknown): Settings {
  if (!isRecord(raw)) return { ...DEFAULT_SETTINGS }
  const rotationRaw = isRecord(raw.rotation) ? raw.rotation : {}
  const ribOffsetRaw = isRecord(raw.ribOffset) ? raw.ribOffset : {}
  // Saved files may use former names of the unfolding styles.
  const styleRaw =
    typeof raw.style === 'string' && LEGACY_SURFACE_STYLES.has(raw.style) ? 'surface' : raw.style
  return {
    style:
      typeof styleRaw === 'string' && VALID_STYLES.has(styleRaw)
        ? (styleRaw as BuildStyle)
        : DEFAULT_SETTINGS.style,
    thickness: finiteNumber(raw.thickness, DEFAULT_SETTINGS.thickness),
    axis:
      typeof raw.axis === 'string' && VALID_AXES.has(raw.axis)
        ? (raw.axis as Axis)
        : DEFAULT_SETTINGS.axis,
    unit:
      typeof raw.unit === 'string' && VALID_UNITS.has(raw.unit)
        ? (raw.unit as Unit)
        : DEFAULT_SETTINGS.unit,
    modelScale: finiteNumber(raw.modelScale, DEFAULT_SETTINGS.modelScale),
    rotation: {
      horizontal: finiteNumber(rotationRaw.horizontal, DEFAULT_SETTINGS.rotation.horizontal),
      vertical: finiteNumber(rotationRaw.vertical, DEFAULT_SETTINGS.rotation.vertical),
    },
    referenceObject:
      typeof raw.referenceObject === 'string' && VALID_REFERENCES.has(raw.referenceObject)
        ? (raw.referenceObject as ReferenceObjectKind)
        : DEFAULT_SETTINGS.referenceObject,
    mode:
      typeof raw.mode === 'string' && VALID_MODES.has(raw.mode)
        ? (raw.mode as ViewMode)
        : DEFAULT_SETTINGS.mode,
    dowelCount: finiteNumber(raw.dowelCount, DEFAULT_SETTINGS.dowelCount),
    dowelDiameter: finiteNumber(raw.dowelDiameter, DEFAULT_SETTINGS.dowelDiameter),
    ribSpacing: finiteNumber(raw.ribSpacing, DEFAULT_SETTINGS.ribSpacing),
    ribOffset: {
      x: finiteNumber(ribOffsetRaw.x, DEFAULT_SETTINGS.ribOffset.x),
      y: finiteNumber(ribOffsetRaw.y, DEFAULT_SETTINGS.ribOffset.y),
      z: finiteNumber(ribOffsetRaw.z, DEFAULT_SETTINGS.ribOffset.z),
    },
    notchClearance: finiteNumber(raw.notchClearance, DEFAULT_SETTINGS.notchClearance),
    surfaceTargetTriangles: Math.max(
      20,
      Math.floor(
        finiteNumber(
          raw.surfaceTargetTriangles ?? raw.pepakuraTargetTriangles,
          DEFAULT_SETTINGS.surfaceTargetTriangles,
        ),
      ),
    ),
    tubeSegments: Math.max(
      3,
      Math.round(finiteNumber(raw.tubeSegments, DEFAULT_SETTINGS.tubeSegments)),
    ),
    tubeSides: Math.max(3, Math.round(finiteNumber(raw.tubeSides, DEFAULT_SETTINGS.tubeSides))),
    submeshCuts: parseCuts(raw.submeshCuts),
    submeshOptions: parseSubmeshOptions(raw.submeshOptions),
    // Files with pepakura* keys also hold the removed surface style's own tab width.
    surfaceTabWidth: finiteNumber(
      raw.pepakuraTabWidth ?? raw.surfaceTabWidth ?? raw.geometryTabWidth,
      DEFAULT_SETTINGS.surfaceTabWidth,
    ),
    surfaceMinFoldAngle: finiteNumber(
      raw.surfaceMinFoldAngle ?? raw.pepakuraMinFoldAngle,
      DEFAULT_SETTINGS.surfaceMinFoldAngle,
    ),
    surfaceMaxIslandSize: finiteNumber(
      raw.surfaceMaxIslandSize ?? raw.pepakuraMaxIslandSize,
      DEFAULT_SETTINGS.surfaceMaxIslandSize,
    ),
    surfaceColorIslands: parseBoolean(
      raw.surfaceColorIslands ?? raw.pepakuraColorIslands,
      DEFAULT_SETTINGS.surfaceColorIslands,
    ),
  }
}

function parseSheet(raw: unknown): SheetSettings {
  if (!isRecord(raw)) return { ...DEFAULT_SHEET }
  return {
    preset:
      typeof raw.preset === 'string' && VALID_PRESETS.has(raw.preset)
        ? (raw.preset as SheetSettings['preset'])
        : DEFAULT_SHEET.preset,
    customWidth: finiteNumber(raw.customWidth, DEFAULT_SHEET.customWidth),
    customHeight: finiteNumber(raw.customHeight, DEFAULT_SHEET.customHeight),
    margin: finiteNumber(raw.margin, DEFAULT_SHEET.margin),
    gap: finiteNumber(raw.gap, DEFAULT_SHEET.gap),
    calibration:
      typeof raw.calibration === 'string' && VALID_CALIBRATIONS.has(raw.calibration)
        ? (raw.calibration as SheetSettings['calibration'])
        : DEFAULT_SHEET.calibration,
    splitOversized:
      raw.splitOversized === 'none' ||
      raw.splitOversized === 'marks' ||
      raw.splitOversized === 'jigsaw'
        ? raw.splitOversized
        : typeof raw.splitOversized === 'boolean'
          ? raw.splitOversized
            ? 'jigsaw'
            : 'none'
          : DEFAULT_SHEET.splitOversized,
    includeReference:
      typeof raw.includeReference === 'boolean'
        ? raw.includeReference
        : DEFAULT_SHEET.includeReference,
  }
}

function parseCrop(raw: unknown): CropBounds {
  if (!isRecord(raw)) return { ...DEFAULT_CROP }
  return {
    x: parseCropRange(raw.x, DEFAULT_CROP.x),
    y: parseCropRange(raw.y, DEFAULT_CROP.y),
    z: parseCropRange(raw.z, DEFAULT_CROP.z),
  }
}

function parseHealth(raw: unknown): MeshHealth | undefined {
  if (!isRecord(raw) || typeof raw.watertight !== 'boolean') return undefined
  return {
    watertight: raw.watertight,
    boundaryEdges: finiteNumber(raw.boundaryEdges, 0),
    nonManifoldEdges: finiteNumber(raw.nonManifoldEdges, 0),
    duplicatesRemoved: finiteNumber(raw.duplicatesRemoved, 0),
    holesFilled: finiteNumber(raw.holesFilled, 0),
    facesFlipped: finiteNumber(raw.facesFlipped, 0),
  }
}

export function deserializeProjectState(data: ArrayBuffer | Uint8Array): ProjectState {
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(data instanceof Uint8Array ? data : new Uint8Array(data))
  } catch (cause) {
    throw new Error('Could not read saved state. The file may be damaged.', { cause })
  }

  const stateBytes = entries['state.json']
  if (!stateBytes) {
    throw new Error('Invalid state file: missing state.json.')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(strFromU8(stateBytes))
  } catch (cause) {
    throw new Error('Invalid state file: state.json could not be parsed.', { cause })
  }

  if (!isRecord(parsed) || parsed.version !== FORMAT_VERSION) {
    throw new Error('Unsupported or invalid state file version.')
  }

  let model: SavedModel | null = null
  if (parsed.model !== null && parsed.model !== undefined) {
    if (!isRecord(parsed.model) || typeof parsed.model.name !== 'string') {
      throw new Error('Invalid state file: model metadata is malformed.')
    }
    if (!isVec3(parsed.model.min) || !isVec3(parsed.model.max)) {
      throw new Error('Invalid state file: model bounds are malformed.')
    }

    const posBytes = entries['positions.bin']
    const idxBytes = entries['indices.bin']
    if (!posBytes || !idxBytes) {
      throw new Error('Invalid state file: missing mesh geometry data.')
    }
    if (posBytes.byteLength % 12 !== 0 || idxBytes.byteLength % 12 !== 0) {
      throw new Error('Invalid state file: mesh geometry data is truncated.')
    }

    // Copy into fresh aligned ArrayBuffers for typed array views.
    const positions = new Float32Array(posBytes.slice().buffer)
    const indices = new Uint32Array(idxBytes.slice().buffer)
    const health = parseHealth(parsed.model.health)

    const originalRaw = parsed.model.originalTriangleCount
    const originalTriangleCount =
      typeof originalRaw === 'number' && Number.isFinite(originalRaw) && originalRaw > 0
        ? Math.round(originalRaw)
        : undefined

    model = {
      name: parsed.model.name,
      mesh: {
        positions,
        indices,
        min: parsed.model.min,
        max: parsed.model.max,
        ...(health ? { health } : {}),
        ...(originalTriangleCount !== undefined ? { originalTriangleCount } : {}),
      },
    }
  }

  return {
    model,
    settings: parseSettings(parsed.settings),
    sheet: parseSheet(parsed.sheet),
    crop: parseCrop(parsed.crop),
  }
}

export function downloadProjectState(state: ProjectState): void {
  const data = serializeProjectState(state)
  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }))
  const link = document.createElement('a')
  link.href = url
  link.download = projectFileName(state.model?.name ?? null)
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
