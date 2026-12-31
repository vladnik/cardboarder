import { useEffect, useRef, useState } from 'react'
import { buildLayers } from '../lib/buildLayers'
import type { MeshData, SliceParams, SliceProgress, SliceResult } from '../lib/types'
import type { SlicerRequest, SlicerResponse } from '../workers/slicer.worker'

const DEBOUNCE_MS = 100

interface SlicerState {
  mesh: MeshData | null
  result: SliceResult | null
  error: string | null
  busy: boolean
  progress: SliceProgress | null
}

/** Slices again whenever `params` changes identity, so callers must memoize it. */
export function useSlicer(mesh: MeshData | null, params: SliceParams) {
  const workerRef = useRef<Worker | null>(null)
  const latestId = useRef(0)
  const latestParams = useRef(params)
  latestParams.current = params
  const [state, setState] = useState<SlicerState>({
    mesh: null,
    result: null,
    error: null,
    busy: false,
    progress: null,
  })

  const sliceOnMainThread = (target: MeshData, params: SliceParams) => {
    try {
      setState({
        mesh: target,
        result: buildLayers(target, params),
        error: null,
        busy: false,
        progress: null,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Slicing failed.'
      setState({ mesh: target, result: null, error: message, busy: false, progress: null })
    }
  }

  // One worker per mesh: replacing it also abandons any slicing of the old model.
  useEffect(() => {
    if (!mesh) return
    let worker: Worker
    try {
      worker = new Worker(new URL('../workers/slicer.worker.ts', import.meta.url), {
        type: 'module',
      })
    } catch {
      workerRef.current = null
      return
    }
    workerRef.current = worker
    worker.onmessage = ({ data }: MessageEvent<SlicerResponse>) => {
      if (data.id !== latestId.current) return
      if (data.type === 'progress') {
        setState((previous) => ({ ...previous, progress: data.progress }))
        return
      }
      setState({
        mesh,
        result: data.ok ? data.result : null,
        error: data.ok ? null : data.message,
        busy: false,
        progress: null,
      })
    }
    worker.onerror = () => {
      worker.terminate()
      if (workerRef.current === worker) workerRef.current = null
      sliceOnMainThread(mesh, latestParams.current)
    }
    worker.postMessage({ type: 'mesh', mesh } satisfies SlicerRequest)
    return () => {
      worker.terminate()
      workerRef.current = null
    }
  }, [mesh])

  useEffect(() => {
    if (!mesh) return
    const id = ++latestId.current
    setState((previous) => ({ ...previous, busy: true, progress: null }))
    const timer = setTimeout(() => {
      if (workerRef.current) {
        const request: SlicerRequest = { type: 'slice', id, params }
        workerRef.current.postMessage(request)
      } else {
        sliceOnMainThread(mesh, params)
      }
    }, DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [mesh, params])

  // Never show one model's slices with another model.
  const current = state.mesh === mesh
  return {
    result: current ? state.result : null,
    error: current ? state.error : null,
    busy: mesh !== null && (state.busy || !current),
    progress: mesh !== null ? state.progress : null,
  }
}
