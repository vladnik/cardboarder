import type { Vector3 } from 'three'
import type { ReferenceObjectKind } from '../lib/types'

export interface ReferenceObjectInfo {
  id: ReferenceObjectKind
  label: string
  /** Bounding box [x, y, z] in mm, or null for 'none'. */
  size: [number, number, number] | null
}

export const REFERENCE_OBJECTS: ReferenceObjectInfo[] = [
  { id: 'none', label: 'None', size: null },
  { id: 'can', label: 'Soda can (122 mm)', size: [66, 66, 122] },
  { id: 'mug', label: 'Coffee mug (96 mm)', size: [110, 82, 96] },
  { id: 'a4', label: 'A4 sheet (210 × 297 mm)', size: [210, 297, 1] },
  { id: 'human', label: 'Human (170 cm)', size: [520, 240, 1700] },
]

export function referenceObjectSize(kind: ReferenceObjectKind): [number, number, number] | null {
  return REFERENCE_OBJECTS.find((item) => item.id === kind)?.size ?? null
}

function ReferenceMaterial() {
  return (
    <meshStandardMaterial
      color="#8b918c"
      flatShading
      roughness={0.85}
      transparent
      opacity={0.75}
    />
  )
}

function SodaCan() {
  return (
    <group>
      {/* Bottom taper: z = 0..6 */}
      <mesh position={[0, 0, 3]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[33, 27, 6, 24]} />
        <ReferenceMaterial />
      </mesh>
      {/* Main body: z = 6..112 */}
      <mesh position={[0, 0, 59]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[33, 33, 106, 24]} />
        <ReferenceMaterial />
      </mesh>
      {/* Top taper: z = 112..122 */}
      <mesh position={[0, 0, 117]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[27, 33, 10, 24]} />
        <ReferenceMaterial />
      </mesh>
    </group>
  )
}

function CoffeeMug() {
  return (
    <group position={[-14, 0, 0]}>
      {/* Mug body: ⌀82 mm × 96 mm */}
      <mesh position={[0, 0, 48]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[41, 41, 96, 24]} />
        <ReferenceMaterial />
      </mesh>
      {/* Handle on +X side */}
      <mesh position={[41, 0, 48]} rotation={[Math.PI / 2, 0, -Math.PI / 2]}>
        <torusGeometry args={[22, 5.5, 10, 18, Math.PI]} />
        <ReferenceMaterial />
      </mesh>
    </group>
  )
}

function A4Sheet() {
  return (
    <mesh position={[0, 0, 0.5]}>
      <boxGeometry args={[210, 297, 1]} />
      <ReferenceMaterial />
    </mesh>
  )
}

function HumanFigure() {
  return (
    <group>
      {/* Legs: z = 0..820 */}
      <mesh position={[-90, 0, 410]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[58, 48, 820, 14]} />
        <ReferenceMaterial />
      </mesh>
      <mesh position={[90, 0, 410]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[58, 48, 820, 14]} />
        <ReferenceMaterial />
      </mesh>
      {/* Torso: z = 820..1380 */}
      <mesh position={[0, 0, 1100]}>
        <boxGeometry args={[340, 190, 560]} />
        <ReferenceMaterial />
      </mesh>
      {/* Arms: z = 780..1360 */}
      <mesh position={[-218, 0, 1070]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[42, 36, 580, 12]} />
        <ReferenceMaterial />
      </mesh>
      <mesh position={[218, 0, 1070]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[42, 36, 580, 12]} />
        <ReferenceMaterial />
      </mesh>
      {/* Neck: z = 1380..1465 */}
      <mesh position={[0, 0, 1422]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[48, 52, 85, 14]} />
        <ReferenceMaterial />
      </mesh>
      {/* Head: z = 1470..1700 */}
      <mesh position={[0, 0, 1585]}>
        <sphereGeometry args={[115, 18, 14]} />
        <ReferenceMaterial />
      </mesh>
    </group>
  )
}

interface Props {
  kind: ReferenceObjectKind
  modelSize: Vector3
}

/** Places a real-world scale reference object on the floor beside the model. */
export function ReferenceObject({ kind, modelSize }: Props) {
  const refSize = referenceObjectSize(kind)
  if (!refSize) return null

  const gap = Math.max(15, Math.min(modelSize.x, refSize[0]) * 0.25)
  const offsetX = modelSize.x / 2 + refSize[0] / 2 + gap

  return (
    <group position={[offsetX, 0, 0]}>
      {kind === 'can' && <SodaCan />}
      {kind === 'mug' && <CoffeeMug />}
      {kind === 'a4' && <A4Sheet />}
      {kind === 'human' && <HumanFigure />}
    </group>
  )
}
