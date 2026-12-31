import ClipperLib from 'clipper-lib'
import { Color, ExtrudeGeometry } from 'three'
import { signedArea, toShape, type Region } from './contours'
import { findLabelSpot } from './parts'
import { AXIS_ORDER } from './sliceMesh'
import type {
  Axis,
  Contour,
  Fold,
  LayerBuffers,
  MeshData,
  Part,
  SurfaceParams,
  SurfaceStats,
  ProgressCallback,
  SliceParams,
} from './types'

const MIN_TRI_AREA_SQ = 1e-10
export const MIN_TAB_EDGE_MM = 3.5
const CLIPPER_SCALE = 1e4
const MIN_CUT_AREA_MM2 = 0.05

export const DEFAULT_FACE_COLOR = new Color('#cfa16b')
export const DEFAULT_EDGE_COLOR = new Color('#a87642')

/** Distinct island color palette for 3D preview of Surface islands. */
export const SURFACE_ISLAND_COLORS: readonly { face: Color; edge: Color }[] = [
  { face: new Color('#cfa16b'), edge: new Color('#a87642') },
  { face: new Color('#6fa3c7'), edge: new Color('#4d7c9c') },
  { face: new Color('#7fb08a'), edge: new Color('#5a8764') },
  { face: new Color('#d98276'), edge: new Color('#b05e53') },
  { face: new Color('#a98cc9'), edge: new Color('#8165a1') },
  { face: new Color('#d6b85c'), edge: new Color('#ab903c') },
  { face: new Color('#5ea8a7'), edge: new Color('#40807f') },
  { face: new Color('#cf7ea3'), edge: new Color('#a65a7d') },
]

export type Vec3 = [number, number, number]

export interface TriFace {
  /** 0-based index in the valid faces array. */
  id: number
  /** Index of the triangle in the source mesh. */
  source: number
  /** 3D mesh vertex indices. */
  verts: [number, number, number]
  area: number
  origin: Vec3
  normal: Vec3
  tangentU: Vec3
  tangentV: Vec3
  /** Local 2D vertex coordinates [(u0,v0), (u1,v1), (u2,v2)] in mm. */
  uv: [[number, number], [number, number], [number, number]]
  /** Adjacent face ID per edge (0->1, 1->2, 2->0), or -1 if boundary/non-manifold. */
  nbr: [number, number, number]
  /** Opposite edge index on neighbor face (0..2), or -1. */
  nbrEdge: [number, number, number]
  /** Edge lengths in mm. */
  edgeLen: [number, number, number]
  /**
   * Signed dihedral angle in degrees across each shared edge:
   * positive = mountain (convex), negative = valley (concave), 0 = flat/boundary.
   */
  dihedralDeg: [number, number, number]
}

interface Rigid2D {
  cos: number
  sin: number
  tx: number
  ty: number
}

export interface PlacedTri {
  face: TriFace
  transform: Rigid2D
  /** 2D triangle contour [x0, y0, x1, y1, x2, y2] in island space (y-up). */
  outer: Contour
  bbox: [number, number, number, number]
}

export interface SurfaceIsland {
  tris: PlacedTri[]
  folds: Fold[]
  /** Set of directed edge keys `faceId:edgeIdx` that are hinged internally. */
  hingedEdges: Set<string>
  /** Bounding box [minX, minY, maxX, maxY] of all placed triangles in island space. */
  bbox: [number, number, number, number]
}

export interface SurfaceBuildResult {
  stats: SurfaceStats
  buffers: LayerBuffers
  parts: Part[]
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

export function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2])
  return len > 1e-12 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 0, 1]
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function applyRigid(t: Rigid2D, u: number, v: number): [number, number] {
  return [t.cos * u - t.sin * v + t.tx, t.sin * u + t.cos * v + t.ty]
}

function composeRigid(a: Rigid2D, b: Rigid2D): Rigid2D {
  return {
    cos: a.cos * b.cos - a.sin * b.sin,
    sin: a.sin * b.cos + a.cos * b.sin,
    tx: a.cos * b.tx - a.sin * b.ty + a.tx,
    ty: a.sin * b.tx + a.cos * b.ty + a.ty,
  }
}

function alignEdge(
  gu1: number,
  gv1: number,
  gu2: number,
  gv2: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): Rigid2D | null {
  const gdx = gu2 - gu1
  const gdy = gv2 - gv1
  const glen = Math.hypot(gdx, gdy)
  const ndx = bx - ax
  const ndy = by - ay
  const nlen = Math.hypot(ndx, ndy)
  if (glen < 1e-6 || nlen < 1e-6) return null

  const egx = gdx / glen
  const egy = gdy / glen
  const enx = ndx / nlen
  const eny = ndy / nlen

  const cos = egx * enx + egy * eny
  const sin = egx * eny - egy * enx
  const tx = ax - (cos * gu1 - sin * gv1)
  const ty = ay - (sin * gu1 + cos * gv1)
  return { cos, sin, tx, ty }
}

/**
 * Computes the signed dihedral angle in degrees between two adjacent outward-facing
 * triangles sharing directed edge A -> B on face 1.
 * Positive = mountain (convex), negative = valley (concave).
 */
