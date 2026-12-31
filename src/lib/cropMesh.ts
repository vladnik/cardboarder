import { ShapeUtils, Vector2 } from 'three'
import { nestContours } from './contours'
import { AXIS_ORDER } from './sliceMesh'
import type { Axis, Contour, CropBounds, MeshData } from './types'

const AXES: Axis[] = ['x', 'y', 'z']
const EPS = 1e-7

export function isCropped(crop: CropBounds): boolean {
  return (
    crop.x[0] > 0 ||
    crop.x[1] < 1 ||
    crop.y[0] > 0 ||
    crop.y[1] < 1 ||
    crop.z[0] > 0 ||
    crop.z[1] < 1
  )
}

/**
 * Stitches directed boundary edges (vertex index pairs) into closed loops of vertex indices.
 */
function stitchLoops(edges: [number, number][]): number[][] {
  const nextByVertex = new Map<number, number[]>()
  for (const [a, b] of edges) {
    if (a === b) continue
    let list = nextByVertex.get(a)
    if (!list) {
      list = []
      nextByVertex.set(a, list)
    }
    list.push(b)
  }

  const loops: number[][] = []
  for (const [start, neighbors] of nextByVertex) {
    while (neighbors.length > 0) {
      const firstNext = neighbors.pop()!
      const loop: number[] = [start]
      let curr = firstNext
      let guard = 0
      const maxSteps = edges.length + 2
      while (curr !== start && guard++ < maxSteps) {
        loop.push(curr)
        const nextList = nextByVertex.get(curr)
        if (!nextList || nextList.length === 0) break
        curr = nextList.pop()!
      }
      if (curr === start && loop.length >= 3) {
        loops.push(loop)
      }
    }
  }
  return loops
}

/**
 * Clips a mesh against a single axis-aligned half-space (`coord[w] >= plane` when
 * `keepAbove` is true, or `coord[w] <= plane` when false) and caps the cut plane
 * so the resulting solid stays watertight.
 */
