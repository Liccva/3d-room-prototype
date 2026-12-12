import { useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { Ref } from 'react'
import { Pencil, Trash2, X } from 'lucide-react'
import * as THREE from 'three'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { disposeSceneFlows, highlightSceneFlows, makeSceneFlows } from './sceneFlows'
import { flowNotation } from './types'
import type { CameraPose, Flow, Pick, Point, Vec3 } from './types'

export type ViewerStatus = 'loading' | 'ready' | 'error'

export interface ViewerControls {
  reset: () => void
  goTo: (pose: CameraPose) => void
  focus: () => void
}

interface ViewerProps {
  ref: Ref<ViewerControls>
  url: string
  choosingPoint: boolean
  points: Point[]
  flows: Flow[]
  draftPosition: Vec3 | null
  selectedPoint: string | null
  selectedFlow: Flow | undefined
  showPointInfo: boolean
  onPick: (point: Pick) => void
  onPointClick: (point: Point) => void
  onEditPoint: (point: Point) => void
  onDeletePoint: (point: Point) => void
  onFlowClick: (flow: Flow) => void
  onStatus: (status: ViewerStatus, message?: string) => void
}

const navigationKeys = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight',
])

function disposeAsset(asset: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  const textures = new Set<THREE.Texture>()
  asset.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    geometries.add(object.geometry)
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      materials.add(material)
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) textures.add(value)
      }
    }
  })
  for (const geometry of geometries) geometry.dispose()
  for (const material of materials) material.dispose()
  for (const texture of textures) {
    const bitmap = texture.source.data
    if (typeof ImageBitmap !== 'undefined' && bitmap instanceof ImageBitmap) bitmap.close()
    texture.dispose()
  }
}

function startPose(asset: THREE.Object3D, bounds: THREE.Box3, scale: number): CameraPose {
  const authored = asset.getObjectByName('Room3D_Start')
  if (authored instanceof THREE.Camera) {
    const position = authored.getWorldPosition(new THREE.Vector3())
    const direction = authored.getWorldDirection(new THREE.Vector3())
    return {
      position: position.toArray(),
      target: position.addScaledVector(direction, scale).toArray(),
    }
  }

  const center = bounds.getCenter(new THREE.Vector3())
  const size = bounds.getSize(new THREE.Vector3())
  const eye = bounds.min.y + Math.min(Math.max(1.6, scale * 0.045), size.y * 0.68 || scale * 0.1)
  let position: Vec3 = [center.x, eye, bounds.max.z - size.z * 0.18]
  let target: Vec3 = [center.x, eye, center.z - Math.max(size.z * 0.18, scale * 0.02)]
  if (size.x > size.z * 1.4) {
    position = [bounds.max.x - size.x * 0.18, eye, center.z]
    target = [center.x - size.x * 0.18, eye, center.z]
  }
  return { position, target }
}

