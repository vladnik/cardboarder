import type { MeshData, Rotation } from './types'

const DEG_TO_RAD = Math.PI / 180

function cleanTrig(value: number): number {
  return Math.abs(value) < 1e-12 ? 0 : value
}

/**
 * Rotates a mesh around its bounding-box centre by horizontal (Z) then vertical (X)
 * angles in degrees. Preserves topology, winding, and health.
 */
export function rotateMesh(mesh: MeshData, rotation: Rotation): MeshData {
  const { horizontal, vertical } = rotation
  if (horizontal === 0 && vertical === 0) return mesh

  const rz = horizontal * DEG_TO_RAD
  const rx = vertical * DEG_TO_RAD

  const cz = cleanTrig(Math.cos(rz))
  const sz = cleanTrig(Math.sin(rz))
  const cx = cleanTrig(Math.cos(rx))
  const sx = cleanTrig(Math.sin(rx))

  // R = Rx * Rz (horizontal turntable around Z, then vertical tilt around X)
  const m00 = cz
  const m01 = -sz
  const m02 = 0
  const m10 = cx * sz
  const m11 = cx * cz
  const m12 = -sx
  const m20 = sx * sz
  const m21 = sx * cz
  const m22 = cx

  const ox = (mesh.min[0] + mesh.max[0]) / 2
  const oy = (mesh.min[1] + mesh.max[1]) / 2
  const oz = (mesh.min[2] + mesh.max[2]) / 2

  const src = mesh.positions
  const out = new Float32Array(src.length)
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]

  for (let i = 0; i < src.length; i += 3) {
    const px = src[i] - ox
    const py = src[i + 1] - oy
    const pz = src[i + 2] - oz

    const nx = m00 * px + m01 * py + m02 * pz + ox
    const ny = m10 * px + m11 * py + m12 * pz + oy
    const nz = m20 * px + m21 * py + m22 * pz + oz

    out[i] = nx
    out[i + 1] = ny
    out[i + 2] = nz

    if (nx < min[0]) min[0] = nx
    if (nx > max[0]) max[0] = nx
    if (ny < min[1]) min[1] = ny
    if (ny > max[1]) max[1] = ny
    if (nz < min[2]) min[2] = nz
    if (nz > max[2]) max[2] = nz
  }

  return { ...mesh, positions: out, min, max }
}
