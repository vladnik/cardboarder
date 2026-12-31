import { BoxGeometry, Mesh, SphereGeometry } from 'three'
import { STLExporter } from 'three/addons/exporters/STLExporter.js'
import { describe, expect, it } from 'vitest'
import { loadModel } from './loadModel'
import { MAX_TRIANGLES } from './simplifyMesh'

const encode = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer
const box = () => new Mesh(new BoxGeometry(10, 20, 30))

const TWO_OBJECTS = `
o first
v 0 0 0
v 1 0 0
v 0 1 0
f 1 2 3
o second
v 5 5 5
v 6 5 5
v 6 6 5
v 5 6 5
f 4 5 6 7
`

describe('loadModel', () => {
  it('reads ASCII STL and welds shared corners', async () => {
    const mesh = await loadModel('box.stl', encode(new STLExporter().parse(box())))
    expect(mesh.positions.length / 3).toBe(8)
    expect(mesh.indices.length / 3).toBe(12)
    expect(mesh.min).toEqual([-5, -10, -15])
    expect(mesh.max).toEqual([5, 10, 15])
    expect(mesh.originalTriangleCount).toBeUndefined()
  })

  it('reads binary STL', async () => {
    const view = new STLExporter().parse(box(), { binary: true })
    const bytes = new Uint8Array(view.byteLength)
    bytes.set(new Uint8Array(view.buffer as ArrayBuffer, view.byteOffset, view.byteLength))
    const mesh = await loadModel('BOX.STL', bytes.buffer)
    expect(mesh.positions.length / 3).toBe(8)
    expect(mesh.indices.length / 3).toBe(12)
  })

  it('merges every object in an OBJ and triangulates quads', async () => {
    const mesh = await loadModel('two.obj', encode(TWO_OBJECTS))
    expect(mesh.indices.length / 3).toBe(3)
    expect(mesh.positions.length / 3).toBe(7)
    expect(mesh.max).toEqual([6, 6, 5])
  })

  it('simplifies dense models to the triangle cap', async () => {
    const dense = new Mesh(new SphereGeometry(10, 220, 160))
    const mesh = await loadModel('dense.stl', encode(new STLExporter().parse(dense)))
    expect(mesh.indices.length / 3).toBeLessThanOrEqual(MAX_TRIANGLES)
    expect(mesh.originalTriangleCount).toBeGreaterThan(MAX_TRIANGLES)
    expect(mesh.originalTriangleCount).toBeGreaterThan(mesh.indices.length / 3)
    expect(mesh.health?.watertight).toBe(true)
  })

  it('rejects unsupported, empty and damaged files', async () => {
    await expect(loadModel('model.step', encode(''))).rejects.toThrow('Unsupported file type')
    await expect(loadModel('empty.obj', encode('# nothing'))).rejects.toThrow('no triangles')
    await expect(loadModel('bad.stl', encode('garbage'))).rejects.toThrow()
    await expect(
      loadModel('nan.obj', encode('v a b c\nv 1 0 0\nv 0 1 0\nf 1 2 3')),
    ).rejects.toThrow('invalid coordinates')
  })
})