export function Viewer(props: ViewerProps) {
  const stage = useRef<HTMLDivElement>(null)
  const canvasHost = useRef<HTMLDivElement>(null)
  const markerElements = useRef(new Map<string, HTMLElement>())
  const current = useRef(props)
  const commands = useRef<ViewerControls | null>(null)
  const [hoveredFlowId, setHoveredFlowId] = useState<string | null>(null)
  const labeledFlow = props.flows.find((flow) => flow.id === hoveredFlowId) ?? props.selectedFlow

  useEffect(() => { current.current = props }, [props])
  useImperativeHandle(props.ref, () => ({
    reset: () => commands.current?.reset(),
    goTo: (pose) => commands.current?.goTo(pose),
    focus: () => stage.current?.focus(),
  }), [])

  useEffect(() => {
    const root = stage.current
    const host = canvasHost.current
    if (!root || !host) return
    current.current.onStatus('loading')

    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    } catch {
      current.current.onStatus('error', 'Браузер не смог запустить WebGL.')
      return
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75))
    renderer.setClearColor(0x151d27)
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.12
    renderer.domElement.setAttribute('aria-hidden', 'true')
    host.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(61, 1, 0.03, 1000)
    camera.rotation.order = 'YXZ'
    scene.add(new THREE.HemisphereLight(0xe4efff, 0x7d7466, 2.45))
    const light = new THREE.DirectionalLight(0xffefd9, 2.1)
    light.position.set(6, 10, 4)
    scene.add(light)

    const keyboard = new Set<string>()
    const forward = new THREE.Vector3()
    const right = new THREE.Vector3()
    const movement = new THREE.Vector3()
    const up = new THREE.Vector3(0, 1, 0)
    const projected = new THREE.Vector3()
    const raycaster = new THREE.Raycaster()
    Object.assign(raycaster.params, { Line2: { threshold: 6 } })
    const ndc = new THREE.Vector2()
    const loader = new GLTFLoader()
    const draco = new DRACOLoader().setDecoderPath('/decoders/draco/')
    const ktx2 = new KTX2Loader().setTranscoderPath('/decoders/basis/').detectSupport(renderer)
    loader.setDRACOLoader(draco).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder)

    let asset: THREE.Object3D | null = null
    let initial: CameraPose | null = null
    let speed = 2.5
    let sceneScale = 1
    let drawnFlows: ReturnType<typeof makeSceneFlows> = []
    let previousFlows: Flow[] | null = null
    let previousPoints: Point[] | null = null
    let previousSelectedFlow: string | null = null
    let previousSelectedPoint: string | null = null
    let closed = false
    let frame = 0
    let lastFrame = 0
    let needsRender = true
    let width = 1
    let height = 1
    let pointer: { id: number; x: number; y: number; lastX: number; lastY: number; moved: boolean } | null = null

    function goTo(pose: CameraPose) {
      camera.position.fromArray(pose.position)
      camera.lookAt(...pose.target)
      camera.updateMatrixWorld()
      needsRender = true
    }

    commands.current = {
      goTo,
      reset: () => { if (initial) goTo(initial) },
      focus: () => root?.focus(),
    }

    const abort = new AbortController()
    async function load() {
      try {
        const response = await fetch(props.url, { signal: abort.signal })
        if (!response.ok) throw new Error('Model fetch failed')
        const buffer = await response.arrayBuffer()
        if (closed) return
        const gltf = await loader.parseAsync(buffer, new URL('.', response.url).href)
        if (closed) {
          disposeAsset(gltf.scene)
          return
        }
        asset = gltf.scene
        scene.add(asset)
        const bounds = new THREE.Box3().setFromObject(asset)
        if (bounds.isEmpty()) throw new Error('Empty model bounds')
        const scale = Math.max(bounds.getSize(new THREE.Vector3()).length(), 0.001)
        sceneScale = scale
        speed = Math.max(scale * 0.12, 0.005)
        camera.near = Math.min(0.06, scale / 4000)
        camera.far = Math.max(scale * 25, 30)
        camera.updateProjectionMatrix()
        initial = startPose(asset, bounds, scale)
        goTo(initial)
        current.current.onStatus('ready')
        root?.focus({ preventScroll: true })
      } catch {
        if (!closed) current.current.onStatus('error', 'Не удалось загрузить 3D-модель.')
      }
    }
    void load()

    function resize() {
      if (!host) return
      width = Math.max(1, host.clientWidth)
      height = Math.max(1, host.clientHeight)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      renderer.setSize(width, height)
      needsRender = true
    }
    const observer = new ResizeObserver(resize)
    observer.observe(host)
    resize()

    function keyDown(event: KeyboardEvent) {
      if (event.target !== root || !navigationKeys.has(event.code)) return
      event.preventDefault()
      const firstPress = !keyboard.has(event.code)
      keyboard.add(event.code)
      if (firstPress && asset) walk(0.055)
    }

    function keyUp(event: KeyboardEvent) {
      keyboard.delete(event.code)
    }

    function stopWalking() {
      keyboard.clear()
      pointer = null
    }

    function pointerDown(event: PointerEvent) {
      if (event.button !== 0 || !asset || pointer) return
      root?.focus({ preventScroll: true })
      setHoveredFlowId(null)
      pointer = { id: event.pointerId, x: event.clientX, y: event.clientY,
        lastX: event.clientX, lastY: event.clientY, moved: false }
      renderer.domElement.setPointerCapture(event.pointerId)
    }

    function pointerMove(event: PointerEvent) {
      if (!pointer) {
        if (!current.current.choosingPoint) setHoveredFlowId(flowAt(event)?.id ?? null)
        return
      }
      if (pointer.id !== event.pointerId) return
      if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) >= 4) {
        pointer.moved = true
      }
      if (!pointer.moved) return
      camera.rotation.y -= (event.clientX - pointer.lastX) * 0.004
      camera.rotation.x = THREE.MathUtils.clamp(
        camera.rotation.x - (event.clientY - pointer.lastY) * 0.004, -1.53, 1.53,
      )
      pointer.lastX = event.clientX
      pointer.lastY = event.clientY
      needsRender = true
    }

    function pointerUp(event: PointerEvent) {
      if (!pointer || pointer.id !== event.pointerId) return
      const moved = pointer.moved
        || Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) >= 4
      pointer = null
      if (moved || !asset) return
      if (!current.current.choosingPoint) {
        const flow = flowAt(event)
        if (flow) current.current.onFlowClick(flow)
        return
      }
      aimRay(event)
      const intersection = raycaster.intersectObject(asset, true)
        .find((hit) => hit.object instanceof THREE.Mesh && hit.object.visible)
      if (!intersection) return
      camera.getWorldDirection(forward)
      const target = new THREE.Vector3().copy(camera.position).addScaledVector(forward, speed)
      current.current.onPick({
        position: intersection.point.toArray(),
        camera: { position: camera.position.toArray(), target: target.toArray() },
      })
    }

    function aimRay(event: PointerEvent) {
      const rect = renderer.domElement.getBoundingClientRect()
      ndc.set(((event.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((event.clientY - rect.top) / rect.height) * 2)
      camera.updateMatrixWorld()
      raycaster.setFromCamera(ndc, camera)
    }

    function flowAt(event: PointerEvent) {
      if (!drawnFlows.length) return undefined
      aimRay(event)
      const [hit] = raycaster.intersectObjects(drawnFlows.map((flow) => flow.line), false)
      return hit && current.current.flows.find((flow) => flow.id === hit.object.userData.flowId)
    }

    function pointerCancel() {
      pointer = null
    }

    function removeHover() {
      setHoveredFlowId(null)
    }

    function syncFlows() {
      const { flows, points, selectedFlow, selectedPoint } = current.current
      const selectedId = selectedFlow?.id ?? null
      const changed = flows !== previousFlows || points !== previousPoints
      if (changed) {
        disposeSceneFlows(drawnFlows)
        drawnFlows = makeSceneFlows(flows, points, sceneScale)
        for (const flow of drawnFlows) scene.add(flow.line, flow.arrow)
        previousFlows = flows
        previousPoints = points
      }
      if (changed || selectedId !== previousSelectedFlow || selectedPoint !== previousSelectedPoint) {
        highlightSceneFlows(drawnFlows, selectedId, selectedPoint)
        previousSelectedFlow = selectedId
        previousSelectedPoint = selectedPoint
        needsRender = true
      }
    }

    function placeMarker(id: string, position: Vec3) {
      const marker = markerElements.current.get(id)
      if (!marker) return
      projected.fromArray(position).project(camera)
      const visible = projected.z >= -1 && projected.z <= 1
        && Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1
      marker.style.visibility = visible ? 'visible' : 'hidden'
      if (visible) {
        const x = (projected.x / 2 + 0.5) * width
        const y = (0.5 - projected.y / 2) * height
        if (marker.classList.contains('scene-point-info')) {
          const left = THREE.MathUtils.clamp(x - marker.offsetWidth / 2, 8, Math.max(8, width - marker.offsetWidth - 8))
          const top = THREE.MathUtils.clamp(y - marker.offsetHeight - 8, 8, Math.max(8, height - marker.offsetHeight - 8))
          marker.style.transform = `translate(${left}px, ${top}px)`
        } else {
          marker.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`
        }
      }
    }

    function walk(delta: number) {
      camera.getWorldDirection(forward)
      forward.y = 0
      forward.normalize()
      right.crossVectors(forward, up)
      const front = Number(keyboard.has('KeyW') || keyboard.has('ArrowUp'))
        - Number(keyboard.has('KeyS') || keyboard.has('ArrowDown'))
      const side = Number(keyboard.has('KeyD') || keyboard.has('ArrowRight'))
        - Number(keyboard.has('KeyA') || keyboard.has('ArrowLeft'))
      movement.copy(forward).multiplyScalar(front).addScaledVector(right, side).normalize()
      camera.position.addScaledVector(movement, speed * delta)
      needsRender = true
    }

    function render(time: number) {
      const delta = Math.min((time - (lastFrame || time)) / 1000, 0.05)
      lastFrame = time
      if (asset) {
        syncFlows()
        if (keyboard.size) walk(delta)
      }
      if (needsRender) {
        renderer.render(scene, camera)
        needsRender = false
      }
      if (asset) {
        for (const point of current.current.points) placeMarker(point.id, point.position)
        const draft = current.current.draftPosition
        if (draft) placeMarker('draft', draft)
        for (const flow of drawnFlows) placeMarker(`flow-${flow.id}`, flow.labelPosition)
      }
      frame = requestAnimationFrame(render)
    }

    root.addEventListener('keydown', keyDown)
    root.addEventListener('blur', stopWalking)
    window.addEventListener('keyup', keyUp)
    window.addEventListener('blur', stopWalking)
    renderer.domElement.addEventListener('pointerdown', pointerDown)
    renderer.domElement.addEventListener('pointermove', pointerMove)
    renderer.domElement.addEventListener('pointerup', pointerUp)
    renderer.domElement.addEventListener('pointercancel', pointerCancel)
    renderer.domElement.addEventListener('pointerleave', removeHover)
    frame = requestAnimationFrame(render)

    return () => {
      closed = true
      abort.abort()
      cancelAnimationFrame(frame)
      observer.disconnect()
      root.removeEventListener('keydown', keyDown)
      root.removeEventListener('blur', stopWalking)
      window.removeEventListener('keyup', keyUp)
      window.removeEventListener('blur', stopWalking)
      draco.dispose()
      ktx2.dispose()
      disposeSceneFlows(drawnFlows)
      if (asset) disposeAsset(asset)
      renderer.dispose()
      renderer.domElement.remove()
      commands.current = null
    }
  }, [props.url])

  return (
    <div ref={stage} className={`stage ${props.choosingPoint ? 'stage-picking' : ''} ${hoveredFlowId ? 'stage-flow-hover' : ''}`}
      tabIndex={0} aria-label="3D-сцена. Перетаскивание поворачивает камеру. W, A, S, D перемещают её.">
      <div className="canvas-host" ref={canvasHost} />
      {props.points.map((point) => {
        function trackMarker(element: HTMLElement | null) {
          if (element) markerElements.current.set(point.id, element)
          else markerElements.current.delete(point.id)
        }
        if (props.showPointInfo && props.selectedPoint === point.id) {
          return <div key={point.id} ref={trackMarker} className="scene-point-info"
            role="region" aria-label={`Точка № ${point.number} · ${point.title}`}>
            <div className="scene-point-info-header">
              <span className={`point-number point-number-${point.node_type}`}>{point.number}</span>
              <strong>{point.title}</strong>
              <button type="button" className="button button-quiet scene-point-edit" title="Изменить точку"
                aria-label="Изменить точку" onClick={() => props.onEditPoint(point)}><Pencil size={15} /></button>
              <button type="button" className="button button-quiet scene-point-edit flow-delete" title="Удалить точку"
                aria-label="Удалить точку" onClick={() => props.onDeletePoint(point)}><Trash2 size={15} /></button>
              <button type="button" className="button button-quiet" aria-label="Свернуть точку"
                onClick={() => props.onPointClick(point)}><X size={17} /></button>
            </div>
            <p>{point.description}</p>
          </div>
        }
        return <button key={point.id} ref={trackMarker} type="button" className={`scene-marker scene-marker-${point.node_type} ${props.selectedPoint === point.id
          || props.selectedFlow?.source_id === point.id || props.selectedFlow?.target_id === point.id ? 'scene-marker-active' : ''}`}
          title={`№ ${point.number} · ${point.title}`} aria-label={`Точка № ${point.number} · ${point.title}`}
          onClick={() => props.onPointClick(point)}>
          {point.number}
        </button>
      })}
      {props.draftPosition && <span ref={(element) => {
        if (element) markerElements.current.set('draft', element)
        else markerElements.current.delete('draft')
      }} className="scene-marker scene-marker-draft" aria-hidden="true">+</span>}
      {labeledFlow && !props.choosingPoint && <div ref={(element) => {
        const key = `flow-${labeledFlow.id}`
        if (element) markerElements.current.set(key, element)
        else markerElements.current.delete(key)
      }} className="scene-flow-label">
        <span>{flowNotation[labeledFlow.kind].label} поток</span>
        <strong>{labeledFlow.label}</strong>
      </div>}
    </div>
  )
}
