import { Color, ShapeUtils, Vector2 } from 'three'
import { AXIS_ORDER } from './sliceMesh'
import {
  add,
  cutSection,
  distance,
  extractSpine,
  orthogonal,
  sectionRadius,
  subtract,
  type Section,
  type Spine,
  type SpineSample,
} from './spine'
import {
  buildSurfaceParts,
  createIsland,
  cross,
  dot,
  extractFaces,
  normalize,
  placeTri,
  SURFACE_ISLAND_COLORS,
  tryHinge,
  type PlacedTri,
  type SurfaceBuildResult,
  type SurfaceIsland,
  type TriFace,
  type Vec3,
} from './surface'
import type {
  Axis,
  LayerBuffers,
  MeshData,
  ProgressCallback,
  SliceParams,
  TubeParams,
  TubeStats,
} from './types'

const DEFAULT_FACE_COLOR = new Color('#cfa16b')
const DEFAULT_EDGE_COLOR = new Color('#a87642')

/** End sections smaller than this fraction of their neighbour close to a point. */
const POINTED_END = 0.05

interface Ring {
  center: Vec3
  tangent: Vec3
  radius: number
  points: Vec3[]
}

interface Piece {
  /** Triangles of the ring mesh, by index. */
  triangles: number[]
  /** Unfolds the triangles strictly in order, so the first and last edges stay a seam. */
  chain: boolean
}

export interface TubeBuildResult extends SurfaceBuildResult {
  tube: TubeStats
}

/**
 * Unwraps a curved tube along its spine:
 * - Traces the centerline through the centroids of orthogonal cross-sections
 * - Cuts rings at right angles to it, closer together where it bends
 * - Joins matching points of neighbouring rings, without twist between them
 * - Unrolls the band between each pair of rings into one flat piece
 */
export function buildTube(
  mesh: MeshData,
  params: SliceParams,
  tubeParams: TubeParams,
  onProgress?: ProgressCallback,
): TubeBuildResult {
  const { scale, thickness, axis } = params
  if (!(thickness > 0) || !(scale > 0)) {
    throw new Error('Thickness and scale must be positive.')
  }
  if (mesh.indices.length < 3) throw new Error('The model has no triangles.')
  const positions = Float64Array.from(mesh.positions, (value) => value * scale)
  const { indices } = mesh
  const sides = Math.max(3, Math.round(tubeParams.sides))

  onProgress?.({ fraction: 0.05, label: 'Tracing spine…' })
  const spine = extractSpine(positions, indices)

  onProgress?.({ fraction: 0.5, label: 'Slicing rings…' })
  const segments = Math.max(3, Math.round(tubeParams.segments))
  const { rings, shift } = cutRings(positions, indices, spine, segments, sides)

  onProgress?.({ fraction: 0.7, label: 'Unrolling bands…' })
  const net = buildRingMesh(rings, spine.closed, shift)
  const faces = extractFaces(Float64Array.from(net.positions), Uint32Array.from(net.indices))
  const faceBySource = new Map(faces.map((face) => [face.source, face]))
  const minFoldAngle = Math.max(0, tubeParams.minFoldAngle)
  const maxIslandSize = Math.max(0, tubeParams.maxIslandSize ?? 0)
  const islands = net.pieces.flatMap(({ triangles, chain }) =>
    unrollPiece(
      triangles.flatMap((source) => faceBySource.get(source) ?? []),
      chain,
      minFoldAngle,
      maxIslandSize,
    ),
  )

  onProgress?.({ fraction: 0.85, label: 'Building glue tabs & 3D preview…' })
  const { parts, mountainFolds, valleyFolds, seamEdges } = buildSurfaceParts(
    islands,
    tubeParams.tabWidth,
    'T',
    1.5,
  )
  const buffers = buildTubeBuffers(
    islands,
    net.positions,
    axis,
    thickness,
    tubeParams.colorIslands ?? true,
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
    tube: {
      closed: spine.closed,
      length: spine.length,
      ringCount: rings.length,
      coverage: Math.min(1, spine.coverage),
    },
    buffers,
    parts,
  }
}