export function signedDihedralDeg(
  n1: Vec3,
  n2: Vec3,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number {
  const edgeDir = normalize([bx - ax, by - ay, bz - az])
  const c = cross(n1, n2)
  const sinA = dot(c, edgeDir)
  const cosA = Math.max(-1, Math.min(1, dot(n1, n2)))
  return (Math.atan2(sinA, cosA) * 180) / Math.PI
}

/**
 * Builds a papercraft surface unwrap of a 3D mesh:
 * - Unfolds triangles into connected, non-overlapping islands using a dihedral-aware spanning tree
 * - Classifies internal folds into mountain (convex) and valley (concave) folds
 * - Adds beveled trapezoidal glue tabs with matching seam edge numbers
 * - Builds color-coded 3D preview buffers and cut-ready 2D sheet parts
 */
export function buildSurface(
  mesh: MeshData,
  params: SliceParams,
  surfaceParams: SurfaceParams,
  onProgress?: ProgressCallback,
): SurfaceBuildResult {
  const { scale, thickness, axis } = params
  if (!(thickness > 0) || !(scale > 0)) {
    throw new Error('Thickness and scale must be positive.')
  }

  onProgress?.({ fraction: 0.08, label: 'Analysing mesh…' })

  const { positions, indices } = mesh
  const triCount = Math.floor(indices.length / 3)
  if (triCount === 0) throw new Error('The model has no triangles.')

  const vertCount = Math.floor(positions.length / 3)
  const scaledPos = new Float64Array(vertCount * 3)
  for (let i = 0; i < vertCount * 3; i++) {
    scaledPos[i] = positions[i] * scale
  }

  const faces = extractFaces(scaledPos, indices)

  onProgress?.({ fraction: 0.35, label: 'Unfolding Surface islands…' })

  const minFoldAngle = Math.max(0, surfaceParams.minFoldAngle)
  const maxIslandSize = Math.max(0, surfaceParams.maxIslandSize ?? 0)

  // Unfold triangles into non-overlapping islands.
  let islands = unfoldSurfaceIslands(faces, minFoldAngle, maxIslandSize)

  if (islands.length > 1) {
    onProgress?.({ fraction: 0.65, label: 'Merging small islands…' })
    islands = mergeSmallIslands(islands, minFoldAngle, maxIslandSize)
  }

  onProgress?.({ fraction: 0.82, label: 'Building glue tabs & 3D preview…' })

  const { parts, mountainFolds, valleyFolds, seamEdges } = buildSurfaceParts(
    islands,
    surfaceParams.tabWidth,
  )

  const buffers = buildSurfaceBuffers(
    islands,
    axis,
    thickness,
    surfaceParams.colorIslands ?? true,
  )

  onProgress?.({ fraction: 1, label: 'Done' })

  return {
    stats: {
      islandCount: islands.length,
      faceCount: faces.length,
      mountainFolds,
      valleyFolds,
      seamEdges,
    },
    buffers,
    parts,
  }
}

/** Builds triangles with local 2D frames, adjacency and dihedral angles. Positions are in mm. */
export function extractFaces(scaledPos: Float64Array, indices: Uint32Array): TriFace[] {
  const triCount = Math.floor(indices.length / 3)

  // Extract valid triangles with local 2D frames.
  const faces: TriFace[] = []
  for (let t = 0; t < triCount; t++) {
    const a = indices[t * 3]
    const b = indices[t * 3 + 1]
    const c = indices[t * 3 + 2]
    const ax = scaledPos[a * 3],
      ay = scaledPos[a * 3 + 1],
      az = scaledPos[a * 3 + 2]
    const bx = scaledPos[b * 3],
      by = scaledPos[b * 3 + 1],
      bz = scaledPos[b * 3 + 2]
    const cx = scaledPos[c * 3],
      cy = scaledPos[c * 3 + 1],
      cz = scaledPos[c * 3 + 2]

    const abx = bx - ax,
      aby = by - ay,
      abz = bz - az
    const acx = cx - ax,
      acy = cy - ay,
      acz = cz - az

    const nx = aby * acz - abz * acy
    const ny = abz * acx - abx * acz
    const nz = abx * acy - aby * acx
    const doubleArea = Math.hypot(nx, ny, nz)
    if (doubleArea * doubleArea < MIN_TRI_AREA_SQ) continue

    const normal: Vec3 = [nx / doubleArea, ny / doubleArea, nz / doubleArea]
    const tangentU = normalize([abx, aby, abz])
    const tangentV = normalize(cross(normal, tangentU))
    const origin: Vec3 = [ax, ay, az]

    const u1 = abx * tangentU[0] + aby * tangentU[1] + abz * tangentU[2]
    const v1 = abx * tangentV[0] + aby * tangentV[1] + abz * tangentV[2]
    const u2 = acx * tangentU[0] + acy * tangentU[1] + acz * tangentU[2]
    const v2 = acx * tangentV[0] + acy * tangentV[1] + acz * tangentV[2]

    const l0 = Math.hypot(u1, v1)
    const l1 = Math.hypot(u2 - u1, v2 - v1)
    const l2 = Math.hypot(u2, v2)

    faces.push({
      id: faces.length,
      source: t,
      verts: [a, b, c],
      area: doubleArea / 2,
      origin,
      normal,
      tangentU,
      tangentV,
      uv: [
        [0, 0],
        [u1, v1],
        [u2, v2],
      ],
      nbr: [-1, -1, -1],
      nbrEdge: [-1, -1, -1],
      edgeLen: [l0, l1, l2],
      dihedralDeg: [0, 0, 0],
    })
  }

  if (faces.length === 0) throw new Error('The model has no valid triangles.')

  // Build triangle adjacency and compute signed dihedral angles.
  const edgeMap = new Map<string, { faceId: number; edgeIdx: number; v0: number; v1: number }[]>()
  for (const f of faces) {
    const [a, b, c] = f.verts
    const pairs: [number, number][] = [
      [a, b],
      [b, c],
      [c, a],
    ]
    for (let e = 0; e < 3; e++) {
      const [v0, v1] = pairs[e]
      const key = edgeKey(v0, v1)
      const list = edgeMap.get(key)
      const entry = { faceId: f.id, edgeIdx: e, v0, v1 }
      if (list) list.push(entry)
      else edgeMap.set(key, [entry])
    }
  }

  for (const list of edgeMap.values()) {
    if (list.length !== 2) continue
    const [e0, e1] = list
    // Only hinge manifold edges with opposite half-edge directions.
    if (e0.v0 !== e1.v1 || e0.v1 !== e1.v0) continue
    const f0 = faces[e0.faceId]
    const f1 = faces[e1.faceId]
    f0.nbr[e0.edgeIdx] = f1.id
    f0.nbrEdge[e0.edgeIdx] = e1.edgeIdx
    f1.nbr[e1.edgeIdx] = f0.id
    f1.nbrEdge[e1.edgeIdx] = e0.edgeIdx

    const deg = signedDihedralDeg(
      f0.normal,
      f1.normal,
      scaledPos[e0.v0 * 3],
      scaledPos[e0.v0 * 3 + 1],
      scaledPos[e0.v0 * 3 + 2],
      scaledPos[e0.v1 * 3],
      scaledPos[e0.v1 * 3 + 1],
      scaledPos[e0.v1 * 3 + 2],
    )
    f0.dihedralDeg[e0.edgeIdx] = deg
    f1.dihedralDeg[e1.edgeIdx] = deg
  }

  return faces
}

function unfoldSurfaceIslands(
  faces: TriFace[],
  minFoldAngle: number,
  maxIslandSize: number,
): SurfaceIsland[] {
  // Process largest triangles first as island seeds.
  const order = faces.map((f) => f.id).sort((a, b) => faces[b].area - faces[a].area)
  const placed = new Uint8Array(faces.length)
  const islands: SurfaceIsland[] = []

  interface HingeCandidate {
    parent: PlacedTri
    parentEdge: number
    child: TriFace
    depth: number
    baseScore: number
  }

  for (const rootId of order) {
    if (placed[rootId]) continue
    const rootFace = faces[rootId]
    const rootPlaced = placeTri(rootFace, { cos: 1, sin: 0, tx: 0, ty: 0 })
    placed[rootId] = 1

    const islandFaceIds = new Set<number>([rootId])
    const island = createIsland(rootPlaced)

    const candidates: HingeCandidate[] = []

    const enqueueNeighbors = (parent: PlacedTri, depth: number) => {
      for (let e = 0; e < 3; e++) {
        const nbrId = parent.face.nbr[e]
        if (nbrId === -1 || placed[nbrId]) continue
        const child = faces[nbrId]
        // Prefer longer edges, gentler dihedral angles, and radial growth (lower depth)
        // so islands stay compact and simple instead of growing long self-colliding strips.
        const absAngle = Math.abs(parent.face.dihedralDeg[e])
        const flatness = Math.cos((Math.min(absAngle, 180) * Math.PI) / 360)
        const radialWeight = 1 / (1 + 0.15 * depth)
        const baseScore = parent.face.edgeLen[e] * (0.25 + 0.75 * flatness * flatness) * radialWeight
        candidates.push({ parent, parentEdge: e, child, depth: depth + 1, baseScore })
      }
    }

    enqueueNeighbors(rootPlaced, 0)

    while (candidates.length > 0) {
      let bestIdx = 0
      let bestScore = -1
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i]
        // Boost triangles that border multiple already-placed faces in this island
        // so pockets fill in cleanly instead of becoming stranded stragglers.
        let sharedCount = 0
        for (let e = 0; e < 3; e++) {
          if (islandFaceIds.has(c.child.nbr[e])) sharedCount++
        }
        const score = c.baseScore * (1 + 0.35 * Math.max(0, sharedCount - 1))
        if (score > bestScore) {
          bestScore = score
          bestIdx = i
        }
      }
      const [cand] = candidates.splice(bestIdx, 1)
      if (placed[cand.child.id]) continue

      const candPlaced = tryHinge(
        island,
        cand.parent,
        cand.parentEdge,
        cand.child,
        minFoldAngle,
        maxIslandSize,
      )
      if (!candPlaced) continue

      placed[cand.child.id] = 1
      islandFaceIds.add(cand.child.id)

      enqueueNeighbors(candPlaced, cand.depth)
    }

    islands.push(island)
  }

  return islands
}

