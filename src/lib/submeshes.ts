import { clipMeshByPlane } from './cropMesh'
import { AXIS_ORDER } from './sliceMesh'
import type { MeshData, PlaneSubmeshCut, SubmeshCut, SubmeshOptions } from './types'

/** Beyond this many separate bodies, the smallest are grouped into the last submesh. */
export const MAX_BODIES = 40

export interface Submesh {
  /** Stable path: "2" is the second body, "2.1" the first piece after splitting it. */
  id: string
  /** Letter shown to the user and used in part labels. */
  name: string
  mesh: MeshData
}

/** Finds the separate bodies of a mesh, then applies the user's splits in order. */
export function splitMesh(mesh: MeshData, cuts: SubmeshCut[]): Submesh[] {
  let pieces = findBodies(mesh).map((body, i) => ({ id: `${i + 1}`, mesh: body }))
  for (const cut of cuts) {
    pieces = pieces.flatMap((piece) => {
      if (piece.id !== cut.target) return [piece]
      if (cut.kind === 'outer') {
        const outer = stripInnerWalls(piece.mesh)
        return outer ? [{ id: `${piece.id}.1`, mesh: outer }] : [piece]
      }
      if (cut.kind === 'edges') {
        const parts = cutMeshByEdges(piece.mesh, cut.vertices, cut.closed)
        return parts
          ? parts.map((body, i) => ({ id: `${piece.id}.${i + 1}`, mesh: body }))
          : [piece]
      }
      const halves = cutMesh(piece.mesh, cut)
      return halves
        ? halves
            .flatMap((body) => findBodies(body))
            .map((body, i) => ({ id: `${piece.id}.${i + 1}`, mesh: body }))
        : [piece]
    })
  }
  return pieces.map((piece, i) => ({ ...piece, name: submeshName(i) }))
}

/** A, B, … Z, AA, AB, … */
export function submeshName(index: number): string {
  const last = String.fromCharCode(65 + (index % 26))
  return index < 26 ? last : submeshName(Math.floor(index / 26) - 1) + last
}

/** Pieces inherit the options of the submesh they were split from until they get their own. */
export function optionsFor(
  id: string,
  options: Record<string, SubmeshOptions>,
  fallback: SubmeshOptions,
): SubmeshOptions {
  for (let path = id; path; path = path.slice(0, Math.max(0, path.lastIndexOf('.')))) {
    if (Object.hasOwn(options, path)) return options[path]
  }
  return fallback
}

/** Position of a cut along its axis, in the mesh's own units. */
export function cutPlane(
  mesh: MeshData,
  { axis, position }: Pick<PlaneSubmeshCut, 'axis' | 'position'>,
): number {
  const w = AXIS_ORDER[axis][2]
  return mesh.min[w] + (mesh.max[w] - mesh.min[w]) * position
}

/** Cuts a mesh in two and caps both sides. Returns null when one side would be empty. */
function cutMesh(mesh: MeshData, cut: PlaneSubmeshCut): [MeshData, MeshData] | null {
  const w = AXIS_ORDER[cut.axis][2]
  const span = mesh.max[w] - mesh.min[w]
  let plane = cutPlane(mesh, cut)
  // Step off any vertices on the plane, since faces lying in it would confuse the caps.
  const tolerance = span * 1e-5
  const touches = () => {
    for (let i = w; i < mesh.positions.length; i += 3) {
      if (Math.abs(mesh.positions[i] - plane) < tolerance) return true
    }
    return false
  }
  for (let i = 0; i < 20 && touches(); i++) plane += tolerance * 2.5

  const below = clipMeshByPlane(mesh, cut.axis, plane, false)
  const above = clipMeshByPlane(mesh, cut.axis, plane, true)
  return below.indices.length > 0 && above.indices.length > 0 ? [below, above] : null
}

