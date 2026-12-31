import type { MeshData } from './types'

/**
 * Models with more triangles than this are automatically simplified when loaded.
 * Slicing, unwrapping and packing all scale with the triangle count, and a
 * typical scanned or sculpted model (hundreds of thousands of triangles) is
 * far denser than cardboard layers can reproduce, so cap the working mesh.
 */
export const MAX_TRIANGLES = 50_000

/**
 * Reduces a mesh to at most `maxTriangles` triangles with meshoptimizer's
 * edge-collapse simplifier, which preserves silhouettes and borders far better
 * than vertex clustering. Returns the mesh unchanged when it is already small
 * enough, or when simplification is unavailable in this environment.
 */
export async function simplifyMesh(
  mesh: MeshData,
  maxTriangles: number = MAX_TRIANGLES,
): Promise<MeshData> {
  const triangleCount = mesh.indices.length / 3
  if (triangleCount <= maxTriangles) return mesh

  try {
    const { MeshoptSimplifier } = await import('meshoptimizer/simplifier')
    await MeshoptSimplifier.ready
    if (!MeshoptSimplifier.supported) return mesh

    // The simplifier stops once its error budget is spent, so a very dense
    // model may need a few passes; each is measured from the current mesh, so
    // repeated passes accumulate enough error to reach the target count.
    const simplifyTo = (target: number): Uint32Array => {
      let current = mesh.indices
      for (let pass = 0; pass < 8 && current.length / 3 > target; pass++) {
        const [simplified] = MeshoptSimplifier.simplify(
          new Uint32Array(current),
          mesh.positions,
          3,
          target * 3,
          1,
          ['LockBorder'],
        )
        if (simplified.length === 0 || simplified.length >= current.length) break
        current = simplified
      }
      // For aggressive low-poly targets (e.g. surface unwraps), allow border/high-error
      // collapses if the locked-border passes stalled above the target.
      if (current.length / 3 > target) {
        for (let pass = 0; pass < 4 && current.length / 3 > target; pass++) {
          const [simplified] = MeshoptSimplifier.simplify(
            new Uint32Array(current),
            mesh.positions,
            3,
            target * 3,
            1e6,
            [],
          )
          if (simplified.length === 0 || simplified.length >= current.length) break
          current = simplified
        }
      }
      return current
    }

    // Occasionally a collapse sequence ends with a duplicated face (typically
    // at a pole-like singularity), which repair would turn into a pinhole.
    // Retrying at a slightly lower target changes the sequence and avoids it;
    // the final attempt keeps the duplicate-free form either way.
    let indices = mesh.indices
    const targets = [maxTriangles, Math.floor(maxTriangles * 0.95), Math.floor(maxTriangles * 0.9)]
    for (const target of new Set(targets)) {
      const candidate = simplifyTo(target)
      if (candidate === mesh.indices || candidate.length === 0) break
      const [clean, removed] = dedupeTriangles(candidate)
      indices = clean
      if (!removed) break
    }
    if (indices === mesh.indices || indices.length === 0) return mesh

    // Drop vertices the simplified index no longer references. compactMesh
    // rewrites the index in place, so hand it the array we keep using.
    const [remap, unique] = MeshoptSimplifier.compactMesh(indices)
    const positions = new Float32Array(unique * 3)
    const min: [number, number, number] = [Infinity, Infinity, Infinity]
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
    for (let vertex = 0; vertex < remap.length; vertex++) {
      const target = remap[vertex]
      if (target === 0xffffffff) continue
      const source = vertex * 3
      const dest = target * 3
      for (let axis = 0; axis < 3; axis++) {
        const value = mesh.positions[source + axis]
        positions[dest + axis] = value
        if (value < min[axis]) min[axis] = value
        if (value > max[axis]) max[axis] = value
      }
    }

    return {
      positions,
      indices,
      min,
      max,
      ...(mesh.health ? { health: mesh.health } : {}),
      // Keep the earliest count: a mesh already simplified on load (e.g. capped
      // at MAX_TRIANGLES) keeps the loaded file's count through a later
      // surface-mode simplification instead of reporting the intermediate one.
      originalTriangleCount: mesh.originalTriangleCount ?? triangleCount,
    }
  } catch {
    // WASM unavailable or the simplifier rejected this mesh: keep the original.
    return mesh
  }
}

/** Removes triangles whose sorted vertex triple already appeared. Returns whether any were dropped. */
function dedupeTriangles(indices: Uint32Array): [Uint32Array, boolean] {
  const seen = new Set<string>()
  const out: number[] = []
  let removed = false
  for (let i = 0; i < indices.length; i += 3) {
    const triple = [indices[i], indices[i + 1], indices[i + 2]].sort((a, b) => a - b)
    const key = triple.join(',')
    if (seen.has(key)) {
      removed = true
      continue
    }
    seen.add(key)
    out.push(indices[i], indices[i + 1], indices[i + 2])
  }
  return [removed ? new Uint32Array(out) : indices, removed]
}
