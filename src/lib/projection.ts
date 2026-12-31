import { regionArea, signedArea, type Region } from './contours'
import { AXIS_ORDER } from './sliceMesh'
import { add, orthogonal, subtract } from './spine'
import {
  cross,
  DEFAULT_EDGE_COLOR,
  DEFAULT_FACE_COLOR,
  dot,
  extractFaces,
  netToPart,
  normalize,
  SURFACE_ISLAND_COLORS,
  unionOutlines,
  type SurfaceBuildResult,
  type TriFace,
  type Vec3,
} from './surface'
import type {
  Axis,
  Contour,
  LayerBuffers,
  MeshData,
  ProgressCallback,
  ProjectionParams,
  ProjectionStats,
  SliceParams,
} from './types'

/** Detail kept in the mesh before projecting: enough for smooth outlines, yet quick to process. */
export const PROJECTION_TRIANGLES = 4000

type Point = [number, number]

interface Plane {
  normal: Vec3
  u: Vec3
  v: Vec3
}

export interface ProjectionBuildResult extends SurfaceBuildResult {
  projection: ProjectionStats
}

/**
 * Projects a whole part onto one flat plane and adjusts the piece size to account for how far
 * the actual surface curves away from that plane.
 */
export function buildProjection(
  mesh: MeshData,
  params: SliceParams,
  projectionParams: ProjectionParams,
  onProgress?: ProgressCallback,
): ProjectionBuildResult {
  const { scale, thickness, axis } = params
  if (!(thickness > 0) || !(scale > 0)) {
    throw new Error('Thickness and scale must be positive.')
  }
  if (mesh.indices.length < 3) throw new Error('The model has no triangles.')

  onProgress?.({ fraction: 0.1, label: 'Analysing mesh…' })
  const positions = Float64Array.from(mesh.positions, (value) => value * scale)
  const faces = extractFaces(positions, mesh.indices)

  onProgress?.({ fraction: 0.35, label: 'Projecting onto plane…' })
  const plane = bestPlane(faces, positions)
  let minZ = Infinity
  let maxZ = -Infinity
  const projected = new Map<number, Point>()
  for (const { verts } of faces) {
    for (const vertex of verts) {
      if (projected.has(vertex)) continue
      const point = pointAt(positions, vertex)
      projected.set(vertex, [dot(point, plane.u), dot(point, plane.v)])
      const z = dot(point, plane.normal)
      minZ = Math.min(minZ, z)
      maxZ = Math.max(maxZ, z)
    }
  }
  const maxDeviation = (maxZ - minZ) / 2

  onProgress?.({ fraction: 0.65, label: 'Adjusting piece size…' })
  const rawTriangles = faces.map((face) => flatTriangle(face, projected))
  const previewRegions = unionOutlines(
    rawTriangles.map((tri) => (signedArea(tri) < 0 ? reverseContour(tri) : tri)),
  )
  const sheetOutlines = adjustPieceOutlines(faces, projected, previewRegions)
  const part = netToPart({ outlines: sheetOutlines, folds: [], labels: [] }, 1, 'P1')
  const parts = part ? [part] : []

  onProgress?.({ fraction: 0.85, label: 'Building 3D preview…' })
  const buffers = buildBuffers(
    faces,
    positions,
    axis,
    thickness,
    projectionParams.colorIslands ?? true,
  )
  onProgress?.({ fraction: 1, label: 'Done' })

  return {
    stats: {
      islandCount: parts.length,
      faceCount: faces.length,
      mountainFolds: 0,
      valleyFolds: 0,
      seamEdges: 0,
    },
    projection: { maxDeviation },
    buffers,
    parts,
  }
}

function pointAt(positions: Float64Array, vertex: number): Vec3 {
  return [positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]]
}

function makePlane(normal: Vec3): Plane {
  const u = orthogonal(normal)
  return { normal, u, v: cross(normal, u) }
}

/**
 * Area-weighted average normal of the surface. When normals cancel out (as on a closed body),
 * falls back to the thinnest bounding-box axis so the projection shows the broadest silhouette.
 */
