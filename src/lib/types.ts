export type Axis = 'x' | 'y' | 'z'
export interface Rotation {
  /** Horizontal rotation around the vertical Z axis, in degrees. */
  horizontal: number
  /** Vertical tilt around the horizontal X axis, in degrees. */
  vertical: number
}
export interface CropBounds {
  /** Normalized [min, max] range in [0, 1] along each axis. */
  x: [number, number]
  y: [number, number]
  z: [number, number]
}
export const DEFAULT_CROP: CropBounds = { x: [0, 1], y: [0, 1], z: [0, 1] }
export type Unit = 'mm' | 'cm' | 'in'
export type ViewMode = 'model' | 'slices' | 'both' | 'sheets'
export type ReferenceObjectKind = 'none' | 'can' | 'mug' | 'a4' | 'human'

export const UNIT_TO_MM: Record<Unit, number> = { mm: 1, cm: 10, in: 25.4 }

export interface MeshHealth {
  watertight: boolean
  /** Edges referenced by only 1 triangle after repair (open holes). */
  boundaryEdges: number
  /** Edges shared by 3 or more triangles (non-manifold). */
  nonManifoldEdges: number
  /** Duplicate triangles removed during repair. */
  duplicatesRemoved: number
  /** Simple closed hole loops patched during repair. */
  holesFilled: number
  /** Triangles whose winding was flipped to make normals consistent and outward. */
  facesFlipped: number
}

/** Triangle mesh with shared (welded) vertices, in the file's own units. */
export interface MeshData {
  positions: Float32Array
  indices: Uint32Array
  min: [number, number, number]
  max: [number, number, number]
  health?: MeshHealth
  /** Triangles in the loaded file before automatic simplification, when it was reduced. */
  originalTriangleCount?: number
}

export interface DowelParams {
  /** Number of alignment dowel holes to place (0 disables dowels). */
  count: number
  /** Dowel hole diameter in mm. */
  diameter: number
}

export interface WaffleOffset {
  x: number
  y: number
  z: number
}

export interface WaffleParams {
  /** Distance between the centres of neighbouring ribs in mm. */
  spacing: number
  /** Extra notch width on top of the cardboard thickness in mm. Negative for a tighter fit. */
  clearance: number
  /** Per-axis offset of rib planes in mm. */
  offset?: WaffleOffset
}

export interface WaffleStats {
  ribs: { axis: Axis; count: number }[]
  /** Places where two ribs slot together. */
  joints: number
  /** Pieces that cross no other rib, so nothing holds them. */
  loosePieces: number
  /** Pieces that their notches cut into several parts. */
  brokenPieces: number
}

export type FoldKind = 'mountain' | 'valley'

export interface Fold {
  /** Segment [x1, y1, x2, y2] in mm. */
  seg: [number, number, number, number]
  kind: FoldKind
}

export interface SurfaceParams {
  /** Glue tab width in mm (0 disables glue tabs). */
  tabWidth: number
  /** Minimum dihedral angle in degrees to draw a fold line (flatter folds are hidden). */
  minFoldAngle: number
  /** Maximum unfolded island span in mm (0 = no limit). */
  maxIslandSize?: number
  /** Color each unfolded island distinctly in the 3D view. */
  colorIslands?: boolean
}

export interface SurfaceStats {
  /** Number of unfolded islands (nets) to cut. */
  islandCount: number
  /** Number of faces/triangles in the unfolded mesh. */
  faceCount: number
  /** Number of mountain (convex) fold lines. */
  mountainFolds: number
  /** Number of valley (concave) fold lines. */
  valleyFolds: number
  /** Number of cut seam edges between islands. */
  seamEdges: number
}

/** Unwraps a curved tube along its spine, one unrolled band per segment. */
export interface TubeParams extends SurfaceParams {
  /** Number of bands along the spine. */
  segments: number
  /** Number of flat sides around the tube. */
  sides: number
}

export interface TubeStats {
  /** Whether the spine returns to its start, as in a torus. */
  closed: boolean
  /** Spine length in mm. */
  length: number
  ringCount: number
  /** Share of the model's volume that the traced tube accounts for, in [0, 1]. */
  coverage: number
}

/** Projects a whole part onto one flat plane and adjusts its size for surface curvature. */
export type ProjectionParams = SurfaceParams

export interface ProjectionStats {
  /** Largest distance in mm between the surface and its projection plane. */
  maxDeviation: number
}

export type UnwrapMethod = 'surface' | 'projection' | 'tube' | 'skip'

/** A plane that splits one submesh in two. */
export interface PlaneSubmeshCut {
  kind?: 'plane'
  /** Id of the submesh to split. */
  target: string
  axis: Axis
  /** Position between the submesh's bounds along the axis, in (0, 1). */
  position: number
}

