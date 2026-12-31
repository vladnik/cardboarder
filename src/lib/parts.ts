import { nestContours, type Region } from './contours'
import type { Contour, Part, SliceLayer } from './types'

const LABEL_SCANLINES = 15

/**
 * Projects every region of every layer to a flat part. Numbers run from the bottom
 * layer up, and from the largest to the smallest region within a layer.
 */
export function buildParts(
  layers: SliceLayer[],
  regionsByLayer: Region[][] = layers.map((layer) => nestContours(layer.closed)),
): Part[] {
  return regionsByLayer
    .flatMap((regions, layer) => regions.map((region) => ({ region, layer: layer + 1 })))
    .map(({ region, layer }, i) => projectRegion(region, i + 1, layer))
}

/** Parts of a waffle grid, named after their rib: "X3", or "X3-1", "X3-2" for several pieces. */
export function buildRibParts(ribs: { name: string; regions: Region[] }[]): Part[] {
  return ribs
    .flatMap(({ name, regions }, rib) =>
      regions.map((region, i) => ({
        region,
        layer: rib + 1,
        name: regions.length > 1 ? `${name}-${i + 1}` : name,
      })),
    )
    .map(({ region, layer, name }, i) => ({ ...projectRegion(region, i + 1, layer), name }))
}

/** What to print on a part. */
export function partLabel({ number, name, tileLabel }: Part): string {
  return tileLabel ?? name ?? String(number)
}

/** Moves a region to its own origin and flips v, because sheets have y pointing down. */
function projectRegion({ outer, holes }: Region, number: number, layer: number): Part {
  let minU = Infinity
  let maxU = -Infinity
  let minV = Infinity
  let maxV = -Infinity
  for (let i = 0; i < outer.length; i += 2) {
    minU = Math.min(minU, outer[i])
    maxU = Math.max(maxU, outer[i])
    minV = Math.min(minV, outer[i + 1])
    maxV = Math.max(maxV, outer[i + 1])
  }
  const project = (contour: Contour) =>
    contour.map((value, i) => (i % 2 === 0 ? value - minU : maxV - value))

  const contours = [outer, ...holes].map(project)
  const width = maxU - minU
  const height = maxV - minV
  return { number, layer, width, height, contours, label: findLabelSpot(contours, width, height) }
}

/** Finds a roomy point inside the material, so labels avoid holes and concave gaps. */
export function findLabelSpot(contours: Contour[], width: number, height: number): Part['label'] {
  let best = { x: width / 2, y: height / 2, clearance: 0 }
  for (let line = 0; line < LABEL_SCANLINES; line++) {
    const y = ((line + 0.5) / LABEL_SCANLINES) * height
    const crossings: number[] = []
    for (const contour of contours) {
      for (let i = 0, j = contour.length - 2; i < contour.length; j = i, i += 2) {
        const yi = contour[i + 1]
        const yj = contour[j + 1]
        if (yi > y !== yj > y) {
          crossings.push(contour[i] + ((y - yi) / (yj - yi)) * (contour[j] - contour[i]))
        }
      }
    }
    crossings.sort((a, b) => a - b)
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      // Half the span caps the clearance, so narrow spans can be skipped early.
      if ((crossings[i + 1] - crossings[i]) / 2 <= best.clearance) continue
      const x = (crossings[i] + crossings[i + 1]) / 2
      const clearance = distanceToEdges(contours, x, y)
      if (clearance > best.clearance) best = { x, y, clearance }
    }
  }
  return best
}

function distanceToEdges(contours: Contour[], x: number, y: number): number {
  let nearest = Infinity
  for (const contour of contours) {
    for (let i = 0, j = contour.length - 2; i < contour.length; j = i, i += 2) {
      const dx = contour[i] - contour[j]
      const dy = contour[i + 1] - contour[j + 1]
      const lengthSquared = dx * dx + dy * dy
      const along =
        lengthSquared > 0 ? ((x - contour[j]) * dx + (y - contour[j + 1]) * dy) / lengthSquared : 0
      const t = Math.min(1, Math.max(0, along))
      nearest = Math.min(
        nearest,
        Math.hypot(x - contour[j] - t * dx, y - contour[j + 1] - t * dy),
      )
    }
  }
  return nearest
}