export function createIsland(root: PlacedTri): SurfaceIsland {
  return { tris: [root], folds: [], hingedEdges: new Set(), bbox: [...root.bbox] }
}

/**
 * Unfolds `child` across an edge of `parent` into the island. Returns null, leaving the
 * island unchanged, when it would overlap other triangles or exceed the size limit.
 */
export function tryHinge(
  island: SurfaceIsland,
  parent: PlacedTri,
  parentEdge: number,
  child: TriFace,
  minFoldAngle: number,
  maxIslandSize: number,
): PlacedTri | null {
  const childEdge = parent.face.nbrEdge[parentEdge]
  const p0 = parent.face.uv[parentEdge]
  const p1 = parent.face.uv[(parentEdge + 1) % 3]
  const [ax, ay] = applyRigid(parent.transform, p0[0], p0[1])
  const [bx, by] = applyRigid(parent.transform, p1[0], p1[1])

  const c0 = child.uv[childEdge]
  const c1 = child.uv[(childEdge + 1) % 3]
  // Align child's opposite edge (c1 -> c0) onto parent's edge (A -> B).
  const transform = alignEdge(c1[0], c1[1], c0[0], c0[1], ax, ay, bx, by)
  if (!transform) return null

  const placed = placeTri(child, transform)
  const bbox: SurfaceIsland['bbox'] = [
    Math.min(island.bbox[0], placed.bbox[0]),
    Math.min(island.bbox[1], placed.bbox[1]),
    Math.max(island.bbox[2], placed.bbox[2]),
    Math.max(island.bbox[3], placed.bbox[3]),
  ]
  if (maxIslandSize > 0 && Math.max(bbox[2] - bbox[0], bbox[3] - bbox[1]) > maxIslandSize) {
    return null
  }
  if (overlapsIsland(placed, island.tris)) return null

  island.tris.push(placed)
  island.bbox = bbox
  island.hingedEdges.add(`${parent.face.id}:${parentEdge}`)
  island.hingedEdges.add(`${child.id}:${childEdge}`)

  const dihedral = parent.face.dihedralDeg[parentEdge]
  if (Math.abs(dihedral) >= minFoldAngle) {
    island.folds.push({ seg: [ax, ay, bx, by], kind: dihedral >= 0 ? 'mountain' : 'valley' })
  }
  return placed
}