/** Splits a mesh into bodies that share no unblocked edges, largest first. */
export function findBodies(mesh: MeshData, blockedEdges?: ReadonlySet<number>): MeshData[] {
  const { indices, positions } = mesh
  const triangles = indices.length / 3
  const vertexCount = positions.length / 3
  const parent = Uint32Array.from({ length: triangles }, (_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }

  const owner = new Map<number, number>()
  for (let t = 0; t < triangles; t++) {
    for (let e = 0; e < 3; e++) {
      const a = indices[t * 3 + e]
      const b = indices[t * 3 + ((e + 1) % 3)]
      const key = Math.min(a, b) * vertexCount + Math.max(a, b)
      if (blockedEdges?.has(key)) continue
      const other = owner.get(key)
      if (other === undefined) owner.set(key, t)
      else parent[find(t)] = find(other)
    }
  }

  const groups = new Map<number, number[]>()
  for (let t = 0; t < triangles; t++) {
    const root = find(t)
    const group = groups.get(root)
    if (group) group.push(t)
    else groups.set(root, [t])
  }
  const sorted = [...groups.values()].sort((a, b) => b.length - a.length)
  if (sorted.length > MAX_BODIES) sorted.push(sorted.splice(MAX_BODIES - 1).flat())
  return sorted.map((group) => extract(mesh, group))
}

/** Copies some of a mesh's triangles into a mesh of their own. */
function extract({ positions, indices }: MeshData, triangles: number[]): MeshData {
  const remap = new Map<number, number>()
  const outPositions: number[] = []
  const outIndices = new Uint32Array(triangles.length * 3)
  const min: MeshData['min'] = [Infinity, Infinity, Infinity]
  const max: MeshData['max'] = [-Infinity, -Infinity, -Infinity]
  triangles.forEach((t, i) => {
    for (let corner = 0; corner < 3; corner++) {
      const source = indices[t * 3 + corner]
      let target = remap.get(source)
      if (target === undefined) {
        target = outPositions.length / 3
        remap.set(source, target)
        for (let k = 0; k < 3; k++) {
          const value = positions[source * 3 + k]
          outPositions.push(value)
          min[k] = Math.min(min[k], value)
          max[k] = Math.max(max[k], value)
        }
      }
      outIndices[i * 3 + corner] = target
    }
  })
  return { positions: new Float32Array(outPositions), indices: outIndices, min, max }
}

type Adjacency = Array<Array<{ to: number; dist: number }>>

function buildVertexAdjacency(mesh: MeshData): Adjacency {
  const { positions, indices } = mesh
  const vertexCount = positions.length / 3
  const adj: Adjacency = Array.from({ length: vertexCount }, () => [])
  const seen = new Set<number>()
  for (let t = 0; t < indices.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = indices[t + e]
      const b = indices[t + ((e + 1) % 3)]
      const key = Math.min(a, b) * vertexCount + Math.max(a, b)
      if (seen.has(key)) continue
      seen.add(key)
      const dx = positions[a * 3] - positions[b * 3]
      const dy = positions[a * 3 + 1] - positions[b * 3 + 1]
      const dz = positions[a * 3 + 2] - positions[b * 3 + 2]
      const dist = Math.hypot(dx, dy, dz)
      adj[a].push({ to: b, dist })
      adj[b].push({ to: a, dist })
    }
  }
  return adj
}

/** Shortest path of vertex indices along mesh edges from `start` to `end`, using Dijkstra. */
export function shortestEdgePath(
  mesh: MeshData,
  start: number,
  end: number,
  adj: Adjacency = buildVertexAdjacency(mesh),
): number[] {
  const vertexCount = mesh.positions.length / 3
  if (start < 0 || start >= vertexCount || end < 0 || end >= vertexCount) return []
  if (start === end) return [start]

  const dist = new Float64Array(vertexCount).fill(Infinity)
  const prev = new Int32Array(vertexCount).fill(-1)
  dist[start] = 0

  // Binary min-heap of [distance, vertex].
  const heapDist: number[] = [0]
  const heapNode: number[] = [start]
  const push = (d: number, node: number) => {
    let i = heapNode.length
    heapDist.push(d)
    heapNode.push(node)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (heapDist[p] <= d) break
      heapDist[i] = heapDist[p]
      heapNode[i] = heapNode[p]
      i = p
    }
    heapDist[i] = d
    heapNode[i] = node
  }
  const pop = (): [number, number] => {
    const topD = heapDist[0]
    const topN = heapNode[0]
    const lastD = heapDist.pop()!
    const lastN = heapNode.pop()!
    if (heapNode.length > 0) {
      let i = 0
      const len = heapNode.length
      while (true) {
        let best = i
        const l = i * 2 + 1
        const r = l + 1
        if (l < len && heapDist[l] < lastD) best = l
        if (r < len && heapDist[r] < (best === i ? lastD : heapDist[best])) best = r
        if (best === i) break
        heapDist[i] = heapDist[best]
        heapNode[i] = heapNode[best]
        i = best
      }
      heapDist[i] = lastD
      heapNode[i] = lastN
    }
    return [topD, topN]
  }

  while (heapNode.length > 0) {
    const [d, u] = pop()
    if (u === end) break
    if (d > dist[u]) continue
    for (const { to, dist: w } of adj[u]) {
      const nd = d + w
      if (nd < dist[to]) {
        dist[to] = nd
        prev[to] = u
        push(nd, to)
      }
    }
  }

  if (prev[end] === -1) return []
  const path: number[] = []
  for (let cur = end; cur !== -1; cur = prev[cur]) path.push(cur)
  path.reverse()
  return path
}

