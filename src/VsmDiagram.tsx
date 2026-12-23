import { useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { ComponentProps, KeyboardEvent, ReactNode, Ref } from 'react'
import dagre from '@dagrejs/dagre'
import { DoorOpen } from 'lucide-react'
import {
  Background, BackgroundVariant, Handle, NodeResizer, Position, ReactFlow, ViewportPortal, getViewportForBounds,
} from '@xyflow/react'
import type { Edge, EdgeProps, Node, NodeProps, ReactFlowInstance } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { arrowNotation, defaultArrowNotation, flowBoundaries, flowNotation, isAnnotation, metricEntries, nodeNotation } from './types'
import type { ArrowGeometry, DiagramNodePosition, DiagramPosition, DiagramPositions, DiagramRoutes, Flow, FlowInput, FlowNode, FlowNotation, NodeType } from './types'
import { isVsmArrow, isVsmShape, VsmShape, VSM_ARROW_TRANSFER, VSM_SHAPE_TRANSFER } from './VsmShapes'
import { VsmArrowEditor } from './VsmArrowEditor'
import { FLOW_LABEL_LINE_HEIGHT, FLOW_LABEL_OFFSET, flowLabelLines, VsmArrowGlyph, VsmFlowLabel } from './VsmArrowGlyph'
import { VsmTimeline } from './VsmTimeline'
import { automaticTimeline } from './automaticTimeline'
import { arrowPoints, pathFromPoints, routeMiddle, simplifyRoute } from './vsmRouting'

const BLOCK_SIZE = { width: 186, height: 108 }
const BOUNDARY_SIZE = { width: 98, height: 36 }
const UNASSIGNED_SIZE = { width: 2, height: 2 }
const VIEW_PADDING = 20
const LABEL_FONT = '650 13px "Segoe UI", system-ui, sans-serif'
const LABEL_LIMIT = 46
const PROCESS_STEP = 330
const PROCESS_AXIS = 235

type DfdEdge = Edge<{ path: string; points: DiagramPosition[]; labelX: number; labelY: number;
  labelWidth: number; labelHeight: number; labelLines: string[]; fullLabel: string; notation: FlowNotation;
  editor?: ComponentProps<typeof VsmArrowEditor> }>
type NodeResizeActions = {
  minWidth: number; minHeight: number
  start: () => void; update: (position: DiagramNodePosition) => void; finish: (position: DiagramNodePosition) => void
}
type DfdNode = Node<{ label: ReactNode; title: string; boundary?: 'input' | 'output'; annotation?: boolean; resize?: NodeResizeActions }, 'dfd'>
type LabelPosition = { x: number; y: number; width: number; height: number }
type DfdRoute = LabelPosition & { points: DiagramPosition[] }

function DfdArrow({ data }: EdgeProps<DfdEdge>) {
  if (!data) return null
  if (data.editor) return <VsmArrowEditor {...data.editor} embedded />
  return <>
    <VsmArrowGlyph notation={data.notation} points={data.points} path={data.path}
      anchor={{ x: data.labelX, y: data.labelY + FLOW_LABEL_OFFSET }} />
    <VsmFlowLabel lines={data.labelLines} x={data.labelX} y={data.labelY}
      color={flowNotation[arrowNotation[data.notation].kind].color} />
    <path d={data.path} fill="none" stroke="transparent" strokeWidth="22" pointerEvents="stroke">
      <title>{data.fullLabel}</title>
    </path>
  </>
}

const edgeTypes = { dfd: DfdArrow }

function activatePort(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'Enter' && event.key !== ' ') return
  event.preventDefault()
  event.stopPropagation()
  event.currentTarget.click()
}

function DiagramBlock({ data, selected, isConnectable }: NodeProps<DfdNode>) {
  const inputLabel = data.boundary ? 'Выход схемы' : `Вход блока «${data.title}»`
  const outputLabel = data.boundary ? 'Вход схемы' : `Выход блока «${data.title}»`
  return <>
    {data.resize && <NodeResizer isVisible={selected} minWidth={data.resize.minWidth} minHeight={data.resize.minHeight}
      color="#2878d0" handleClassName="vsm-resize-handle" lineClassName="vsm-resize-line"
      onResizeStart={data.resize.start} onResize={(_event, position) => data.resize?.update(position)}
      onResizeEnd={(_event, position) => data.resize?.finish(position)} />}
    {!data.annotation && data.boundary !== 'input' && <Handle type="target" position={Position.Left}
      isConnectable={isConnectable} isConnectableStart={false} title={inputLabel}
      role={isConnectable ? 'button' : undefined} aria-label={inputLabel}
      tabIndex={isConnectable ? 0 : -1} onKeyDown={activatePort} />}
    {data.label}
    {!data.annotation && data.boundary !== 'output' && <Handle type="source" position={Position.Right}
      isConnectable={isConnectable} isConnectableEnd={false} title={outputLabel}
      role={isConnectable ? 'button' : undefined} aria-label={outputLabel}
      tabIndex={isConnectable ? 0 : -1} onKeyDown={activatePort} />}
  </>
}

const nodeTypes = { dfd: DiagramBlock }

function minimumSize(point: FlowNode) {
  if (point.node_type === 'timeline') return { width: Math.max(310, (point.timeline?.length ?? 0) * 104), height: 196 }
  const rows = isAnnotation(point.node_type) ? 0 : metricEntries(point.metrics).length
  return { width: rows ? 175 : 105, height: BLOCK_SIZE.height + rows * 22 }
}

function nodeSize(point: FlowNode, position?: DiagramNodePosition) {
  if (point.origin === 'boundary') return BOUNDARY_SIZE
  if (point.origin === 'unassigned') return UNASSIGNED_SIZE
  const minimum = minimumSize(point)
  return { width: Math.max(minimum.width, position?.width ?? BLOCK_SIZE.width),
    height: Math.max(minimum.height, position?.height ?? minimum.height) }
}

