import { OrbitControls } from '@react-three/drei'
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import { BufferAttribute, BufferGeometry, DoubleSide, PerspectiveCamera, Vector3 } from 'three'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'
import { cutMeshByEdges, cutPlane, resolveEdgeCutPath } from '../lib/submeshes'
import type { MeshData, ReferenceObjectKind, SliceResult, ViewMode } from '../lib/types'
import { ReferenceObject, referenceObjectSize } from './ReferenceObject'
import { SliceLayers } from './SliceLayers'
import type { CutDraft, SubmeshView } from './SubmeshControls'

interface Props {
  mesh: MeshData | null
  modelKey: unknown
  scale: number
  result: SliceResult | null
  mode: ViewMode
  referenceObject: ReferenceObjectKind
  /** Drawn in their own colors instead of the model, or null outside parts mode. */
  submeshes: SubmeshView[] | null
  selectedId: string | null
  draft: CutDraft | null
  onSelect: (id: string) => void
  onPickVertex?: (vertex: number) => void
  onMoveVertex?: (index: number, vertex: number) => void
  onCloseEdgeCut?: () => void
}

/** Finds the vertex of the intersected triangle closest to the hit point. */
function nearestFaceVertex(
  mesh: MeshData,
  event: ThreeEvent<MouseEvent | PointerEvent>,
): number | null {
  if (!event.face) return null
  const local = event.object.worldToLocal(event.point.clone())
  const candidates = [event.face.a, event.face.b, event.face.c]
  let best = candidates[0]
  let bestDist = Infinity
  for (const v of candidates) {
    const dx = mesh.positions[v * 3] - local.x
    const dy = mesh.positions[v * 3 + 1] - local.y
    const dz = mesh.positions[v * 3 + 2] - local.z
    const d = dx * dx + dy * dy + dz * dz
    if (d < bestDist) {
      bestDist = d
      best = v
    }
  }
  return best
}

/** Offset that centres the model on the grid with its base at z = 0. */
function placement(mesh: MeshData, scale: number): [number, number, number] {
  const { min, max } = mesh
  return [(-(min[0] + max[0]) / 2) * scale, (-(min[1] + max[1]) / 2) * scale, -min[2] * scale]
}

function Model({
  mesh,
  scale,
  ghost,
  color = '#5b8fb0',
  highlight = false,
  onSelect,
  onPickVertex,
  draggingVertex = false,
  onDragVertex,
}: {
  mesh: MeshData
  scale: number
  ghost: boolean
  color?: string
  highlight?: boolean
  onSelect?: () => void
  onPickVertex?: (vertex: number) => void
  draggingVertex?: boolean
  onDragVertex?: (vertex: number) => void
}) {
  const geometry = useMemo(() => {
    const next = new BufferGeometry()
    next.setAttribute('position', new BufferAttribute(mesh.positions, 3))
    next.setIndex(new BufferAttribute(mesh.indices, 1))
    return next
  }, [mesh])
  useEffect(() => () => geometry.dispose(), [geometry])

  const handleClick =
    onPickVertex || onSelect
      ? (event: ThreeEvent<MouseEvent>) => {
          // Dragging to orbit or move a dot also ends in a click.
          if (event.delta > 4 || draggingVertex) return
          event.stopPropagation()
          if (onPickVertex) {
            const best = nearestFaceVertex(mesh, event)
            if (best !== null) onPickVertex(best)
            return
          }
          onSelect?.()
        }
      : undefined

  const handlePointerMove =
    draggingVertex && onDragVertex
      ? (event: ThreeEvent<PointerEvent>) => {
          event.stopPropagation()
          const best = nearestFaceVertex(mesh, event)
          if (best !== null) onDragVertex(best)
        }
      : undefined

  return (
    <mesh
      geometry={geometry}
      scale={scale}
      renderOrder={1}
      onClick={handleClick}
      onPointerMove={handlePointerMove}
    >
      <meshStandardMaterial
        key={ghost ? 'ghost' : 'solid'}
        color={color}
        emissive={color}
        emissiveIntensity={highlight ? 0.45 : 0}
        flatShading
        roughness={0.7}
        transparent={ghost}
        opacity={ghost ? (highlight ? 0.45 : 0.28) : 1}
        depthWrite={!ghost}
      />
    </mesh>
  )
}

