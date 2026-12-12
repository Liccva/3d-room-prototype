import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import dagre from '@dagrejs/dagre'
import { ArrowUpRight, Maximize } from 'lucide-react'
import {
  Background, BaseEdge, ControlButton, Controls, Handle, MarkerType, Position, ReactFlow, getViewportForBounds,
} from '@xyflow/react'
import type { Edge, EdgeProps, Node, NodeProps, ReactFlowInstance } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { flowBoundaries, flowNotation, nodeNotation } from './types'
import type { Flow, FlowKind, FlowNode } from './types'

const BLOCK_SIZE = { width: 124, height: 124 }
const STORE_SIZE = { width: 150, height: 64 }
const BOUNDARY_SIZE = { width: 2, height: 2 }
const VIEW_PADDING = 20
const LABEL_HEIGHT = 24
const LABEL_FONT = '630 13px "Segoe UI", system-ui, sans-serif'

type DfdEdge = Edge<{ path: string; labelX: number; labelY: number }>
type DfdNode = Node<{ label: ReactNode; title: string; boundary?: 'input' | 'output' }, 'dfd'>
type DfdRoute = { displayLabel: string; points: { x: number; y: number }[]; x: number; y: number; width: number }
type LabelPosition = { x: number; y: number; width: number }

function DfdArrow({ id, data, style, markerEnd, label, labelStyle }: EdgeProps<DfdEdge>) {
  if (!data) return null
  return <BaseEdge id={id} path={data.path} markerEnd={markerEnd}
    label={label} labelX={data.labelX} labelY={data.labelY} labelStyle={labelStyle}
    labelBgPadding={[6, 4]} labelBgBorderRadius={0} labelBgStyle={{ fill: '#fff' }}
    interactionWidth={22} style={style} />
}

const edgeTypes = { dfd: DfdArrow }

function activatePort(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'Enter' && event.key !== ' ') return
  event.preventDefault()
  event.stopPropagation()
  event.currentTarget.click()
}

function DiagramBlock({ data, isConnectable }: NodeProps<DfdNode>) {
  const inputLabel = data.boundary ? 'Выход схемы' : `Вход блока «${data.title}»`
  const outputLabel = data.boundary ? 'Вход схемы' : `Выход блока «${data.title}»`
  return <>
    {data.boundary !== 'input' && <Handle type="target" position={Position.Left}
      isConnectable={isConnectable} isConnectableStart={false} title={inputLabel}
      role={isConnectable ? 'button' : undefined} aria-label={inputLabel}
      tabIndex={isConnectable ? 0 : -1} onKeyDown={activatePort} />}
    {data.label}
    {data.boundary !== 'output' && <Handle type="source" position={Position.Right}
      isConnectable={isConnectable} isConnectableEnd={false} title={outputLabel}
      role={isConnectable ? 'button' : undefined} aria-label={outputLabel}
      tabIndex={isConnectable ? 0 : -1} onKeyDown={activatePort} />}
  </>
}

const nodeTypes = { dfd: DiagramBlock }

function nodeSize(point: FlowNode) {
  if (point.origin === 'boundary' || point.origin === 'unassigned') return BOUNDARY_SIZE
  return point.node_type === 'store' ? STORE_SIZE : BLOCK_SIZE
}

