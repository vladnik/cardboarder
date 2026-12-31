import ClipperLib from 'clipper-lib'
import type { Region } from './contours'
import type { Contour } from './types'

/** Clipper works on integers; this keeps 0.0001 mm. */
const UNITS_PER_MM = 1e4

export function rectangle(x0: number, y0: number, x1: number, y1: number): Contour {
  return [x0, y0, x1, y0, x1, y1, x0, y1]
}

export function intersectRegion(region: Region, clip: Contour): Region[] {
  return execute(ClipperLib.ClipType.ctIntersection, region, [clip])
}

export function subtractFromRegion(region: Region, clips: Contour[]): Region[] {
  return execute(ClipperLib.ClipType.ctDifference, region, clips)
}

function execute(type: ClipperLib.ClipType, region: Region, clips: Contour[]): Region[] {
  const { PolyType, PolyFillType } = ClipperLib
  const clipper = new ClipperLib.Clipper()
  clipper.AddPaths([region.outer, ...region.holes].map(toPath), PolyType.ptSubject, true)
  clipper.AddPaths(clips.map(toPath), PolyType.ptClip, true)
  const tree = new ClipperLib.PolyTree()
  // Non-zero for the clips, so overlapping ones do not cancel out.
  clipper.Execute(type, tree, PolyFillType.pftEvenOdd, PolyFillType.pftNonZero)
  return ClipperLib.JS.PolyTreeToExPolygons(tree).map(({ outer, holes }) => ({
    outer: toContour(outer),
    holes: holes.map(toContour),
  }))
}

function toPath(contour: Contour): ClipperLib.Path {
  const path: ClipperLib.Path = []
  for (let i = 0; i < contour.length; i += 2) {
    path.push({
      X: Math.round(contour[i] * UNITS_PER_MM),
      Y: Math.round(contour[i + 1] * UNITS_PER_MM),
    })
  }
  return path
}

function toContour(path: ClipperLib.Path): Contour {
  return path.flatMap(({ X, Y }) => [X / UNITS_PER_MM, Y / UNITS_PER_MM])
}