function islandArea(island: SurfaceIsland): number {
  let sum = 0
  for (const t of island.tris) sum += t.face.area
  return sum
}

function mergeSmallIslands(
  islands: SurfaceIsland[],
  minFoldAngle: number,
  maxIslandSize: number,
): SurfaceIsland[] {
  const active = [...islands]
  let merged = true
  while (merged && active.length > 1) {
    merged = false
    active.sort((a, b) => islandArea(a) - islandArea(b))
    for (let i = 0; i < active.length; i++) {
      const small = active[i]
      let attached = false
      for (let j = active.length - 1; j > i; j--) {
        const target = active[j]
        if (tryMergeIsland(small, target, minFoldAngle, maxIslandSize)) {
          active.splice(i, 1)
          merged = true
          attached = true
          break
        }
      }
      if (attached) break
    }
  }

  // Dissolve tiny leftover islands (2-4 triangles) if every triangle can attach to another island.
  let dissolved = true
  while (dissolved && active.length > 1) {
    dissolved = false
    active.sort((a, b) => a.tris.length - b.tris.length || islandArea(a) - islandArea(b))
    for (let i = 0; i < active.length; i++) {
      const small = active[i]
      if (small.tris.length < 2 || small.tris.length > 4) continue
      const others = active.filter((_, idx) => idx !== i)
      const singles: SurfaceIsland[] = small.tris.map((pt) => {
        const single = placeTri(pt.face, { cos: 1, sin: 0, tx: 0, ty: 0 })
        return { tris: [single], folds: [], hingedEdges: new Set(), bbox: [...single.bbox] }
      })
      // Verify all triangles can be absorbed into existing islands before committing.
      const snapshots = others.map((isl) => ({
        trisLen: isl.tris.length,
        foldsLen: isl.folds.length,
        hinged: new Set(isl.hingedEdges),
        bbox: [...isl.bbox] as [number, number, number, number],
      }))
      let allAttached = true
      for (const single of singles) {
        let placed = false
        for (const target of others) {
          if (tryMergeIsland(single, target, minFoldAngle, maxIslandSize)) {
            placed = true
            break
          }
        }
        if (!placed) {
          allAttached = false
          break
        }
      }
      if (allAttached) {
        active.splice(i, 1)
        dissolved = true
        break
      }
      // Roll back partial attachments.
      others.forEach((isl, idx) => {
        const snap = snapshots[idx]
        isl.tris.length = snap.trisLen
        isl.folds.length = snap.foldsLen
        isl.hingedEdges = snap.hinged
        isl.bbox = snap.bbox
      })
    }
  }

  active.sort((a, b) => islandArea(b) - islandArea(a))
  return active
}

