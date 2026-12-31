import { cross, dot, normalize, type Vec3 } from './surface'

/** Spine step as a fraction of the local tube radius. */
const STEP = 0.25
const MAX_STEPS = 4000
/** A section this many times larger than the previous one means the tube ran into something else. */
const MAX_AREA_JUMP = 1.6
/**
 * Share of the measured change in direction to apply at each step. Following it fully is the
 * most accurate, but a tilted plane also shifts the centroid sideways, so on a very tight bend
 * the path swings wider with every step. Turning less per step keeps those stable.
 */
const TURN_RATES = [1, 0.6]
/** A trace is trusted when the volume it sweeps is this close to the model's own. */
const VOLUME_TOLERANCE = 0.1
const SEED_TRIANGLES = 24
/** How many starting points to try before settling for the best trace. */
const MAX_SEEDS = 3
/** Flat ends may lean up to 60° from square. */
const MIN_END_FACING = 0.5
const SEED_ANGLES = 12
const SMOOTHING_PASSES = 4

export interface Section {
  /** Area centroid of the outline. */
  center: Vec3
  area: number
  perimeter: number
  /** Mean lean of the walls against the cutting direction: 0 for a square cut through a tube. */
  slant: number
  /** Outline points, counter-clockwise around the cutting plane's normal. */
  points: Vec3[]
}

export interface SpineSample {
  point: Vec3
  tangent: Vec3
  /** Distance from the start of the spine. */
  distance: number
}

export interface Spine {
  /** Evenly spaced samples. A closed spine does not repeat its first sample. */
  samples: SpineSample[]
  closed: boolean
  /** Outward normals of flat end faces at the start and end, where there are any. */
  endFaces: [Vec3 | null, Vec3 | null]
  length: number
  /** Volume swept by the sections along the spine, as a share of the model's volume. */
  coverage: number
}

export const add = (a: Vec3, b: Vec3, scale = 1): Vec3 => [
  a[0] + b[0] * scale,
  a[1] + b[1] * scale,
  a[2] + b[2] * scale,
]
export const subtract = (a: Vec3, b: Vec3): Vec3 => add(a, b, -1)
export const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
export const sectionRadius = (section: Section) => Math.sqrt(section.area / Math.PI)

/** Any unit vector orthogonal to `n`. */
export function orthogonal(n: Vec3): Vec3 {
  const [x, y, z] = n.map(Math.abs)
  return normalize(cross(n, x <= y && x <= z ? [1, 0, 0] : y <= z ? [0, 1, 0] : [0, 0, 1]))
}

/**
 * Cuts the mesh with the plane through `origin` and returns the outline of the tube around
 * `origin`, ignoring other places where the same plane crosses the model.
 */
