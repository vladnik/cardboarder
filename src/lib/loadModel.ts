import { Mesh, type BufferGeometry } from 'three'
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import { repairMesh } from './repairMesh'
import { simplifyMesh } from './simplifyMesh'
import type { MeshData } from './types'

/** Weld grid resolution: vertices closer than about 1/131072 of the model size merge. */
const WELD_STEPS = 2 ** 17

export async function loadModel(fileName: string, data: ArrayBuffer): Promise<MeshData> {
  const extension = fileName.split('.').pop()?.toLowerCase()
  if (extension !== 'stl' && extension !== 'obj') {
    throw new Error('Unsupported file type. Choose an .stl or .obj file.')
  }

  let soup: Float32Array
  try {
    soup = extension === 'stl' ? parseStl(data) : parseObj(data)
  } catch (cause) {
    throw new Error(`Could not read ${fileName}. The file may be damaged.`, { cause })
  }
  // Simplify before repairing so the (string-keyed) repair passes run on the
  // capped mesh rather than the full-density file.
  return repairMesh(await simplifyMesh(weld(soup)))
}

/** Converts any Three.js geometry into welded mesh data. */
export function fromGeometry(geometry: BufferGeometry): MeshData {
  return weld(trianglePositions(geometry))
}

function parseStl(data: ArrayBuffer): Float32Array {
  return trianglePositions(new STLLoader().parse(data))
}

function parseObj(data: ArrayBuffer): Float32Array {
  const root = new OBJLoader().parse(new TextDecoder().decode(data))
  root.updateMatrixWorld(true)

  const parts: Float32Array[] = []
  root.traverse((child) => {
    if (child instanceof Mesh) {
      const geometry = (child.geometry as BufferGeometry).clone().applyMatrix4(child.matrixWorld)
      parts.push(trianglePositions(geometry))
    }
  })

  const merged = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    merged.set(part, offset)
    offset += part.length
  }
  return merged
}

function trianglePositions(geometry: BufferGeometry): Float32Array {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry
  const position = flat.getAttribute('position')
  if (!position) return new Float32Array()
  const out = new Float32Array(position.count * 3)
  for (let i = 0; i < position.count; i++) {
    out[i * 3] = position.getX(i)
    out[i * 3 + 1] = position.getY(i)
    out[i * 3 + 2] = position.getZ(i)
  }
  return out
}

function weld(soup: Float32Array): MeshData {
  if (soup.length < 9) throw new Error('This file contains no triangles.')

  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < soup.length; i++) {
    const value = soup[i]
    if (!Number.isFinite(value)) throw new Error('This file contains invalid coordinates.')
    const axis = i % 3
    if (value < min[axis]) min[axis] = value
    if (value > max[axis]) max[axis] = value
  }

  const size = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2])
  if (size === 0) throw new Error('This model has no size.')

  // The combined key stays below 2^53, so it is exact as a number.
  const toGrid = WELD_STEPS / size
  const stride = WELD_STEPS + 1
  const lookup = new Map<number, number>()
  const positions: number[] = []
  const indices: number[] = []

  const vertexAt = (i: number): number => {
    const x = Math.round((soup[i] - min[0]) * toGrid)
    const y = Math.round((soup[i + 1] - min[1]) * toGrid)
    const z = Math.round((soup[i + 2] - min[2]) * toGrid)
    const key = (x * stride + y) * stride + z
    let index = lookup.get(key)
    if (index === undefined) {
      index = positions.length / 3
      positions.push(soup[i], soup[i + 1], soup[i + 2])
      lookup.set(key, index)
    }
    return index
  }

  for (let i = 0; i + 8 < soup.length; i += 9) {
    const a = vertexAt(i)
    const b = vertexAt(i + 3)
    const c = vertexAt(i + 6)
    if (a !== b && b !== c && c !== a) indices.push(a, b, c)
  }
  if (indices.length === 0) throw new Error('This file contains no usable triangles.')

  return { positions: new Float32Array(positions), indices: new Uint32Array(indices), min, max }
}
