import { intersectRegion, rectangle, subtractFromRegion } from './clip'
import { containsPoint, materialAlong, nestContours, regionArea, type Region } from './contours'
import { AXIS_ORDER, MAX_LAYERS, slicePlanes } from './sliceMesh'
import type { Axis, Contour, MeshData, SliceParams, WaffleParams, WaffleStats } from './types'

/** Offcuts smaller than this (mm²) are dropped instead of becoming parts. */
const MIN_PIECE_AREA = 1
/** Shorter crossings (mm) are only grazing contact. */
const MIN_CROSSING = 0.01
/** Pushes notches slightly past the outline, so no sliver is left to close them. */
const OVERCUT = 0.01

export type RibPieceStatus = 'attached' | 'loose' | 'broken'

export interface Rib {
  /** Axis the rib is perpendicular to. */
  axis: Axis
  /** For example "X3": the third rib along X. */
  name: string
  /** Lower face of the cardboard along `axis`, in mm. */
  bottom: number
  /** Middle of the cardboard along `axis`, in mm. */
  plane: number
  regions: Region[]
  /** Attachment status for each entry in `regions`. */
  regionStatuses?: RibPieceStatus[]
  open: Contour[]
}

export interface Waffle {
  /** All ribs of the first family, then all ribs of the second. */
  ribs: Rib[]
  stats: WaffleStats
}

/** A stretch of a crossing line where two ribs both have material. */
interface Crossing {
  low: number
  high: number
  /** Region index within each rib. */
  a: number
  b: number
}

interface Notch {
  /** Position of the other rib. */
  at: number
  split: number
  /** Heights inside the material to remove. */
  heights: number[]
}

/** How a rib's 2D space maps to the notches: contour offsets of the two directions. */
interface Family {
  axis: Axis
  across: 0 | 1
  vertical: 0 | 1
  /** The first family is notched from the top, the second from the bottom. */
  removes: 'above' | 'below'
}

/**
 * Cuts the mesh into two perpendicular sets of ribs that stand along `axis`, with
 * half-height notches wherever they cross. The second set slides down onto the first.
 */
export function buildWaffle(
  mesh: MeshData,
  { axis, thickness, scale }: SliceParams,
  { spacing, clearance, offset }: WaffleParams,
): Waffle {
  if (!(thickness > 0) || !(scale > 0)) throw new Error('Thickness and scale must be positive.')
  const slot = thickness + clearance
  if (!(slot > 0)) throw new Error('The notches would have no width. Increase the clearance.')
  if (spacing < 2 * thickness) {
    throw new Error('Rib spacing must be at least twice the cardboard thickness.')
  }

  // Axis orders are cyclic, so ribs across u have (v, w) and ribs across v have (w, u).
  const axes: Axis[] = ['x', 'y', 'z']
  const [u, v] = AXIS_ORDER[axis]
  const familyA: Family = { axis: axes[u], across: 0, vertical: 1, removes: 'above' }
  const familyB: Family = { axis: axes[v], across: 1, vertical: 0, removes: 'below' }

  const planesA = ribPlanes(
    mesh.min[u] * scale,
    mesh.max[u] * scale,
    spacing,
    familyA.axis,
    offset?.[familyA.axis] ?? 0,
  )
  const planesB = ribPlanes(
    mesh.min[v] * scale,
    mesh.max[v] * scale,
    spacing,
    familyB.axis,
    offset?.[familyB.axis] ?? 0,
  )
  const total = planesA.length + planesB.length
  if (total > MAX_LAYERS) {
    throw new Error(
      `That would need ${total.toLocaleString('en-US')} ribs (limit ${MAX_LAYERS}). ` +
        'Check the units or use a wider rib spacing.',
    )
  }

  const makeRibs = (family: Family, planes: number[]): Rib[] =>
    slicePlanes(mesh, family.axis, scale, planes).map(({ closed, open }, i) => ({
      axis: family.axis,
      name: `${family.axis.toUpperCase()}${i + 1}`,
      bottom: planes[i] - thickness / 2,
      plane: planes[i],
      regions: nestContours(closed),
      open,
    }))
  const ribsA = makeRibs(familyA, planesA)
  const ribsB = makeRibs(familyB, planesB)
  const notchesA = ribsA.map((rib) => rib.regions.map((): Notch[] => []))
  const notchesB = ribsB.map((rib) => rib.regions.map((): Notch[] => []))

  let joints = 0
  ribsA.forEach((ribA, i) => {
    ribsB.forEach((ribB, j) => {
      const crossings = findCrossings(ribA, familyA, ribB, familyB)
      for (const group of groupCrossings(crossings)) {
        joints++
        // One split for the whole group: with notches in every crossing instead, the
        // material above one notch would block the way into the next.
        const longest = group.reduce((x, y) => (y.high - y.low > x.high - x.low ? y : x))
        const split = (longest.low + longest.high) / 2
        for (const { low, high, a, b } of group) {
          if (high > split) {
            addHeight(notchesA[i][a], ribB.plane, split, (Math.max(low, split) + high) / 2)
          }
          if (low < split) {
            addHeight(notchesB[j][b], ribA.plane, split, (low + Math.min(high, split)) / 2)
          }
        }
      }
    })
  })

  const stats: WaffleStats = {
    ribs: [
      { axis: familyA.axis, count: ribsA.length },
      { axis: familyB.axis, count: ribsB.length },
    ],
    joints,
    loosePieces: 0,
    brokenPieces: 0,
  }
  const cutRibs = (ribs: Rib[], notches: Notch[][][], family: Family): Rib[] =>
    ribs.map((rib, i) => {
      const regions: Region[] = []
      const regionStatuses: RibPieceStatus[] = []
      rib.regions.forEach((region, r) => {
        if (notches[i][r].length === 0) {
          stats.loosePieces++
          regions.push(region)
          regionStatuses.push('loose')
          return
        }
        const pieces = cutNotches(region, notches[i][r], family, slot)
        const status: RibPieceStatus = pieces.length > 1 ? 'broken' : 'attached'
        if (pieces.length > 1) stats.brokenPieces++
        for (const piece of pieces) {
          regions.push(piece)
          regionStatuses.push(status)
        }
      })
      return { ...rib, regions, regionStatuses }
    })
  return {
    ribs: [...cutRibs(ribsA, notchesA, familyA), ...cutRibs(ribsB, notchesB, familyB)],
    stats,
  }
}