function positionSequence(points: FlowNode[], path: string[]): DiagramPositions {
  const byId = new Map(points.map((point) => [point.id, point]))
  const columns = 4
  const stepX = 342
  const stepY = 248
  const firstRow = 148
  const positions: DiagramPositions = {}
  path.forEach((id, index) => {
    const point = byId.get(id)
    if (!point || point.origin === 'boundary') return
    const size = nodeSize(point)
    positions[id] = { ...size, x: 36 + (index % columns) * stepX,
      y: firstRow + Math.floor(index / columns) * stepY - size.height / 2 }
  })
  let above = 0
  let below = 0
  for (const point of points) {
    if (positions[point.id] || point.origin === 'boundary') continue
    const size = nodeSize(point)
    if (point.node_type === 'production_control') {
      positions[point.id] = { ...size, x: 36 + stepX * above++, y: -size.height - 12 }
    } else if (point.node_type === 'timeline') {
      positions[point.id] = { ...size, x: 36, width: Math.max(780, size.width),
        y: firstRow + Math.floor((path.length - 1) / columns) * stepY + 130 + (size.height + 30) * below++ }
    }
  }
  return positions
}

function nodeGeometry(size: { width: number; height: number }, boundary?: 'input' | 'output', annotation?: boolean) {
  return {
    ...size, measured: size, style: size,
    handles: annotation ? [] : [
      ...(boundary !== 'input' ? [{ type: 'target' as const, position: Position.Left,
        x: -4, y: size.height / 2 - 4, width: 8, height: 8 }] : []),
      ...(boundary !== 'output' ? [{ type: 'source' as const, position: Position.Right,
        x: size.width - 4, y: size.height / 2 - 4, width: 8, height: 8 }] : []),
    ],
  }
}

function labelPositionOnRoute(route: DfdRoute, labels: LabelPosition[], blocks: DfdNode[]) {
  const candidates: (LabelPosition & { horizontal: boolean })[] = []
  for (let index = 1; index < route.points.length; index += 1) {
    const start = route.points[index - 1]
    const end = route.points[index]
    const dx = end.x - start.x
    const dy = end.y - start.y
    const length = Math.hypot(dx, dy)
    if (!length) continue
    const anchor = ((route.x - start.x) * dx + (route.y - start.y) * dy) / (length * length)
    for (const fraction of [Math.min(1, Math.max(0, anchor)), 0.25, 0.5, 0.75]) {
      candidates.push({ x: start.x + dx * fraction, y: start.y + dy * fraction - FLOW_LABEL_OFFSET,
        width: route.width, height: route.height, horizontal: dy === 0 && length >= route.width / 2 })
    }
  }
  const distance = (point: LabelPosition) => Math.hypot(point.x - route.x, point.y + FLOW_LABEL_OFFSET - route.y)
  candidates.sort((a, b) => Number(b.horizontal) - Number(a.horizontal) || distance(a) - distance(b))
  const usable = candidates.find((candidate) =>
    blocks.every((node) => candidate.x + candidate.width / 2 < node.position.x
      || candidate.x - candidate.width / 2 > node.position.x + (node.width ?? 0)
      || candidate.y + 4 < node.position.y || candidate.y - candidate.height > node.position.y + (node.height ?? 0))
    && labels.every((label) => label.y + 6 < candidate.y - candidate.height
      || candidate.y + 6 < label.y - label.height
      || Math.abs(label.x - candidate.x) >= (label.width + candidate.width) / 2 + 5))
  return usable ?? candidates[0] ?? { ...route.points[0], width: route.width, height: route.height }
}

