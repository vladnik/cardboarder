import type { MeshData, MeshHealth } from './types'

/** Maximum boundary loop length to automatically patch as a hole. */
const MAX_HOLE_LOOP = 64

/**
 * Checks a welded triangle mesh for common non-manifold issues and applies basic repairs:
 * 1. Drops duplicate triangles.
 * 2. Makes triangle winding consistent across shared edges and flips inside-out closed shells.
 * 3. Fills simple closed hole loops (missing faces) on 3D shells.
 * 4. Reports remaining boundary (open) and non-manifold edges.
 */
export function repairMesh(mesh: MeshData): MeshData {
  const { positions, min, max } = mesh
  const vertexCount = positions.length / 3

  // 1. Deduplicate triangles by sorted vertex triple.
  const seenTriangles = new Set<string>()
  const tris: number[] = []
  let duplicatesRemoved = 0
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = mesh.indices[i]
    const b = mesh.indices[i + 1]
    const c = mesh.indices[i + 2]
    const key = triangleKey(a, b, c)
    if (seenTriangles.has(key)) {
      duplicatesRemoved++
      continue
    }
    seenTriangles.add(key)
    tris.push(a, b, c)
  }

  // 2. Consistent winding per connected component + outward orientation for closed shells.
  const facesFlipped = orientTriangles(positions, tris, vertexCount)

  // 3. Fill simple closed hole loops.
  const holesFilled = fillHoles(tris, seenTriangles, vertexCount)

  // 4. Re-orient if holes were filled (a previously open shell may now be closed).
  const extraFlipped = holesFilled > 0 ? orientTriangles(positions, tris, vertexCount) : 0

  // 5. Final manifoldness check.
  const { boundaryEdges, nonManifoldEdges } = countEdgeHealth(tris, vertexCount)
  const health: MeshHealth = {
    watertight: boundaryEdges === 0 && nonManifoldEdges === 0,
    boundaryEdges,
    nonManifoldEdges,
    duplicatesRemoved,
    holesFilled,
    facesFlipped: facesFlipped + extraFlipped,
  }

  return {
    positions,
    indices: new Uint32Array(tris),
    min,
    max,
    health,
    ...(mesh.originalTriangleCount !== undefined
      ? { originalTriangleCount: mesh.originalTriangleCount }
      : {}),
  }
}

function triangleKey(a: number, b: number, c: number): string {
  if (a > b) [a, b] = [b, a]
  if (b > c) [b, c] = [c, b]
  if (a > b) [a, b] = [b, a]
  return `${a},${b},${c}`
}

function edgeKey(a: number, b: number, vertexCount: number): number {
  return a < b ? a * vertexCount + b : b * vertexCount + a
}

function countEdgeHealth(tris: number[], vertexCount: number) {
  const counts = new Map<number, number>()
  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i]
    const b = tris[i + 1]
    const c = tris[i + 2]
    for (const key of [
      edgeKey(a, b, vertexCount),
      edgeKey(b, c, vertexCount),
      edgeKey(c, a, vertexCount),
    ]) {
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  let boundaryEdges = 0
  let nonManifoldEdges = 0
  for (const count of counts.values()) {
    if (count === 1) boundaryEdges++
    else if (count > 2) nonManifoldEdges++
  }
  return { boundaryEdges, nonManifoldEdges }
}

/**
 * Propagates consistent winding across manifold edges and flips any closed component
 * with negative signed volume so normals point outward.
 */
function orientTriangles(positions: Float32Array, tris: number[], vertexCount: number): number {
  const triCount = tris.length / 3
  if (triCount === 0) return 0

  // Map undirected edge -> list of (triIndex, dir) where dir is +1 if (lo -> hi) else -1.
  const edgeMap = new Map<number, { tri: number; dir: number }[]>()
  for (let t = 0; t < triCount; t++) {
    const a = tris[t * 3]
    const b = tris[t * 3 + 1]
    const c = tris[t * 3 + 2]
    const edges: [number, number][] = [
      [a, b],
      [b, c],
      [c, a],
    ]
    for (const [u, v] of edges) {
      const key = edgeKey(u, v, vertexCount)
      const dir = u < v ? 1 : -1
      let list = edgeMap.get(key)
      if (!list) {
        list = []
        edgeMap.set(key, list)
      }
      list.push({ tri: t, dir })
    }
  }

  // Adjacency across manifold (2-triangle) edges only.
  const neighbors: { tri: number; sameDir: boolean }[][] = Array.from(
    { length: triCount },
    () => [],
  )
  const hasBoundary = new Uint8Array(triCount)
  for (const list of edgeMap.values()) {
    if (list.length === 1) {
      hasBoundary[list[0].tri] = 1
    } else if (list.length === 2) {
      const [e0, e1] = list
      const sameDir = e0.dir === e1.dir
      neighbors[e0.tri].push({ tri: e1.tri, sameDir })
      neighbors[e1.tri].push({ tri: e0.tri, sameDir })
    }
  }

  const visited = new Uint8Array(triCount)
  const flipped = new Uint8Array(triCount)

  for (let start = 0; start < triCount; start++) {
    if (visited[start]) continue
    const component: number[] = [start]
    visited[start] = 1
    let closed = !hasBoundary[start]

    for (let head = 0; head < component.length; head++) {
      const current = component[head]
      for (const { tri: next, sameDir } of neighbors[current]) {
        if (visited[next]) continue
        visited[next] = 1
        if (hasBoundary[next]) closed = false
        // In a consistently oriented mesh, adjacent triangles traverse their shared edge
        // in opposite directions. Flip `next` if it currently matches `current`.
        const shouldFlip = sameDir ? !flipped[current] : Boolean(flipped[current])
        if (shouldFlip) flipped[next] = 1
        component.push(next)
      }
    }

    // Apply local flips first, then check signed volume for closed components.
    for (const t of component) {
      if (flipped[t]) swapTriangle(tris, t)
    }

    if (closed && signedVolume(positions, tris, component) < 0) {
      for (const t of component) {
        swapTriangle(tris, t)
        flipped[t] = flipped[t] ? 0 : 1
      }
    }
  }

  let totalFlipped = 0
  for (let t = 0; t < triCount; t++) totalFlipped += flipped[t]
  return totalFlipped
}