export function cutSection(
  positions: Float64Array,
  indices: Uint32Array,
  origin: Vec3,
  normal: Vec3,
): Section | null {
  const vertexCount = positions.length / 3
  const heights = new Float64Array(vertexCount)
  const offset = dot(origin, normal)
  for (let i = 0; i < vertexCount; i++) {
    heights[i] =
      positions[i * 3] * normal[0] +
      positions[i * 3 + 1] * normal[1] +
      positions[i * 3 + 2] * normal[2] -
      offset
  }

  const nodes = new Map<number, number>()
  const points: Vec3[] = []
  const links: number[][] = []
  const slants: number[] = []
  const nodeFor = (a: number, b: number): number => {
    const lo = Math.min(a, b)
    const hi = Math.max(a, b)
    const key = lo * vertexCount + hi
    let node = nodes.get(key)
    if (node === undefined) {
      node = points.length
      const t = heights[lo] / (heights[lo] - heights[hi])
      points.push([
        positions[lo * 3] + (positions[hi * 3] - positions[lo * 3]) * t,
        positions[lo * 3 + 1] + (positions[hi * 3 + 1] - positions[lo * 3 + 1]) * t,
        positions[lo * 3 + 2] + (positions[hi * 3 + 2] - positions[lo * 3 + 2]) * t,
      ])
      links.push([])
      slants.push(0)
      nodes.set(key, node)
    }
    return node
  }

  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]
    const b = indices[i + 1]
    const c = indices[i + 2]
    // A vertex on the plane counts as above it, so exactly two edges always cross.
    const aboveA = heights[a] >= 0
    const aboveB = heights[b] >= 0
    const aboveC = heights[c] >= 0
    if (aboveA === aboveB && aboveB === aboveC) continue
    const ends: number[] = []
    if (aboveA !== aboveB) ends.push(nodeFor(a, b))
    if (aboveB !== aboveC) ends.push(nodeFor(b, c))
    if (aboveC !== aboveA) ends.push(nodeFor(c, a))
    const at = (vertex: number): Vec3 => [
      positions[vertex * 3],
      positions[vertex * 3 + 1],
      positions[vertex * 3 + 2],
    ]
    const facing = normalize(cross(subtract(at(b), at(a)), subtract(at(c), at(a))))
    slants[ends[0]] += Math.abs(dot(facing, normal)) * distance(points[ends[0]], points[ends[1]])
    links[ends[0]].push(ends[1])
    links[ends[1]].push(ends[0])
  }

  const u = orthogonal(normal)
  const v = cross(normal, u)
  const visited = new Uint8Array(points.length)
  let best: Section | null = null
  let bestEncloses = false
  let bestDistance = Infinity

  for (let start = 0; start < points.length; start++) {
    if (visited[start]) continue
    const loop: number[] = []
    let node: number | undefined = start
    while (node !== undefined) {
      visited[node] = 1
      loop.push(node)
      node = links[node].find((next) => !visited[next])
    }
    // Chains that do not return to their start come from gaps in the mesh.
    if (loop.length < 3 || !links[loop[loop.length - 1]].includes(start)) continue

    let doubleArea = 0
    let momentX = 0
    let momentY = 0
    let perimeter = 0
    let encloses = false
    const flat = loop.map((index): [number, number] => {
      const relative = subtract(points[index], origin)
      return [dot(relative, u), dot(relative, v)]
    })
    for (let i = 0; i < flat.length; i++) {
      const [x1, y1] = flat[i]
      const [x2, y2] = flat[(i + 1) % flat.length]
      const w = x1 * y2 - x2 * y1
      doubleArea += w
      momentX += (x1 + x2) * w
      momentY += (y1 + y2) * w
      perimeter += Math.hypot(x2 - x1, y2 - y1)
      if (y1 > 0 !== y2 > 0 && x1 + ((x2 - x1) * -y1) / (y2 - y1) > 0) encloses = !encloses
    }
    const area = Math.abs(doubleArea) / 2
    if (area < 1e-9) continue
    const cx = momentX / (3 * doubleArea)
    const cy = momentY / (3 * doubleArea)
    const away = Math.hypot(cx, cy)
    if (!encloses && away > Math.sqrt(area / Math.PI)) continue

    // The outermost enclosing outline wins, so hollow pipes follow their outside wall.
    const better: boolean =
      best === null ||
      (encloses !== bestEncloses
        ? encloses
        : encloses
          ? area > best.area
          : away < bestDistance)
    if (!better) continue
    const outline = loop.map((index) => points[index])
    best = {
      center: add(add(origin, u, cx), v, cy),
      area,
      perimeter,
      slant: loop.reduce((sum, index) => sum + slants[index], 0) / perimeter,
      points: doubleArea > 0 ? outline : outline.reverse(),
    }
    bestEncloses = encloses
    bestDistance = away
  }
  return best
}

/** The nearest triangle from `origin` along `direction`, with its index offset and distance. */
function castRay(
  positions: Float64Array,
  indices: Uint32Array,
  origin: Vec3,
  direction: Vec3,
  skip = -1,
): { triangle: number; depth: number } | null {
  let nearest = Infinity
  let triangle = -1
  const at = (vertex: number): Vec3 => [
    positions[vertex * 3],
    positions[vertex * 3 + 1],
    positions[vertex * 3 + 2],
  ]
  for (let i = 0; i < indices.length; i += 3) {
    if (i === skip) continue
    const a = at(indices[i])
    const e1 = subtract(at(indices[i + 1]), a)
    const e2 = subtract(at(indices[i + 2]), a)
    const p = cross(direction, e2)
    const det = dot(e1, p)
    if (Math.abs(det) < 1e-12) continue
    const s = subtract(origin, a)
    const su = dot(s, p) / det
    if (su < 0 || su > 1) continue
    const q = cross(s, e1)
    const sv = dot(direction, q) / det
    if (sv < 0 || su + sv > 1) continue
    const t = dot(e2, q) / det
    if (t > 1e-6 && t < nearest) {
      nearest = t
      triangle = i
    }
  }
  return triangle === -1 ? null : { triangle, depth: nearest }
}