/** Places ring planes along the spine, spending half of them on length and half on bends. */
function placeStations({ samples, closed, length }: Spine, segments: number): SpineSample[] {
  const path = closed ? [...samples, { ...samples[0], distance: length }] : samples
  const turns = path.map((sample, i) =>
    i === 0 ? 0 : Math.acos(Math.max(-1, Math.min(1, dot(sample.tangent, path[i - 1].tangent)))),
  )
  // At least one radian, so that noise on a straight tube does not attract rings.
  const totalTurn = Math.max(
    1,
    turns.reduce((sum, turn) => sum + turn, 0),
  )
  const weight = [0]
  for (let i = 1; i < path.length; i++) {
    const span = (path[i].distance - path[i - 1].distance) / length
    weight.push(weight[i - 1] + span + turns[i] / totalTurn)
  }

  const stations: SpineSample[] = []
  let i = 0
  for (let k = 0; k < (closed ? segments : segments + 1); k++) {
    const target = (weight[weight.length - 1] * k) / segments
    while (i < path.length - 2 && weight[i + 1] < target) i++
    const t = Math.min(1, (target - weight[i]) / (weight[i + 1] - weight[i]))
    const a = path[i]
    const b = path[i + 1]
    stations.push({
      point: add(a.point, subtract(b.point, a.point), t),
      tangent: normalize(add(a.tangent, subtract(b.tangent, a.tangent), t)),
      distance: a.distance + (b.distance - a.distance) * t,
    })
  }
  return stations
}

function cutRings(
  positions: Float64Array,
  indices: Uint32Array,
  spine: Spine,
  segments: number,
  sides: number,
): { rings: Ring[]; shift: number } {
  const stations = placeStations(spine, segments)
  const cuts: { section: Section; tangent: Vec3; tip?: Vec3 }[] = []
  const [startFace, endFace] = spine.endFaces
  // End on the flat face itself, so that a part split off a model still fits against it.
  if (startFace) stations[0].tangent = startFace.map((n) => -n) as Vec3
  if (endFace) stations[stations.length - 1].tangent = endFace
  stations.forEach(({ point, tangent }, i) => {
    const end = spine.closed ? 0 : i === 0 ? 1 : i === stations.length - 1 ? -1 : 0
    const section =
      end === 0
        ? cutSection(positions, indices, point, tangent)
        : cutEnd(positions, indices, point, tangent, end)
    if (section) cuts.push({ section, tangent, ...(end !== 0 ? { tip: point } : {}) })
  })
  if (cuts.length < (spine.closed ? 3 : 2)) {
    throw new Error('Could not cut clean rings along the tube. Try Surface style for this model.')
  }

  // Where a bend is tighter than the tube is wide, neighbouring rings would cross each other.
  const kept = cuts.filter(({ section }, i) => {
    if (i === 0 || i === cuts.length - 1) return true
    return [cuts[i - 1], cuts[i + 1]].every((other, side) => {
      if (distance(other.section.center, section.center) > 2 * sectionRadius(section)) return true
      const direction = side === 0 ? 1 : -1
      return section.points.every(
        (p) => dot(subtract(p, other.section.center), other.tangent) * direction > 0,
      )
    })
  })
  const usable = kept.length >= (spine.closed ? 3 : 2) ? kept : cuts

  // Carry one reference direction along the spine without rotating it around the tube.
  const references: Vec3[] = [orthogonal(usable[0].tangent)]
  for (let i = 1; i < usable.length; i++) {
    references.push(transport(references[i - 1], usable[i - 1].tangent, usable[i].tangent))
  }

  // On a loop the direction comes back rotated. Whole sides are absorbed by joining the last
  // ring to the first with an index shift; only the remainder is spread over all rings.
  let shift = 0
  let remainder = 0
  if (spine.closed) {
    const last = usable.length - 1
    const back = transport(references[last], usable[last].tangent, usable[0].tangent)
    const angle = Math.atan2(
      dot(back, cross(usable[0].tangent, references[0])),
      dot(back, references[0]),
    )
    const side = (2 * Math.PI) / sides
    shift = Math.round(angle / side)
    remainder = angle - shift * side
  }

  const rings = usable.map(({ section, tangent, tip }, i): Ring => {
    const turn = (-remainder * i) / usable.length
    const u = references[i]
    const reference = add(
      u.map((n) => n * Math.cos(turn)) as Vec3,
      cross(tangent, u),
      Math.sin(turn),
    )
    const neighbour = usable[i === 0 ? 1 : i - 1].section
    const pointed = tip !== undefined && section.area < neighbour.area * POINTED_END
    return {
      center: section.center,
      tangent,
      radius: sectionRadius(section),
      points: pointed ? [tip] : sampleOutline(section, tangent, reference, sides),
    }
  })
  return { rings, shift }
}