function swapTriangle(tris: number[], t: number) {
  const i = t * 3
  const tmp = tris[i + 1]
  tris[i + 1] = tris[i + 2]
  tris[i + 2] = tmp
}

function signedVolume(positions: Float32Array, tris: number[], component: number[]): number {
  let volume6 = 0
  for (const t of component) {
    const a = tris[t * 3] * 3
    const b = tris[t * 3 + 1] * 3
    const c = tris[t * 3 + 2] * 3
    const ax = positions[a]
    const ay = positions[a + 1]
    const az = positions[a + 2]
    const bx = positions[b]
    const by = positions[b + 1]
    const bz = positions[b + 2]
    const cx = positions[c]
    const cy = positions[c + 1]
    const cz = positions[c + 2]
    volume6 +=
      ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)
  }
  return volume6 / 6
}

/**
 * Finds simple closed loops of boundary edges and patches them with fan triangles.
 * Skips flat 1-2 triangle open sheets so we don't turn open planes into double-sided pancakes.
 */
function fillHoles(tris: number[], seenTriangles: Set<string>, vertexCount: number): number {
  const edgeOwner = new Map<number, { u: number; v: number; tri: number; count: number }>()
  for (let t = 0; t < tris.length / 3; t++) {
    const a = tris[t * 3]
    const b = tris[t * 3 + 1]
    const c = tris[t * 3 + 2]
    const edges: [number, number][] = [
      [a, b],
      [b, c],
      [c, a],
    ]
    for (const [u, v] of edges) {
      const key = edgeKey(u, v, vertexCount)
      const entry = edgeOwner.get(key)
      if (!entry) edgeOwner.set(key, { u, v, tri: t, count: 1 })
      else entry.count++
    }
  }

  // Boundary edges in reverse orientation (v -> u) trace the hole with outward winding.
  const nextByVertex = new Map<number, { to: number; tri: number }[]>()
  for (const entry of edgeOwner.values()) {
    if (entry.count !== 1) continue
    let list = nextByVertex.get(entry.v)
    if (!list) {
      list = []
      nextByVertex.set(entry.v, list)
    }
    list.push({ to: entry.u, tri: entry.tri })
  }

  const visited = new Set<number>()
  let holesFilled = 0

  for (const start of nextByVertex.keys()) {
    if (visited.has(start)) continue
    const loop: number[] = []
    const adjacentTris = new Set<number>()
    let current = start
    let valid = true

    while (!visited.has(current)) {
      const outs = nextByVertex.get(current)
      if (!outs || outs.length !== 1) {
        valid = false
        break
      }
      visited.add(current)
      loop.push(current)
      adjacentTris.add(outs[0].tri)
      current = outs[0].to
      if (loop.length > MAX_HOLE_LOOP) {
        valid = false
        break
      }
    }

    if (!valid || current !== start || loop.length < 3 || adjacentTris.size < 3) continue

    // Build fan triangles from loop[0] and verify none duplicate existing faces.
    const candidates: [number, number, number][] = []
    let duplicates = false
    for (let i = 1; i + 1 < loop.length; i++) {
      const tri: [number, number, number] = [loop[0], loop[i], loop[i + 1]]
      if (seenTriangles.has(triangleKey(tri[0], tri[1], tri[2]))) {
        duplicates = true
        break
      }
      candidates.push(tri)
    }
    if (duplicates) continue

    for (const [a, b, c] of candidates) {
      seenTriangles.add(triangleKey(a, b, c))
      tris.push(a, b, c)
    }
    holesFilled++
  }

  return holesFilled
}
