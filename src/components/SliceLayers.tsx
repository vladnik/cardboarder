import { useEffect, useMemo } from 'react'
import { BufferAttribute, BufferGeometry, Matrix4, Vector3 } from 'three'
import { AXIS_ORDER } from '../lib/sliceMesh'
import type { Axis, SliceResult } from '../lib/types'

interface Props {
  result: SliceResult
  /** Submesh names hidden from the 3D preview (still included on sheets). */
  hiddenNames?: ReadonlySet<string>
}

function filterRanges(
  data: Float32Array,
  ends: number[],
  hiddenIslands: ReadonlySet<number>,
): Float32Array {
  let total = 0
  for (let i = 0; i < ends.length - 1; i++) {
    if (!hiddenIslands.has(i)) total += (ends[i + 1] - ends[i]) * 3
  }
  const out = new Float32Array(total)
  let offset = 0
  for (let i = 0; i < ends.length - 1; i++) {
    if (hiddenIslands.has(i)) continue
    const slice = data.subarray(ends[i] * 3, ends[i + 1] * 3)
    out.set(slice, offset)
    offset += slice.length
  }
  return out
}

/** Maps slice space (u, v, w) back to model space (x, y, z). */
function sliceToModel(axis: Axis): Matrix4 {
  const [u, v, w] = AXIS_ORDER[axis].map((component) => new Vector3().setComponent(component, 1))
  return new Matrix4().makeBasis(u, v, w)
}

function geometryFrom(attributes: Record<string, Float32Array>): BufferGeometry {
  const geometry = new BufferGeometry()
  for (const [name, array] of Object.entries(attributes)) {
    geometry.setAttribute(name, new BufferAttribute(array, 3))
  }
  return geometry
}

export function SliceLayers({ result, hiddenNames }: Props) {
  const { buffers, params, submeshes } = result
  const matrix = useMemo(() => sliceToModel(params.axis), [params.axis])
  const geometries = useMemo(() => {
    const hiddenIslands = new Set<number>()
    if (hiddenNames && hiddenNames.size > 0 && submeshes) {
      let island = 0
      for (const sub of submeshes) {
        if (hiddenNames.has(sub.name)) {
          for (let k = 0; k < sub.islandCount; k++) hiddenIslands.add(island + k)
        }
        island += sub.islandCount
      }
    }
    const filter = hiddenIslands.size > 0
    return {
      solid: geometryFrom({
        position: filter
          ? filterRanges(buffers.positions, buffers.solidEnds, hiddenIslands)
          : buffers.positions,
        normal: filter
          ? filterRanges(buffers.normals, buffers.solidEnds, hiddenIslands)
          : buffers.normals,
        color: filter
          ? filterRanges(buffers.colors, buffers.solidEnds, hiddenIslands)
          : buffers.colors,
      }),
      outline: geometryFrom({
        position: filter
          ? filterRanges(buffers.outlines, buffers.outlineEnds, hiddenIslands)
          : buffers.outlines,
      }),
      open: geometryFrom({ position: buffers.openLines }),
    }
  }, [buffers, submeshes, hiddenNames])

  useEffect(
    () => () => {
      geometries.solid.dispose()
      geometries.outline.dispose()
      geometries.open.dispose()
    },
    [geometries],
  )

  return (
    <group key={params.axis} matrix={matrix} matrixAutoUpdate={false}>
      <mesh geometry={geometries.solid}>
        <meshStandardMaterial
          vertexColors
          roughness={0.95}
          polygonOffset
          polygonOffsetFactor={1}
          polygonOffsetUnits={1}
        />
      </mesh>
      <lineSegments geometry={geometries.outline}>
        <lineBasicMaterial color="#5e3d1c" />
      </lineSegments>
      <lineSegments geometry={geometries.open}>
        <lineBasicMaterial color="#d4252a" />
      </lineSegments>
    </group>
  )
}