function bestPlane(faces: TriFace[], positions: Float64Array): Plane {
  const sum: Vec3 = [0, 0, 0]
  let totalArea = 0
  for (const { normal, area } of faces) {
    totalArea += area
    for (let k = 0; k < 3; k++) sum[k] += normal[k] * area
  }
  const len = Math.hypot(sum[0], sum[1], sum[2])
  if (totalArea > 0 && len > totalArea * 1e-4) {
    return makePlane([sum[0] / len, sum[1] / len, sum[2] / len])
  }

  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], positions[i + k])
      max[k] = Math.max(max[k], positions[i + k])
    }
  }
  const spans: Vec3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]]
  const thinnest = spans[0] <= spans[1] && spans[0] <= spans[2] ? 0 : spans[1] <= spans[2] ? 1 : 2
  const normal: Vec3 = [0, 0, 0]
  normal[thinnest] = 1
  return makePlane(normal)
}

function flatTriangle({ verts }: TriFace, flat: Map<number, Point>): Contour {
  return verts.flatMap((vertex) => flat.get(vertex)!)
}

function reverseContour(contour: Contour): Contour {
  const out: Contour = []
  for (let i = contour.length - 2; i >= 0; i -= 2) out.push(contour[i], contour[i + 1])
  return out
}

function overlaps(faces: TriFace[], flat: Map<number, Point>): boolean {
  const triangles = faces.map((face) => flatTriangle(face, flat))
  const total = triangles.reduce((sum, triangle) => sum + Math.abs(signedArea(triangle)), 0)
  const covered = unionOutlines(triangles).reduce((sum, region) => sum + regionArea(region), 0)
  return covered < total * 0.995 - 0.01
}

/**
 * Adjusts the flat projection to compensate for how far the actual surface curves away from the
 * plane. For a clean single-sided projection, stretches edges to their 3D surface lengths;
 * otherwise enlarges the projected silhouette to match the surface area.
 */
function adjustPieceOutlines(
  faces: TriFace[],
  projected: Map<number, Point>,
  previewRegions: Region[],
): Contour[] {
  const singleSided =
    faces.every((face) => signedArea(flatTriangle(face, projected)) > 0) &&
    !overlaps(faces, projected)
  if (singleSided) {
    const adjusted = restoreLengths(faces, projected)
    return faces.map((face) => flatTriangle(face, adjusted))
  }

  const surfaceArea = faces.reduce((sum, { area }) => sum + area, 0)
  const projectedArea = previewRegions.reduce((sum, region) => sum + regionArea(region), 0)
  const factor = projectedArea > 1e-6 ? Math.sqrt(surfaceArea / projectedArea) : 1
  return previewRegions.flatMap(({ outer, holes }) =>
    [outer, ...holes].map((contour) => contour.map((value) => value * factor)),
  )
}

/**
 * Moves projected vertices apart until the triangle sides are as long as on the surface.
 * Exact where the surface bends one way only; a dome settles on the closest flat compromise.
 */
export function restoreLengths(
  faces: TriFace[],
  projected: Map<number, Point>,
): Map<number, Point> {
  const flat = new Map([...projected].map(([vertex, [x, y]]) => [vertex, [x, y] as Point]))
  const seen = new Set<string>()
  const sides: { a: Point; b: Point; length: number }[] = []
  for (const { verts, edgeLen } of faces) {
    for (let e = 0; e < 3; e++) {
      const a = verts[e]
      const b = verts[(e + 1) % 3]
      const key = `${Math.min(a, b)}:${Math.max(a, b)}`
      if (seen.has(key)) continue
      seen.add(key)
      sides.push({ a: flat.get(a)!, b: flat.get(b)!, length: edgeLen[e] })
    }
  }

  for (let round = 0; round < 400; round++) {
    let worst = 0
    for (const { a, b, length } of sides) {
      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      const current = Math.hypot(dx, dy)
      if (current < 1e-9) continue
      const move = (current - length) / current / 2
      a[0] += dx * move
      a[1] += dy * move
      b[0] -= dx * move
      b[1] -= dy * move
      worst = Math.max(worst, Math.abs(current - length))
    }
    if (worst < 1e-3) break
  }

  const isValid =
    faces.every((face) => signedArea(flatTriangle(face, flat)) > 0) && !overlaps(faces, flat)
  if (isValid) return flat

  const onSurface = faces.reduce((sum, { area }) => sum + area, 0)
  const onPlane = faces.reduce((sum, face) => sum + signedArea(flatTriangle(face, projected)), 0)
  const factor = Math.sqrt(onSurface / onPlane)
  return new Map([...projected].map(([vertex, [x, y]]) => [vertex, [x * factor, y * factor]]))
}