/** Cuts just inside the end of an open tube, clear of an end face that is not quite square. */
function cutEnd(
  positions: Float64Array,
  indices: Uint32Array,
  point: Vec3,
  tangent: Vec3,
  inward: 1 | -1,
): Section | null {
  const at = (depth: number) =>
    cutSection(positions, indices, add(point, tangent, inward * depth), tangent)
  let probe: Section | null = null
  for (const depth of [0.01, 0.1, 0.5, 2]) probe ??= at(depth)
  if (!probe) return null
  const radius = Math.max(sectionRadius(probe), 1e-3)
  const full = at(radius * 0.12) ?? probe
  for (const fraction of [0.002, 0.01, 0.03, 0.06]) {
    const section = at(radius * fraction)
    if (section && section.area >= full.area * 0.98) return section
  }
  // The tube really does narrow here, as on a rounded end.
  return at(radius * 0.002) ?? probe
}

/** Moves a direction from one ring plane to the next by the smallest rotation between them. */
function transport(direction: Vec3, from: Vec3, to: Vec3): Vec3 {
  const axis = cross(from, to)
  const sin = Math.hypot(...axis)
  const cos = dot(from, to)
  let moved = direction
  if (sin > 1e-9) {
    const k = normalize(axis)
    moved = add(
      add(direction.map((n) => n * cos) as Vec3, cross(k, direction), sin),
      k,
      dot(k, direction) * (1 - cos),
    )
  }
  return normalize(add(moved, to, -dot(moved, to)))
}

/** Spaces points evenly around an outline, starting where the reference direction meets it. */
function sampleOutline(
  { points, center }: Section,
  tangent: Vec3,
  reference: Vec3,
  sides: number,
): Vec3[] {
  const v = cross(tangent, reference)
  const n = points.length
  let start = 0
  let startT = 0
  let reach = -Infinity
  const lengths: number[] = []
  for (let i = 0; i < n; i++) {
    const a = subtract(points[i], center)
    const b = subtract(points[(i + 1) % n], center)
    lengths.push(distance(a, b))
    const ya = dot(a, v)
    const yb = dot(b, v)
    if (ya > 0 === yb > 0) continue
    const t = ya / (ya - yb)
    const x = dot(a, reference) * (1 - t) + dot(b, reference) * t
    if (x > reach) {
      reach = x
      start = i
      startT = t
    }
  }

  const spacing = lengths.reduce((sum, length) => sum + length, 0) / sides
  const out: Vec3[] = []
  let edge = start
  let position = startT * lengths[start]
  for (let side = 0; side < sides; side++) {
    // The counter guards against a full extra lap from rounding.
    for (let guard = 0; position > lengths[edge] && guard < n; guard++) {
      position -= lengths[edge]
      edge = (edge + 1) % n
    }
    const from = points[edge]
    const t = lengths[edge] > 0 ? Math.min(1, position / lengths[edge]) : 0
    out.push(add(from, subtract(points[(edge + 1) % n], from), t))
    position += spacing
  }
  return out
}

