import type {
  LayerBuffers,
  MeshData,
  ProgressCallback,
  SliceParams,
  SliceResult,
  SubmeshJob,
  SubmeshResult,
  SurfaceStats,
} from './types'

type Build = (mesh: MeshData, params: SliceParams, onProgress?: ProgressCallback) => SliceResult

/**
 * Unwraps each submesh with its own method and joins the results. A submesh that cannot be
 * unwrapped is reported in the result, so it does not hold back the others.
 */
export function buildSubmeshes(
  jobs: SubmeshJob[],
  params: SliceParams,
  build: Build,
  onProgress?: ProgressCallback,
): SliceResult {
  if (jobs.length === 0) throw new Error('Every part is skipped. Choose an unwrap for at least one.')
  const { axis, thickness, scale } = params
  const results: SliceResult[] = []
  const submeshes: SubmeshResult[] = []
  const parts: SliceResult['parts'] = []
  const stats: SurfaceStats = {
    islandCount: 0,
    faceCount: 0,
    mountainFolds: 0,
    valleyFolds: 0,
    seamEdges: 0,
  }

  jobs.forEach(({ name, mesh, surface, projection, tube }, index) => {
    let result: SliceResult
    try {
      result = build(
        mesh,
        { axis, thickness, scale, surface, projection, tube },
        ({ fraction, label }) =>
          onProgress?.({
            fraction: (index + fraction) / jobs.length,
            label: `Part ${name}: ${label}`,
          }),
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unwrapping failed.'
      submeshes.push({ name, islandCount: 0, error: message })
      return
    }

    const pieceOffset = stats.islandCount
    const edgeOffset = stats.seamEdges
    for (const part of result.parts) {
      parts.push({
        ...part,
        number: part.number + pieceOffset,
        layer: part.layer + pieceOffset,
        name: `${name}${part.number}`,
        // Seam numbers restart in every submesh, so shift them to stay unique on the sheets.
        ...(part.edgeLabels && {
          edgeLabels: part.edgeLabels.map((label) => ({
            ...label,
            text: String(Number(label.text) + edgeOffset),
          })),
        }),
      })
    }
    if (result.surface) {
      for (const key of Object.keys(stats) as (keyof SurfaceStats)[]) {
        stats[key] += result.surface[key]
      }
    }
    submeshes.push({
      name,
      islandCount: result.layerCount,
      ...(result.tube && { tube: result.tube }),
      ...(result.projection && { projection: result.projection }),
    })
    results.push(result)
  })

  if (results.length === 0) {
    throw new Error(submeshes.map(({ name, error }) => `Part ${name}: ${error}`).join(' '))
  }
  return {
    // The jobs hold whole meshes, which nobody needs back from the worker.
    params: { axis, thickness, scale },
    layerCount: stats.islandCount,
    openContourCount: 0,
    openLayerCount: 0,
    dowelCount: 0,
    surface: stats,
    submeshes,
    buffers: joinBuffers(results.map((result) => result.buffers)),
    parts,
  }
}

function joinBuffers(all: LayerBuffers[]): LayerBuffers {
  const join = (key: 'positions' | 'normals' | 'colors' | 'outlines' | 'openLines') => {
    const out = new Float32Array(all.reduce((sum, buffers) => sum + buffers[key].length, 0))
    let offset = 0
    for (const buffers of all) {
      out.set(buffers[key], offset)
      offset += buffers[key].length
    }
    return out
  }
  const joinEnds = (key: 'solidEnds' | 'outlineEnds' | 'openEnds') => {
    const out = [0]
    for (const buffers of all) {
      const base = out[out.length - 1]
      for (const end of buffers[key].slice(1)) out.push(base + end)
    }
    return out
  }
  return {
    positions: join('positions'),
    normals: join('normals'),
    colors: join('colors'),
    outlines: join('outlines'),
    openLines: join('openLines'),
    solidEnds: joinEnds('solidEnds'),
    outlineEnds: joinEnds('outlineEnds'),
    openEnds: joinEnds('openEnds'),
  }
}