/** Renders the piece bent along the target surface with smooth shading and cardboard thickness. */
function buildBuffers(
  faces: TriFace[],
  meshPositions: Float64Array,
  axis: Axis,
  thickness: number,
  colorPieces: boolean,
): LayerBuffers {
  const [iu, iv, iw] = AXIS_ORDER[axis]
  const positions: number[] = []
  const normals: number[] = []
  const colors: number[] = []
  const outlines: number[] = []
  const palette = colorPieces
    ? SURFACE_ISLAND_COLORS[0]
    : { face: DEFAULT_FACE_COLOR, edge: DEFAULT_EDGE_COLOR }

  const pushVert = (p: Vec3, n: Vec3, c: typeof palette.face) => {
    positions.push(p[iu], p[iv], p[iw])
    normals.push(n[iu], n[iv], n[iw])
    colors.push(c.r, c.g, c.b)
  }

  const normalSum = new Map<number, Vec3>()
  for (const face of faces) {
    for (const v of face.verts) {
      const prev = normalSum.get(v)
      if (prev) {
        prev[0] += face.normal[0] * face.area
        prev[1] += face.normal[1] * face.area
        prev[2] += face.normal[2] * face.area
      } else {
        normalSum.set(v, [
          face.normal[0] * face.area,
          face.normal[1] * face.area,
          face.normal[2] * face.area,
        ])
      }
    }
  }
  const smoothNormal = new Map<number, Vec3>()
  for (const [v, sum] of normalSum) smoothNormal.set(v, normalize(sum))

  for (const face of faces) {
    const [a, b, c] = face.verts
    const pa = pointAt(meshPositions, a)
    const pb = pointAt(meshPositions, b)
    const pc = pointAt(meshPositions, c)
    const na = smoothNormal.get(a) ?? face.normal
    const nb = smoothNormal.get(b) ?? face.normal
    const nc = smoothNormal.get(c) ?? face.normal

    pushVert(pa, na, palette.face)
    pushVert(pb, nb, palette.face)
    pushVert(pc, nc, palette.face)

    const qa = add(pa, na, -thickness)
    const qb = add(pb, nb, -thickness)
    const qc = add(pc, nc, -thickness)
    pushVert(qa, [-na[0], -na[1], -na[2]], palette.face)
    pushVert(qc, [-nc[0], -nc[1], -nc[2]], palette.face)
    pushVert(qb, [-nb[0], -nb[1], -nb[2]], palette.face)

    const edgeVerts: [number, number][] = [
      [a, b],
      [b, c],
      [c, a],
    ]
    for (let e = 0; e < 3; e++) {
      if (face.nbr[e] !== -1) continue
      const [v0, v1] = edgeVerts[e]
      const p0 = pointAt(meshPositions, v0)
      const p1 = pointAt(meshPositions, v1)
      const n0 = smoothNormal.get(v0) ?? face.normal
      const n1 = smoothNormal.get(v1) ?? face.normal
      const q0 = add(p0, n0, -thickness)
      const q1 = add(p1, n1, -thickness)
      const wallNormal = normalize(cross(subtract(q0, p0), subtract(p1, p0)))

      pushVert(p0, wallNormal, palette.edge)
      pushVert(q0, wallNormal, palette.edge)
      pushVert(q1, wallNormal, palette.edge)

      pushVert(p0, wallNormal, palette.edge)
      pushVert(q1, wallNormal, palette.edge)
      pushVert(p1, wallNormal, palette.edge)

      outlines.push(p0[iu], p0[iv], p0[iw], p1[iu], p1[iv], p1[iw])
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    outlines: new Float32Array(outlines),
    openLines: new Float32Array(0),
    solidEnds: [0, positions.length / 3],
    outlineEnds: [0, outlines.length / 3],
    openEnds: [0, 0],
  }
}