/** Joins neighbouring rings with bands of triangles facing outward, and closes open ends. */
function buildRingMesh(rings: Ring[], closed: boolean, shift: number) {
  const positions: number[] = []
  const indices: number[] = []
  const pieces: Piece[] = []
  const starts = rings.map((ring) => {
    const start = positions.length / 3
    for (const point of ring.points) positions.push(...point)
    return start
  })
  const push = (a: number, b: number, c: number): number => {
    indices.push(a, b, c)
    return indices.length / 3 - 1
  }
  const pointAt = (vertex: number): Vec3 => [
    positions[vertex * 3],
    positions[vertex * 3 + 1],
    positions[vertex * 3 + 2],
  ]

  const addCap = (ring: number, facing: 1 | -1) => {
    const { points, center, tangent } = rings[ring]
    if (points.length < 3) return
    const u = orthogonal(tangent)
    const v = cross(tangent, u)
    const outline = points.map((point) => {
      const relative = subtract(point, center)
      return new Vector2(dot(relative, u), dot(relative, v))
    })
    const triangles = ShapeUtils.triangulateShape(outline, []).map(([a, b, c]) => {
      const ccw =
        (outline[b].x - outline[a].x) * (outline[c].y - outline[a].y) -
          (outline[b].y - outline[a].y) * (outline[c].x - outline[a].x) >
        0
      const start = starts[ring]
      return ccw === facing > 0
        ? push(start + a, start + b, start + c)
        : push(start + a, start + c, start + b)
    })
    pieces.push({ triangles, chain: false })
  }

  if (!closed) addCap(0, -1)
  const bands = closed ? rings.length : rings.length - 1
  for (let i = 0; i < bands; i++) {
    const next = (i + 1) % rings.length
    const sides = Math.max(rings[i].points.length, rings[next].points.length)
    const offset = closed && next === 0 ? shift : 0
    const vertex = (ring: number, side: number) =>
      rings[ring].points.length === 1
        ? starts[ring]
        : starts[ring] + (((side % sides) + sides) % sides)
    const near = (side: number) => vertex(i, side)
    const far = (side: number) => vertex(next, side + offset)
    const spanAt = (side: number) => distance(pointAt(near(side)), pointAt(far(side)))

    // Hide the seam on the inside of the bend, or keep it in line where the tube is straight.
    let seam = 0
    for (let side = 1; side < sides; side++) {
      if (spanAt(side) < spanAt(seam) * 0.98) seam = side
    }

    const triangles: number[] = []
    for (let k = 0; k < sides; k++) {
      const side = seam + k
      const a = near(side)
      const b = near(side + 1)
      const c = far(side + 1)
      const d = far(side)
      if (a === b && c === d) continue
      if (a === b) triangles.push(push(a, c, d))
      else if (c === d) triangles.push(push(a, b, c))
      else if (distance(pointAt(a), pointAt(c)) <= distance(pointAt(b), pointAt(d))) {
        triangles.push(push(a, c, d), push(a, b, c))
      } else {
        triangles.push(push(a, b, d), push(b, c, d))
      }
    }
    pieces.push({ triangles, chain: true })
  }
  if (!closed) addCap(rings.length - 1, 1)
  return { positions, indices, pieces }
}

/** Unfolds the triangles of one piece, starting a new island wherever they no longer fit. */
function unrollPiece(
  faces: TriFace[],
  chain: boolean,
  minFoldAngle: number,
  maxIslandSize: number,
): SurfaceIsland[] {
  const islands: SurfaceIsland[] = []
  const attach = (island: SurfaceIsland, face: TriFace, parents: PlacedTri[]) =>
    parents.some((parent) => {
      const edge = parent.face.nbr.indexOf(face.id)
      return (
        edge !== -1 &&
        tryHinge(island, parent, edge, face, minFoldAngle, maxIslandSize) !== null
      )
    })

  let waiting = faces
  while (waiting.length > 0) {
    const [root, ...rest] = waiting
    const island = createIsland(placeTri(root, { cos: 1, sin: 0, tx: 0, ty: 0 }))
    islands.push(island)
    waiting = rest
    if (chain) {
      while (waiting.length > 0 && attach(island, waiting[0], island.tris.slice(-1))) {
        waiting = waiting.slice(1)
      }
    } else {
      for (let before = Infinity; waiting.length < before; ) {
        before = waiting.length
        waiting = waiting.filter((face) => !attach(island, face, [...island.tris]))
      }
    }
  }
  return islands
}