/**
 * Expands ordered anchor vertices into a continuous vertex path along mesh edges.
 * When `closed` is true and at least 3 vertices are given, connects the last vertex back to the first.
 */
export function resolveEdgeCutPath(mesh: MeshData, vertices: number[], closed: boolean): number[] {
  if (vertices.length === 0) return []
  if (vertices.length === 1) return [vertices[0]]
  const adj = buildVertexAdjacency(mesh)
  const full: number[] = []
  const appendSegment = (from: number, to: number) => {
    const seg = shortestEdgePath(mesh, from, to, adj)
    if (seg.length === 0) return
    if (full.length === 0) full.push(...seg)
    else full.push(...seg.slice(1))
  }
  for (let i = 0; i < vertices.length - 1; i++) {
    appendSegment(vertices[i], vertices[i + 1])
  }
  if (closed && vertices.length >= 3) {
    appendSegment(vertices[vertices.length - 1], vertices[0])
    return longestSimpleLoop(mesh, full)
  }
  return full
}

/**
 * Shortest paths between neighbouring anchors can overlap or cross, leaving spurs and tiny
 * pinched-off loops. Breaks a closed path into simple loops and keeps the longest one.
 */
function longestSimpleLoop({ positions }: MeshData, path: number[]): number[] {
  if (path.length < 2 || path[0] !== path[path.length - 1]) return path
  const lengthOf = (loop: number[]) => {
    let total = 0
    for (let i = 1; i < loop.length; i++) {
      const a = loop[i - 1] * 3
      const b = loop[i] * 3
      total += Math.hypot(
        positions[a] - positions[b],
        positions[a + 1] - positions[b + 1],
        positions[a + 2] - positions[b + 2],
      )
    }
    return total
  }
  const stack: number[] = []
  const indexOf = new Map<number, number>()
  let best: number[] | null = null
  let bestLength = -1
  for (const vertex of path) {
    const start = indexOf.get(vertex)
    if (start === undefined) {
      indexOf.set(vertex, stack.length)
      stack.push(vertex)
      continue
    }
    const loop = [...stack.slice(start), vertex]
    for (const dropped of stack.splice(start + 1)) indexOf.delete(dropped)
    // Going out and back along one edge encloses nothing.
    if (loop.length < 4) continue
    const length = lengthOf(loop)
    if (length > bestLength) {
      best = loop
      bestLength = length
    }
  }
  return best ?? path
}

/** Why an edge cut failed to separate its mesh, when it does. */
export type EdgeCutFailure =
  | 'too-short'
  | 'open-ends'
  | 'self-touching'
  | 'boundary-edges'
  | 'non-separating'

export interface EdgeCutDiagnosis {
  /** Resulting pieces (largest first), or null when the cut does not separate the mesh. */
  parts: MeshData[] | null
  /** Expanded path vertices, including shortest-path intermediates between anchors. */
  pathLength: number
  /** Distinct mesh edges the path blocks. */
  blockedEdges: number
  /** Blocked edges that lie on a rim/hole boundary, where no second triangle exists to separate. */
  boundaryBlockedEdges: number
  /** Path vertices visited more than once (the final repeat of a closed path excluded). */
  repeatedVertices: number
  /** Whether the path's first/last vertices lie on a boundary edge; null when the path is too short. */
  endpointsOnBoundary: [boolean, boolean] | null
  reason: EdgeCutFailure | null
}

/**
 * Splits a mesh along surface edges defined by anchor vertices and, when that
 * fails, reports the most specific reason. Returns the resulting pieces
 * (largest first), or null in `parts` if the edges do not separate the mesh.
 */