function labelPositionOnRoute(route: DfdRoute, labels: LabelPosition[]) {
  const candidates: LabelPosition[] = []
  for (let index = 1; index < route.points.length; index += 1) {
    const start = route.points[index - 1]
    const end = route.points[index]
    const dx = end.x - start.x
    const dy = end.y - start.y
    const length = Math.hypot(dx, dy)
    if (!length) continue
    const anchor = ((route.x - start.x) * dx + (route.y - start.y) * dy) / (length * length)
    for (const fraction of [Math.min(1, Math.max(0, anchor)), 0.25, 0.5, 0.75]) {
      candidates.push({ x: start.x + dx * fraction, y: start.y + dy * fraction, width: route.width })
    }
  }
  const distance = (point: LabelPosition) => Math.hypot(point.x - route.x, point.y - route.y)
  candidates.sort((a, b) => distance(a) - distance(b))
  const usable = candidates.find((candidate) => {
    const [start] = route.points
    const end = route.points[route.points.length - 1]
    return Math.hypot(candidate.x - start.x, candidate.y - start.y) > 16
      && Math.hypot(candidate.x - end.x, candidate.y - end.y) > 22
      && labels.every((label) => Math.abs(label.y - candidate.y) >= LABEL_HEIGHT + 5
        || Math.abs(label.x - candidate.x) >= (label.width + candidate.width) / 2 + 5)
  })
  return usable ?? candidates[0] ?? { ...route.points[0], width: route.width }
}