function positionDiagram(points: FlowNode[], flows: Flow[], viewport: { width: number; height: number }, positions: DiagramPositions = {}) {
  if (!points.length) return { nodes: [], edges: [], bounds: { x: 0, y: 0, width: 500, height: 350 } }
  const graph = new dagre.graphlib.Graph({ multigraph: true })
  graph.setGraph({ rankdir: 'LR', acyclicer: 'greedy', ranksep: 108, nodesep: 37, edgesep: 28, marginx: 24, marginy: 24 })
  graph.setDefaultEdgeLabel(() => ({}))
  const byId = new Map(points.map((point) => [point.id, point]))
  const sizeOf = (point: FlowNode) => nodeSize(point, positions[point.id])
  const renderedFlows = flows.filter((flow) => byId.has(flow.source_id) && byId.has(flow.target_id))
  const connected = new Set(renderedFlows.flatMap((flow) => [flow.source_id, flow.target_id]))
  const measuringContext = renderedFlows.length ? document.createElement('canvas').getContext('2d') : null
  if (measuringContext) measuringContext.font = LABEL_FONT

  for (const point of points) {
    if (connected.has(point.id)) graph.setNode(point.id, { ...sizeOf(point) })
  }
  for (const flow of renderedFlows) {
    const lines = flowLabelLines(flow, LABEL_LIMIT)
    graph.setEdge(flow.source_id, flow.target_id, {
      labelpos: 'c', weight: flow.kind === 'material' ? 8 : 1,
      width: Math.max(0, ...lines.map((line) => measuringContext?.measureText(line).width ?? line.length * 9)) + 14,
      height: lines.length * FLOW_LABEL_LINE_HEIGHT,
    }, flow.id)
  }
  if (connected.size) dagre.layout(graph)

  let isolated = 0
  let kaizen = 0
  const fifo = renderedFlows.find((flow) => flow.notation === 'fifo' && connected.has(flow.source_id) && connected.has(flow.target_id))
  const kaizenCenter = fifo ? (graph.node(fifo.source_id).x + graph.node(fifo.target_id).x) / 2 : (graph.graph().width ?? 240) / 2
  const bottom = connected.size ? (graph.graph().height ?? 0) + 35 : 22
  const rowHeight = Math.max(BLOCK_SIZE.height, ...points.map((point) => sizeOf(point).height))
  const columnWidth = Math.max(BLOCK_SIZE.width, ...points.map((point) => sizeOf(point).width))
  const nodes: DfdNode[] = points.map((point) => {
    const node = graph.node(point.id)
    const size = sizeOf(point)
    const kind = point.origin === 'boundary' || point.origin === 'unassigned' ? point.origin : point.node_type ?? 'room'
    const anchor = kind === 'boundary' || kind === 'unassigned'
    const boundary = kind === 'boundary' ? (point.id === flowBoundaries.input.id ? 'input' : 'output') : undefined
    const isKaizen = point.node_type === 'kaizen'
    const index = node || boundary || isKaizen ? 0 : isolated++
    const annotation = isAnnotation(point.node_type)
    const metrics = annotation ? [] : metricEntries(point.metrics)
    return {
      id: point.id,
      type: 'dfd',
      className: `dfd-node-${kind}`,
      position: node ? { x: node.x - size.width / 2, y: node.y - size.height / 2 }
        : isKaizen ? { x: kaizenCenter - size.width / 2 + (columnWidth + 26) * kaizen++, y: -size.height - 24 }
        : { x: 24 + index % 4 * (columnWidth + 26), y: bottom + Math.floor(index / 4) * (rowHeight + 26) },
      // React Flow retains node and edge visibility when their geometry is known during a drag.
      ...nodeGeometry(size, boundary, annotation),
      focusable: anchor ? false : undefined,
      selectable: anchor ? false : undefined,
      ariaLabel: `${point.number === undefined ? point.title : `№ ${point.number} · ${point.title}`}
        ${anchor ? '' : kind === 'room' ? '· Помещение' : `· ${nodeNotation[kind]}`}
        ${point.room_name ? ` · ${point.room_name}` : ''}`.replace(/\s+/g, ' ').trim(),
      data: { title: point.title, boundary, annotation, label: boundary
        ? <div className="vsm-door-label"><DoorOpen size={17} aria-hidden="true" />{point.title}</div> : !anchor &&
        <div className="vsm-node-content">
          <div className="vsm-node-heading">
            {kind !== 'room' && ['inventory', 'supplier', 'customer', 'supermarket', 'kaizen'].includes(kind) && <VsmShape kind={kind} />}
            {point.title !== (kind === 'room' ? 'Помещение' : nodeNotation[kind]) &&
              <span className="vsm-node-type">{kind === 'room' ? 'Помещение' : nodeNotation[kind]}</span>}
            {point.number !== undefined && <span className="vsm-node-number">{point.number}</span>}
            <span className="dfd-node-title" title={point.title}>{point.title}</span>
            {point.room_name && <span className="dfd-node-subtitle" title={point.room_name}>{point.room_name}</span>}
          </div>
          {kind === 'timeline' && <VsmTimeline steps={point.timeline ?? []} />}
          {metrics.length > 0 && <dl className="vsm-node-metrics">
            {metrics.map(({ key, short, value, unit, label }) => <div key={key} title={label}>
              <dt>{short}</dt><dd>{value.toLocaleString('ru-RU')} {unit}</dd>
            </div>)}
          </dl>}
        </div> },
    }
  })

  const processBlocks = nodes.filter((node) => !node.data.boundary && !node.data.annotation)
  const blocks = processBlocks.length ? processBlocks : nodes
  const left = Math.min(...blocks.map((node) => node.position.x))
  const right = Math.max(...blocks.map((node) => node.position.x + sizeOf(byId.get(node.id)!).width))
  const top = Math.min(...blocks.map((node) => node.position.y))
  const bottomOfBlocks = Math.max(...blocks.map((node) => node.position.y + sizeOf(byId.get(node.id)!).height))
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
  const diagramBottom = Math.max(...nodes.map((node, index) => node.position.y + sizeOf(points[index]).height))
  const bounds = {
    left: Math.min(...nodes.map((node) => node.position.x)),
    right: Math.max(...nodes.map((node, index) => node.position.x + sizeOf(points[index]).width)),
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
      const y = source.position.y + BOUNDARY_SIZE.height / 2
      route.points = [{ x: start, y }, { x: target.position.x, y }]
      route.x = (start + target.position.x) / 2
      route.y = y
    }
    if (target?.data.boundary && source?.className === 'dfd-node-unassigned') {
      const end = target.position.x
      const y = target.position.y + BOUNDARY_SIZE.height / 2
      route.points = [{ x: source.position.x + UNASSIGNED_SIZE.width, y }, { x: end, y }]
      route.x = (source.position.x + UNASSIGNED_SIZE.width + end) / 2
      route.y = y
    }
    if (source && target) route.points = arrowPoints({ source: nodeAnchor(source, 'source'), target: nodeAnchor(target, 'target'),
      sourceId: source.id, targetId: target.id, waypoints: route.points.slice(1, -1) })
    const label = labelPositionOnRoute(route, labels, blocks)
    labels.push(label)
    bounds.left = Math.min(bounds.left, label.x - label.width / 2, ...route.points.map((point) => point.x))
    bounds.right = Math.max(bounds.right, label.x + label.width / 2, ...route.points.map((point) => point.x))
    bounds.top = Math.min(bounds.top, label.y - label.height, ...route.points.map((point) => point.y))
    bounds.bottom = Math.max(bounds.bottom, label.y + 4, ...route.points.map((point) => point.y))
    const notation = flow.notation ?? defaultArrowNotation[flow.kind]
    const fullLabel = flowLabelLines(flow).join('\n')
    return {
      id: flow.id,
      type: 'dfd',
      source: flow.source_id,
      target: flow.target_id,
      ariaLabel: `${arrowNotation[notation].label} · ${fullLabel.replace(/\n/g, ' · ')}`,
      data: {
        notation, fullLabel, labelLines: flowLabelLines(flow, LABEL_LIMIT), labelWidth: label.width, labelHeight: label.height,
        labelX: label.x,
        labelY: label.y,
        points: route.points,
        path: pathFromPoints(route.points),
      },
    }
  })
  return {
    nodes, edges,
    bounds: { x: bounds.left, y: bounds.top, width: bounds.right - bounds.left, height: bounds.bottom - bounds.top },
  }
}

