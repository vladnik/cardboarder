import { SphereGeometry, TorusKnotGeometry } from 'three'
import { describe, expect, it } from 'vitest'
import { fromGeometry } from './loadModel'
import { repairMesh } from './repairMesh'
import { simplifyMesh } from './simplifyMesh'

describe('simplifyMesh', () => {
  it('leaves small meshes untouched', async () => {
    const mesh = fromGeometry(new SphereGeometry(30, 16, 12))
    expect(await simplifyMesh(mesh)).toBe(mesh)
  })

  it('reduces dense meshes to the cap, keeps bounds and stays watertight', async () => {
    const mesh = fromGeometry(new SphereGeometry(30, 256, 192))
    const simplified = await simplifyMesh(mesh, 10_000)

    expect(simplified).not.toBe(mesh)
    expect(simplified.indices.length / 3).toBeLessThanOrEqual(10_000)
    expect(simplified.originalTriangleCount).toBe(mesh.indices.length / 3)

    // Every remaining vertex is referenced, and the sphere bounds barely move.
    expect(new Set(simplified.indices).size).toBe(simplified.positions.length / 3)
    for (let axis = 0; axis < 3; axis++) {
      expect(Math.abs(simplified.min[axis] + 30)).toBeLessThan(1)
      expect(Math.abs(simplified.max[axis] - 30)).toBeLessThan(1)
    }

    expect(repairMesh(simplified).health?.watertight).toBe(true)
  })

  it('preserves the earliest original triangle count across repeated simplifications', async () => {
    // A dense file is simplified on load, then again for a surface unwrap;
    // the reported original must stay the loaded file's count (see types.ts),
    // not the intermediate load-time mesh's count.
    const mesh = fromGeometry(new TorusKnotGeometry(40, 12, 120, 24))
    const loaded = await simplifyMesh(mesh, 2_000)
    expect(loaded.originalTriangleCount).toBe(mesh.indices.length / 3)

    const surface = await simplifyMesh(loaded, 150)
    expect(surface.indices.length / 3).toBeLessThanOrEqual(160)
    expect(surface.originalTriangleCount).toBe(mesh.indices.length / 3)
  })

  it('reaches aggressive low-poly targets for surface unwrapping', async () => {
    const mesh = fromGeometry(new TorusKnotGeometry(40, 12, 120, 24))
    const simplified = await simplifyMesh(mesh, 150)

    expect(simplified.indices.length / 3).toBeLessThanOrEqual(160)
    expect(simplified.indices.length / 3).toBeGreaterThan(20)
    expect(simplified.originalTriangleCount).toBe(mesh.indices.length / 3)
  })
})
