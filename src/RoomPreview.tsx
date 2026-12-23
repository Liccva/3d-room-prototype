import { useEffect, useRef, useState } from 'react'
import { DoorOpen } from 'lucide-react'
import { createModelView, disposeAsset, frameModel, loadModel } from './modelScene'
import type { CameraPose, Model } from './types'

let previewQueue = Promise.resolve()

function renderPreview(url: string, signal: AbortSignal, startCamera?: CameraPose | null) {
  const task = previewQueue.then(async () => {
    signal.throwIfAborted()
    const { renderer, scene, camera } = createModelView()
    let asset: Awaited<ReturnType<typeof loadModel>> | undefined
    try {
      asset = await loadModel(url, renderer, signal)
      signal.throwIfAborted()
      const width = 640
      const height = 320
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      scene.add(asset)
      frameModel(asset, camera, startCamera)
      renderer.render(scene, camera)
      return await new Promise<Blob | null>((resolve) => renderer.domElement.toBlob(resolve))
    } finally {
      if (asset) disposeAsset(asset)
      renderer.dispose()
      renderer.forceContextLoss()
    }
  })
  previewQueue = task.then(() => undefined, () => undefined)
  return task
}

export function RoomPreview({ model }: { model: Model | null }) {
  const [generated, setGenerated] = useState<string>()
  const placeholder = useRef<HTMLDivElement>(null)
  const modelId = model?.id
  const modelUrl = model?.url
  const savedPreview = model?.preview_url
  const startCamera = model?.start_camera
  const preview = savedPreview ?? generated

  useEffect(() => {
    if (!modelId || !modelUrl || savedPreview || !placeholder.current) return
    const abort = new AbortController()
    let localPreview: string | undefined

    async function showPreview(url: string, endpoint: string) {
      const blob = await renderPreview(url, abort.signal, startCamera)
      if (!blob || abort.signal.aborted) return
      const response = await fetch(endpoint, { method: 'PUT', body: blob, signal: abort.signal }).catch(() => undefined)
      if (abort.signal.aborted) return
      if (response?.ok) {
        setGenerated(endpoint)
      } else {
        localPreview = URL.createObjectURL(blob)
        setGenerated(localPreview)
      }
    }

    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      observer.disconnect()
      void showPreview(modelUrl, `/api/models/${modelId}/preview`).catch(() => undefined)
    })
    observer.observe(placeholder.current)
    return () => {
      observer.disconnect()
      abort.abort()
      if (localPreview) URL.revokeObjectURL(localPreview)
    }
  }, [modelId, modelUrl, savedPreview, startCamera])

  return preview ? <img className="catalog-preview" src={preview} alt="" loading="lazy" />
    : <div ref={placeholder} className="catalog-preview catalog-preview-empty"><DoorOpen size={29} strokeWidth={1.6} /></div>
}