function movable(node: DfdNode) {
  return !node.data.boundary && node.className !== 'dfd-node-unassigned'
}

function snapshotPositions(nodes: DfdNode[]): DiagramPositions {
  return Object.fromEntries(nodes.filter(movable).map((node) => [node.id, { ...node.position, width: node.width, height: node.height }]))
}

function nodeAnchor(node: DfdNode, endpoint: 'source' | 'target'): DiagramPosition {
  return { x: node.position.x + (endpoint === 'source' ? node.width ?? 0 : 0),
    y: node.position.y + (node.height ?? 0) / 2 }
}

function routedDiagram(layout: ReturnType<typeof positionDiagram>, routes: DiagramRoutes) {
  if (!Object.keys(routes).length) return layout
  const nodes = new Map(layout.nodes.map((node) => [node.id, node]))
  const blocks = layout.nodes.filter(movable)
  const labels = layout.edges.flatMap((edge) => edge.data && !routes[edge.id]?.points.length ? [{
    x: edge.data.labelX, y: edge.data.labelY, width: edge.data.labelWidth, height: edge.data.labelHeight,
  }] : [])
  const bounds = { ...layout.bounds }
  const edges = layout.edges.map((edge) => {
    const waypoints = routes[edge.id]?.points
    const source = nodes.get(edge.source)
    const target = nodes.get(edge.target)
    if (!waypoints?.length || !source || !target || !edge.data) return edge
    const points = arrowPoints({ source: nodeAnchor(source, 'source'), target: nodeAnchor(target, 'target'),
      sourceId: source.id, targetId: target.id, waypoints })
    const middle = routeMiddle(points)
    const label = labelPositionOnRoute({ points, ...middle, width: edge.data.labelWidth, height: edge.data.labelHeight }, labels, blocks)
    const { x: labelX, y: labelY } = label
    labels.push(label)
    const right = Math.max(bounds.x + bounds.width, labelX + edge.data.labelWidth / 2, ...points.map((point) => point.x + 20))
    const bottom = Math.max(bounds.y + bounds.height, labelY + 4, ...points.map((point) => point.y + 20))
    bounds.x = Math.min(bounds.x, labelX - edge.data.labelWidth / 2, ...points.map((point) => point.x - 20))
    bounds.y = Math.min(bounds.y, labelY - edge.data.labelHeight, ...points.map((point) => point.y - 20))
    bounds.width = right - bounds.x
    bounds.height = bottom - bounds.y
    return { ...edge, data: { ...edge.data, points, path: pathFromPoints(points), labelX, labelY } }
  })
  return { ...layout, edges, bounds }
}

function manualDiagram(automatic: ReturnType<typeof positionDiagram>, points: FlowNode[], positions: DiagramPositions) {
  const sizes = new Map(points.map((point) => [point.id, nodeSize(point, positions[point.id])]))
  const sizeOf = (node: DfdNode) => sizes.get(node.id)!
  const realNodes = automatic.nodes.filter(movable)
  if (!realNodes.some((node) => positions[node.id])) return automatic

  const fixedNodes = realNodes.filter((node) => positions[node.id]).map((node) => ({ ...node,
    ...nodeGeometry(sizeOf(node), undefined, node.data.annotation), position: { x: positions[node.id].x, y: positions[node.id].y } }))
  const positioned = new Map<string, DfdNode>(fixedNodes.map((node) => [node.id, node]))
  for (const node of realNodes) {
    if (positioned.has(node.id)) continue
    const size = sizeOf(node)
    let position = node.position
    const overlaps = [...positioned.values()].some((other) => {
      const otherSize = sizeOf(other)
      return position.x < other.position.x + otherSize.width + 16 && position.x + size.width + 16 > other.position.x
        && position.y < other.position.y + otherSize.height + 16 && position.y + size.height + 16 > other.position.y
    })
    if (overlaps) position = {
      x: Math.min(...[...positioned.values()].map((item) => item.position.x)),
      y: Math.max(...[...positioned.values()].map((item) => item.position.y + sizeOf(item).height)) + 40,
    }
    positioned.set(node.id, { ...node, ...nodeGeometry(size, undefined, node.data.annotation), position })
  }
  const processBlocks = [...positioned.values()].filter((node) => !node.data.annotation)
  const blocks = processBlocks.length ? processBlocks : [...positioned.values()]
  const left = Math.min(...blocks.map((node) => node.position.x))
  const right = Math.max(...blocks.map((node) => node.position.x + sizeOf(node).width))
  const top = Math.min(...blocks.map((node) => node.position.y))
  const bottom = Math.max(...blocks.map((node) => node.position.y + sizeOf(node).height))
  for (const node of automatic.nodes.filter((item) => item.data.boundary)) {
    const input = node.data.boundary === 'input'
    const neighbors = automatic.edges.flatMap((edge) => {
      const id = input && edge.source === node.id ? edge.target : !input && edge.target === node.id ? edge.source : undefined
      const neighbor = id && positioned.get(id)
      return neighbor ? [neighbor.position.y + sizeOf(neighbor).height / 2] : []
    })
    const y = neighbors.length ? neighbors.reduce((sum, value) => sum + value, 0) / neighbors.length : (top + bottom) / 2
    positioned.set(node.id, { ...node, position: { x: input ? left - 100 - BOUNDARY_SIZE.width : right + 100,
      y: y - BOUNDARY_SIZE.height / 2 } })
  }
  for (const node of automatic.nodes.filter((item) => item.className === 'dfd-node-unassigned')) {
    const edge = automatic.edges.find((item) => item.source === node.id || item.target === node.id)
    const anchor = edge && positioned.get(edge.source === node.id ? edge.target : edge.source)
    const position = anchor ? { x: anchor.position.x + (edge.source === node.id ? -100 : BOUNDARY_SIZE.width + 100),
      y: anchor.position.y + BOUNDARY_SIZE.height / 2 - UNASSIGNED_SIZE.height / 2 } : node.position
    positioned.set(node.id, { ...node, position })
  }
  const nodes = automatic.nodes.map((node) => positioned.get(node.id) ?? node)
  const bounds = { left, right, top, bottom }
  for (const node of nodes) {
    bounds.left = Math.min(bounds.left, node.position.x)
    bounds.right = Math.max(bounds.right, node.position.x + sizeOf(node).width)
    bounds.top = Math.min(bounds.top, node.position.y)
    bounds.bottom = Math.max(bounds.bottom, node.position.y + sizeOf(node).height)
  }
  const labels: LabelPosition[] = []
  const edges = automatic.edges.map((edge) => {
    if (!edge.data) return edge
    const source = positioned.get(edge.source)!
    const target = positioned.get(edge.target)!
    const sourceSize = sizeOf(source)
    const targetSize = sizeOf(target)
    const start = { x: source.position.x + sourceSize.width, y: source.position.y + sourceSize.height / 2 }
    const end = { x: target.position.x, y: target.position.y + targetSize.height / 2 }
    const parallel = automatic.edges.filter((item) => item.source === edge.source && item.target === edge.target)
    const lane = parallel.findIndex((item) => item.id === edge.id)
    const laneHeight = Math.max(28, ...parallel.map((item) => (item.data?.labelHeight ?? 0) + FLOW_LABEL_OFFSET + 6))
    const spread = (lane - (parallel.length - 1) / 2) * laneHeight
    const direct = end.x - start.x >= Math.max(50, edge.data.labelWidth)
    const gapBelowSource = target.position.y - (source.position.y + sourceSize.height)
    const wrapDown = !direct && gapBelowSource >= 48 && arrowNotation[edge.data.notation].kind === 'material'
    const routeY = direct ? (start.y + end.y) / 2 + spread
      : wrapDown ? target.position.y - gapBelowSource / 2 + spread : Math.min(source.position.y, target.position.y) - 26 - lane * laneHeight
    const offset = direct ? 20 : 22 + lane * 10
    const route = simplifyRoute([start, { x: start.x + offset, y: start.y }, { x: start.x + offset, y: routeY },
      { x: end.x - offset, y: routeY }, { x: end.x - offset, y: end.y }, end])
    const label = labelPositionOnRoute({ points: route, x: (start.x + end.x) / 2, y: routeY,
      width: edge.data.labelWidth, height: edge.data.labelHeight }, labels, [...positioned.values()].filter(movable))
    labels.push(label)
    bounds.left = Math.min(bounds.left, label.x - label.width / 2, ...route.map((point) => point.x))
    bounds.right = Math.max(bounds.right, label.x + label.width / 2, ...route.map((point) => point.x))
    bounds.top = Math.min(bounds.top, label.y - label.height, ...route.map((point) => point.y))
    bounds.bottom = Math.max(bounds.bottom, label.y + 4, ...route.map((point) => point.y))
    return { ...edge, data: { ...edge.data, points: route, path: pathFromPoints(route),
      labelX: label.x, labelY: label.y } }
  })
  return { nodes, edges, bounds: { x: bounds.left, y: bounds.top, width: bounds.right - bounds.left, height: bounds.bottom - bounds.top } }
}

