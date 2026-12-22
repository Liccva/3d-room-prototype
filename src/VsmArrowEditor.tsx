import { useEffect, useRef, useState } from 'react'
import type { MouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { useViewport, ViewportPortal } from '@xyflow/react'
import { arrowNotation, flowNotation } from './types'
import type { ArrowGeometry, DiagramPosition, FlowNotation } from './types'
import { FLOW_LABEL_OFFSET, VsmArrowGlyph, VsmFlowLabel } from './VsmArrowGlyph'
import { arrowPoints, moveCorner, moveSegment, nearestSegment, pathFromPoints, removeCorner, routeMiddle, segmentMiddle } from './vsmRouting'

type Endpoint = 'source' | 'target'
type DragPart = { type: 'endpoint'; endpoint: Endpoint } | { type: 'corner' | 'segment'; index: number } | { type: 'body' }

interface ArrowEditorProps {
  geometry: ArrowGeometry
  notation: FlowNotation
  path?: string
  draft?: boolean
  embedded?: boolean
  showHandles?: boolean
  labelLines: string[]
  fullLabel: string
  labelPosition?: DiagramPosition
  disabled?: boolean
  endpointsEditable: boolean
  toFlow: (point: DiagramPosition) => DiagramPosition
  snap: (point: DiagramPosition, endpoint: Endpoint, otherId?: string) => { position: DiagramPosition; id?: string }
  onCommit: (geometry: ArrowGeometry) => void
  onSelect?: () => void
  onDoubleClick?: () => void
}

export function VsmArrowEditor(props: ArrowEditorProps) {
  const { geometry, notation, path, draft, endpointsEditable } = props
  const { zoom } = useViewport()
  const [preview, setPreview] = useState<ArrowGeometry | null>(null)
  const stopTracking = useRef<(() => void) | null>(null)
  const drag = useRef<{ part: DragPart; initial: ArrowGeometry; points: DiagramPosition[]; start: DiagramPosition; screen: DiagramPosition;
    detour: boolean; moved: boolean } | null>(null)
  const current = preview ?? geometry
  const color = flowNotation[arrowNotation[notation].kind].color
  const points = arrowPoints(current)
  const middle = routeMiddle(points)
  const labelPosition = !preview && props.labelPosition ? props.labelPosition : { x: middle.x, y: middle.y - FLOW_LABEL_OFFSET }
  const showHandles = props.showHandles !== false
  const displayPath = preview || draft || !path ? pathFromPoints(points) : path
  const unit = 1 / Math.max(0.15, zoom)
  const handleSize = Math.min(20, 6 * unit)
  const segmentSize = Math.min(16, 4.5 * unit)
  const hitSize = 14 * unit
  const margin = Math.max(60, hitSize * 2)
  const left = Math.min(...points.map((point) => point.x)) - margin
  const top = Math.min(...points.map((point) => point.y)) - margin
  const width = Math.max(...points.map((point) => point.x)) + margin - left
  const height = Math.max(...points.map((point) => point.y)) + margin - top
  const segmentLengths = points.slice(1).map((point, index) => Math.hypot(point.x - points[index].x, point.y - points[index].y))
  const longestSegment = segmentLengths.indexOf(Math.max(...segmentLengths))

  useEffect(() => () => { stopTracking.current?.() }, [])

  function start(event: ReactPointerEvent<SVGElement>, part: DragPart) {
    if (event.button !== 0 || props.disabled) return
    event.preventDefault()
    event.stopPropagation()
    stopTracking.current?.()
    props.onSelect?.()
    const screen = { x: event.clientX, y: event.clientY }
    const startPoint = props.toFlow(screen)
    const selectedPart = part.type === 'body' && (geometry.sourceId || geometry.targetId)
      ? { type: 'segment' as const, index: nearestSegment(points, startPoint) } : part
    drag.current = { part: selectedPart, initial: geometry, points, start: startPoint, screen, detour: event.shiftKey, moved: false }
    const pointerId = event.pointerId
    function trackMove(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return
      pointer.preventDefault()
      pointer.stopPropagation()
      const next = update(pointer)
      if (next) setPreview(next)
    }
    function trackEnd(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return
      pointer.preventDefault()
      pointer.stopPropagation()
      const next = update(pointer)
      stopTracking.current?.()
      setPreview(null)
      if (next) props.onCommit({ ...next, waypoints: arrowPoints(next).slice(1, -1) })
    }
    function trackCancel(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return
      stopTracking.current?.()
      setPreview(null)
    }
    function trackBlur() {
      stopTracking.current?.()
      setPreview(null)
    }
    window.addEventListener('pointermove', trackMove, { capture: true, passive: false })
    window.addEventListener('pointerup', trackEnd, { capture: true, passive: false })
    window.addEventListener('pointercancel', trackCancel, true)
    window.addEventListener('blur', trackBlur)
    stopTracking.current = () => {
      window.removeEventListener('pointermove', trackMove, true)
      window.removeEventListener('pointerup', trackEnd, true)
      window.removeEventListener('pointercancel', trackCancel, true)
      window.removeEventListener('blur', trackBlur)
      drag.current = null
      stopTracking.current = null
    }
  }

  function update(event: PointerEvent) {
    const active = drag.current
    if (!active) return null
    const screen = { x: event.clientX, y: event.clientY }
    if (!active.moved && Math.hypot(screen.x - active.screen.x, screen.y - active.screen.y) < 3) return null
    const point = props.toFlow(screen)
    const delta = { x: point.x - active.start.x, y: point.y - active.start.y }
    const translated = (value: DiagramPosition) => ({ x: value.x + delta.x, y: value.y + delta.y })
    const next = { ...active.initial }
    if (active.part.type === 'endpoint') {
      const endpoint = active.part.endpoint
      const otherId = endpoint === 'source' ? next.targetId : next.sourceId
      const snapped = props.snap(point, endpoint, otherId)
      if (endpoint === 'source') { next.source = snapped.position; next.sourceId = snapped.id }
      else { next.target = snapped.position; next.targetId = snapped.id }
      next.waypoints = active.points.slice(1, -1)
    } else if (active.part.type === 'body') {
      next.source = translated(next.source)
      next.target = translated(next.target)
      next.waypoints = active.points.slice(1, -1).map(translated)
    } else if (active.part.type === 'corner') {
      next.waypoints = moveCorner(active.points, active.part.index, translated(active.points[active.part.index])).slice(1, -1)
    } else {
      next.waypoints = moveSegment(active.points, active.part.index, delta, active.detour).slice(1, -1)
    }
    active.moved = true
    return next
  }

  function deleteCorner(event: MouseEvent<SVGElement>, index: number) {
    event.preventDefault()
    event.stopPropagation()
    if (props.disabled) return
    props.onCommit({ ...geometry, waypoints: removeCorner(points, index).slice(1, -1) })
  }

  const contents = <>
      <VsmArrowGlyph notation={notation} points={points} path={displayPath}
        anchor={{ x: labelPosition.x, y: labelPosition.y + FLOW_LABEL_OFFSET }} />
      <VsmFlowLabel lines={props.labelLines} x={labelPosition.x} y={labelPosition.y} color={color} />
      <path d={displayPath} fill="none" stroke="transparent" strokeWidth={18 * unit} className="vsm-arrow-grab"
        onPointerDown={(event) => start(event, { type: 'body' })} onDoubleClick={(event) => { event.stopPropagation(); props.onDoubleClick?.() }}>
        <title>{props.fullLabel || 'Переместить участок стрелки'}</title></path>
      {showHandles && endpointsEditable && (['source', 'target'] as const).map((endpoint) => <g key={endpoint}>
        <rect x={current[endpoint].x - handleSize / 2} y={current[endpoint].y - handleSize / 2} width={handleSize} height={handleSize}
          className="vsm-arrow-handle" vectorEffect="non-scaling-stroke" fill={current[`${endpoint}Id`] ? '#2878d0' : '#fff'} />
        <rect x={current[endpoint].x - hitSize / 2} y={current[endpoint].y - hitSize / 2} width={hitSize} height={hitSize}
          className="vsm-arrow-hit" onPointerDown={(event) => start(event, { type: 'endpoint', endpoint })}>
          <title>{endpoint === 'source' ? 'Перетащите начало к блоку' : 'Перетащите конец к блоку'}</title>
        </rect>
      </g>)}
      {showHandles && points.slice(1, -1).map((point, index) => <g key={`corner-${index}`}>
        <rect x={point.x - handleSize / 2} y={point.y - handleSize / 2} width={handleSize} height={handleSize}
          vectorEffect="non-scaling-stroke" className="vsm-arrow-handle vsm-arrow-bend" />
        <rect x={point.x - hitSize / 2} y={point.y - hitSize / 2} width={hitSize} height={hitSize}
          className="vsm-arrow-hit" onPointerDown={(event) => start(event, { type: 'corner', index: index + 1 })}
          onContextMenu={(event) => deleteCorner(event, index + 1)}><title>Переместить изгиб. Правый щелчок — удалить изгиб.</title></rect>
      </g>)}
      {showHandles && !preview && points.slice(1).map((point, index) => {
        const previous = points[index]
        if (segmentLengths[index] < hitSize * 2.5 && index !== longestSegment) return null
        const center = segmentMiddle(previous, point)
        return <g key={`segment-${index}`}>
          <rect x={center.x - segmentSize / 2} y={center.y - segmentSize / 2} width={segmentSize} height={segmentSize}
            className="vsm-arrow-handle vsm-arrow-segment" vectorEffect="non-scaling-stroke" transform={`rotate(45 ${center.x} ${center.y})`} />
          <rect x={center.x - hitSize / 2} y={center.y - hitSize / 2} width={hitSize} height={hitSize}
            className="vsm-arrow-hit" onPointerDown={(event) => start(event, { type: 'segment', index })}>
            <title>Переместить участок. Shift и перетаскивание — добавить изгибы.</title></rect>
        </g>
      })}
  </>
  if (props.embedded) return <g className="vsm-arrow-editor-inline nodrag nopan" aria-label="Редактор стрелки">{contents}</g>
  return <ViewportPortal>
    <svg className="vsm-arrow-editor nodrag nopan" aria-label="Редактор стрелки" width={width} height={height}
      viewBox={`${left} ${top} ${width} ${height}`} style={{ left, top }}>{contents}</svg>
  </ViewportPortal>
}
