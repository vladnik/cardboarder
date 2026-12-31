import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../components/Controls'
import { DEFAULT_SHEET } from '../components/SheetControls'
import {
  deserializeProjectState,
  isProjectFile,
  projectFileName,
  serializeProjectState,
  type ProjectState,
} from './projectState'
import { DEFAULT_CROP } from './types'

describe('projectState', () => {
  it('round-trips a full project state including mesh geometry and health', () => {
    const state: ProjectState = {
      model: {
        name: 'bunny.stl',
        mesh: {
          positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]),
          indices: new Uint32Array([0, 1, 2, 0, 1, 3, 1, 2, 3, 0, 2, 3]),
          min: [0, 0, 0],
          max: [10, 10, 10],
          health: {
            watertight: true,
            boundaryEdges: 0,
            nonManifoldEdges: 0,
            duplicatesRemoved: 2,
            holesFilled: 1,
            facesFlipped: 3,
          },
        },
      },
      settings: {
        style: 'surface',
        thickness: 4.5,
        axis: 'y',
        unit: 'cm',
        modelScale: 1.5,
        rotation: { horizontal: 45, vertical: -30 },
        referenceObject: 'mug',
        mode: 'sheets',
        dowelCount: 2,
        dowelDiameter: 8,
        ribSpacing: 25,
        ribOffset: { x: 2.5, y: 0, z: -1.5 },
        notchClearance: -0.2,
        surfaceTargetTriangles: 180,
        tubeSegments: 30,
        tubeSides: 12,
        submeshCuts: [
          { target: '1', axis: 'x', position: 0.4 },
          { kind: 'edges', target: '1.1', vertices: [0, 2, 5], closed: true },
        ],
        submeshOptions: {
          '1.2': { method: 'projection', triangles: 100, segments: 9, sides: 16 },
        },
        surfaceTabWidth: 7,
        surfaceMinFoldAngle: 6,
        surfaceMaxIslandSize: 150,
        surfaceColorIslands: false,
      },
      sheet: {
        preset: 'custom',
        customWidth: 800,
        customHeight: 500,
        margin: 10,
        gap: 4,
        calibration: 'metric',
        splitOversized: 'none',
        includeReference: false,
      },
      crop: {
        x: [0.1, 0.9],
        y: [0.2, 0.8],
        z: [0, 0.75],
      },
    }

    const bytes = serializeProjectState(state)
    const restored = deserializeProjectState(bytes)

    expect(restored.settings).toEqual(state.settings)
    expect(restored.sheet).toEqual(state.sheet)
    expect(restored.crop).toEqual(state.crop)
    expect(restored.model).not.toBeNull()
    expect(restored.model?.name).toBe('bunny.stl')
    expect(restored.model?.mesh.min).toEqual([0, 0, 0])
    expect(restored.model?.mesh.max).toEqual([10, 10, 10])
    expect(restored.model?.mesh.health).toEqual(state.model?.mesh.health)
    expect(Array.from(restored.model!.mesh.positions)).toEqual(
      Array.from(state.model!.mesh.positions),
    )
    expect(Array.from(restored.model!.mesh.indices)).toEqual(Array.from(state.model!.mesh.indices))
  })

  it('round-trips a state with no model loaded', () => {
    const state: ProjectState = {
      model: null,
      settings: { ...DEFAULT_SETTINGS, style: 'waffle', ribSpacing: 30 },
      sheet: { ...DEFAULT_SHEET, preset: 'a4' },
      crop: DEFAULT_CROP,
    }

    const bytes = serializeProjectState(state)
    const restored = deserializeProjectState(bytes)

    expect(restored).toEqual(state)
  })

  const restoreSettings = (settings: Record<string, unknown>) =>
    deserializeProjectState(
      zipSync({
        'state.json': strToU8(
          JSON.stringify({
            version: 1,
            settings,
            sheet: DEFAULT_SHEET,
            crop: DEFAULT_CROP,
            model: null,
          }),
        ),
      }),
    ).settings

  it('opens files saved with former unfolding styles as surface', () => {
    for (const style of ['geometry', 'surface', 'pepakura', 'interactive', 'tube', 'parts']) {
      expect(restoreSettings({ style }).style).toBe('surface')
    }
    expect(restoreSettings({ style: 'geometry', geometryTabWidth: 12 }).surfaceTabWidth).toBe(12)
  })

  it('migrates pepakura settings and drops those of removed styles', () => {
    const restored = restoreSettings({
      style: 'pepakura',
      surfaceAngle: 25,
      surfaceTabWidth: 3,
      interactiveFaceLayers: { 1: 2 },
      pepakuraTargetTriangles: 180,
      pepakuraTabWidth: 7,
      pepakuraMinFoldAngle: 6,
      pepakuraMaxIslandSize: 150,
      pepakuraColorIslands: false,
    })
    expect(restored).toEqual({
      ...DEFAULT_SETTINGS,
      style: 'surface',
      surfaceTargetTriangles: 180,
      surfaceTabWidth: 7,
      surfaceMinFoldAngle: 6,
      surfaceMaxIslandSize: 150,
      surfaceColorIslands: false,
    })
  })

  it('identifies .cardboarder files and builds clean filenames', () => {
    expect(isProjectFile('project.cardboarder')).toBe(true)
    expect(isProjectFile('PROJECT.CARDBOARDER')).toBe(true)
    expect(isProjectFile('model.stl')).toBe(false)

    expect(projectFileName('Sample: torus knot')).toBe('Sample-torus-knot.cardboarder')
    expect(projectFileName('bunny.stl')).toBe('bunny.cardboarder')
    expect(projectFileName(null)).toBe('cardboarder-state.cardboarder')
  })

  it('throws clear errors on invalid or corrupted files', () => {
    expect(() => deserializeProjectState(new Uint8Array([1, 2, 3, 4]))).toThrow(
      /Could not read saved state/,
    )

    const missingJson = zipSync({ 'other.txt': strToU8('hello') })
    expect(() => deserializeProjectState(missingJson)).toThrow(/missing state\.json/)

    const badVersion = zipSync({
      'state.json': strToU8(JSON.stringify({ version: 99, model: null })),
    })
    expect(() => deserializeProjectState(badVersion)).toThrow(/Unsupported or invalid/)

    const missingMesh = zipSync({
      'state.json': strToU8(
        JSON.stringify({
          version: 1,
          settings: DEFAULT_SETTINGS,
          sheet: DEFAULT_SHEET,
          crop: DEFAULT_CROP,
          model: { name: 'a.stl', min: [0, 0, 0], max: [1, 1, 1] },
        }),
      ),
    })
    expect(() => deserializeProjectState(missingMesh)).toThrow(/missing mesh geometry/)
  })
})