interface VsmDiagramProps<T extends FlowNode> {
  ref?: Ref<VsmDiagramControls>
  points: T[]
  flows: Flow[]
  selectedPointId: string | null
  selectedFlow: Flow | undefined
  onPointClick: (point: T) => void
  onPointDoubleClick: (point: T) => void
  onFlowClick: (flow: Flow) => void
  onFlowDoubleClick: (flow: Flow) => void
  onCreateConnection: (source: string, target: string) => void
  onZoomChange: (zoom: number) => void
  onClearSelection: () => void
  connectionTool?: { notation: FlowNotation; nodeIds: ReadonlySet<string>; onConnect: (source: string, target: string) => void }
  positions: DiagramPositions
  routes: DiagramRoutes
  editable: boolean
  arrangeVersion: number
  onPositionsChange: (changed: DiagramPositions, initial: DiagramPositions) => void
  onDropShape: (kind: NodeType, position: DiagramPosition, initial: DiagramPositions) => void
  onDropArrow: (notation: FlowNotation, position: DiagramPosition) => void
  draftArrow?: { geometry: ArrowGeometry; flow: FlowInput; disabled: boolean; onCommit: (geometry: ArrowGeometry) => void }
  onArrowChange?: (flow: Flow, geometry: ArrowGeometry) => void
  editArrowRoute?: (flow: Flow) => boolean
  reconnectArrow: (flow: Flow) => boolean
  label?: string
  processPath?: string[]
  sequence?: string[]
}

export interface ShapePlacement {
  position: DiagramPosition
  initial: DiagramPositions
}

export interface VsmDiagramControls {
  getPlacement: (kind?: NodeType) => ShapePlacement
  getArrowPlacement: (center?: DiagramPosition) => ArrowGeometry
  fit: () => void
  zoomIn: () => void
  zoomOut: () => void
}