function tryMergeIsland(
  small: SurfaceIsland,
  target: SurfaceIsland,
  minFoldAngle: number,
  maxIslandSize: number,
): boolean {
  const targetById = new Map<number, PlacedTri>()
  for (const pt of target.tris) targetById.set(pt.face.id, pt)

  let best: {
    bboxArea: number
    bbox: [number, number, number, number]
    transformed: PlacedTri[]
    delta: Rigid2D
    ax: number
    ay: number
    bx: number
    by: number
    tTri: PlacedTri
    tEdge: number
    sTri: PlacedTri
    sEdge: number
  } | null = null

  for (const sTri of small.tris) {
    for (let sEdge = 0; sEdge < 3; sEdge++) {
      const nbrId = sTri.face.nbr[sEdge]
      if (nbrId === -1) continue
      const tTri = targetById.get(nbrId)
      if (!tTri) continue
      const tEdge = sTri.face.nbrEdge[sEdge]

      const tp0 = tTri.face.uv[tEdge]
      const tp1 = tTri.face.uv[(tEdge + 1) % 3]
      const [ax, ay] = applyRigid(tTri.transform, tp0[0], tp0[1])
      const [bx, by] = applyRigid(tTri.transform, tp1[0], tp1[1])

      const sp0 = sTri.face.uv[sEdge]
      const sp1 = sTri.face.uv[(sEdge + 1) % 3]
      const [c1x, c1y] = applyRigid(sTri.transform, sp0[0], sp0[1])
      const [c2x, c2y] = applyRigid(sTri.transform, sp1[0], sp1[1])

      const delta = alignEdge(c2x, c2y, c1x, c1y, ax, ay, bx, by)
      if (!delta) continue

      const transformed: PlacedTri[] = []
      let minX = target.bbox[0]
      let minY = target.bbox[1]
      let maxX = target.bbox[2]
      let maxY = target.bbox[3]
      let blocked = false

      for (const sf of small.tris) {
        const pt = placeTri(sf.face, composeRigid(delta, sf.transform))
        minX = Math.min(minX, pt.bbox[0])
        minY = Math.min(minY, pt.bbox[1])
        maxX = Math.max(maxX, pt.bbox[2])
        maxY = Math.max(maxY, pt.bbox[3])
        if (maxIslandSize > 0 && (maxX - minX > maxIslandSize || maxY - minY > maxIslandSize)) {
          blocked = true
          break
        }
        if (overlapsIsland(pt, target.tris)) {
          blocked = true
          break
        }
        transformed.push(pt)
      }
      if (blocked) continue

      const bboxArea = (maxX - minX) * (maxY - minY)
      if (!best || bboxArea < best.bboxArea) {
        best = {
          bboxArea,
          bbox: [minX, minY, maxX, maxY],
          transformed,
          delta,
          ax,
          ay,
          bx,
          by,
          tTri,
          tEdge,
          sTri,
          sEdge,
        }
      }
    }
  }

  if (!best) return false

  for (const pt of best.transformed) target.tris.push(pt)
  target.bbox = best.bbox
  for (const f of small.folds) {
    const [x1, y1] = applyRigid(best.delta, f.seg[0], f.seg[1])
    const [x2, y2] = applyRigid(best.delta, f.seg[2], f.seg[3])
    target.folds.push({ seg: [x1, y1, x2, y2], kind: f.kind })
  }
  const dihedral = best.tTri.face.dihedralDeg[best.tEdge]
  if (Math.abs(dihedral) >= minFoldAngle) {
    target.folds.push({
      seg: [best.ax, best.ay, best.bx, best.by],
      kind: dihedral >= 0 ? 'mountain' : 'valley',
    })
  }
  for (const key of small.hingedEdges) target.hingedEdges.add(key)
  target.hingedEdges.add(`${best.tTri.face.id}:${best.tEdge}`)
  target.hingedEdges.add(`${best.sTri.face.id}:${best.sEdge}`)
  return true
}

export function placeTri(face: TriFace, transform: Rigid2D): PlacedTri {
  const [x0, y0] = applyRigid(transform, face.uv[0][0], face.uv[0][1])
  const [x1, y1] = applyRigid(transform, face.uv[1][0], face.uv[1][1])
  const [x2, y2] = applyRigid(transform, face.uv[2][0], face.uv[2][1])
  return {
    face,
    transform,
    outer: [x0, y0, x1, y1, x2, y2],
    bbox: [
      Math.min(x0, x1, x2),
      Math.min(y0, y1, y2),
      Math.max(x0, x1, x2),
      Math.max(y0, y1, y2),
    ],
  }
}

function overlapsIsland(candidate: PlacedTri, existing: PlacedTri[]): boolean {
  const [cMinX, cMinY, cMaxX, cMaxY] = candidate.bbox
  const eps = 1e-2
  for (const other of existing) {
    const [oMinX, oMinY, oMaxX, oMaxY] = other.bbox
    if (
      cMaxX <= oMinX + eps ||
      cMinX >= oMaxX - eps ||
      cMaxY <= oMinY + eps ||
      cMinY >= oMaxY - eps
    ) {
      continue
    }
    if (trianglesInteriorOverlap(candidate.outer, other.outer)) return true
  }
  return false
}

