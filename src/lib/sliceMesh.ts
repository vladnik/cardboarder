import type { Axis, Contour, MeshData, SliceLayer, SliceParams } from './types'

export const MAX_LAYERS = 500

/**
 * Component order [u, v, w] for each slice axis, where w is the slice axis.
 * All orders are cyclic, so (u, v, w) stays right-handed.
 */
export const AXIS_ORDER: Record<Axis, [number, number, number]> = {
  x: [1, 2, 0],
  y: [2, 0, 1],
  z: [0, 1, 2],
}

export function countLayers(height: number, thickness: number): number {
  // The tolerance stops float noise from adding a layer (e.g. 0.9 / 0.3).
  return Math.ceil(height / thickness - 1e-5)
}

interface LayerGraph {
  nodeByEdge: Map<number, number>
  points: number[]
  /** Node pairs: [a0, b0, a1, b1, ...] */
  segments: number[]
}

export function sliceMesh(mesh: MeshData, { axis, thickness, scale }: SliceParams): SliceLayer[] {
  if (!(thickness > 0) || !(scale > 0)) throw new Error('Thickness and scale must be positive.')

  const w = AXIS_ORDER[axis][2]
  const base = mesh.min[w] * scale
  const top = mesh.max[w] * scale
  const count = countLayers(top - base, thickness)
  if (count < 1) throw new Error(`The model is flat along ${axis.toUpperCase()}. Try another axis.`)
  if (count > MAX_LAYERS) {
    throw new Error(
      `That would need ${count.toLocaleString('en-US')} layers (limit ${MAX_LAYERS}). ` +
        'Check the units or use thicker cardboard.',
    )
  }

  // Sample each layer in the middle of the material it covers. The last layer may be
  // only partly filled, so its plane is centred on what remains, not on the full sheet.
  const planes = Array.from({ length: count }, (_, i) => {
    const bottom = base + i * thickness
    return (bottom + Math.min(bottom + thickness, top)) / 2
  })
  return slicePlanes(mesh, axis, scale, planes).map((contours, i) => ({
    bottom: base + i * thickness,
    plane: planes[i],
    ...contours,
  }))
}

/** Cuts the mesh at each height along the axis. Planes are in mm, in ascending order. */
export function slicePlanes(
  mesh: MeshData,
  axis: Axis,
  scale: number,
  planes: number[],
): { closed: Contour[]; open: Contour[] }[] {
  const [u, v, w] = AXIS_ORDER[axis]
  const graphs: LayerGraph[] = planes.map(() => ({
    nodeByEdge: new Map(),
    points: [],
    segments: [],
  }))

  const { positions, indices } = mesh
  const vertexCount = positions.length / 3
  const heightOf = (vertex: number) => positions[vertex * 3 + w] * scale

  const nodeFor = (graph: LayerGraph, plane: number, a: number, b: number): number => {
    // Order the endpoints so both triangles sharing an edge get the same node.
    const lo = Math.min(a, b)
    const hi = Math.max(a, b)
    const key = lo * vertexCount + hi
    let node = graph.nodeByEdge.get(key)
    if (node === undefined) {
      node = graph.points.length / 2
      const t = (plane - heightOf(lo)) / (heightOf(hi) - heightOf(lo))
      for (const component of [u, v]) {
        const from = positions[lo * 3 + component] * scale
        const to = positions[hi * 3 + component] * scale
        graph.points.push(from + (to - from) * t)
      }
      graph.nodeByEdge.set(key, node)
    }
    return node
  }

  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]
    const b = indices[i + 1]
    const c = indices[i + 2]
    const ha = heightOf(a)
    const hb = heightOf(b)
    const hc = heightOf(c)
    const low = Math.min(ha, hb, hc)
    const high = Math.max(ha, hb, hc)

    for (let layer = firstAbove(planes, low); layer < planes.length && planes[layer] <= high; layer++) {
      const plane = planes[layer]

      // A vertex on the plane counts as above it, so exactly two edges always cross.
      const aboveA = ha >= plane
      const aboveB = hb >= plane
      const aboveC = hc >= plane
      const graph = graphs[layer]
      if (aboveA !== aboveB) graph.segments.push(nodeFor(graph, plane, a, b))
      if (aboveB !== aboveC) graph.segments.push(nodeFor(graph, plane, b, c))
      if (aboveC !== aboveA) graph.segments.push(nodeFor(graph, plane, c, a))
    }
  }

  return graphs.map(traceContours)
}