export function VsmDiagram<T extends FlowNode>(props: VsmDiagramProps<T>) {
  const diagramId = useId()
  const viewport = useRef<HTMLDivElement>(null)
  const instance = useRef<ReactFlowInstance<DfdNode, DfdEdge>>(null)
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 })
  const drag = useRef<{ initial: DiagramPositions; changed: DiagramPositions } | null>(null)
  const resizing = useRef(false)
  const dragFrame = useRef<number | null>(null)
  const [livePositions, setLivePositions] = useState<DiagramPositions | null>(null)
  const lastFit = useRef<number | null>(null)
  const positions = useMemo(() => {
    if (!props.processPath) return props.sequence && props.sequence.length > 6
      ? { ...positionSequence(props.points, props.sequence), ...props.positions } : props.positions
    const ranks = new Map(props.processPath.map((id, index) => [id, index]))
    let support = 0
    return Object.fromEntries(props.points.flatMap((point) => {
      if (point.origin === 'boundary' || point.origin === 'unassigned') return []
      const rank = ranks.get(point.id)
      const size = nodeSize(point)
      return [[point.id, rank === undefined ? { x: 190 + PROCESS_STEP * support++, y: 0, ...size }
        : { x: 24 + rank * PROCESS_STEP, y: PROCESS_AXIS - size.height / 2, ...size }]]
    }))
  }, [props.points, props.positions, props.processPath, props.sequence])
  const edgeRoutes = useMemo(() => {
    if (!props.processPath) return props.routes
    return Object.fromEntries(props.flows.flatMap((flow) => {
      const source = positions[flow.source_id]
      const target = positions[flow.target_id]
      if (flow.kind !== 'material' || !source || !target) return []
      return [[flow.id, { points: [{ x: (source.x + (source.width ?? 0) + target.x) / 2, y: PROCESS_AXIS }] }]]
    }))
  }, [props.flows, props.processPath, props.routes, positions])
  const automatic = useMemo(() => positionDiagram(props.points, props.flows, dimensions, positions), [props.points, props.flows, dimensions, positions])
  const committedLayout = useMemo(() => routedDiagram(manualDiagram(automatic, props.points, positions), edgeRoutes),
    [automatic, props.points, positions, edgeRoutes])
  const layout = useMemo(() => livePositions ? routedDiagram(manualDiagram(automatic, props.points, livePositions), edgeRoutes) : committedLayout,
    [automatic, props.points, livePositions, committedLayout, edgeRoutes])
  const timeline = useMemo(() => props.points.some((point) => point.node_type === 'timeline')
    ? null : automaticTimeline(props.points, props.flows, !!props.processPath), [props.points, props.flows, props.processPath])
  const timelineBox = useMemo(() => {
    if (!timeline) return null
    const routeNodes = new Set(timeline.nodeIds)
    const blocks = layout.nodes.filter((node) => routeNodes.has(node.id))
    const left = Math.min(...blocks.map((node) => node.position.x))
    const right = Math.max(...blocks.map((node) => node.position.x + (node.width ?? 0)))
    return { x: left, y: layout.bounds.y + layout.bounds.height + 36,
      width: Math.max(440, right - left, timeline.steps.length * 104), height: 170 }
  }, [timeline, layout.nodes, layout.bounds])
  const viewBounds = useMemo(() => {
    const bounds = layout.bounds
    if (!timelineBox) return bounds
    const left = Math.min(bounds.x, timelineBox.x)
    const right = Math.max(bounds.x + bounds.width, timelineBox.x + timelineBox.width)
    const bottom = timelineBox.y + timelineBox.height
    return { x: left, y: bounds.y, width: right - left, height: bottom - bounds.y }
  }, [layout.bounds, timelineBox])
  useImperativeHandle(props.ref, () => ({ getPlacement: (kind) => {
    const initial = snapshotPositions(layout.nodes)
    const blocks = layout.nodes.filter(movable)
    if (!blocks.length) return { initial, position: { x: 24, y: 24 } }
    if (kind === 'timeline') return { initial, position: {
      x: Math.min(...blocks.map((node) => node.position.x)),
      y: Math.max(...blocks.map((node) => node.position.y + (node.height ?? BLOCK_SIZE.height))) + 48,
    } }
    return { initial, position: {
      x: Math.max(...blocks.map((node) => node.position.x + (node.width ?? BLOCK_SIZE.width))) + 70,
      y: Math.min(...blocks.map((node) => node.position.y)),
    } }
  }, getArrowPlacement: (center) => {
    const rect = viewport.current?.getBoundingClientRect()
    const flow = instance.current
    const middle = center ?? (rect && flow ? flow.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) : { x: 250, y: 170 })
    const zoom = Math.max(0.2, flow?.getZoom() ?? 1)
    const half = 80 / zoom
    const offset = 20 / zoom
    return { source: { x: middle.x - half, y: middle.y - offset }, target: { x: middle.x + half, y: middle.y + offset } }
  }, fit: () => fitDiagram(instance.current), zoomIn: () => { void instance.current?.zoomIn() },
  zoomOut: () => { void instance.current?.zoomOut() } }), [layout.nodes, layout.bounds])
  const { connectionTool } = props
  const connectionNotation = connectionTool && arrowNotation[connectionTool.notation]
  const baseNodes = useMemo(() => committedLayout.nodes.map((node, index) => {
    const point = props.points[index]
    const connected = props.selectedFlow?.source_id === node.id || props.selectedFlow?.target_id === node.id
    const active = point.origin !== 'boundary' && point.origin !== 'unassigned'
      && (connected || props.selectedPointId === node.id)
    const className = `${node.className ?? ''}${active ? ' dfd-node-active' : ''}`
    const draggable = props.editable && !connectionTool && movable(node)
    const selected = props.selectedPointId === node.id && movable(node)
    const connectable = !node.data.annotation && (connectionTool ? !!node.data.boundary || connectionTool.nodeIds.has(node.id)
      : props.editable && movable(node))
    const min = minimumSize(point)
    const resize = draggable && selected ? { minWidth: min.width, minHeight: min.height,
      start: () => { resizing.current = true; dragStart() },
      update: (position: DiagramNodePosition) => resizeNode(node.id, position),
      finish: (position: DiagramNodePosition) => { resizeNode(node.id, position); dragEnd(); resizing.current = false },
    } : undefined
    const data = { ...node.data, resize }
    return { ...node, data, className, connectable, draggable, selected }
  }), [committedLayout.nodes, props.points, props.selectedFlow, props.selectedPointId, props.editable, connectionTool])
  const nodes = useMemo(() => {
    if (!livePositions) return baseNodes
    return layout.nodes.map((node, index) => {
      const base = baseNodes[index]
      const dragging = !!drag.current?.changed[node.id]
      if (!dragging && base.position.x === node.position.x && base.position.y === node.position.y && base.width === node.width && base.height === node.height) return base
      return { ...base, position: node.position, width: node.width, height: node.height, measured: node.measured,
        style: node.style, handles: node.handles, dragging }
    })
  }, [baseNodes, livePositions, layout.nodes])
  const baseEdges = useMemo(() => committedLayout.edges.map((edge) =>
    ({ ...edge, selected: edge.id === props.selectedFlow?.id })), [committedLayout.edges, props.selectedFlow])
  const edges = useMemo(() => {
    if (!livePositions) return baseEdges
    return layout.edges.map((edge, index) => {
      const base = baseEdges[index]
      if (base.data?.path === edge.data?.path && base.data?.labelX === edge.data?.labelX && base.data?.labelY === edge.data?.labelY) return base
      return { ...base, data: edge.data }
    })
  }, [baseEdges, livePositions, layout.edges])

  const fitDiagram = useCallback((flow: ReactFlowInstance<DfdNode, DfdEdge> | null) => {
    if (!viewport.current || !flow) return
    const { clientWidth, clientHeight } = viewport.current
    const fitted = getViewportForBounds(viewBounds, clientWidth, clientHeight, 0.15, 1, `${VIEW_PADDING}px`)
    void flow.setViewport(fitted)
  }, [viewBounds])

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

  useEffect(() => () => {
    if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current)
  }, [])

  useEffect(() => {
    if (!instance.current || !dimensions.width || !dimensions.height || lastFit.current === props.arrangeVersion) return
    fitDiagram(instance.current)
    lastFit.current = props.arrangeVersion
  }, [fitDiagram, dimensions, props.arrangeVersion])

  function dragStart() {
    const initial = snapshotPositions(layout.nodes)
    drag.current = { initial, changed: {} }
  }

  function dragEnd() {
    const current = drag.current
    if (!current) return
    if (dragFrame.current !== null) {
      cancelAnimationFrame(dragFrame.current)
      dragFrame.current = null
    }
    drag.current = null
    setLivePositions(null)
    if (Object.keys(current.changed).length) props.onPositionsChange(current.changed, current.initial)
  }

  function scheduleDragPreview() {
    if (dragFrame.current !== null) return
    dragFrame.current = requestAnimationFrame(() => {
      dragFrame.current = null
      const current = drag.current
      if (current) setLivePositions({ ...current.initial, ...current.changed })
    })
  }

  function resizeNode(id: string, position: DiagramNodePosition) {
    if (!drag.current) return
    drag.current.changed = { ...drag.current.changed, [id]: position }
    scheduleDragPreview()
  }

  function resolveArrow(geometry: ArrowGeometry): ArrowGeometry {
    const source = layout.nodes.find((node) => node.id === geometry.sourceId)
    const target = layout.nodes.find((node) => node.id === geometry.targetId)
    return { ...geometry, source: source ? nodeAnchor(source, 'source') : geometry.source,
      target: target ? nodeAnchor(target, 'target') : geometry.target }
  }

  function snapArrow(point: DiagramPosition, endpoint: 'source' | 'target', otherId?: string) {
    const margin = 16 / (instance.current?.getZoom() ?? 1)
    const eligible = layout.nodes.filter((node) => {
      if (node.id === otherId || node.className === 'dfd-node-unassigned' || node.data.annotation) return false
      if (node.data.boundary && node.data.boundary !== (endpoint === 'source' ? 'input' : 'output')) return false
      if (node.data.boundary && (otherId === flowBoundaries.input.id || otherId === flowBoundaries.output.id)) return false
      return point.x >= node.position.x - margin && point.x <= node.position.x + (node.width ?? 0) + margin
        && point.y >= node.position.y - margin && point.y <= node.position.y + (node.height ?? 0) + margin
    })
    const distance = (node: DfdNode) => Math.hypot(nodeAnchor(node, endpoint).x - point.x, nodeAnchor(node, endpoint).y - point.y)
    eligible.sort((first, second) => distance(first) - distance(second))
    const node = eligible[0]
    return node ? { id: node.id, position: nodeAnchor(node, endpoint) } : { position: point }
  }

  const toFlow = (point: DiagramPosition) => instance.current?.screenToFlowPosition(point) ?? point
  const edgeNodes = new Map(layout.nodes.map((node) => [node.id, node]))
  const flowsById = new Map(props.flows.map((flow) => [flow.id, flow]))
  const editableEdges = !props.draftArrow && props.editable && !livePositions && props.onArrowChange ? edges.map((edge) => {
    const flow = flowsById.get(edge.id)
    const source = edgeNodes.get(edge.source)
    const target = edgeNodes.get(edge.target)
    if (!edge.data || !flow || !source || !target || props.editArrowRoute?.(flow) === false) return edge
    const selected = edge.id === props.selectedFlow?.id
    return { ...edge, data: { ...edge.data, editor: {
      notation: edge.data.notation, labelLines: edge.data.labelLines, fullLabel: edge.data.fullLabel,
      labelPosition: { x: edge.data.labelX, y: edge.data.labelY }, showHandles: selected,
      geometry: { source: nodeAnchor(source, 'source'), target: nodeAnchor(target, 'target'),
        sourceId: edge.source, targetId: edge.target, waypoints: edge.data.points.slice(1, -1) },
      path: edge.data.path, endpointsEditable: props.reconnectArrow(flow), toFlow, snap: snapArrow,
      onSelect: selected ? undefined : () => props.onFlowClick(flow),
      onDoubleClick: () => props.onFlowDoubleClick(flow),
      onCommit: (geometry: ArrowGeometry) => props.onArrowChange?.(flow, geometry),
    } } }
  }) : edges

  return (
    <div ref={viewport} className={`dfd-diagram${connectionTool ? ' dfd-connecting' : ''}${props.editable && !connectionTool ? ' vsm-editable' : ''}`}
      onDragOver={(event) => {
        if (!props.editable || !event.dataTransfer.types.some((type) => type === VSM_SHAPE_TRANSFER || type === VSM_ARROW_TRANSFER)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }} onDrop={(event) => {
        const arrow = event.dataTransfer.getData(VSM_ARROW_TRANSFER)
        if (props.editable && isVsmArrow(arrow) && instance.current) {
          event.preventDefault()
          props.onDropArrow(arrow, instance.current.screenToFlowPosition({ x: event.clientX, y: event.clientY }))
          return
        }
        const kind = event.dataTransfer.getData(VSM_SHAPE_TRANSFER)
        if (!props.editable || !isVsmShape(kind) || !instance.current) return
        event.preventDefault()
        const point = instance.current.screenToFlowPosition({ x: event.clientX, y: event.clientY })
        props.onDropShape(kind, { x: point.x - BLOCK_SIZE.width / 2, y: point.y - BLOCK_SIZE.height / 2 }, snapshotPositions(layout.nodes))
      }}
      role="group" aria-label={props.label ?? 'Карта потока создания ценности VSM'} onKeyDownCapture={(event) => {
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
      <ReactFlow<DfdNode, DfdEdge> id={diagramId}
        nodes={nodes} edges={editableEdges} edgeTypes={edgeTypes} nodeTypes={nodeTypes}
        minZoom={0.15} maxZoom={2}
        onMoveEnd={(_event, view) => props.onZoomChange(Math.round(view.zoom * 100))}
        onInit={(flow) => {
          instance.current = flow
          fitDiagram(flow)
          if (dimensions.width && dimensions.height) lastFit.current = props.arrangeVersion
        }}
        nodesDraggable={props.editable && !connectionTool} nodesConnectable={props.editable || !!connectionTool} connectOnClick={!!connectionTool} deleteKeyCode={null}
        nodeDragThreshold={4} multiSelectionKeyCode={null} selectionKeyCode={null} selectNodesOnDrag={false}
        onNodeDragStart={dragStart}
        onNodeDragStop={(_event, node) => {
          dragEnd()
          const point = props.points.find((item) => item.id === node.id)
          if (point) props.onPointClick(point)
        }}
        onNodesChange={(changes) => {
          if (!props.editable || connectionTool || resizing.current) return
          const positionChanges = changes.getByType('position').filter((change) => layout.nodes.some((node) => node.id === change.id && movable(node)))
          if (!positionChanges.length) return
          const moved = Object.fromEntries(positionChanges.flatMap((change) => {
            const node = layout.nodes.find((item) => item.id === change.id)
            return change.position && node ? [[change.id, { ...change.position, width: node.width, height: node.height }]] : []
          }))
          if (!drag.current && positionChanges.some((change) => change.dragging)) dragStart()
          if (drag.current) {
            drag.current.changed = { ...drag.current.changed, ...moved }
            if (positionChanges.some((change) => change.dragging === false)) dragEnd()
            else scheduleDragPreview()
          } else if (Object.keys(moved).length) props.onPositionsChange(moved, snapshotPositions(layout.nodes))
        }}
        connectionLineStyle={connectionNotation && {
          stroke: flowNotation[connectionNotation.kind].color, strokeWidth: connectionNotation.width,
          strokeDasharray: 'dash' in connectionNotation ? connectionNotation.dash : undefined,
        }}
        isValidConnection={({ source, target }) => {
          if ((!connectionTool && !props.editable) || source === target) return false
          const isBlock = (id: string) => connectionTool ? connectionTool.nodeIds.has(id)
            : layout.nodes.some((node) => node.id === id && !node.data.annotation && movable(node))
          const fromBlock = isBlock(source)
          const toBlock = isBlock(target)
          return source === flowBoundaries.input.id ? toBlock
            : fromBlock && (toBlock || target === flowBoundaries.output.id)
        }}
        onConnect={({ source, target }) => connectionTool ? connectionTool.onConnect(source, target) : props.onCreateConnection(source, target)}
        onPaneClick={props.onClearSelection}
        onNodeClick={(_event, node) => {
          const point = props.points.find((item) => item.id === node.id)
          if (point) props.onPointClick(point)
        }}
        onNodeDoubleClick={(_event, node) => {
          const point = props.points.find((item) => item.id === node.id)
          if (point) props.onPointDoubleClick(point)
        }}
        onEdgeClick={(_event, edge) => {
          const flow = props.flows.find((item) => item.id === edge.id)
          if (flow) props.onFlowClick(flow)
        }} onEdgeDoubleClick={(_event, edge) => {
          const flow = props.flows.find((item) => item.id === edge.id)
          if (flow) props.onFlowDoubleClick(flow)
        }}>
        <Background variant={BackgroundVariant.Lines} gap={20} size={0.75} color="#e0e5e9" />
        {timeline && timelineBox && <ViewportPortal>
          <section className="vsm-auto-timeline" aria-label="Автоматическая временная шкала"
            style={{ left: timelineBox.x, top: timelineBox.y, width: timelineBox.width, minHeight: timelineBox.height }}>
            <h3>Автоматическая временная шкала</h3>
            <p>От «{timeline.start}» до «{timeline.end}» · {timeline.batch === null ? 'Размер партии по этапам'
              : timeline.batch > 1 ? `Партия ${timeline.batch} шт.` : 'Расчёт на единицу'}</p>
            <VsmTimeline steps={timeline.steps} incomplete={timeline.partial} automatic />
          </section>
        </ViewportPortal>}
        {props.draftArrow && <VsmArrowEditor key="draft-arrow" draft
          notation={props.draftArrow.flow.notation ?? defaultArrowNotation[props.draftArrow.flow.kind]}
          geometry={resolveArrow(props.draftArrow.geometry)} labelLines={flowLabelLines(props.draftArrow.flow, LABEL_LIMIT)}
          fullLabel={flowLabelLines(props.draftArrow.flow).join('\n')} endpointsEditable disabled={props.draftArrow.disabled}
          toFlow={toFlow} snap={snapArrow} onCommit={props.draftArrow.onCommit} />}
      </ReactFlow>
      {!props.points.length && !props.draftArrow && <div className="vsm-empty-canvas">{props.editable ? 'Перетащите форму на схему или выберите её в панели объектов.' : 'На схеме пока нет объектов.'}</div>}
    </div>
  )
}