function trianglesInteriorOverlap(a: Contour, b: Contour): boolean {
  for (let i = 0; i < 3; i++) {
    const ni = (i + 1) % 3
    const ax1 = a[i * 2],
      ay1 = a[i * 2 + 1]
    const ax2 = a[ni * 2],
      ay2 = a[ni * 2 + 1]
    for (let j = 0; j < 3; j++) {
      const nj = (j + 1) % 3
      const bx1 = b[j * 2],
        by1 = b[j * 2 + 1]
      const bx2 = b[nj * 2],
        by2 = b[nj * 2 + 1]
      if (segmentsStrictlyIntersect(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2)) return true
    }
  }
  for (let i = 0; i < 3; i++) {
    const ni = (i + 1) % 3
    const x1 = a[i * 2],
      y1 = a[i * 2 + 1]
    const mx = (x1 + a[ni * 2]) / 2
    const my = (y1 + a[ni * 2 + 1]) / 2
    if (pointStrictlyInTri(x1, y1, b) || pointStrictlyInTri(mx, my, b)) return true
  }
  for (let j = 0; j < 3; j++) {
    const nj = (j + 1) % 3
    const x1 = b[j * 2],
      y1 = b[j * 2 + 1]
    const mx = (x1 + b[nj * 2]) / 2
    const my = (y1 + b[nj * 2 + 1]) / 2
    if (pointStrictlyInTri(x1, y1, a) || pointStrictlyInTri(mx, my, a)) return true
  }
  const cax = (a[0] + a[2] + a[4]) / 3
  const cay = (a[1] + a[3] + a[5]) / 3
  if (pointStrictlyInTri(cax, cay, b)) return true
  const cbx = (b[0] + b[2] + b[4]) / 3
  const cby = (b[1] + b[3] + b[5]) / 3
  if (pointStrictlyInTri(cbx, cby, a)) return true
  return false
}

function segmentsStrictlyIntersect(
  ax1: number,
  ay1: number,
  ax2: number,
  ay2: number,
  bx1: number,
  by1: number,
  bx2: number,
  by2: number,
): boolean {
  const dax = ax2 - ax1,
    day = ay2 - ay1
  const dbx = bx2 - bx1,
    dby = by2 - by1
  const denom = dax * dby - day * dbx
  if (Math.abs(denom) < 1e-8) return false
  const t = ((bx1 - ax1) * dby - (by1 - ay1) * dbx) / denom
  const u = ((bx1 - ax1) * day - (by1 - ay1) * dax) / denom
  const eps = 1e-3
  return t > eps && t < 1 - eps && u > eps && u < 1 - eps
}

function pointStrictlyInTri(px: number, py: number, tri: Contour): boolean {
  const boundaryEpsSq = 0.05 * 0.05
  for (let i = 0; i < 3; i++) {
    const ni = (i + 1) % 3
    const x1 = tri[i * 2],
      y1 = tri[i * 2 + 1]
    const x2 = tri[ni * 2],
      y2 = tri[ni * 2 + 1]
    const dx = x2 - x1,
      dy = y2 - y1
    const lenSq = dx * dx + dy * dy
    if (lenSq > 1e-10) {
      const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq))
      const ex = x1 + t * dx - px
      const ey = y1 + t * dy - py
      if (ex * ex + ey * ey < boundaryEpsSq) return false
    }
  }
  const ax = tri[0],
    ay = tri[1],
    bx = tri[2],
    by = tri[3],
    cx = tri[4],
    cy = tri[5]
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by)
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy)
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

/** A flat piece being laid out, in y-up space with counterclockwise outlines. */
export interface Net {
  /** Overlapping or touching outlines, joined into one piece at the end. */
  outlines: Contour[]
  folds: Fold[]
  labels: { text: string; x: number; y: number; size: number }[]
}

/**
 * Numbers a seam that has the piece on its left. With a tab width, adds a beveled glue tab
 * holding the number; without one, the number goes just inside the piece.
 */
export function addSeam(net: Net, seg: Fold['seg'], seamNumber: number, tabWidth: number) {
  const [x1, y1, x2, y2] = seg
  const length = Math.hypot(x2 - x1, y2 - y1)
  const ux = (x2 - x1) / length
  const uy = (y2 - y1) / length
  // The outward normal of a counterclockwise outline in y-up space.
  const ox = uy
  const oy = -ux
  const text = String(seamNumber)

  if (tabWidth > 0) {
    const h = Math.min(tabWidth, length * 0.35)
    const bevel = Math.min(h * 0.9, length * 0.28)
    const ix = -ox * 0.05
    const iy = -oy * 0.05
    net.outlines.push([
      x1 + ix,
      y1 + iy,
      x1 + ux * bevel + ox * h,
      y1 + uy * bevel + oy * h,
      x2 - ux * bevel + ox * h,
      y2 - uy * bevel + oy * h,
      x2 + ix,
      y2 + iy,
    ])
    // Glue tabs fold inward under the neighboring face (mountain fold).
    net.folds.push({ seg, kind: 'mountain' })
    net.labels.push({
      text,
      x: (x1 + x2) / 2 + ox * (h * 0.5),
      y: (y1 + y2) / 2 + oy * (h * 0.5),
      size: Math.min(3.2, Math.max(1.8, h * 0.45)),
    })
  } else {
    const inset = Math.min(3.5, Math.max(1.8, length * 0.12))
    net.labels.push({
      text,
      x: (x1 + x2) / 2 - ox * inset,
      y: (y1 + y2) / 2 - oy * inset,
      size: Math.min(3.2, Math.max(1.8, inset * 0.7)),
    })
  }
}