/**
 * Finds round, compact cross-sections among a spread of triangles, and the tube direction at
 * each, most promising first.
 */
function findSeeds(positions: Float64Array, indices: Uint32Array): Station[] {
  const seeds: { station: Station; score: number }[] = []
  const triangles = indices.length / 3
  const count = Math.min(SEED_TRIANGLES, triangles)
  for (let k = 0; k < count; k++) {
    const i = Math.floor(((k + 0.5) * triangles) / count) * 3
    const [a, b, c] = [0, 1, 2].map((corner): Vec3 => {
      const vertex = indices[i + corner] * 3
      return [positions[vertex], positions[vertex + 1], positions[vertex + 2]]
    })
    const area = cross(subtract(b, a), subtract(c, a))
    if (Math.hypot(...area) < 1e-10) continue
    const inward = normalize([-area[0], -area[1], -area[2]])
    const surface: Vec3 = [
      (a[0] + b[0] + c[0]) / 3,
      (a[1] + b[1] + c[1]) / 3,
      (a[2] + b[2] + c[2]) / 3,
    ]
    const hit = castRay(positions, indices, surface, inward, i)
    if (!hit) continue
    const middle = add(surface, inward, hit.depth / 2)

    // The tube runs at a right angle to its wall's normal, so only one angle is unknown.
    let best: Station | null = null
    let bestScore = 0
    const u = orthogonal(inward)
    const v = cross(inward, u)
    for (let step = 0; step < SEED_ANGLES; step++) {
      const angle = (step * Math.PI) / SEED_ANGLES
      const tangent = normalize(add(u.map((n) => n * Math.cos(angle)) as Vec3, v, Math.sin(angle)))
      const section = cutSection(positions, indices, middle, tangent)
      if (!section) continue
      // Favour small sections: a cut along the plane of a torus also has a round outline.
            // Leaning walls mean an oblique cut, or one that clips an end face.
      const score = (roundness(section) * (1 - section.slant) ** 2) / section.area ** 0.25
      if (score > bestScore) {
        bestScore = score
        best = { section, tangent }
      }
    }
    if (best) seeds.push({ station: best, score: bestScore })
  }
  return seeds.sort((a, b) => b.score - a.score).map(({ station }) => station)
}

interface MarchPoint {
  point: Vec3
  area: number
}

/**
 * Traces the curve skeleton of a tube: starting from one cross-section, it steps along the
 * tube, cuts at a right angle, and moves to the centroid of the outline, until it returns to
 * the start or runs out of tube in both directions. Positions are in mm.
 */
export function extractSpine(positions: Float64Array, indices: Uint32Array): Spine {
  const seeds = findSeeds(positions, indices)
  if (seeds.length === 0) {
    throw new Error('Could not find a tube cross-section. Use a watertight model or Surface style.')
  }
  const cut = (origin: Vec3, normal: Vec3) => cutSection(positions, indices, origin, normal)

  const findEndFace: FindEndFace = ({ section, tangent }) => {
    const hit = castRay(positions, indices, section.center, tangent)
    if (!hit) return null
    const [a, b, c] = [0, 1, 2].map((corner): Vec3 => {
      const vertex = indices[hit.triangle + corner] * 3
      return [positions[vertex], positions[vertex + 1], positions[vertex + 2]]
    })
    const normal = normalize(cross(subtract(b, a), subtract(c, a)))
    const facing = dot(normal, tangent)
    if (facing < MIN_END_FACING) return null
    // An oblique face starts to clip square sections well before the center reaches it.
    const radius = sectionRadius(section)
    const lean = Math.sqrt(1 - Math.min(1, facing) ** 2) / facing
    if (hit.depth > radius * (STEP + lean)) return null
    const touch = add(section.center, tangent, hit.depth)
    const face = cut(add(touch, normal, -radius * 0.002), normal)
    // A bend or a rounded end also has a wall ahead, but slicing along it gives a sliver.
    if (!face || face.area < section.area * 0.5 || face.area > section.area * 2.5) return null
    if (roundness(face) < roundness(section) * 0.4) return null
    if (distance(face.center, touch) > radius) return null
    return { point: add(face.center, normal, radius * 0.002), normal }
  }

  const volume = meshVolume(positions, indices)
  let best: Spine | null = null
  let failure: unknown
  const attempts = seeds.slice(0, MAX_SEEDS).flatMap((seed) => TURN_RATES.map((rate) => ({ seed, rate })))
  for (const { seed, rate } of attempts) {
    let spine: Spine
    try {
      spine = traceSpine(cut, findEndFace, seed, rate, volume)
    } catch (error) {
      failure = error
      continue
    }
    const mismatch = Math.abs(spine.coverage - 1)
    if (spine.closed || mismatch <= VOLUME_TOLERANCE) return spine
    if (!best || mismatch < Math.abs(best.coverage - 1)) best = spine
  }
  if (!best) throw failure
  return best
}