export function clipMeshByPlane(
  mesh: MeshData,
  axis: Axis,
  plane: number,
  keepAbove: boolean,
): MeshData {
  const [u, v, w] = AXIS_ORDER[axis]
  const sign = keepAbove ? 1 : -1

  const srcPos = mesh.positions
  const srcIdx = mesh.indices
  const outPos: number[] = []
  const outIdx: number[] = []
  const cutEdges: [number, number][] = []

  const keptMap = new Map<number, number>()
  const edgeMap = new Map<number, number>()
  const vertexCount = srcPos.length / 3

  const addVertex = (x: number, y: number, z: number): number => {
    const idx = outPos.length / 3
    outPos.push(x, y, z)
    return idx
  }

  const getKept = (vi: number): number => {
    let idx = keptMap.get(vi)
    if (idx === undefined) {
      const o = vi * 3
      idx = addVertex(srcPos[o], srcPos[o + 1], srcPos[o + 2])
      keptMap.set(vi, idx)
    }
    return idx
  }

  const getCut = (a: number, b: number, da: number, db: number): number => {
    if (da === 0) return getKept(a)
    if (db === 0) return getKept(b)
    const lo = Math.min(a, b)
    const hi = Math.max(a, b)
    const key = lo * vertexCount + hi
    let idx = edgeMap.get(key)
    if (idx === undefined) {
      const t = da / (da - db)
      const oa = a * 3
      const ob = b * 3
      const p: [number, number, number] = [
        srcPos[oa] + t * (srcPos[ob] - srcPos[oa]),
        srcPos[oa + 1] + t * (srcPos[ob + 1] - srcPos[oa + 1]),
        srcPos[oa + 2] + t * (srcPos[ob + 2] - srcPos[oa + 2]),
      ]
      p[w] = plane
      idx = addVertex(p[0], p[1], p[2])
      edgeMap.set(key, idx)
    }
    return idx
  }

  const distOf = (vi: number): number => {
    const d = sign * (srcPos[vi * 3 + w] - plane)
    return Math.abs(d) < EPS ? 0 : d
  }

  for (let i = 0; i < srcIdx.length; i += 3) {
    const i0 = srcIdx[i]
    const i1 = srcIdx[i + 1]
    const i2 = srcIdx[i + 2]
    const d0 = distOf(i0)
    const d1 = distOf(i1)
    const d2 = distOf(i2)

    const in0 = d0 >= 0
    const in1 = d1 >= 0
    const in2 = d2 >= 0
    const inCount = (in0 ? 1 : 0) + (in1 ? 1 : 0) + (in2 ? 1 : 0)

    if (inCount === 0) continue

    if (inCount === 3) {
      outIdx.push(getKept(i0), getKept(i1), getKept(i2))
      continue
    }

    let a = i0
    let b = i1
    let c = i2
    let da = d0
    let db = d1
    let dc = d2

    if (inCount === 1) {
      if (in1) {
        a = i1
        b = i2
        c = i0
        da = d1
        db = d2
        dc = d0
      } else if (in2) {
        a = i2
        b = i0
        c = i1
        da = d2
        db = d0
        dc = d1
      }
      const va = getKept(a)
      const vab = getCut(a, b, da, db)
      const vac = getCut(a, c, da, dc)
      if (va !== vab && vab !== vac && vac !== va) {
        outIdx.push(va, vab, vac)
        cutEdges.push([vab, vac])
      }
    } else {
      if (!in0) {
        a = i1
        b = i2
        c = i0
        da = d1
        db = d2
        dc = d0
      } else if (!in1) {
        a = i2
        b = i0
        c = i1
        da = d2
        db = d0
        dc = d1
      }
      const va = getKept(a)
      const vb = getKept(b)
      const vbc = getCut(b, c, db, dc)
      const vac = getCut(a, c, da, dc)
      if (va !== vb && vb !== vbc && vbc !== va) {
        outIdx.push(va, vb, vbc)
      }
      if (va !== vbc && vbc !== vac && vac !== va) {
        outIdx.push(va, vbc, vac)
      }
      if (vbc !== vac) {
        cutEdges.push([vbc, vac])
      }
    }
  }

  // Stitch exact cut boundary edges into closed loops and triangulate to cap the cut plane.
  const loops = stitchLoops(cutEdges)
  if (loops.length > 0) {
    const loopByContour = new Map<Contour, number[]>()
    const contours: Contour[] = loops.map((loop) => {
      const contour: Contour = []
      for (const vi of loop) {
        contour.push(outPos[vi * 3 + u], outPos[vi * 3 + v])
      }
      loopByContour.set(contour, loop)
      return contour
    })

    const regions = nestContours(contours)
    for (const region of regions) {
      const outerLoop = loopByContour.get(region.outer)!
      const outerPts = outerLoop.map((vi) => new Vector2(outPos[vi * 3 + u], outPos[vi * 3 + v]))
      const holeLoops = region.holes.map((h) => loopByContour.get(h)!)
      const holePts = holeLoops.map((loop) =>
        loop.map((vi) => new Vector2(outPos[vi * 3 + u], outPos[vi * 3 + v])),
      )

      const faces = ShapeUtils.triangulateShape(outerPts, holePts)
      const allIndices = [...outerLoop, ...holeLoops.flat()]

      // triangulateShape returns CCW triangles in (u, v) -> normal along +w.
      // Outward normal is -w when keepAbove is true, +w when keepAbove is false.
      for (const [fa, fb, fc] of faces) {
        const ia = allIndices[fa]
        const ib = allIndices[fb]
        const ic = allIndices[fc]
        if (ia === ib || ib === ic || ic === ia) continue
        if (keepAbove) {
          outIdx.push(ia, ic, ib)
        } else {
          outIdx.push(ia, ib, ic)
        }
      }
    }
  }

  const positions = new Float32Array(outPos)
  const indices = new Uint32Array(outIdx)
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]

  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]
    const y = positions[i + 1]
    const z = positions[i + 2]
    if (x < min[0]) min[0] = x
    if (x > max[0]) max[0] = x
    if (y < min[1]) min[1] = y
    if (y > max[1]) max[1] = y
    if (z < min[2]) min[2] = z
    if (z > max[2]) max[2] = z
  }

  if (!Number.isFinite(min[0])) {
    return { ...mesh, positions, indices, min: [0, 0, 0], max: [0, 0, 0] }
  }

  return { ...mesh, positions, indices, min, max }
}

/**
 * Crops a mesh to the normalized [min, max] bounds along X, Y, and Z,
 * capping every cut plane so the cropped solid remains watertight.
 */
export function cropMesh(mesh: MeshData, crop: CropBounds): MeshData {
  if (!isCropped(crop)) return mesh

  const origMin = mesh.min
  const origMax = mesh.max
  let current = mesh

  for (let i = 0; i < 3; i++) {
    const axis = AXES[i]
    const [lo, hi] = crop[axis]
    const span = origMax[i] - origMin[i]
    if (span <= 0) continue

    if (lo > 0) {
      const plane = origMin[i] + lo * span
      current = clipMeshByPlane(current, axis, plane, true)
      if (current.indices.length === 0) return current
    }
    if (hi < 1) {
      const plane = origMin[i] + hi * span
      current = clipMeshByPlane(current, axis, plane, false)
      if (current.indices.length === 0) return current
    }
  }

  return current
}