/** Joins overlapping counterclockwise outlines; clockwise ones cut holes. */
export function unionOutlines(outlines: Contour[], minArea = MIN_CUT_AREA_MM2): Region[] {
  const clipper = new ClipperLib.Clipper()
  clipper.AddPaths(outlines.map(toClipperPath), ClipperLib.PolyType.ptSubject, true)
  const tree = new ClipperLib.PolyTree()
  clipper.Execute(
    ClipperLib.ClipType.ctUnion,
    tree,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero,
  )
  // Rounding leaves specks where outlines only touch, too small to cut.
  const isSolid = (contour: Contour) => Math.abs(signedArea(contour)) > minArea
  return ClipperLib.JS.PolyTreeToExPolygons(tree)
    .map(({ outer, holes }) => ({
      outer: fromClipperPath(outer),
      holes: holes.map(fromClipperPath).filter(isSolid),
    }))
    .filter(({ outer }) => isSolid(outer))
}

/** Turns a finished layout into a sheet part (origin top left, y down). */
export function netToPart(
  net: Net,
  number: number,
  name: string,
  minArea?: number,
): Part | null {
  const contours = unionOutlines(net.outlines, minArea).flatMap(({ outer, holes }) => [outer, ...holes])
  if (contours.length === 0) return null

  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity
  for (const c of contours) {
    for (let i = 0; i < c.length; i += 2) {
      minX = Math.min(minX, c[i])
      maxX = Math.max(maxX, c[i])
      minY = Math.min(minY, c[i + 1])
      maxY = Math.max(maxY, c[i + 1])
    }
  }

  const toSheetX = (x: number) => x - minX
  const toSheetY = (y: number) => maxY - y
  const sheetContours = contours.map((c) =>
    c.map((val, i) => (i % 2 === 0 ? toSheetX(val) : toSheetY(val))),
  )
  const width = maxX - minX
  const height = maxY - minY
  return {
    number,
    layer: number,
    name,
    width,
    height,
    contours: sheetContours,
    label: findLabelSpot(sheetContours, width, height),
    ...(net.folds.length > 0 && {
      folds: net.folds.map(({ seg: [x1, y1, x2, y2], kind }): Fold => ({
        seg: [toSheetX(x1), toSheetY(y1), toSheetX(x2), toSheetY(y2)],
        kind,
      })),
    }),
    ...(net.labels.length > 0 && {
      edgeLabels: net.labels.map((label) => ({
        ...label,
        x: toSheetX(label.x),
        y: toSheetY(label.y),
      })),
    }),
  }
}