/** Shows where a plane split will cut a submesh. */
function CutPreview({
  mesh,
  scale,
  draft,
}: {
  mesh: MeshData
  scale: number
  draft: Extract<CutDraft, { kind: 'plane' }>
}) {
  const center = mesh.min.map((low, k) => ((low + mesh.max[k]) / 2) * scale)
  const [x, y, z] = mesh.max.map((high, k) => (high - mesh.min[k]) * scale)
  center[['x', 'y', 'z'].indexOf(draft.axis)] = cutPlane(mesh, draft) * scale
  const margin = Math.max(x, y, z) * 0.1
  const [width, height, rotation] = {
    x: [z, y, [0, Math.PI / 2, 0]],
    y: [x, z, [Math.PI / 2, 0, 0]],
    z: [x, y, [0, 0, 0]],
  }[draft.axis] as [number, number, [number, number, number]]
  return (
    <mesh position={center as [number, number, number]} rotation={rotation} renderOrder={2}>
      <planeGeometry args={[width + margin, height + margin]} />
      <meshBasicMaterial
        color="#ff5a4f"
        side={DoubleSide}
        transparent
        opacity={0.4}
        depthWrite={false}
      />
    </mesh>
  )
}

/** Shows the manually selected surface edges and anchor vertices for an edge cut. */
function EdgeCutPreview({
  mesh,
  scale,
  draft,
  draggingIndex,
  onStartDrag,
}: {
  mesh: MeshData
  scale: number
  draft: Extract<CutDraft, { kind: 'edges' }>
  draggingIndex: number | null
  onStartDrag: (index: number, clientX: number, clientY: number) => void
}) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
  useEffect(() => {
    const cursor =
      draggingIndex !== null ? 'grabbing' : hoveredIndex !== null ? 'grab' : ''
    if (!cursor) return
    const previous = document.body.style.cursor
    document.body.style.cursor = cursor
    return () => {
      document.body.style.cursor = previous
    }
  }, [draggingIndex, hoveredIndex])

  const path = useMemo(
    () => resolveEdgeCutPath(mesh, draft.vertices, draft.closed),
    [mesh, draft.vertices, draft.closed],
  )
  const previewParts = useMemo(
    () => cutMeshByEdges(mesh, draft.vertices, draft.closed),
    [mesh, draft.vertices, draft.closed],
  )
  const highlightGeometries = useMemo(() => {
    if (!previewParts || previewParts.length < 2) return []
    return previewParts.slice(1).map((part) => {
      const geom = new BufferGeometry()
      geom.setAttribute('position', new BufferAttribute(part.positions, 3))
      geom.setIndex(new BufferAttribute(part.indices, 1))
      return geom
    })
  }, [previewParts])
  useEffect(
    () => () => {
      for (const geom of highlightGeometries) geom.dispose()
    },
    [highlightGeometries],
  )
  const lineGeometry = useMemo(() => {
    const geom = new BufferGeometry()
    if (path.length >= 2) {
      const coords = new Float32Array((path.length - 1) * 6)
      for (let i = 0; i < path.length - 1; i++) {
        const a = path[i] * 3
        const b = path[i + 1] * 3
        coords[i * 6] = mesh.positions[a] * scale
        coords[i * 6 + 1] = mesh.positions[a + 1] * scale
        coords[i * 6 + 2] = mesh.positions[a + 2] * scale
        coords[i * 6 + 3] = mesh.positions[b] * scale
        coords[i * 6 + 4] = mesh.positions[b + 1] * scale
        coords[i * 6 + 5] = mesh.positions[b + 2] * scale
      }
      geom.setAttribute('position', new BufferAttribute(coords, 3))
    }
    return geom
  }, [mesh, path, scale])
  useEffect(() => () => lineGeometry.dispose(), [lineGeometry])

  const span = Math.max(
    mesh.max[0] - mesh.min[0],
    mesh.max[1] - mesh.min[1],
    mesh.max[2] - mesh.min[2],
  )
  const markerRadius = Math.max(0.5, span * scale * 0.012)

  return (
    <group>
      {highlightGeometries.map((geom, i) => (
        <mesh key={i} geometry={geom} scale={scale} renderOrder={2} raycast={() => null}>
          <meshStandardMaterial
            color="#ff5a4f"
            emissive="#ff5a4f"
            emissiveIntensity={0.35}
            flatShading
            roughness={0.7}
            side={DoubleSide}
            transparent
            opacity={0.65}
            depthWrite={false}
            polygonOffset
            polygonOffsetFactor={-1}
            polygonOffsetUnits={-1}
          />
        </mesh>
      ))}
      {path.length >= 2 && (
        <lineSegments geometry={lineGeometry} renderOrder={3}>
          <lineBasicMaterial color="#ff5a4f" depthTest={false} />
        </lineSegments>
      )}
      {draft.vertices.map((v, i) => {
        const isFirst = i === 0
        const isActive = draggingIndex === i || hoveredIndex === i
        const visualRadius = markerRadius * (isFirst ? 1.35 : 1) * (isActive ? 1.3 : 1)
        const hitRadius = markerRadius * (isFirst ? 2.6 : 2)
        const position: [number, number, number] = [
          mesh.positions[v * 3] * scale,
          mesh.positions[v * 3 + 1] * scale,
          mesh.positions[v * 3 + 2] * scale,
        ]
        return (
          <group key={i} position={position}>
            <mesh renderOrder={4}>
              <sphereGeometry args={[visualRadius, 12, 12]} />
              <meshBasicMaterial
                color={isActive ? '#ffffff' : isFirst ? '#ffd166' : '#ff5a4f'}
                depthTest={false}
              />
            </mesh>
            {draggingIndex === null && (
              <mesh
                renderOrder={5}
                onPointerOver={(event) => {
                  event.stopPropagation()
                  setHoveredIndex(i)
                }}
                onPointerOut={(event) => {
                  event.stopPropagation()
                  setHoveredIndex((current) => (current === i ? null : current))
                }}
                onPointerDown={(event) => {
                  event.stopPropagation()
                  onStartDrag(i, event.clientX, event.clientY)
                }}
              >
                <sphereGeometry args={[hitRadius, 10, 10]} />
                <meshBasicMaterial transparent opacity={0} depthWrite={false} depthTest={false} />
              </mesh>
            )}
          </group>
        )
      })}
    </group>
  )
}