/**
 * Builds smooth-shaded curved shell buffers for Tube islands. Unlike `buildSurfaceBuffers`,
 * which extrudes every triangle as a separate flat prism, this interpolates vertex normals
 * across each band so curved cardboard strips render smoothly in 3D.
 */
function buildTubeBuffers(
  islands: SurfaceIsland[],
  netPositions: number[],
  axis: Axis,
  thickness: number,
  colorIslands: boolean,
): LayerBuffers {
  const [iu, iv, iw] = AXIS_ORDER[axis]
  const positions: number[] = []
  const normals: number[] = []
  const colors: number[] = []
  const outlines: number[] = []
  const solidEnds = [0]
  const outlineEnds = [0]
  const openEnds = [0]

  const pointAt = (v: number): Vec3 => [
    netPositions[v * 3],
    netPositions[v * 3 + 1],
    netPositions[v * 3 + 2],
  ]

  const pushVert = (p: Vec3, n: Vec3, c: Color) => {
    positions.push(p[iu], p[iv], p[iw])
    normals.push(n[iu], n[iv], n[iw])
    colors.push(c.r, c.g, c.b)
  }

  islands.forEach((island, islandIdx) => {
    const palette = colorIslands
      ? SURFACE_ISLAND_COLORS[islandIdx % SURFACE_ISLAND_COLORS.length]
      : { face: DEFAULT_FACE_COLOR, edge: DEFAULT_EDGE_COLOR }

    // Area-weighted smooth vertex normals within this island.
    const normalSum = new Map<number, Vec3>()
    for (const { face } of island.tris) {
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

    for (const { face } of island.tris) {
      const [a, b, c] = face.verts
      const pa = pointAt(a)
      const pb = pointAt(b)
      const pc = pointAt(c)
      const na = smoothNormal.get(a) ?? face.normal
      const nb = smoothNormal.get(b) ?? face.normal
      const nc = smoothNormal.get(c) ?? face.normal

      // Outer curved surface.
      pushVert(pa, na, palette.face)
      pushVert(pb, nb, palette.face)
      pushVert(pc, nc, palette.face)

      // Inner curved surface offset inward by `thickness`.
      const qa = add(pa, na, -thickness)
      const qb = add(pb, nb, -thickness)
      const qc = add(pc, nc, -thickness)
      const ina: Vec3 = [-na[0], -na[1], -na[2]]
      const inb: Vec3 = [-nb[0], -nb[1], -nb[2]]
      const inc: Vec3 = [-nc[0], -nc[1], -nc[2]]
      pushVert(qa, ina, palette.face)
      pushVert(qc, inc, palette.face)
      pushVert(qb, inb, palette.face)

      // Side walls and seam outlines along unhinged boundary edges.
      const edgeVerts: [number, number][] = [
        [a, b],
        [b, c],
        [c, a],
      ]
      for (let e = 0; e < 3; e++) {
        if (island.hingedEdges.has(`${face.id}:${e}`)) continue
        const [v0, v1] = edgeVerts[e]
        const p0 = pointAt(v0)
        const p1 = pointAt(v1)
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

    solidEnds.push(positions.length / 3)
    outlineEnds.push(outlines.length / 3)
    openEnds.push(0)
  })

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    outlines: new Float32Array(outlines),
    openLines: new Float32Array(0),
    solidEnds,
    outlineEnds,
    openEnds,
  }
}