function positionDiagram(points: FlowNode[], flows: Flow[], viewport: { width: number; height: number }) {
  const graph = new dagre.graphlib.Graph({ multigraph: true })
  graph.setGraph({ rankdir: 'LR', ranksep: 108, nodesep: 37, edgesep: 28, marginx: 24, marginy: 24 })
  graph.setDefaultEdgeLabel(() => ({}))
  const byId = new Map(points.map((point) => [point.id, point]))
  const renderedFlows = flows.filter((flow) => byId.has(flow.source_id) && byId.has(flow.target_id))
  const connected = new Set(renderedFlows.flatMap((flow) => [flow.source_id, flow.target_id]))
  const measuringContext = renderedFlows.length ? document.createElement('canvas').getContext('2d') : null
  if (measuringContext) measuringContext.font = LABEL_FONT

  for (const point of points) {
    if (connected.has(point.id)) graph.setNode(point.id, { ...nodeSize(point) })
  }
  for (const flow of renderedFlows) {
    const label = flow.label.length > 35 ? `${flow.label.slice(0, 34)}…` : flow.label
    graph.setEdge(flow.source_id, flow.target_id, {
      displayLabel: label, labelpos: 'c',
      width: (measuringContext?.measureText(label).width ?? label.length * 9) + 14, height: LABEL_HEIGHT,
    }, flow.id)
  }
  if (connected.size) dagre.layout(graph)

  let isolated = 0
  const bottom = connected.size ? (graph.graph().height ?? 0) + 35 : 22
  const nodes: DfdNode[] = points.map((point) => {
    const node = graph.node(point.id)
    const size = nodeSize(point)
    const kind = point.origin === 'boundary' || point.origin === 'unassigned' ? point.origin : point.node_type ?? 'room'
    const anchor = kind === 'boundary' || kind === 'unassigned'
    const boundary = kind === 'boundary' ? (point.id === flowBoundaries.input.id ? 'input' : 'output') : undefined
    const index = node || boundary ? 0 : isolated++
    return {
      id: point.id,
      type: 'dfd',
      className: `dfd-node-${kind}`,
      position: node ? { x: node.x - size.width / 2, y: node.y - size.height / 2 }
        : { x: 24 + index % 4 * (STORE_SIZE.width + 26), y: bottom + Math.floor(index / 4) * (BLOCK_SIZE.height + 26) },
      style: size,
      focusable: anchor ? false : undefined,
      selectable: anchor ? false : undefined,
      ariaLabel: `${point.number === undefined ? point.title : `№ ${point.number} · ${point.title}`}
        ${anchor ? '' : kind === 'room' ? '· Помещение' : `· ${nodeNotation[kind]}`}
        ${point.room_name ? ` · ${point.room_name}` : ''}`.replace(/\s+/g, ' ').trim(),
      data: { title: point.title, boundary, label: !anchor &&
        <span className={point.number === undefined ? 'dfd-node-label' : 'dfd-node-label dfd-node-label-numbered'}>
        <span className="dfd-node-text">
          <span className="dfd-node-title" title={point.title}>{point.title}</span>
          {point.room_name && <span className="dfd-node-subtitle" title={point.room_name}>{point.room_name}</span>}
        </span>
        {point.number !== undefined && <span className="dfd-node-number">{point.number}</span>}
      </span> },
    }
  })

  const blocks = nodes.filter((node) => !node.data.boundary)
  const left = Math.min(...blocks.map((node) => node.position.x))
  const right = Math.max(...blocks.map((node) => node.position.x + nodeSize(byId.get(node.id)!).width))
  const top = Math.min(...blocks.map((node) => node.position.y))
  const bottomOfBlocks = Math.max(...blocks.map((node) => node.position.y + nodeSize(byId.get(node.id)!).height))
  const railHeight = Math.max(viewport.height - 2 * VIEW_PADDING, bottomOfBlocks - top)
  const railSpan = Math.max(0, viewport.width - 2 * VIEW_PADDING) * railHeight
    / Math.max(1, viewport.height - 2 * VIEW_PADDING)
  const centerX = (left + right) / 2
  const leftRail = Math.min(left - 100, centerX - railSpan / 2)
  const rightRail = Math.max(right + 100, centerX + railSpan / 2)
  for (const node of nodes) {
    if (!node.data.boundary) continue
    const input = node.data.boundary === 'input'
    const railX = input ? leftRail - BOUNDARY_SIZE.width : rightRail
    const hasFlow = connected.has(node.id)
    const x = hasFlow ? (input ? Math.min(node.position.x, railX) : Math.max(node.position.x, railX)) : railX
    const y = hasFlow ? node.position.y : (top + bottomOfBlocks - BOUNDARY_SIZE.height) / 2
    node.position = { x, y }
  }
  const nodesById = new Map(nodes.map((node) => [node.id, node]))
  const stubLength = 100 * Math.max(1, railHeight / Math.max(1, viewport.height - 2 * VIEW_PADDING))
  for (const flow of renderedFlows) {
    const source = nodesById.get(flow.source_id)
    const target = nodesById.get(flow.target_id)
    if (!source || !target) continue
    if (source.data.boundary && target.className === 'dfd-node-unassigned') {
      target.position.x = source.position.x + BOUNDARY_SIZE.width + stubLength
    }
    if (target.data.boundary && source.className === 'dfd-node-unassigned') {
      source.position.x = target.position.x - stubLength - BOUNDARY_SIZE.width
    }
  }
  const diagramTop = Math.min(...nodes.map((node) => node.position.y))
  const diagramBottom = Math.max(...nodes.map((node, index) => node.position.y + nodeSize(points[index]).height))
  const bounds = {
    left: Math.min(...nodes.map((node) => node.position.x)),
    right: Math.max(...nodes.map((node, index) => node.position.x + nodeSize(points[index]).width)),
    top: diagramTop,
    bottom: diagramBottom,
  }
  const labels: LabelPosition[] = []
  const edges: DfdEdge[] = renderedFlows.map((flow) => {
    const route = graph.edge(flow.source_id, flow.target_id, flow.id) as DfdRoute
    const source = nodesById.get(flow.source_id)
    const target = nodesById.get(flow.target_id)
    if (source?.data.boundary) {
      route.points[0] = { x: source.position.x + BOUNDARY_SIZE.width, y: source.position.y + BOUNDARY_SIZE.height / 2 }
    }
    if (target?.data.boundary) {
      route.points[route.points.length - 1] = { x: target.position.x, y: target.position.y + BOUNDARY_SIZE.height / 2 }
    }
    if (source?.data.boundary && target?.className === 'dfd-node-unassigned') {
      const start = source.position.x + BOUNDARY_SIZE.width
      const y = target.position.y + BOUNDARY_SIZE.height / 2
      route.points = [{ x: start, y }, { x: target.position.x, y }]
      route.x = (start + target.position.x) / 2
      route.y = y
    }
    if (target?.data.boundary && source?.className === 'dfd-node-unassigned') {
      const end = target.position.x
      const y = source.position.y + BOUNDARY_SIZE.height / 2
      route.points = [{ x: source.position.x + BOUNDARY_SIZE.width, y }, { x: end, y }]
      route.x = (source.position.x + BOUNDARY_SIZE.width + end) / 2
      route.y = y
    }
    const label = labelPositionOnRoute(route, labels)
    labels.push(label)
    bounds.left = Math.min(bounds.left, label.x - label.width / 2, ...route.points.map((point) => point.x))
    bounds.right = Math.max(bounds.right, label.x + label.width / 2, ...route.points.map((point) => point.x))
    bounds.top = Math.min(bounds.top, label.y - LABEL_HEIGHT / 2, ...route.points.map((point) => point.y))
    bounds.bottom = Math.max(bounds.bottom, label.y + LABEL_HEIGHT / 2, ...route.points.map((point) => point.y))
    const notation = flowNotation[flow.kind]
    return {
      id: flow.id,
      type: 'dfd',
      source: flow.source_id,
      target: flow.target_id,
      ariaLabel: `${notation.label} поток · ${flow.label}`,
      label: route.displayLabel,
      labelStyle: { fill: notation.color, fontSize: 13, fontWeight: 630 },
      markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18, color: notation.color },
      style: {
        stroke: notation.color, strokeWidth: 2, strokeLinejoin: 'round',
        strokeDasharray: notation.dashed ? '7 5' : undefined,
      },
      data: {
        labelX: label.x,
        labelY: label.y,
        path: route.points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' '),
      },
    }
  })
  return {
    nodes, edges,
    bounds: { x: bounds.left, y: bounds.top, width: bounds.right - bounds.left, height: bounds.bottom - bounds.top },
  }
}