/** Evenly spaced and centred, at least a quarter of the spacing from both ends. */
function ribPlanes(
  min: number,
  max: number,
  spacing: number,
  axis: Axis,
  offset = 0,
): number[] {
  if (!(max - min > 1e-5)) {
    throw new Error(`The model is flat along ${axis.toUpperCase()}. Try another vertical axis.`)
  }
  const count = Math.max(1, Math.round((max - min) / spacing))
  const first = (min + max) / 2 - ((count - 1) / 2) * spacing
  if (offset === 0) {
    return Array.from({ length: count }, (_, i) => first + i * spacing)
  }
  const eps = 1e-5
  const startK = Math.ceil((min + eps - (first + offset)) / spacing)
  const endK = Math.floor((max - eps - (first + offset)) / spacing)
  const planes: number[] = []
  for (let k = startK; k <= endK; k++) {
    planes.push(first + offset + k * spacing)
  }
  return planes.length > 0 ? planes : [(min + max) / 2]
}

function findCrossings(ribA: Rib, familyA: Family, ribB: Rib, familyB: Family): Crossing[] {
  const spans = (rib: Rib, family: Family, at: number) =>
    rib.regions.flatMap(({ outer, holes }, region) =>
      materialAlong([outer, ...holes], family.across, at).map(([low, high]) => ({
        low,
        high,
        region,
      })),
    )
  const spansA = spans(ribA, familyA, ribB.plane)
  if (spansA.length === 0) return []
  const spansB = spans(ribB, familyB, ribA.plane)
  return spansA.flatMap((a) =>
    spansB.flatMap((b) => {
      const low = Math.max(a.low, b.low)
      const high = Math.min(a.high, b.high)
      return high - low > MIN_CROSSING ? [{ low, high, a: a.region, b: b.region }] : []
    }),
  )
}

/** Groups crossings on one line that are linked by a shared piece, so they move together. */
function groupCrossings(crossings: Crossing[]): Crossing[][] {
  let groups: Crossing[][] = []
  for (const crossing of crossings) {
    const isLinked = (group: Crossing[]) =>
      group.some(({ a, b }) => a === crossing.a || b === crossing.b)
    const linked = groups.filter(isLinked)
    groups = groups.filter((group) => !linked.includes(group))
    groups.push([...linked.flat(), crossing])
  }
  return groups
}

function addHeight(notches: Notch[], at: number, split: number, height: number) {
  const existing = notches.find((notch) => notch.at === at && notch.split === split)
  if (existing) existing.heights.push(height)
  else notches.push({ at, split, heights: [height] })
}

function cutNotches(region: Region, notches: Notch[], family: Family, slot: number): Region[] {
  const { across, vertical, removes } = family
  let bottom = Infinity
  let top = -Infinity
  for (let i = vertical; i < region.outer.length; i += 2) {
    bottom = Math.min(bottom, region.outer[i])
    top = Math.max(top, region.outer[i])
  }
  /** Rectangle from (across, vertical) ranges to the rib's own coordinate order. */
  const box = (a0: number, a1: number, v0: number, v1: number) =>
    across === 0 ? rectangle(a0, v0, a1, v1) : rectangle(v0, a0, v1, a1)

  const cuts: Contour[] = []
  for (const { at, split, heights } of notches) {
    const from = at - slot / 2
    const to = at + slot / 2
    const strip =
      removes === 'above' ? box(from, to, split, top + 1) : box(from, to, bottom - 1, split)
    // On sloped outlines the material is taller at one side of the notch, so measure the
    // full piece of material in the way, or a lip would keep the notch from opening.
    for (const { outer } of intersectRegion(region, strip)) {
      const inTheWay = heights.some((height) =>
        across === 0 ? containsPoint(outer, at, height) : containsPoint(outer, height, at),
      )
      if (!inTheWay) continue
      let low = Infinity
      let high = -Infinity
      for (let i = vertical; i < outer.length; i += 2) {
        low = Math.min(low, outer[i])
        high = Math.max(high, outer[i])
      }
      // Overcut away from the split only, so the notch depth stays exact.
      if (removes === 'above') {
        cuts.push(box(from, to, Math.max(split, low - OVERCUT), high + OVERCUT))
      } else {
        cuts.push(box(from, to, low - OVERCUT, Math.min(split, high + OVERCUT)))
      }
    }
  }
  return subtractFromRegion(region, cuts).filter((piece) => regionArea(piece) >= MIN_PIECE_AREA)
}