/** Index of the first plane strictly above the height. */
function firstAbove(planes: number[], height: number): number {
  let from = 0
  let to = planes.length
  while (from < to) {
    const middle = (from + to) >> 1
    if (planes[middle] > height) to = middle
    else from = middle + 1
  }
  return from
}

function traceContours({ points, segments }: LayerGraph): { closed: Contour[]; open: Contour[] } {
  const neighbours: number[][] = Array.from({ length: points.length / 2 }, () => [])
  for (let i = 0; i < segments.length; i += 2) {
    neighbours[segments[i]].push(i / 2)
    neighbours[segments[i + 1]].push(i / 2)
  }
  const used = new Uint8Array(segments.length / 2)

  const nextSegment = (node: number): number | undefined => {
    const list = neighbours[node]
    while (list.length > 0 && used[list[list.length - 1]]) list.pop()
    return list.pop()
  }

  const walk = (start: number): number[] => {
    const path = [start]
    let node = start
    for (let s = nextSegment(node); s !== undefined; s = nextSegment(node)) {
      used[s] = 1
      node = segments[s * 2] === node ? segments[s * 2 + 1] : segments[s * 2]
      path.push(node)
      if (node === start) break
    }
    return path
  }

  const closed: Contour[] = []
  const open: Contour[] = []
  const collect = (start: number) => {
    const path = walk(start)
    if (path.length < 2) return
    if (path[0] === path[path.length - 1]) {
      const contour = simplify(path.slice(0, -1).flatMap((n) => [points[n * 2], points[n * 2 + 1]]))
      if (contour.length >= 6) closed.push(contour)
    } else {
      open.push(path.flatMap((n) => [points[n * 2], points[n * 2 + 1]]))
    }
  }

  // Open chains must start at a loose end, so trace those before any loops.
  const looseEnds = neighbours.flatMap((list, node) => (list.length % 2 === 1 ? [node] : []))
  looseEnds.forEach(collect)
  for (let s = 0; s < used.length; s++) {
    while (!used[s]) collect(segments[s * 2])
  }
  return { closed, open }
}

/** Drops repeated and collinear points from a closed contour. */
function simplify(contour: Contour): Contour {
  let extent = 0
  for (let i = 2; i < contour.length; i += 2) {
    extent = Math.max(
      extent,
      Math.abs(contour[i] - contour[0]),
      Math.abs(contour[i + 1] - contour[1]),
    )
  }
  const epsilon = extent * 1e-7

  const distinct: number[] = []
  for (let i = 0; i < contour.length; i += 2) {
    const n = distinct.length
    const isRepeat =
      n > 0 && Math.hypot(contour[i] - distinct[n - 2], contour[i + 1] - distinct[n - 1]) <= epsilon
    if (!isRepeat) distinct.push(contour[i], contour[i + 1])
  }
  while (
    distinct.length > 2 &&
    Math.hypot(distinct[0] - distinct.at(-2)!, distinct[1] - distinct.at(-1)!) <= epsilon
  ) {
    distinct.length -= 2
  }

  const out: number[] = []
  const n = distinct.length
  for (let i = 0; i < n; i += 2) {
    // Compare against the last point kept, so slow curves are not flattened away.
    const px = out.length ? out[out.length - 2] : distinct[(i - 2 + n) % n]
    const py = out.length ? out[out.length - 1] : distinct[(i - 1 + n) % n]
    const x = distinct[i]
    const y = distinct[i + 1]
    const nx = distinct[(i + 2) % n]
    const ny = distinct[(i + 3) % n]
    const cross = (x - px) * (ny - y) - (y - py) * (nx - x)
    const span = Math.hypot(nx - px, ny - py)
    if (Math.abs(cross) > epsilon * Math.max(span, epsilon)) out.push(x, y)
  }
  return out
}