interface DfdDiagramProps<T extends FlowNode> {
  points: T[]
  flows: Flow[]
  selectedPointId: string | null
  selectedFlow: Flow | undefined
  onPointClick: (point: T) => void
  onFlowClick: (flow: Flow) => void
  onClearSelection: () => void
  roomNavigation?: { targetId: string; disabled: boolean }
  connectionTool?: { kind: FlowKind; nodeIds: ReadonlySet<string>; onConnect: (source: string, target: string) => void }
  label?: string
}

export function DfdDiagram<T extends FlowNode>(props: DfdDiagramProps<T>) {
  const diagramId = useId()
  const viewport = useRef<HTMLDivElement>(null)
  const instance = useRef<ReactFlowInstance<DfdNode, DfdEdge>>(null)
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 })
  const layout = useMemo(() => positionDiagram(props.points, props.flows, dimensions), [props.points, props.flows, dimensions])
  const layoutKey = useMemo(() => JSON.stringify([props.points.map((point) => point.id),
    props.flows.map((flow) => [flow.id, flow.source_id, flow.target_id, flow.label, flow.kind])]),
  [props.points, props.flows])
  const { connectionTool } = props
  const connectionNotation = connectionTool && flowNotation[connectionTool.kind]
  const nodes = layout.nodes.map((node, index) => {
    const point = props.points[index]
    const connected = props.selectedFlow?.source_id === node.id || props.selectedFlow?.target_id === node.id
    const navigation = point.origin === 'room' ? props.roomNavigation : undefined
    const active = point.origin !== 'boundary' && point.origin !== 'unassigned'
      && (connected || props.selectedPointId === node.id)
    const connectable = !!connectionTool && (!!node.data.boundary || connectionTool.nodeIds.has(node.id))
    const className = `${node.className ?? ''}${active ? ' dfd-node-active' : ''}`
    const choose = (event: MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      props.onPointClick(point)
    }

    if (!navigation || connectionTool) return { ...node, className, connectable }
    return {
      ...node, className, connectable, focusable: false, selectable: false,
      data: { ...node.data, label: <button type="button" className="dfd-room-link nodrag nopan"
        aria-label={`Открыть схему помещения «${point.title}»`} aria-controls={navigation.targetId}
        disabled={navigation.disabled}
        onClick={choose}>
        <span className="dfd-node-text">
          <span className="dfd-node-title" title={point.title}>{point.title}</span>
        </span>
        <ArrowUpRight size={17} className="catalog-arrow" aria-hidden="true" />
      </button> },
    }
  })
  const edges = layout.edges.map((edge) => {
    const active = edge.id === props.selectedFlow?.id || edge.source === props.selectedPointId || edge.target === props.selectedPointId
    return {
      ...edge, selected: edge.id === props.selectedFlow?.id,
      style: { ...edge.style, strokeWidth: active ? 3.5 : 2,
        opacity: !active && (props.selectedFlow || props.selectedPointId) ? 0.45 : 1 },
    }
  })

  const fitDiagram = useCallback((flow: ReactFlowInstance<DfdNode, DfdEdge> | null) => {
    if (!viewport.current || !flow) return
    const { clientWidth, clientHeight } = viewport.current
    const fitted = getViewportForBounds(layout.bounds, clientWidth, clientHeight, 0.15, 1, `${VIEW_PADDING}px`)
    void flow.setViewport(fitted)
  }, [layout.bounds])

  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = element
      setDimensions((size) => size.width === width && size.height === height ? size : { width, height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => { fitDiagram(instance.current) }, [fitDiagram, dimensions])

  return (
    <div ref={viewport} className={`dfd-diagram${connectionTool ? ' dfd-connecting' : ''}`}
      role="group" aria-label={props.label ?? 'DFD-схема потоков'} onKeyDownCapture={(event) => {
        if ((event.key !== 'Enter' && event.key !== ' ') || !(event.target instanceof Element)) return
        const { target } = event
        const id = target.getAttribute('data-id')
        const point = target.classList.contains('react-flow__node') && props.points.find((item) => item.id === id)
        const flow = target.classList.contains('react-flow__edge') && props.flows.find((item) => item.id === id)
        if (!point && !flow) return
        event.preventDefault()
        event.stopPropagation()
        if (point) props.onPointClick(point)
        if (flow) props.onFlowClick(flow)
      }}>
      <ReactFlow<DfdNode, DfdEdge> id={diagramId} key={`${layoutKey}-${connectionTool?.kind ?? ''}`}
        nodes={nodes} edges={edges} edgeTypes={edgeTypes} nodeTypes={nodeTypes}
        minZoom={0.15} maxZoom={2}
        onInit={(flow) => { instance.current = flow; fitDiagram(flow) }}
        nodesDraggable={false} nodesConnectable={!!connectionTool} connectOnClick={!!connectionTool} deleteKeyCode={null}
        connectionLineStyle={connectionNotation && {
          stroke: connectionNotation.color, strokeWidth: 2,
          strokeDasharray: connectionNotation.dashed ? '7 5' : undefined,
        }}
        isValidConnection={({ source, target }) => {
          if (!connectionTool || source === target) return false
          const fromBlock = connectionTool.nodeIds.has(source)
          const toBlock = connectionTool.nodeIds.has(target)
          return source === flowBoundaries.input.id ? toBlock
            : fromBlock && (toBlock || target === flowBoundaries.output.id)
        }}
        onConnect={({ source, target }) => connectionTool?.onConnect(source, target)}
        onPaneClick={props.onClearSelection}
        onNodeClick={(_event, node) => {
          const point = props.points.find((item) => item.id === node.id)
          if (point) props.onPointClick(point)
        }}
        onEdgeClick={(_event, edge) => {
          const flow = props.flows.find((item) => item.id === edge.id)
          if (flow) props.onFlowClick(flow)
        }}>
        <Background gap={20} size={1} color="#cdd8dd" />
        <Controls showInteractive={false} showFitView={false} aria-label="Масштаб схемы">
          <ControlButton onClick={() => fitDiagram(instance.current)}
            title="Показать всю схему" aria-label="Показать всю схему"><Maximize size={13} /></ControlButton>
        </Controls>
      </ReactFlow>
    </div>
  )
}
