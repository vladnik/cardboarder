import { BoxGeometry } from 'three'
import { describe, expect, it } from 'vitest'
import { buildLayers } from './buildLayers'
import { toSvg } from './exportSheets'
import { fromGeometry } from './loadModel'
import { packSheets } from './packSheets'
import { buildSurface, signedDihedralDeg } from './surface'
import { drawSheets } from './sheetDrawing'
import type { MeshData, SliceParams } from './types'

function boxMesh(size = 40): MeshData {
  return fromGeometry(new BoxGeometry(size, size, size))
}

describe('signedDihedralDeg', () => {
  it('returns +90 for a convex mountain fold and -90 for a concave valley fold', () => {
    const mountain = signedDihedralDeg([0, 0, 1], [1, 0, 0], 0, 0, 0, 0, 10, 0)
    expect(mountain).toBeCloseTo(90, 3)

    const valley = signedDihedralDeg([0, 0, 1], [-1, 0, 0], 0, 0, 0, 0, 10, 0)
    expect(valley).toBeCloseTo(-90, 3)

    const flat = signedDihedralDeg([0, 0, 1], [0, 0, 1], 0, 0, 0, 0, 10, 0)
    expect(flat).toBeCloseTo(0, 3)
  })
})

describe('buildSurface', () => {
  const baseParams: SliceParams = {
    axis: 'z',
    thickness: 2,
    scale: 1,
  }

  it('unfolds a cube into a single connected island with mountain folds and glue tabs', () => {
    const mesh = boxMesh(40)
    const result = buildSurface(mesh, baseParams, {
      tabWidth: 8,
      minFoldAngle: 5,
      colorIslands: true,
    })

    expect(result.stats.faceCount).toBe(12)
    expect(result.stats.islandCount).toBe(1)
    expect(result.stats.mountainFolds).toBeGreaterThan(0)
    expect(result.stats.valleyFolds).toBe(0)
    expect(result.stats.seamEdges).toBeGreaterThan(0)
    expect(result.parts).toHaveLength(1)
    expect(result.parts[0].name).toBe('S1')
    expect(result.parts[0].folds?.length).toBeGreaterThan(0)
    expect(result.parts[0].edgeLabels?.length).toBeGreaterThan(0)
  })

  it('splits islands when maxIslandSize is smaller than the full net', () => {
    const mesh = boxMesh(40)
    const result = buildSurface(mesh, baseParams, {
      tabWidth: 6,
      minFoldAngle: 5,
      maxIslandSize: 90,
    })

    expect(result.stats.islandCount).toBeGreaterThan(1)
    expect(result.parts.length).toBe(result.stats.islandCount)
  })

  it('detects valley folds on concave creases', () => {
    // Two welded triangles forming a 90° concave valley along the Y axis.
    const mesh: MeshData = {
      positions: new Float32Array([
        -20, 0, 20, // 0
        0, 0, 0, // 1
        0, 30, 0, // 2
        20, 0, 20, // 3
      ]),
      indices: new Uint32Array([
        0, 1, 2, // normal (+, 0, +)
        1, 3, 2, // normal (-, 0, +)
      ]),
      min: [-20, 0, 0],
      max: [20, 30, 20],
    }
    const result = buildSurface(mesh, baseParams, {
      tabWidth: 8,
      minFoldAngle: 5,
    })

    expect(result.stats.islandCount).toBe(1)
    expect(result.stats.valleyFolds).toBe(1)
    expect(result.stats.mountainFolds).toBe(0)
    expect(result.parts[0].folds?.map((fold) => fold.kind)).toEqual(['valley'])
  })

  it('integrates with buildLayers and exports mountain/valley SVG groups', () => {
    const mesh = boxMesh(30)
    const slice = buildLayers(mesh, {
      ...baseParams,
      surface: { tabWidth: 6, minFoldAngle: 5 },
    })

    expect(slice.surface?.islandCount).toBe(1)
    const packing = packSheets(slice.parts, {
      width: 210,
      height: 297,
      margin: 10,
      gap: 4,
    })
    const drawings = drawSheets(packing)
    expect(drawings[0].mountainFolds.length).toBeGreaterThan(0)
    const svg = toSvg(drawings[0])
    expect(svg).toContain('id="mountain-folds"')
    expect(svg).toContain('MOUNTAIN')
    expect(svg).toContain('VALLEY')
  })
})
