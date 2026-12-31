import { Color, ExtrudeGeometry } from 'three'
import { nestContours, toShape, type Region } from './contours'
import { addDowelHoles } from './dowels'
import { buildParts, buildRibParts } from './parts'
import { AXIS_ORDER, sliceMesh } from './sliceMesh'
import type {
  Axis,
  Contour,
  LayerBuffers,
  MeshData,
  ProgressCallback,
  SliceParams,
  SliceResult,
} from './types'
import { buildSubmeshes } from './buildSubmeshes'
import { buildProjection } from './projection'
import { buildSurface } from './surface'
import { buildTube } from './tube'
import { buildWaffle, type RibPieceStatus } from './waffle'

const PIECE_COLORS: Record<RibPieceStatus, { face: Color; edge: Color }> = {
  attached: { face: new Color('#cfa16b'), edge: new Color('#a87642') },
  loose: { face: new Color('#e05252'), edge: new Color('#b03232') },
  broken: { face: new Color('#9b72cf'), edge: new Color('#724ba6') },
}

/** A flat sheet of cardboard to draw, in the slice space of its own axis. */
interface Slab {
  axis: Axis
  bottom: number
  plane: number
  regions: Region[]
  regionStatuses?: RibPieceStatus[]
  open: Contour[]
}

function buildStacked(mesh: MeshData, params: SliceParams, sliceAxis: Axis): SliceResult {
  const layers = sliceMesh(mesh, { ...params, axis: sliceAxis })
  const regions = layers.map((layer) => nestContours(layer.closed))
  const dowels = addDowelHoles(regions, params.dowels)
  return {
    params,
    layerCount: layers.length,
    openContourCount: layers.reduce((sum, layer) => sum + layer.open.length, 0),
    openLayerCount: layers.filter((layer) => layer.open.length > 0).length,
    dowelCount: dowels.length,
    buffers: buildBuffers(
      layers.map((layer, i) => ({ ...layer, axis: sliceAxis, regions: regions[i] })),
      params,
    ),
    parts: buildParts(layers, regions),
  }
}

/** Slices the mesh and builds render-ready buffers in the (u, v, w) space of `params.axis`. */
export function buildLayers(
  mesh: MeshData,
  params: SliceParams,
  onProgress?: ProgressCallback,
): SliceResult {
  if (params.submeshes) {
    return buildSubmeshes(params.submeshes, params, buildLayers, onProgress)
  }
  if (params.surface) {
    const { stats, buffers, parts } = buildSurface(mesh, params, params.surface, onProgress)
    return {
      params,
      layerCount: stats.islandCount,
      openContourCount: 0,
      openLayerCount: 0,
      dowelCount: 0,
      surface: stats,
      buffers,
      parts,
    }
  }
  if (params.projection) {
    const { stats, projection, buffers, parts } = buildProjection(
      mesh,
      params,
      params.projection,
      onProgress,
    )
    return {
      params,
      layerCount: stats.islandCount,
      openContourCount: 0,
      openLayerCount: 0,
      dowelCount: 0,
      surface: stats,
      projection,
      buffers,
      parts,
    }
  }
  if (params.tube) {
    const { stats, tube, buffers, parts } = buildTube(mesh, params, params.tube, onProgress)
    return {
      params,
      layerCount: stats.islandCount,
      openContourCount: 0,
      openLayerCount: 0,
      dowelCount: 0,
      surface: stats,
      tube,
      buffers,
      parts,
    }
  }
  if (params.waffle) {
    const { ribs, stats } = buildWaffle(mesh, params, params.waffle)
    return {
      params,
      layerCount: ribs.length,
      openContourCount: ribs.reduce((sum, rib) => sum + rib.open.length, 0),
      openLayerCount: ribs.filter((rib) => rib.open.length > 0).length,
      dowelCount: 0,
      waffle: stats,
      buffers: buildBuffers(ribs, params),
      parts: buildRibParts(ribs),
    }
  }
  return buildStacked(mesh, params, params.axis)
}

function buildBuffers(slabs: Slab[], { axis, thickness }: SliceParams): LayerBuffers {
  const positions: Float32Array[] = []
  const normals: Float32Array[] = []
  const colors: Float32Array[] = []
  const outlines: number[] = []
  const openLines: number[] = []
  const solidEnds = [0]
  const outlineEnds = [0]
  const openEnds = [0]
  let vertexCount = 0

  for (const layer of slabs) {
    const reorder = axisReorder(layer.axis, axis)
    const grouped = new Map<RibPieceStatus, Region[]>()
    layer.regions.forEach((region, index) => {
      const status = layer.regionStatuses?.[index] ?? 'attached'
      const list = grouped.get(status)
      if (list) list.push(region)
      else grouped.set(status, [region])
    })
    for (const [status, groupRegions] of grouped) {
      const shapes = groupRegions.map(toShape)
      const solid = new ExtrudeGeometry(shapes, { depth: thickness, bevelEnabled: false, steps: 1 })
      solid.translate(0, 0, layer.bottom)
      const position = solid.getAttribute('position').array as Float32Array
      const normal = solid.getAttribute('normal').array as Float32Array
      const color = new Float32Array(position.length)
      const { face, edge } = PIECE_COLORS[status]
      for (let i = 0; i < color.length; i += 3) {
        const source = Math.abs(normal[i + 2]) > 0.5 ? face : edge
        source.toArray(color, i)
      }
      positions.push(reorder(position))
      normals.push(reorder(normal))
      colors.push(color)
      vertexCount += position.length / 3
    }
    const slabLines: number[] = []
    for (const region of layer.regions) {
      for (const contour of [region.outer, ...region.holes]) {
        pushLines(slabLines, contour, layer.bottom, true)
        pushLines(slabLines, contour, layer.bottom + thickness, true)
      }
    }
    for (const value of reorder(slabLines)) outlines.push(value)
    const slabOpen: number[] = []
    for (const contour of layer.open) pushLines(slabOpen, contour, layer.plane, false)
    for (const value of reorder(slabOpen)) openLines.push(value)

    solidEnds.push(vertexCount)
    outlineEnds.push(outlines.length / 3)
    openEnds.push(openLines.length / 3)
  }

  return {
    positions: concat(positions),
    normals: concat(normals),
    colors: concat(colors),
    outlines: new Float32Array(outlines),
    openLines: new Float32Array(openLines),
    solidEnds,
    outlineEnds,
    openEnds,
  }
}

/** Moves points in place from the slice space of one axis to that of another. */
function axisReorder(from: Axis, to: Axis) {
  // For each output component, where its model axis is found in the input.
  const [a, b, c] = AXIS_ORDER[to].map((component) => AXIS_ORDER[from].indexOf(component))
  return <T extends Float32Array | number[]>(points: T): T => {
    if (from === to) return points
    for (let i = 0; i < points.length; i += 3) {
      const point = [points[i], points[i + 1], points[i + 2]]
      points[i] = point[a]
      points[i + 1] = point[b]
      points[i + 2] = point[c]
    }
    return points
  }
}

function pushLines(out: number[], contour: Contour, height: number, close: boolean) {
  const end = close ? contour.length : contour.length - 2
  for (let i = 0; i < end; i += 2) {
    const next = (i + 2) % contour.length
    out.push(contour[i], contour[i + 1], height, contour[next], contour[next + 1], height)
  }
}

function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