function FitCamera({
  bounds,
  fitKey,
}: {
  bounds: { size: Vector3; center: Vector3 }
  fitKey: unknown
}) {
  const camera = useThree((state) => state.camera) as PerspectiveCamera
  const controls = useThree((state) => state.controls) as OrbitControlsImpl | null
  const invalidate = useThree((state) => state.invalidate)
  const latestBounds = useRef(bounds)
  latestBounds.current = bounds

  useEffect(() => {
    if (!controls) return
    const { size, center } = latestBounds.current
    const radius = size.length() / 2
    const vertical = (camera.fov * Math.PI) / 360
    const horizontal = Math.atan(Math.tan(vertical) * camera.aspect)
    const distance = (radius / Math.sin(Math.min(vertical, horizontal))) * 1.1

    camera.near = distance / 100
    camera.far = distance * 50
    camera.position.copy(center).addScaledVector(new Vector3(1, -1.4, 0.9).normalize(), distance)
    camera.updateProjectionMatrix()
    controls.target.copy(center)
    controls.update()
    invalidate()
  }, [camera, controls, invalidate, fitKey])

  return null
}

function Floor({ extent }: { extent: number }) {
  // Cells are a power of ten in mm, so the grid also works as a rough ruler.
  const cell = 10 ** Math.max(0, Math.floor(Math.log10(extent)) - 1)
  const divisions = Math.min(200, Math.ceil((extent * 2) / cell / 2) * 2)
  return (
    <gridHelper
      key={`${cell}-${divisions}`}
      args={[cell * divisions, divisions, '#7a7f7a', '#404040']}
      rotation-x={Math.PI / 2}
    />
  )
}