function meshVolume(positions: Float64Array, indices: Uint32Array): number {
  let sum = 0
  const at = (i: number): Vec3 => {
    const vertex = indices[i] * 3
    return [positions[vertex], positions[vertex + 1], positions[vertex + 2]]
  }
  for (let i = 0; i < indices.length; i += 3) sum += dot(at(i), cross(at(i + 1), at(i + 2))) / 6
  return Math.abs(sum)
}

function traceSpine(
  cut: Cut,
  findEndFace: FindEndFace,
  seed: Station,
  rate: number,
  modelVolume: number,
): Spine {
  const path = tracePath(cut, findEndFace, seed, rate)
  if (path.closed) return resample(path, modelVolume)

  // The seed may have clipped an end face, so trace again from the middle of the tube.
  const middle = Math.floor(path.points.length / 2)
  const before = path.points[Math.max(0, middle - 1)].point
  const after = path.points[Math.min(path.points.length - 1, middle + 1)].point
  const tangent = normalize(subtract(after, before))
  const section = cut(path.points[middle].point, tangent)
  const retraced = section ? tracePath(cut, findEndFace, { section, tangent }, rate) : path
  return resample(retraced, modelVolume)
}

type Cut = (origin: Vec3, normal: Vec3) => Section | null
/** Finds the flat face that ends the tube just ahead of a section, if there is one. */
type FindEndFace = (station: Station) => { point: Vec3; normal: Vec3 } | null

interface TracedPath {
  points: MarchPoint[]
  closed: boolean
  endFaces: Spine['endFaces']
}

const roundness = ({ area, perimeter }: Section) => (4 * Math.PI * area) / perimeter ** 2

interface Station {
  section: Section
  tangent: Vec3
}

/**
 * Straightens a cutting plane using the centroids just ahead of and behind it. The planes stay
 * close together, because further apart they could cut across the hole of a tight loop.
 */
function squareUp(cut: Cut, station: Station, rate: number): Station {
  let { section, tangent } = station
  for (let i = 0; i < 6; i++) {
    const step = sectionRadius(section) * STEP * 0.2
    const ahead = cut(add(section.center, tangent, step), tangent)
    const behind = cut(add(section.center, tangent, -step), tangent)
    if (!ahead || !behind || distance(ahead.center, behind.center) < step * 0.5) break
    const between = normalize(subtract(ahead.center, behind.center))
    const turned = normalize(add(tangent, subtract(between, tangent), rate))
    const next = cut(section.center, turned)
    if (!next || next.area > section.area * MAX_AREA_JUMP) break
    section = next
    tangent = turned
  }
  return { section, tangent }
}

