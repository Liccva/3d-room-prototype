import { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { Ref } from 'react'
import { Pencil, Trash2, X } from 'lucide-react'
import * as THREE from 'three'
import { createModelView, disposeAsset, frameModel, loadModel } from './modelScene'
import { PointDetails } from './PointDetails'
import { disposeSceneFlows, highlightSceneFlows, makeSceneFlows, sceneFlowKey } from './sceneFlows'
import type { SceneFlow } from './sceneFlows'
import { representativeFlow } from './processRoutes'
import type { ProcessRoute } from './processRoutes'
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
  modelId: string
  startCamera?: CameraPose | null
  choosingPoint: boolean
  points: Point[]
  flows: Flow[]
  draftPosition: Vec3 | null
  selectedPoint: string | null
  selectedFlow: Flow | undefined
  processRoutes: ProcessRoute[]
  selectedRoute?: ProcessRoute
  showPointInfo: boolean
  onPick: (point: Pick) => void
  onPointClick: (point: Point) => void
  onEditPoint: (point: Point) => void
  onDeletePoint: (point: Point) => void
  onFlowClick: (flow: Flow, routeId?: string) => void
  onStatus: (status: ViewerStatus, message?: string) => void
}

const navigationKeys = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight',
])

export function Viewer(props: ViewerProps) {
  const stage = useRef<HTMLDivElement>(null)
  const canvasHost = useRef<HTMLDivElement>(null)
  const markerElements = useRef(new Map<string, HTMLElement>())
  const current = useRef(props)
  const commands = useRef<ViewerControls | null>(null)
  const [hoveredFlow, setHoveredFlow] = useState<{ id: string; routeId?: string } | null>(null)
  const labeledFlow = props.flows.find((flow) => flow.id === hoveredFlow?.id) ?? props.selectedFlow
  const labeledRoute = hoveredFlow?.routeId
    ? props.processRoutes.find((route) => route.id === hoveredFlow.routeId)
    : hoveredFlow ? undefined : props.selectedRoute
  const sceneRoutes = useMemo(() => {
    const sceneFlowIds = new Set(props.flows.map((flow) => flow.id))
    return props.processRoutes.flatMap((route, index) => {
      const flow = representativeFlow(route, props.processRoutes, (link) => sceneFlowIds.has(link.id))
      const label = route.points.some((point) => point.origin === 'boundary') ? `Маршрут ${index + 1}` : route.label
      return flow ? [{ route, flow, label }] : []
    })
  }, [props.flows, props.processRoutes])
  const routeLabel = sceneRoutes.find(({ route }) => route.id === labeledRoute?.id)?.label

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

    let view: ReturnType<typeof createModelView>
    try {
      view = createModelView()
    } catch {
      current.current.onStatus('error', 'Браузер не смог запустить WebGL.')
      return
    }

    const { renderer, scene, camera } = view
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75))
    renderer.domElement.setAttribute('aria-hidden', 'true')
    host.appendChild(renderer.domElement)

    const keyboard = new Set<string>()
    const forward = new THREE.Vector3()
    const right = new THREE.Vector3()
    const movement = new THREE.Vector3()
    const up = new THREE.Vector3(0, 1, 0)
    const projected = new THREE.Vector3()
    const raycaster = new THREE.Raycaster()
    Object.assign(raycaster.params, { Line2: { threshold: 6 } })
    const ndc = new THREE.Vector2()
    let asset: THREE.Object3D | null = null
    let initial: CameraPose | null = null
    let bounds: THREE.Box3 | null = null
    let speed = 2.5
    let sceneScale = 1
    let drawnFlows: ReturnType<typeof makeSceneFlows> = []
    let previousFlows: Flow[] | null = null
    let previousPoints: Point[] | null = null
    let previousRoutes: ProcessRoute[] | null = null
    let previousSelectedFlow: string | null = null
    let previousSelectedPoint: string | null = null
    let previousRouteId: string | undefined
    let closed = false
    let frame = 0
    let lastFrame = 0
    let needsRender = true
    let width = 1
    let height = 1
    let pointer: { id: number; x: number; y: number; lastX: number; lastY: number; moved: boolean } | null = null

    function goTo(pose: CameraPose) {
      if (initial && bounds && !bounds.containsPoint(new THREE.Vector3(...pose.position))) pose = initial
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
        const loaded = await loadModel(props.url, renderer, abort.signal)
        if (closed) {
          disposeAsset(loaded)
          return
        }
        asset = loaded
        scene.add(asset)
        const framing = frameModel(asset, camera, current.current.startCamera)
        const { pose, scale } = framing
        bounds = framing.bounds
        sceneScale = scale
        speed = Math.max(scale * 0.12, 0.005)
        initial = pose
        needsRender = true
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
      setHoveredFlow(null)
      pointer = { id: event.pointerId, x: event.clientX, y: event.clientY,
        lastX: event.clientX, lastY: event.clientY, moved: false }
      renderer.domElement.setPointerCapture(event.pointerId)
    }

    function pointerMove(event: PointerEvent) {
      if (!pointer) {
        if (!current.current.choosingPoint) {
          const hit = flowAt(event)
          setHoveredFlow((previous) => previous?.id === hit?.id && previous?.routeId === hit?.routeId
            ? previous : hit ? { id: hit.id, routeId: hit.routeId } : null)
        }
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
        const hit = flowAt(event)
        const flow = hit && current.current.flows.find((item) => item.id === hit.id)
        if (flow) current.current.onFlowClick(flow, hit.routeId)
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
      const hits = raycaster.intersectObjects(drawnFlows.flatMap((flow) => [flow.line, flow.arrow]), false)
      let closest: SceneFlow | undefined
      let distance = Infinity
      for (const hit of hits) {
        const onLine = 'pointOnLine' in hit && hit.pointOnLine instanceof THREE.Vector3
        projected.copy(onLine ? hit.pointOnLine as THREE.Vector3 : hit.point).project(camera)
        const offset = Math.hypot((projected.x - ndc.x) * width, (projected.y - ndc.y) * height)
        if (offset < distance) {
          closest = hit.object.userData.sceneFlow as SceneFlow
          distance = offset
        }
      }
      return closest
    }

    function pointerCancel() {
      pointer = null
    }

    function removeHover() {
      setHoveredFlow(null)
    }

    function syncFlows() {
      const { flows, points, processRoutes, selectedRoute, selectedFlow, selectedPoint } = current.current
      const selectedId = selectedFlow?.id ?? null
      const routeId = selectedRoute?.id
      const changed = flows !== previousFlows || points !== previousPoints || processRoutes !== previousRoutes
      if (changed) {
        disposeSceneFlows(drawnFlows)
        drawnFlows = makeSceneFlows(flows, points, sceneScale, processRoutes)
        for (const flow of drawnFlows) scene.add(flow.line, flow.arrow)
        previousFlows = flows
        previousPoints = points
        previousRoutes = processRoutes
      }
      if (changed || selectedId !== previousSelectedFlow || selectedPoint !== previousSelectedPoint || routeId !== previousRouteId) {
        highlightSceneFlows(drawnFlows, selectedId, selectedPoint, routeId)
        previousSelectedFlow = selectedId
        previousSelectedPoint = selectedPoint
        previousRouteId = routeId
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
        if (marker.classList.contains('scene-point-info') || marker.classList.contains('scene-flow-label')) {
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
        camera.updateMatrixWorld()
        const viewHeight = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
        for (const { arrow } of drawnFlows) {
          const depth = -projected.copy(arrow.position).applyMatrix4(camera.matrixWorldInverse).z
          const worldLimit = 24 * viewHeight * Math.max(camera.near, depth) / height
          arrow.scale.setScalar(Math.min(1, worldLimit / arrow.geometry.parameters.height))
        }
        renderer.render(scene, camera)
        needsRender = false
      }
      if (asset) {
        for (const point of current.current.points) placeMarker(point.id, point.position)
        const draft = current.current.draftPosition
        if (draft) placeMarker('draft', draft)
        for (const flow of drawnFlows) placeMarker(`flow-${flow.key}`, flow.labelPosition)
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
      disposeSceneFlows(drawnFlows)
      if (asset) disposeAsset(asset)
      renderer.dispose()
      renderer.domElement.remove()
      commands.current = null
    }
  }, [props.url])

  return (
    <div ref={stage} className={`stage ${props.choosingPoint ? 'stage-picking' : ''} ${hoveredFlow ? 'stage-flow-hover' : ''}`}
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
            <PointDetails modelId={props.modelId} point={point} />
          </div>
        }
        return <button key={point.id} ref={trackMarker} type="button" className={`scene-marker scene-marker-${point.node_type} ${props.selectedPoint === point.id
          || props.selectedRoute?.pathIds.includes(point.id)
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
        const key = `flow-${sceneFlowKey(labeledFlow.id, labeledRoute?.id)}`
        if (element) markerElements.current.set(key, element)
        else markerElements.current.delete(key)
      }} className="scene-flow-label">
        <span>{routeLabel ?? `${flowNotation[labeledFlow.kind].label} поток`}</span>
        <strong>{labeledFlow.label}</strong>
      </div>}
      {sceneRoutes.length > 1 && !props.choosingPoint && <div className="scene-process-legend" aria-label="Маршруты на 3D-модели">
        {sceneRoutes.map(({ route, flow, label }) => <button type="button" key={route.id} aria-pressed={props.selectedRoute?.id === route.id}
          onClick={() => { setHoveredFlow(null); props.onFlowClick(flow, route.id) }}>
          <span className="process-color" style={{ backgroundColor: route.color }} aria-hidden="true" />{label}
        </button>)}
      </div>}
    </div>
  )
}
