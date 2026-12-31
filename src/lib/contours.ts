import { Path, Shape, Vector2 } from 'three'
import type { Contour } from './types'

export interface Region {
  outer: Contour
  holes: Contour[]
}

export function signedArea(contour: Contour): number {
  let sum = 0
  for (let i = 0, j = contour.length - 2; i < contour.length; j = i, i += 2) {
    sum += contour[j] * contour[i + 1] - contour[i] * contour[j + 1]
  }
  return sum / 2
}

export function regionArea({ outer, holes }: Region): number {
  return holes.reduce((sum, hole) => sum - Math.abs(signedArea(hole)), Math.abs(signedArea(outer)))
}

export function containsPoint(contour: Contour, x: number, y: number): boolean {
  let inside = false
  for (let i = 0, j = contour.length - 2; i < contour.length; j = i, i += 2) {
    const yi = contour[i + 1]
    const yj = contour[j + 1]
    if (yi > y !== yj > y) {
      const crossing = contour[i] + ((y - yi) / (yj - yi)) * (contour[j] - contour[i])
      if (x < crossing) inside = !inside
    }
  }
  return inside
}

/**
 * Stretches of material along a line where one coordinate is fixed: x if `fixed` is 0,
 * y if it is 1. Holes are left out when they are among the contours.
 */
export function materialAlong(
  contours: Contour[],
  fixed: 0 | 1,
  value: number,
): [number, number][] {
  const free = 1 - fixed
  const crossings: number[] = []
  for (const contour of contours) {
    for (let i = 0, j = contour.length - 2; i < contour.length; j = i, i += 2) {
      const from = contour[j + fixed]
      const to = contour[i + fixed]
      if (from > value !== to > value) {
        const t = (value - from) / (to - from)
        crossings.push(contour[j + free] + t * (contour[i + free] - contour[j + free]))
      }
    }
  }
  crossings.sort((a, b) => a - b)
  const spans: [number, number][] = []
  for (let i = 0; i + 1 < crossings.length; i += 2) spans.push([crossings[i], crossings[i + 1]])
  return spans
}

/** Votes over a few points so contours that touch at one point are still classified. */
function containsContour(outer: Contour, inner: Contour): boolean {
  const pointCount = inner.length / 2
  const samples = Math.min(5, pointCount)
  let votes = 0
  for (let s = 0; s < samples; s++) {
    const i = Math.floor((s * pointCount) / samples) * 2
    if (containsPoint(outer, inner[i], inner[i + 1])) votes++
  }
  return votes * 2 > samples
}

/** Groups closed contours into filled regions using the even-odd rule. */
export function nestContours(contours: Contour[]): Region[] {
  const items = contours
    .map((contour) => ({ contour, area: Math.abs(signedArea(contour)) }))
    .sort((a, b) => b.area - a.area)

  const regions: Region[] = []
  const regionOf: (Region | undefined)[] = []
  items.forEach(({ contour }, i) => {
    // Sorted by area, so only earlier contours can contain this one,
    // and the last match is its direct parent.
    let depth = 0
    let parent = -1
    for (let j = 0; j < i; j++) {
      if (containsContour(items[j].contour, contour)) {
        depth++
        parent = j
      }
    }
    const parentRegion = parent >= 0 ? regionOf[parent] : undefined
    if (depth % 2 === 1 && parentRegion) {
      parentRegion.holes.push(contour)
      regionOf.push(undefined)
    } else {
      const region: Region = { outer: contour, holes: [] }
      regions.push(region)
      regionOf.push(region)
    }
  })
  return regions
}

export function toShape(region: Region): Shape {
  const shape = new Shape(toVectors(region.outer))
  shape.holes.push(...region.holes.map((hole) => new Path(toVectors(hole))))
  return shape
}

function toVectors(contour: Contour): Vector2[] {
  const points: Vector2[] = []
  for (let i = 0; i < contour.length; i += 2) {
    points.push(new Vector2(contour[i], contour[i + 1]))
  }
  return points
}