function tracePath(
  cut: Cut,
  findEndFace: FindEndFace,
  seed: Station,
  rate: number,
): TracedPath {
  const { section: start, tangent: startTangent } = squareUp(cut, seed, rate)

  const march = (
    direction: 1 | -1,
  ): { path: MarchPoint[]; closed: boolean; endFace: Vec3 | null } => {
    const path: MarchPoint[] = []
    let tangent = startTangent.map((n) => n * direction) as Vec3
    const firstTangent = tangent
    let current = start
    let travelled = 0
    for (let i = 0; i < MAX_STEPS; i++) {
      const step = sectionRadius(current) * STEP
      const end = findEndFace({ section: current, tangent })
      if (end) {
        if (distance(end.point, current.center) < step * 0.5 && path.length > 1) path.pop()
        path.push({ point: end.point, area: current.area })
        return { path, closed: false, endFace: end.normal }
      }
      const valid = (length: number): Section | null => {
        const next = cut(add(current.center, tangent, length), tangent)
        return next && next.area <= current.area * MAX_AREA_JUMP ? next : null
      }
      let next = valid(step)
      // On a tight bend a long step can reach the far side of the loop, so try shorter ones.
      for (let shorter = step / 2; !next && shorter > step / 10; shorter /= 2) {
        if (cut(add(current.center, tangent, shorter * 2), tangent)) next = valid(shorter)
      }
      if (!next || next.area < start.area * 1e-4) {
        // Close in on the exact end of the tube.
        let inside = 0
        let outside = step
        for (let k = 0; k < 16; k++) {
          const middle = (inside + outside) / 2
          if (valid(middle)) inside = middle
          else outside = middle
        }
        if (inside < step * 0.5 && path.length > 1) path.pop()
        path.push({ point: add(current.center, tangent, inside), area: current.area })
        return { path, closed: false, endFace: null }
      }
      const moved = distance(next.center, current.center)
      if (moved > step * 0.05) {
        const chord = normalize(subtract(next.center, current.center))
        tangent = normalize(add(tangent, subtract(chord, tangent), rate))
      }
      travelled += moved
      current = next
      if (
        travelled > start.perimeter * 0.5 &&
        distance(current.center, start.center) < step &&
        dot(tangent, firstTangent) > 0.5
      ) {
        return { path, closed: true, endFace: null }
      }
      path.push({ point: current.center, area: current.area })
    }
    throw new Error('Could not follow the tube to its end. Try Surface style for this model.')
  }

  const forward = march(1)
  const first: MarchPoint = { point: start.center, area: start.area }
  if (forward.closed) {
    return { points: [first, ...forward.path], closed: true, endFaces: [null, null] }
  }
  const backward = march(-1)
  return {
    points: [...backward.path.reverse(), first, ...forward.path],
    closed: false,
    endFaces: [backward.endFace, forward.endFace],
  }
}

function resample({ points: path, closed, endFaces }: TracedPath, modelVolume: number): Spine {
  const vertices = closed ? [...path, path[0]] : path
  const along = [0]
  let volume = 0
  for (let i = 1; i < vertices.length; i++) {
    const length = distance(vertices[i].point, vertices[i - 1].point)
    along.push(along[i - 1] + length)
    volume += (length * (vertices[i].area + vertices[i - 1].area)) / 2
  }
  const total = along[along.length - 1]

  const intervals = Math.max(8, vertices.length)
  const count = closed ? intervals : intervals + 1
  let points: Vec3[] = []
  let segment = 0
  for (let i = 0; i < count; i++) {
    const target = (total * i) / intervals
    while (segment < along.length - 2 && along[segment + 1] < target) segment++
    const span = along[segment + 1] - along[segment]
    const t = span > 0 ? Math.min(1, (target - along[segment]) / span) : 0
    const from = vertices[segment].point
    points.push(add(from, subtract(vertices[segment + 1].point, from), t))
  }

  const neighbour = (i: number) =>
    closed ? (i + count) % count : Math.max(0, Math.min(count - 1, i))
  for (let pass = 0; pass < SMOOTHING_PASSES; pass++) {
    points = points.map((point, i): Vec3 => {
      if (!closed && (i === 0 || i === count - 1)) return point
      const a = points[neighbour(i - 1)]
      const b = points[neighbour(i + 1)]
      return [0, 1, 2].map((k) => (a[k] + 2 * point[k] + b[k]) / 4) as Vec3
    })
  }

  const samples = points.map((point, i) => ({
    point,
    tangent: normalize(subtract(points[neighbour(i + 1)], points[neighbour(i - 1)])),
    distance: (total * i) / intervals,
  }))
  return {
    samples,
    closed,
    endFaces,
    length: total,
    coverage: modelVolume > 0 ? volume / modelVolume : 1,
  }
}