export function Viewer({
  mesh,
  modelKey,
  scale,
  result,
  mode,
  referenceObject,
  submeshes,
  selectedId,
  draft,
  onSelect,
  onPickVertex,
  onMoveVertex,
  onCloseEdgeCut,
}: Props) {
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null)
  const dragRef = useRef<{ index: number; startX: number; startY: number; moved: boolean } | null>(
    null,
  )
  const justDraggedRef = useRef(false)
  const closeRef = useRef(onCloseEdgeCut)
  closeRef.current = onCloseEdgeCut
  const vertexCountRef = useRef(draft?.kind === 'edges' ? draft.vertices.length : 0)
  vertexCountRef.current = draft?.kind === 'edges' ? draft.vertices.length : 0

  useEffect(() => {
    if (draft?.kind !== 'edges') {
      dragRef.current = null
      setDraggingIndex(null)
    }
  }, [draft?.kind])

  // Always attached: a quick tap can release before a listener added on press would exist.
  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || drag.moved) return
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 4) {
        drag.moved = true
      }
    }
    const stop = () => {
      const drag = dragRef.current
      if (!drag) return
      dragRef.current = null
      setDraggingIndex(null)
      justDraggedRef.current = true
      requestAnimationFrame(() => {
        justDraggedRef.current = false
      })
      if (!drag.moved && drag.index === 0 && vertexCountRef.current >= 3) {
        closeRef.current?.()
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
  }, [])

  const startDrag = (index: number, startX: number, startY: number) => {
    dragRef.current = { index, startX, startY, moved: false }
    setDraggingIndex(index)
  }

  const selected = submeshes?.find(({ id }) => id === selectedId)
  const hiddenNames = useMemo(() => {
    if (!submeshes) return undefined
    const names = new Set<string>()
    for (const { name, options } of submeshes) {
      if (options.hidden) names.add(name)
    }
    return names.size > 0 ? names : undefined
  }, [submeshes])
  const size = useMemo(() => {
    if (!mesh) return new Vector3(100, 100, 50)
    const { min, max } = mesh
    return new Vector3(max[0] - min[0], max[1] - min[1], max[2] - min[2]).multiplyScalar(scale)
  }, [mesh, scale])

  const refSize = referenceObjectSize(referenceObject)
  const sceneBounds = useMemo(() => {
    if (!refSize) {
      return {
        size,
        center: new Vector3(0, 0, size.z / 2),
        extent: Math.max(size.x, size.y, size.z),
      }
    }
    const gap = Math.max(15, Math.min(size.x, refSize[0]) * 0.25)
    const minX = -size.x / 2
    const maxX = size.x / 2 + gap + refSize[0]
    const totalX = maxX - minX
    const totalY = Math.max(size.y, refSize[1])
    const totalZ = Math.max(size.z, refSize[2])
    return {
      size: new Vector3(totalX, totalY, totalZ),
      center: new Vector3((minX + maxX) / 2, 0, totalZ / 2),
      extent: Math.max(Math.abs(minX), Math.abs(maxX), totalY, totalZ),
    }
  }, [size, refSize])

  const isEdgeCut = draft?.kind === 'edges'
  const fitKey = useMemo(() => ({ modelKey, referenceObject }), [modelKey, referenceObject])

  return (
    <Canvas frameloop="demand" camera={{ up: [0, 0, 1], fov: 40, position: [150, -200, 130] }}>
      {/* Matches --stage in styles.css. */}
      <color attach="background" args={['#2a2a2a']} />
      <hemisphereLight args={['#ffffff', '#9a9184', 1.8]} />
      <directionalLight position={[2, -3, 5]} intensity={2} />
      <directionalLight position={[-4, 2, 1]} intensity={0.6} />
      <Floor extent={sceneBounds.extent} />
      <axesHelper args={[sceneBounds.extent * 0.6]} />
      {mesh && (mode !== 'slices' || isEdgeCut) && (
        <group position={placement(mesh, scale)}>
          {submeshes ? (
            submeshes
              .filter(({ options }) => !options.hidden && !options.removed)
              .map(({ id, mesh: part, color, options }) => (
                <Model
                  key={id}
                  mesh={part}
                  scale={scale}
                  ghost={(!isEdgeCut && mode === 'both') || options.method === 'skip'}
                  color={color}
                  highlight={id === selectedId}
                  onSelect={() => onSelect(id)}
                  onPickVertex={
                    draft?.kind === 'edges' && id === selectedId && onPickVertex
                      ? (vertex) => {
                          if (!justDraggedRef.current) onPickVertex(vertex)
                        }
                      : undefined
                  }
                  draggingVertex={
                    draft?.kind === 'edges' && id === selectedId && draggingIndex !== null
                  }
                  onDragVertex={
                    draft?.kind === 'edges' &&
                    id === selectedId &&
                    draggingIndex !== null &&
                    onMoveVertex
                      ? (vertex) => {
                          if (dragRef.current?.moved) onMoveVertex(draggingIndex, vertex)
                        }
                      : undefined
                  }
                />
              ))
          ) : (
            <Model mesh={mesh} scale={scale} ghost={!isEdgeCut && mode === 'both'} />
          )}
        </group>
      )}
      {mesh && selected && draft && (
        <group position={placement(mesh, scale)}>
          {draft.kind === 'plane' ? (
            <CutPreview mesh={selected.mesh} scale={scale} draft={draft} />
          ) : (
            <EdgeCutPreview
              mesh={selected.mesh}
              scale={scale}
              draft={draft}
              draggingIndex={draggingIndex}
              onStartDrag={startDrag}
            />
          )}
        </group>
      )}
      {mesh && result && mode !== 'model' && !isEdgeCut && (
        <group position={placement(mesh, result.params.scale)}>
          <SliceLayers result={result} hiddenNames={hiddenNames} />
        </group>
      )}
      {referenceObject !== 'none' && <ReferenceObject kind={referenceObject} modelSize={size} />}
      <OrbitControls makeDefault enableDamping={false} enabled={draggingIndex === null} />
      <FitCamera bounds={sceneBounds} fitKey={fitKey} />
    </Canvas>
  )
}