/** A manual surface-edge cut specified by ordered vertex indices on the target submesh. */
export interface EdgeSubmeshCut {
  kind: 'edges'
  /** Id of the submesh to split. */
  target: string
  /** Ordered anchor vertices along the surface; consecutive pairs follow shortest mesh edges. */
  vertices: number[]
  /** Whether the last vertex connects back to the first to form a closed loop. */
  closed: boolean
}

/** Strips inward-facing triangles (inner walls of a hollow/thickened shell). */
export interface OuterShellSubmeshCut {
  kind: 'outer'
  /** Id of the submesh to strip inner walls from. */
  target: string
}

export type SubmeshCut = PlaneSubmeshCut | EdgeSubmeshCut | OuterShellSubmeshCut

export interface SubmeshOptions {
  method: UnwrapMethod
  /** Target triangle count for the triangle unwrap. */
  triangles: number
  /** Bands along the spine for the tube unwrap. */
  segments: number
  /** Sides around the tube for the tube unwrap. */
  sides: number
  /** Hidden from the 3D viewport (still included on sheets). */
  hidden?: boolean
  /** Removed from both the 3D viewport and the unwrap/sheets. */
  removed?: boolean
}

/** One submesh to unwrap, with exactly one of `surface`, `projection` and `tube` set. */
export interface SubmeshJob {
  name: string
  mesh: MeshData
  surface?: SurfaceParams
  projection?: ProjectionParams
  tube?: TubeParams
}

export interface SubmeshResult {
  name: string
  islandCount: number
  tube?: TubeStats
  projection?: ProjectionStats
  /** Why the submesh could not be unwrapped. */
  error?: string
}

export interface SliceParams {
  /** Slice axis of a stack or vertical axis of a waffle grid. */
  axis: Axis
  /** Cardboard thickness in mm. */
  thickness: number
  /** Multiplier from file units to mm. */
  scale: number
  /** Optional alignment dowel holes for stacked slices. */
  dowels?: DowelParams
  /** Builds an interlocking waffle grid instead of a stack. */
  waffle?: WaffleParams
  /** Builds a low-poly papercraft surface unwrap with mountain/valley folds and tabs. */
  surface?: SurfaceParams
  /** Builds flat pieces by projecting patches of the surface onto planes. */
  projection?: ProjectionParams
  /** Builds a spine-guided unwrap of a curved tube. */
  tube?: TubeParams
  /** Unwraps these submeshes, each with its own method, instead of the whole mesh. */
  submeshes?: SubmeshJob[]
}

/** Flat list of 2D points: [u0, v0, u1, v1, ...], in mm. */
export type Contour = number[]

export interface SliceLayer {
  /** Bottom of the cardboard sheet along the slice axis, in mm. */
  bottom: number
  /** Height at which the mesh was sampled, in mm. */
  plane: number
  closed: Contour[]
  open: Contour[]
}

/** One flat piece of cardboard to cut, in its own space: mm, origin top left, y down. */
export interface Part {
  /** Sequential from 1, from the bottom layer up. */
  number: number
  /** Layer or rib the part belongs to, from 1. */
  layer: number
  width: number
  height: number
  /** Outer contour first, then any holes. */
  contours: Contour[]
  /** Point on the material with the distance to the nearest cut. */
  label: { x: number; y: number; clearance: number }
  /** Shown instead of the number, e.g. "X3" for a waffle rib. */
  name?: string
  /** Optional label override for tiled pieces of an oversized part (e.g. "1A"). */
  tileLabel?: string
  /** Fold/score lines in part space (mm), including glue tab folds. */
  folds?: Fold[]
  /** Alignment/registration mark segments in part space (mm), e.g. for straight-seam tiles. */
  marks?: [number, number, number, number][]
  /** Extra labels in part space (mm), e.g. numbered edge tabs and matching edges. */
  edgeLabels?: { text: string; x: number; y: number; size: number }[]
}

/** Vertex buffers for all layers, in layer order so a draw range can reveal them. */
export interface LayerBuffers {
  positions: Float32Array
  normals: Float32Array
  colors: Float32Array
  outlines: Float32Array
  openLines: Float32Array
  /** Cumulative vertex counts; entry n is the count for the first n layers. */
  solidEnds: number[]
  outlineEnds: number[]
  openEnds: number[]
}

export interface SliceProgress {
  /** Progress fraction in [0, 1]. */
  fraction: number
  /** Short human-readable stage label, e.g. "Simplifying mesh…". */
  label: string
}

export type ProgressCallback = (progress: SliceProgress) => void

export interface SliceResult {
  params: SliceParams
  /** Layers of a stack, ribs of a waffle grid, or islands of a surface unwrap. */
  layerCount: number
  openContourCount: number
  openLayerCount: number
  dowelCount: number
  waffle?: WaffleStats
  /** Set for surface, projection and tube unwraps. */
  surface?: SurfaceStats
  tube?: TubeStats
  projection?: ProjectionStats
  submeshes?: SubmeshResult[]
  buffers: LayerBuffers
  parts: Part[]
}
