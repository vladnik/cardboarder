import { containsPoint, type Region } from './contours'
import type { Contour, DowelParams } from './types'

const GRID_STEPS = 24
const CIRCLE_SEGMENTS = 24
const MIN_WALL_MM = 1.5

export interface DowelPlacement {
  u: number
  v: number
  radius: number
  layerHits: number
}

/**
 * Finds vertical alignment dowel positions that pass through as many stacked layers as
 * possible while staying well clear of cut edges and spaced apart to prevent rotation.
 * Mutates `regionsByLayer` in place by adding circular hole contours to matching regions.
 */
export function addDowelHoles(regionsByLayer: Region[][], dowels?: DowelParams): DowelPlacement[] {
  if (!dowels || dowels.count <= 0 || !(dowels.diameter > 0) || regionsByLayer.length < 2) {
    return []
  }

  const radius = dowels.diameter / 2
  const minClearance = radius + Math.max(MIN_WALL_MM, radius * 0.4)
  const minSpacing = dowels.diameter + Math.max(MIN_WALL_MM * 2, radius)

  const bounds = computeBounds(regionsByLayer)
  if (!bounds) return []

  const { minU, maxU, minV, maxV } = bounds
  const spanU = maxU - minU
  const spanV = maxV - minV
  if (spanU < minClearance * 2 || spanV < minClearance * 2) return []

  const maxSpan = Math.max(spanU, spanV)
  const stepsU = Math.max(3, Math.round((spanU / maxSpan) * GRID_STEPS))
  const stepsV = Math.max(3, Math.round((spanV / maxSpan) * GRID_STEPS))

  interface Candidate {
    u: number
    v: number
    layerHits: number
    minClearance: number
  }

  const candidates: Candidate[] = []
  for (let iu = 0; iu < stepsU; iu++) {
    const u = minU + ((iu + 0.5) / stepsU) * spanU
    for (let iv = 0; iv < stepsV; iv++) {
      const v = minV + ((iv + 0.5) / stepsV) * spanV
      let layerHits = 0
      let worstClearance = Infinity

      for (const regions of regionsByLayer) {
        let layerClearance = 0
        for (const region of regions) {
          const clearance = regionClearance(region, u, v)
          if (clearance >= minClearance) {
            layerClearance = Math.max(layerClearance, clearance)
          }
        }
        if (layerClearance >= minClearance) {
          layerHits++
          worstClearance = Math.min(worstClearance, layerClearance)
        }
      }

      if (layerHits >= 2) {
        candidates.push({ u, v, layerHits, minClearance: worstClearance })
      }
    }
  }

  if (candidates.length === 0) return []

  const chosen: DowelPlacement[] = []
  for (let n = 0; n < dowels.count; n++) {
    let best: Candidate | null = null
    let bestScore = -Infinity

    const maxHits = candidates.reduce((max, c) => {
      if (tooClose(c, chosen, minSpacing)) return max
      return Math.max(max, c.layerHits)
    }, 0)
    if (maxHits < 2) break

    for (const candidate of candidates) {
      if (tooClose(candidate, chosen, minSpacing)) continue
      let score: number
      if (chosen.length === 0) {
        score = candidate.layerHits * 1000 + candidate.minClearance
      } else {
        const nearest = chosen.reduce(
          (min, d) => Math.min(min, Math.hypot(candidate.u - d.u, candidate.v - d.v)),
          Infinity,
        )
        // Prefer candidates that hit nearly as many layers as the best available,
        // while spreading them apart so stacked slices cannot rotate.
        const hitRatio = candidate.layerHits / maxHits
        score = hitRatio >= 0.85 ? nearest + candidate.layerHits * 0.5 : candidate.layerHits * 0.1
      }
      if (score > bestScore) {
        bestScore = score
        best = candidate
      }
    }

    if (!best) break
    chosen.push({ u: best.u, v: best.v, radius, layerHits: best.layerHits })
  }

  for (const regions of regionsByLayer) {
    for (const region of regions) {
      for (const dowel of chosen) {
        if (regionClearance(region, dowel.u, dowel.v) >= minClearance) {
          region.holes.push(circleContour(dowel.u, dowel.v, dowel.radius))
        }
      }
    }
  }

  return chosen
}

function tooClose(
  candidate: { u: number; v: number },
  chosen: DowelPlacement[],
  minSpacing: number,
): boolean {
  return chosen.some((d) => Math.hypot(candidate.u - d.u, candidate.v - d.v) < minSpacing)
}

function computeBounds(regionsByLayer: Region[][]) {
  let minU = Infinity
  let maxU = -Infinity
  let minV = Infinity
  let maxV = -Infinity
  for (const regions of regionsByLayer) {
    for (const { outer } of regions) {
      for (let i = 0; i < outer.length; i += 2) {
        minU = Math.min(minU, outer[i])
        maxU = Math.max(maxU, outer[i])
        minV = Math.min(minV, outer[i + 1])
        maxV = Math.max(maxV, outer[i + 1])
      }
    }
  }
  return minU < maxU && minV < maxV ? { minU, maxU, minV, maxV } : null
}

function regionClearance(region: Region, u: number, v: number): number {
  if (!containsPoint(region.outer, u, v)) return 0
  for (const hole of region.holes) {
    if (containsPoint(hole, u, v)) return 0
  }
  let nearest = distanceToContour(region.outer, u, v)
  for (const hole of region.holes) {
    nearest = Math.min(nearest, distanceToContour(hole, u, v))
  }
  return nearest
}

function distanceToContour(contour: Contour, x: number, y: number): number {
  let nearest = Infinity
  for (let i = 0, j = contour.length - 2; i < contour.length; j = i, i += 2) {
    const dx = contour[i] - contour[j]
    const dy = contour[i + 1] - contour[j + 1]
    const lengthSquared = dx * dx + dy * dy
    const along =
      lengthSquared > 0 ? ((x - contour[j]) * dx + (y - contour[j + 1]) * dy) / lengthSquared : 0
    const t = Math.min(1, Math.max(0, along))
    nearest = Math.min(nearest, Math.hypot(x - contour[j] - t * dx, y - contour[j + 1] - t * dy))
  }
  return nearest
}

function circleContour(cx: number, cy: number, radius: number): Contour {
  const contour: Contour = []
  for (let i = 0; i < CIRCLE_SEGMENTS; i++) {
    const angle = (i / CIRCLE_SEGMENTS) * Math.PI * 2
    contour.push(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius)
  }
  return contour
}