export function analyzeEdgeCut(
  mesh: MeshData,
  vertices: number[],
  closed: boolean,
): EdgeCutDiagnosis {
  const path = resolveEdgeCutPath(mesh, vertices, closed)
  const diagnosis = (
    parts: MeshData[] | null,
    overrides: Partial<EdgeCutDiagnosis> = {},
  ): EdgeCutDiagnosis => ({
    parts,
    pathLength: path.length,
    blockedEdges: 0,
    boundaryBlockedEdges: 0,
    repeatedVertices: 0,
    endpointsOnBoundary: null,
    reason: parts ? null : 'too-short',
    ...overrides,
  })
  if (path.length < 2) return diagnosis(null)

  const vertexCount = mesh.positions.length / 3
  const edgeKey = (a: number, b: number) => Math.min(a, b) * vertexCount + Math.max(a, b)
  const blocked = new Set<number>()
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i]
    const b = path[i + 1]
    if (a === b) continue
    blocked.add(edgeKey(a, b))
  }
  if (blocked.size === 0) return diagnosis(null)

  // Edge incidence counts every edge, so boundary edges (one triangle) and
  // their vertices can be identified next to the blocked ones.
  const edgeCounts = new Map<number, number>()
  for (let t = 0; t < mesh.indices.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const key = edgeKey(mesh.indices[t + e], mesh.indices[t + ((e + 1) % 3)])
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1)
    }
  }
  const boundaryVertices = new Set<number>()
  let boundaryBlockedEdges = 0
  for (let t = 0; t < mesh.indices.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = mesh.indices[t + e]
      const b = mesh.indices[t + ((e + 1) % 3)]
      const key = edgeKey(a, b)
      if (edgeCounts.get(key) !== 1) continue
      boundaryVertices.add(a)
      boundaryVertices.add(b)
      if (blocked.has(key)) boundaryBlockedEdges++
    }
  }

  const cycle =
    closed && path[0] === path.at(-1) ? path.slice(0, -1) : path
  const seen = new Set<number>()
  let repeatedVertices = 0
  for (const vertex of cycle) {
    if (seen.has(vertex)) repeatedVertices++
    else seen.add(vertex)
  }

  const endpointsOnBoundary: [boolean, boolean] = [
    boundaryVertices.has(path[0]),
    boundaryVertices.has(path.at(-1)!),
  ]
  const bodies = findBodies(mesh, blocked)
  const parts = bodies.length >= 2 ? bodies : null
  if (parts) {
    return diagnosis(parts, { blockedEdges: blocked.size, boundaryBlockedEdges, repeatedVertices, endpointsOnBoundary })
  }
  const reason: EdgeCutFailure =
    !closed && !(endpointsOnBoundary[0] && endpointsOnBoundary[1])
      ? 'open-ends'
      : repeatedVertices > 0
        ? 'self-touching'
        : boundaryBlockedEdges > 0
          ? 'boundary-edges'
          : 'non-separating'
  return diagnosis(null, {
    blockedEdges: blocked.size,
    boundaryBlockedEdges,
    repeatedVertices,
    endpointsOnBoundary,
    reason,
  })
}

/**
 * Strips inward-facing triangles (such as the inner wall of a thickened shell
 * like a 3D-printable helmet) and returns the largest remaining outer surface,
 * or null if no inner triangles were found.
 */
export function stripInnerWalls(mesh: MeshData): MeshData | null {
  const { positions, indices, min, max } = mesh
  const cx = (min[0] + max[0]) / 2
  const cy = (min[1] + max[1]) / 2
  const cz = (min[2] + max[2]) / 2
  const kept: number[] = []
  const triangles = indices.length / 3
  for (let t = 0; t < triangles; t++) {
    const a = indices[t * 3] * 3
    const b = indices[t * 3 + 1] * 3
    const c = indices[t * 3 + 2] * 3
    const ax = positions[a]
    const ay = positions[a + 1]
    const az = positions[a + 2]
    const abx = positions[b] - ax
    const aby = positions[b + 1] - ay
    const abz = positions[b + 2] - az
    const acx = positions[c] - ax
    const acy = positions[c + 1] - ay
    const acz = positions[c + 2] - az
    const nx = aby * acz - abz * acy
    const ny = abz * acx - abx * acz
    const nz = abx * acy - aby * acx
    const nLen = Math.hypot(nx, ny, nz)
    if (nLen === 0) continue
    const rx = (ax + positions[b] + positions[c]) / 3 - cx
    const ry = (ay + positions[b + 1] + positions[c + 1]) / 3 - cy
    const rz = (az + positions[b + 2] + positions[c + 2]) / 3 - cz
    const rLen = Math.hypot(rx, ry, rz)
    if (rLen === 0 || (nx * rx + ny * ry + nz * rz) / (nLen * rLen) >= -0.15) {
      kept.push(t)
    }
  }
  if (kept.length === 0 || kept.length === triangles) return null
  const bodies = findBodies(extract(mesh, kept))
  return bodies[0] ?? null
}

/**
 * Splits a mesh along surface edges defined by anchor vertices.
 * Returns the resulting pieces (largest first), or null if the edges do not separate the mesh.
 */
export function cutMeshByEdges(
  mesh: MeshData,
  vertices: number[],
  closed: boolean,
): MeshData[] | null {
  return analyzeEdgeCut(mesh, vertices, closed).parts
}