export function buildSurfaceParts(
  islands: SurfaceIsland[],
  tabWidth: number,
  namePrefix = 'S',
  minTabEdgeMm = MIN_TAB_EDGE_MM,
): { parts: Part[]; mountainFolds: number; valleyFolds: number; seamEdges: number } {
  const pairEdgeNumber = new Map<string, number>()
  let nextEdgeNum = 1
  const getEdgeNum = (a: number, b: number): number => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`
    let num = pairEdgeNumber.get(key)
    if (num === undefined) {
      num = nextEdgeNum++
      pairEdgeNumber.set(key, num)
    }
    return num
  }

  let mountainFolds = 0
  let valleyFolds = 0
  const parts: Part[] = []

  islands.forEach((island, idx) => {
    const net: Net = { outlines: [], folds: [...island.folds], labels: [] }

    for (const f of island.folds) {
      if (f.kind === 'mountain') mountainFolds++
      else valleyFolds++
    }

    for (const placed of island.tris) {
      net.outlines.push(placed.outer)

      for (let e = 0; e < 3; e++) {
        const nbrId = placed.face.nbr[e]
        if (nbrId === -1 || nbrId === placed.face.id) continue
        if (island.hingedEdges.has(`${placed.face.id}:${e}`)) continue
        if (placed.face.edgeLen[e] < minTabEdgeMm) continue

        const edgeNum = getEdgeNum(placed.face.id, nbrId)
        if (tabWidth <= 0) continue

        const p0 = placed.face.uv[e]
        const p1 = placed.face.uv[(e + 1) % 3]
        const [x1, y1] = applyRigid(placed.transform, p0[0], p0[1])
        const [x2, y2] = applyRigid(placed.transform, p1[0], p1[1])
        if (Math.hypot(x2 - x1, y2 - y1) < minTabEdgeMm) continue

        const hasTab = placed.face.id < nbrId
        addSeam(net, [x1, y1, x2, y2], edgeNum, hasTab ? tabWidth : 0)
        if (hasTab) mountainFolds++
      }
    }

    const part = netToPart(net, idx + 1, `${namePrefix}${idx + 1}`)
    if (part) parts.push(part)
  })

  return { parts, mountainFolds, valleyFolds, seamEdges: pairEdgeNumber.size }
}

export function buildSurfaceBuffers(
  islands: SurfaceIsland[],
  axis: Axis,
  thickness: number,
  colorIslands: boolean,
): LayerBuffers {
  const [iu, iv, iw] = AXIS_ORDER[axis]
  const positions: Float32Array[] = []
  const normals: Float32Array[] = []
  const colors: Float32Array[] = []
  const outlines: number[] = []
  const solidEnds = [0]
  const outlineEnds = [0]
  const openEnds = [0]
  let vertexCount = 0

  islands.forEach((island, islandIdx) => {
    const palette = colorIslands
      ? SURFACE_ISLAND_COLORS[islandIdx % SURFACE_ISLAND_COLORS.length]
      : { face: DEFAULT_FACE_COLOR, edge: DEFAULT_EDGE_COLOR }

    for (const placed of island.tris) {
      const { origin, normal, tangentU, tangentV, uv } = placed.face
      const contour: Contour = [uv[0][0], uv[0][1], uv[1][0], uv[1][1], uv[2][0], uv[2][1]]
      const shape = toShape({ outer: contour, holes: [] })
      const solid = new ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, steps: 1 })
      solid.translate(0, 0, -thickness)

      const localPos = solid.getAttribute('position').array as Float32Array
      const localNorm = solid.getAttribute('normal').array as Float32Array
      const worldPos = new Float32Array(localPos.length)
      const worldNorm = new Float32Array(localNorm.length)
      const color = new Float32Array(localPos.length)

      for (let i = 0; i < localPos.length; i += 3) {
        const u = localPos[i],
          v = localPos[i + 1],
          w = localPos[i + 2]
        const mx = origin[0] + u * tangentU[0] + v * tangentV[0] + w * normal[0]
        const my = origin[1] + u * tangentU[1] + v * tangentV[1] + w * normal[1]
        const mz = origin[2] + u * tangentU[2] + v * tangentV[2] + w * normal[2]
        const mp = [mx, my, mz]
        worldPos[i] = mp[iu]
        worldPos[i + 1] = mp[iv]
        worldPos[i + 2] = mp[iw]

        const nu = localNorm[i],
          nv = localNorm[i + 1],
          nw = localNorm[i + 2]
        const nmx = nu * tangentU[0] + nv * tangentV[0] + nw * normal[0]
        const nmy = nu * tangentU[1] + nv * tangentV[1] + nw * normal[1]
        const nmz = nu * tangentU[2] + nv * tangentV[2] + nw * normal[2]
        const nmp = [nmx, nmy, nmz]
        worldNorm[i] = nmp[iu]
        worldNorm[i + 1] = nmp[iv]
        worldNorm[i + 2] = nmp[iw]

        const srcColor = Math.abs(nw) > 0.5 ? palette.face : palette.edge
        srcColor.toArray(color, i)
      }

      positions.push(worldPos)
      normals.push(worldNorm)
      colors.push(color)
      vertexCount += localPos.length / 3

      // Draw outer seam edges of the island prominently.
      for (let e = 0; e < 3; e++) {
        if (island.hingedEdges.has(`${placed.face.id}:${e}`)) continue
        const p0 = uv[e]
        const p1 = uv[(e + 1) % 3]
        pushEdgeOutline(outlines, p0[0], p0[1], p1[0], p1[1], 0, origin, tangentU, tangentV, normal, iu, iv, iw)
      }
    }

    solidEnds.push(vertexCount)
    outlineEnds.push(outlines.length / 3)
    openEnds.push(0)
  })

  return {
    positions: concat(positions),
    normals: concat(normals),
    colors: concat(colors),
    outlines: new Float32Array(outlines),
    openLines: new Float32Array(0),
    solidEnds,
    outlineEnds,
    openEnds,
  }
}

function pushEdgeOutline(
  out: number[],
  u1: number,
  v1: number,
  u2: number,
  v2: number,
  w: number,
  origin: Vec3,
  tangentU: Vec3,
  tangentV: Vec3,
  normal: Vec3,
  iu: number,
  iv: number,
  iw: number,
) {
  const p1 = [
    origin[0] + u1 * tangentU[0] + v1 * tangentV[0] + w * normal[0],
    origin[1] + u1 * tangentU[1] + v1 * tangentV[1] + w * normal[1],
    origin[2] + u1 * tangentU[2] + v1 * tangentV[2] + w * normal[2],
  ]
  const p2 = [
    origin[0] + u2 * tangentU[0] + v2 * tangentV[0] + w * normal[0],
    origin[1] + u2 * tangentU[1] + v2 * tangentV[1] + w * normal[1],
    origin[2] + u2 * tangentU[2] + v2 * tangentV[2] + w * normal[2],
  ]
  out.push(p1[iu], p1[iv], p1[iw], p2[iu], p2[iv], p2[iw])
}

function toClipperPath(contour: Contour): ClipperLib.Path {
  const path: ClipperLib.Path = []
  for (let i = 0; i < contour.length; i += 2) {
    path.push({
      X: Math.round(contour[i] * CLIPPER_SCALE),
      Y: Math.round(contour[i + 1] * CLIPPER_SCALE),
    })
  }
  return path
}

function fromClipperPath(path: ClipperLib.Path): Contour {
  const out: Contour = []
  for (const pt of path) {
    out.push(pt.X / CLIPPER_SCALE, pt.Y / CLIPPER_SCALE)
  }
  return out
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
