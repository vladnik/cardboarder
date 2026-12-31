import { buildLayers } from '../lib/buildLayers'
import type { MeshData, SliceParams, SliceProgress, SliceResult } from '../lib/types'

export type SlicerRequest =
  | { type: 'mesh'; mesh: MeshData }
  | { type: 'slice'; id: number; params: SliceParams }

export type SlicerResponse =
  | { id: number; type: 'progress'; progress: SliceProgress }
  | { id: number; type: 'done'; ok: true; result: SliceResult }
  | { id: number; type: 'done'; ok: false; message: string }

let mesh: MeshData | null = null

const reply = (response: SlicerResponse, transfer: Transferable[] = []) =>
  self.postMessage(response, { transfer })

self.onmessage = ({ data }: MessageEvent<SlicerRequest>) => {
  if (data.type === 'mesh') {
    mesh = data.mesh
    return
  }
  if (!mesh) return
  try {
    const result = buildLayers(mesh, data.params, (progress) => {
      reply({ id: data.id, type: 'progress', progress })
    })
    const { positions, normals, colors, outlines, openLines } = result.buffers
    const transfer = [positions, normals, colors, outlines, openLines].map(
      (array) => array.buffer as ArrayBuffer,
    )
    reply({ id: data.id, type: 'done', ok: true, result }, transfer)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Slicing failed.'
    reply({ id: data.id, type: 'done', ok: false, message })
  }
}
