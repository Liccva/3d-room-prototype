import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ArrowUpRight, CircleAlert, LoaderCircle, Maximize, Minimize, Pencil, Plus, Trash2, Workflow, X } from 'lucide-react'
import { ApiError, request } from './api'
import { VsmDiagram } from './VsmDiagram'
import type { VsmDiagramControls } from './VsmDiagram'
import { VsmProcessMaps } from './VsmProcessMaps'
import { VsmArrowPicker, VsmShapePicker } from './VsmShapes'
import { EntityEditor } from './EntityEditor'
import { FlowTools } from './FlowTools'
import { isDeleteShortcut } from './keyboard'
import { buildProcessRoutes, routeForFlow } from './processRoutes'
import type { ProcessRoutes } from './processRoutes'
import { arrowNotation, defaultArrowNotation, flowBoundaries, flowNotation, isAnnotation, metricEntries, nodeNotation, unassignedFlowEnd } from './types'
import type { ArrowGeometry, DiagramPosition, DiagramPositions, DiagramRoutes, Flow, FlowInput, FlowKind, FlowMetric, FlowNode, FlowNotation, NodeType } from './types'

const boundaryNodes = Object.values(flowBoundaries)

function FlowEndpoints({ source, target }: { source: string; target: string }) {
  return <dl className="flow-endpoints">
    <dt>Откуда</dt><dd>{source}</dd>
    <dt>Куда</dt><dd>{target}</dd>
  </dl>
}

interface FlowDraft extends FlowInput {
  id?: string
  request_id: string
}

interface LayoutChange {
  positions: DiagramPositions
  initial_positions: DiagramPositions
}

interface FlowPanelProps<T extends FlowNode> {
  endpoint?: string
  enterpriseView?: { viewportId: string; navigation: ReactNode; roomContent?: ReactNode }
  embedded?: {
    diagramLabel: string
    contextFlows: Flow[]
    contextEndpoint: string
    onEditContextFlow: (flow: Flow) => void
    onDeleteContextFlow: (id: string) => void
    onAttachContextFlow: (id: string, pointId: string) => Promise<void>
  }
  points: T[]
  flows: Flow[]
  loaded: boolean
  loadError: string
  disabled: boolean
  selectedPointId: string | null
  selectedFlow: Flow | undefined
  selectedRouteId?: string
  onRoutesChange?: (routes: ProcessRoutes) => void
  onRetry: () => void
  onPointClick: (point: T) => void
  onRequestEditPoint?: (point: T) => void
  onRequestDeletePoint?: (point: T) => void
  onFlowClick: (flow: Flow, routeId?: string) => void
  onInspectFlow?: (flow: Flow, routeId?: string) => void
  onClear: () => void
  onSave: (flow: Flow) => void
  onDelete: (flowId: string) => void
}

export function FlowPanel<T extends FlowNode>(props: FlowPanelProps<T>) {
  const [draft, setDraft] = useState<FlowDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [uncertainSave, setUncertainSave] = useState(false)
  const [error, setError] = useState('')
  const [entities, setEntities] = useState<FlowNode[] | null>(null)
  const [entityError, setEntityError] = useState('')
  const [entityAttempt, setEntityAttempt] = useState(0)
  const [nodeId, setNodeId] = useState<string | null>(null)
  const [entityDraft, setEntityDraft] = useState<{ entity: FlowNode } | null>(null)
  const [arrowTool, setArrowTool] = useState<FlowKind | null>(null)
  const [preferredRoute, setPreferredRoute] = useState<string>()
  const [draftGeometry, setDraftGeometry] = useState<ArrowGeometry | null>(null)
  const [positions, setPositions] = useState<DiagramPositions | null>(null)
  const [routes, setRoutes] = useState<DiagramRoutes>({})
  const [layoutLoadError, setLayoutLoadError] = useState('')
  const [layoutAttempt, setLayoutAttempt] = useState(0)
  const [layoutError, setLayoutError] = useState('')
  const [layoutBusy, setLayoutBusy] = useState(false)
  const [arrangeVersion, setArrangeVersion] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [zoom, setZoom] = useState(100)
  const pendingLayout = useRef<LayoutChange | null>(null)
  const savingLayout = useRef(false)
  const diagram = useRef<VsmDiagramControls>(null)
  const panel = useRef<HTMLElement>(null)
  const formId = useId()
  const processMapsId = `${formId}-process-maps`
  const selected = props.selectedFlow
  const { embedded, endpoint, enterpriseView } = props
  const entitiesEndpoint = endpoint?.replace(/\/flows$/, '/entities')
  const layoutEndpoint = endpoint?.replace(/\/flows$/, '/layout')
  const routesEndpoint = endpoint?.replace(/\/flows$/, '/routes')
  const nodes = useMemo(() => [...props.points, ...(entities ?? [])], [entities, props.points])
  const pointsById = useMemo(() => new Map(nodes.map((point) => [point.id, point])), [nodes])
  const activeObject = selected ? undefined : pointsById.get(props.selectedPointId ?? nodeId ?? '')
  const activeEntity = activeObject?.origin === 'entity' ? activeObject : undefined
  const activePoint = activeObject && !activeEntity ? props.points.find((point) => point.id === activeObject.id) : undefined
  const rooms = !!enterpriseView
  const roomContent = enterpriseView?.roomContent
  const contextFlows = embedded?.contextFlows
  const graph = useMemo(() => {
    if (contextFlows) return {
      nodes,
      flows: [...props.flows, ...contextFlows],
    }
    if (!rooms) return { nodes, flows: props.flows }
    const roomByPoint = new Map(nodes.filter((node) => node.origin === 'point')
      .map((node) => [node.id, node.room_id]))
    const overviewNodes = nodes.filter((node) => node.origin !== 'point')
    const overviewFlows = props.flows.flatMap((flow) => {
      const source_id = roomByPoint.get(flow.source_id) ?? flow.source_id
      const target_id = roomByPoint.get(flow.target_id) ?? flow.target_id
      return source_id === target_id ? [] : [{ ...flow, source_id, target_id }]
    })
    return { nodes: overviewNodes, flows: overviewFlows }
  }, [contextFlows, nodes, props.flows, rooms])
  const connectableIds = new Set(graph.nodes.filter((node) => !isAnnotation(node.node_type)).map((node) => node.id))
  const contextSelected = embedded?.contextFlows.some((flow) => flow.id === selected?.id)
  const canAttach = contextSelected && selected?.source_id === flowBoundaries.input.id
    && selected.target_id.startsWith(unassignedFlowEnd) && props.points.length > 0
  const graphFlows = graph.flows
  const graphNodes = useMemo(() => {
    const freeEnds: FlowNode[] = (contextFlows ?? []).flatMap((flow) =>
      [flow.source_id, flow.target_id].filter((id) => id.startsWith(unassignedFlowEnd))
        .map((id) => ({ id, title: 'Точка не назначена', origin: 'unassigned' })))
    return [...graph.nodes, ...freeEnds, ...boundaryNodes.filter((node) =>
      (arrowTool && graph.nodes.length > 0) || graphFlows.some((flow) => flow.source_id === node.id || flow.target_id === node.id))]
  },
  [arrowTool, contextFlows, graph.nodes, graphFlows])
  const processRoutes = useMemo(() => buildProcessRoutes(graphNodes, graphFlows), [graphNodes, graphFlows])
  const { onRoutesChange } = props
  useEffect(() => { onRoutesChange?.(processRoutes) }, [onRoutesChange, processRoutes])
  const activeRoute = routeForFlow(processRoutes.routes, selected?.id, props.selectedRouteId ?? preferredRoute)
  const showProcessMaps = processRoutes.routes.length > 1
  const heading = rooms ? 'Карта потоков предприятия · VSM' : 'Карта потока создания ценности · VSM'
  const loaded = props.loaded && (!entitiesEndpoint || entities !== null) && (!layoutEndpoint || positions !== null)
  const canInteract = loaded && !props.disabled && !busy && !layoutBusy
  const canWrite = canInteract && !!endpoint
  const selectedFlowEndpoint = contextSelected ? embedded?.contextEndpoint : endpoint

  useEffect(() => {
    if (props.selectedPointId || props.selectedFlow) setNodeId(null)
  }, [props.selectedPointId, props.selectedFlow])

  useEffect(() => {
    if (!expanded) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previous }
  }, [expanded])

  useEffect(() => {
    if (!entitiesEndpoint) return
    const abort = new AbortController()
    request<FlowNode[]>(entitiesEndpoint, { signal: abort.signal })
      .then((items) => { if (!abort.signal.aborted) setEntities(items) })
      .catch(() => { if (!abort.signal.aborted) setEntityError('Не удалось загрузить сущности.') })
    return () => abort.abort()
  }, [entitiesEndpoint, entityAttempt])

  useEffect(() => {
    if (!layoutEndpoint || !routesEndpoint) return
    const abort = new AbortController()
    Promise.all([request<DiagramPositions>(layoutEndpoint, { signal: abort.signal }),
      request<DiagramRoutes>(routesEndpoint, { signal: abort.signal })])
      .then(([items, edgeRoutes]) => { if (!abort.signal.aborted) { setPositions(items); setRoutes(edgeRoutes) } })
      .catch(() => { if (!abort.signal.aborted) setLayoutLoadError('Не удалось загрузить расположение объектов.') })
    return () => abort.abort()
  }, [layoutEndpoint, routesEndpoint, layoutAttempt])

  async function saveLayout(changed: DiagramPositions, initial: DiagramPositions = {}) {
    if (!layoutEndpoint || savingLayout.current) return
    const existing = new Set([...graph.nodes.map((node) => node.id), ...Object.keys(changed)])
    const onlyExisting = (items: DiagramPositions) => Object.fromEntries(Object.entries(items).filter(([id]) => existing.has(id)))
    const initialPositions = Object.fromEntries(Object.entries(initial).filter(([id]) => !positions?.[id] && !changed[id]))
    const change = {
      positions: onlyExisting({ ...pendingLayout.current?.positions, ...changed }),
      initial_positions: onlyExisting({ ...pendingLayout.current?.initial_positions, ...initialPositions }),
    }
    pendingLayout.current = change
    setPositions((current) => ({ ...current, ...change.initial_positions, ...change.positions }))
    savingLayout.current = true
    setLayoutBusy(true)
    setLayoutError('')
    try {
      await request<void>(layoutEndpoint, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
      })
      pendingLayout.current = null
    } catch (issue) {
      setLayoutError(issue instanceof Error ? issue.message : 'Не удалось сохранить расположение объектов.')
    } finally {
      savingLayout.current = false
      setLayoutBusy(false)
    }
  }

  async function arrangeLayout() {
    if (!layoutEndpoint || !canWrite || savingLayout.current) return
    savingLayout.current = true
    setLayoutBusy(true)
    setLayoutError('')
    setArrowTool(null)
    try {
      await request<void>(layoutEndpoint, { method: 'DELETE' })
      pendingLayout.current = null
      setPositions({})
      setRoutes({})
      setArrangeVersion((version) => version + 1)
    } catch (issue) {
      setLayoutError(issue instanceof Error ? issue.message : 'Не удалось выполнить авторасстановку.')
    } finally {
      savingLayout.current = false
      setLayoutBusy(false)
    }
  }

  function keepCurrentLayout() {
    const initial = diagram.current?.getPlacement().initial
    if (initial && Object.keys(initial).some((id) => !positions?.[id])) void saveLayout({}, initial)
  }

  async function addShape(kind: NodeType, position?: DiagramPosition, initial?: DiagramPositions) {
    if (!canWrite || draft || entityDraft || !entitiesEndpoint) return
    props.onClear()
    setNodeId(null)
    setArrowTool(null)
    const placement = position && initial ? { position, initial } : diagram.current?.getPlacement(kind)
    setBusy(true)
    setError('')
    try {
      const node = await request<FlowNode>(entitiesEndpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: nodeNotation[kind], node_type: kind }) })
      setEntities((items) => [...(items ?? []), node])
      if (placement) {
        void saveLayout({ [node.id]: placement.position }, placement.initial)
        if (!position) setArrangeVersion((version) => version + 1)
      }
      setNodeId(node.id)
      panel.current?.focus({ preventScroll: true })
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Не удалось добавить фигуру.')
    } finally { setBusy(false) }
  }

  function formatNode(point: FlowNode) {
    const title = point.number === undefined ? point.title : `№ ${point.number} · ${point.title}`
    return point.room_name ? `${point.room_name} · ${title}` : title
  }

  function pointLabel(id: string) {
    if (!id) return 'Не подключено'
    if (id.startsWith(unassignedFlowEnd)) return 'Точка не назначена'
    const point = pointsById.get(id) ?? boundaryNodes.find((node) => node.id === id)
    return point ? formatNode(point) : 'Узел недоступен'
  }

  function graphEndpoint(id: string) {
    return (rooms && pointsById.get(id)?.room_id) || id
  }

  function endpointOptions(key: 'source_id' | 'target_id') {
    if (!draft) return []
    const boundary = key === 'source_id' ? flowBoundaries.input : flowBoundaries.output
    const otherId = key === 'source_id' ? draft.target_id : draft.source_id
    const endpoints = nodes.filter((node) => !isAnnotation(node.node_type))
    if (draft.id) return boundaryNodes.some((point) => point.id === otherId) ? endpoints : [boundary, ...endpoints]
    return draft[key] === boundary.id ? [boundary]
      : endpoints.filter((point) => graphEndpoint(point.id) === graphEndpoint(draft[key]))
  }

  function endpointField(key: 'source_id' | 'target_id', title: string) {
    if (!draft) return null
    const id = `${formId}-${key}`
    return <div className="flow-field">
      <label htmlFor={id}>{title}</label>
      <select id={id} required value={draft[key]} onChange={(event) => editDraft(key, event.target.value)}>
        {endpointOptions(key).map((point) => <option value={point.id} key={point.id}>
          {formatNode(point)}
        </option>)}
      </select>
    </div>
  }

  function openDraft(flow: FlowInput & { id?: string }) {
    setUncertainSave(false)
    setError('')
    setDraftGeometry(null)
    setDraft({ ...flow, request_id: crypto.randomUUID() })
  }

  function addArrow(notation: FlowNotation, position?: DiagramPosition) {
    if (!canWrite || draft || entityDraft) return
    const { kind } = arrowNotation[notation]
    props.onClear()
    setNodeId(null)
    openDraft({ source_id: '', target_id: '', kind, notation, label: '' })
    setArrowTool(kind)
    setDraftGeometry(diagram.current?.getArrowPlacement(position) ?? {
      source: { x: 100, y: 150 }, target: { x: 250, y: 190 },
    })
  }

  function finishArrow(source_id: string, target_id: string) {
    if (!arrowTool || !canWrite || !draft || source_id === target_id) return
    setDraft((current) => current && { ...current, source_id, target_id })
    setError('')
  }

  function createConnection(source_id: string, target_id: string) {
    if (!canWrite || draft || entityDraft || source_id === target_id) return
    props.onClear()
    setNodeId(null)
    openDraft({ source_id, target_id, kind: 'material', label: '' })
    setArrowTool('material')
    setDraftGeometry(diagram.current?.getArrowPlacement() ?? { source: { x: 100, y: 170 }, target: { x: 250, y: 170 } })
  }

  function changeDraftArrow(geometry: ArrowGeometry) {
    if (!canWrite || !draft || uncertainSave) return
    setDraftGeometry(geometry)
    setDraft((current) => current && { ...current,
      source_id: geometry.sourceId === graphEndpoint(current.source_id) ? current.source_id : geometry.sourceId ?? '',
      target_id: geometry.targetId === graphEndpoint(current.target_id) ? current.target_id : geometry.targetId ?? '',
    })
    setError('')
  }

  function editDraft<K extends keyof FlowInput>(key: K, value: FlowInput[K]) {
    setDraft((current) => current && { ...current, [key]: value })
    setError('')
  }

  function changeNotation(notation: FlowNotation) {
    const { kind } = arrowNotation[notation]
    setDraft((current) => current && { ...current, notation, kind })
    if (arrowTool) setArrowTool(kind)
    setError('')
  }

  function changeFlowMetric(index: number, change: Partial<FlowMetric>) {
    editDraft('metrics', (draft?.metrics ?? []).map((metric, current) => current === index ? { ...metric, ...change } : metric))
  }

  function closeDraft() {
    setDraft(null)
    setDraftGeometry(null)
    setArrowTool(null)
    setError('')
    setUncertainSave(false)
  }

  async function saveFlow(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || !canWrite || !endpoint) return
    const { id, request_id, source_id, target_id, kind, label, notation, metrics } = draft
    if (!source_id || !target_id || source_id === target_id) {
      setError('Подключите начало и конец стрелки к разным блокам.')
      return
    }
    if (!label.trim()) {
      setError('Укажите, что передаётся.')
      return
    }
    if (metrics?.some((metric) => !metric.name.trim() || !metric.value.trim())) {
      setError('Заполните название и значение каждого показателя.')
      return
    }
    setBusy(true)
    setError('')
    const input: FlowInput = { source_id, target_id, kind, label, notation, metrics }
    try {
      const saved = await request<Flow>(id ? `${endpoint}/${id}` : endpoint, {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(id ? input : { ...input, request_id, waypoints: draftGeometry?.waypoints }),
      })
      if (!id && draftGeometry?.waypoints?.length) setRoutes((current) => ({ ...current, [saved.id]: { points: draftGeometry.waypoints! } }))
      keepCurrentLayout()
      closeDraft()
      props.onSave(saved)
      panel.current?.focus({ preventScroll: true })
    } catch (issue) {
      const definitive = issue instanceof ApiError && issue.status < 500
      setUncertainSave(!definitive)
      setError(definitive ? issue.message : 'Не удалось подтвердить сохранение. Повторите отправку.')
    } finally {
      setBusy(false)
    }
  }

  async function changeSavedArrow(graphFlow: Flow, geometry: ArrowGeometry) {
    if (!canWrite || !routesEndpoint || !endpoint) return
    const original = props.flows.find((flow) => flow.id === graphFlow.id) ?? embedded?.contextFlows.find((flow) => flow.id === graphFlow.id)
    if (!original) return
    if (!geometry.sourceId || !geometry.targetId || geometry.sourceId === geometry.targetId) {
      setError('Подключите стрелку к двум разным блокам.')
      return
    }
    const source_id = geometry.sourceId === graphFlow.source_id ? original.source_id : geometry.sourceId
    const target_id = geometry.targetId === graphFlow.target_id ? original.target_id : geometry.targetId
    const contextFlow = embedded?.contextFlows.some((flow) => flow.id === original.id)
    const reconnect = !contextFlow && (source_id !== original.source_id || target_id !== original.target_id)
    const previous = routes[original.id]
    const points = geometry.waypoints ?? []
    const routeChanged = JSON.stringify(points) !== JSON.stringify(previous?.points ?? [])
    if (!reconnect && !routeChanged) return
    setBusy(true)
    setError('')
    if (routeChanged) setRoutes((current) => {
      const next = { ...current }
      if (points.length) next[original.id] = { points }
      else delete next[original.id]
      return next
    })
    try {
      if (reconnect) {
        const saved = await request<Flow>(`${endpoint}/${original.id}`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source_id, target_id, kind: original.kind, label: original.label }),
        })
        keepCurrentLayout()
        props.onSave(saved)
      }
      if (routeChanged) await request<void>(`${routesEndpoint}/${original.id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ points }),
      })
      if (routeChanged && !reconnect) keepCurrentLayout()
    } catch (issue) {
      if (routeChanged) setRoutes((current) => {
        const restored = { ...current }
        if (previous) restored[original.id] = previous
        else delete restored[original.id]
        return restored
      })
      setError(issue instanceof Error ? issue.message : 'Не удалось сохранить положение стрелки.')
    } finally { setBusy(false) }
  }

  async function restoreArrowRoute() {
    if (!canWrite || !selected || !routesEndpoint) return
    setBusy(true)
    setError('')
    try {
      await request<void>(`${routesEndpoint}/${selected.id}`, { method: 'DELETE' })
      setRoutes((current) => { const result = { ...current }; delete result[selected.id]; return result })
    } catch (issue) { setError(issue instanceof Error ? issue.message : 'Не удалось восстановить маршрут стрелки.') }
    finally { setBusy(false) }
  }

  async function removeSelection() {
    if (!canInteract || draft || entityDraft || arrowTool || (!selected && !activeEntity)) return
    setBusy(true)
    setError('')
    try {
      if (selected && selectedFlowEndpoint) {
        await request<void>(`${selectedFlowEndpoint}/${selected.id}`, { method: 'DELETE' })
        if (contextSelected && embedded) {
          embedded.onDeleteContextFlow(selected.id)
          props.onClear()
        } else props.onDelete(selected.id)
      } else if (activeEntity && entitiesEndpoint) {
        const id = activeEntity.id
        await request<void>(`${entitiesEndpoint}/${id}`, { method: 'DELETE' })
        setEntities((items) => items?.filter((item) => item.id !== id) ?? [])
        props.flows.filter((flow) => flow.source_id === id || flow.target_id === id)
          .forEach((flow) => props.onDelete(flow.id))
        setNodeId(null)
      }
      panel.current?.focus({ preventScroll: true })
    } catch (issue) {
      setError(issue instanceof ApiError ? issue.message : 'Не удалось подтвердить удаление. Повторите запрос.')
    } finally {
      setBusy(false)
    }
  }

  function chooseFlow(flow: Flow, routeId?: string) {
    if (draft || busy || entityDraft || arrowTool) return
    setNodeId(null)
    setError('')
    const route = routeForFlow(processRoutes.routes, flow.id, routeId ?? activeRoute?.id)
    setPreferredRoute(route?.id)
    props.onFlowClick(flow, route?.id)
    panel.current?.focus({ preventScroll: true })
  }

  async function attachFlow(pointId: string) {
    if (!selected || !embedded || !canAttach || !canInteract || !pointId) return
    setError('')
    setBusy(true)
    try {
      await embedded.onAttachContextFlow(selected.id, pointId)
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Не удалось подключить поток.')
    } finally {
      setBusy(false)
    }
  }

  function chooseNode(node: FlowNode) {
    if (draft || busy || entityDraft || arrowTool) return
    if (node.origin === 'boundary' || node.origin === 'unassigned') return
    setError('')
    props.onClear()
    setNodeId(node.id)
    panel.current?.focus({ preventScroll: true })
  }

  function openPoint(node: FlowNode) {
    const point = props.points.find((item) => item.id === node.id)
    if (point) {
      if (point.origin !== 'room') setExpanded(false)
      props.onPointClick(point)
      if (!rooms && !embedded) requestAnimationFrame(() => document.querySelector('.workspace')?.scrollIntoView({ block: 'start' }))
    }
  }

  function editObject(node: FlowNode) {
    if (!canInteract || draft || entityDraft || arrowTool) return
    if (node.origin === 'entity' && canWrite) { chooseNode(node); setEntityDraft({ entity: node }); return }
    const point = props.points.find((item) => item.id === node.id)
    if (point && point.origin !== 'room' && props.onRequestEditPoint) {
      setExpanded(false)
      props.onRequestEditPoint(point)
      if (!embedded) requestAnimationFrame(() => document.querySelector('.workspace')?.scrollIntoView({ block: 'start' }))
    } else openPoint(node)
  }

  function editSelectedFlow(flow: Flow) {
    if (!canInteract || draft || entityDraft || arrowTool) return
    const original = props.flows.find((item) => item.id === flow.id) ?? embedded?.contextFlows.find((item) => item.id === flow.id)
    if (!original) return
    if (embedded?.contextFlows.some((item) => item.id === flow.id)) embedded.onEditContextFlow(original)
    else { chooseFlow(original); openDraft(original) }
  }

  function toggleEditor() {
    setExpanded((current) => !current)
    requestAnimationFrame(() => requestAnimationFrame(() => diagram.current?.fit()))
  }

  return (
    <section ref={panel} tabIndex={-1} className={`${embedded ? 'flow-subpanel' : 'flow-card'} vsm-editor${expanded ? ' vsm-editor-expanded' : ''}${showProcessMaps ? ' vsm-editor-processes' : ''}`}
      aria-label={embedded?.diagramLabel ?? heading} onKeyDown={(event) => {
        if (event.key === 'Escape' && arrowTool) { closeDraft(); event.preventDefault(); return }
        if (event.key === 'Escape' && entityDraft) { setEntityDraft(null); event.preventDefault(); return }
        if (event.key === 'Escape' && draft) { closeDraft(); event.preventDefault(); return }
        if (event.key === 'Escape' && expanded) { setExpanded(false); event.preventDefault(); event.stopPropagation(); return }
        if (roomContent || !canInteract || draft || entityDraft || arrowTool || !isDeleteShortcut(event)) return
        const point = activePoint?.origin === 'room' ? undefined : activePoint
        if (!selected && !activeEntity && (!point || !props.onRequestDeletePoint)) return
        event.preventDefault()
        event.stopPropagation()
        if (selected || activeEntity) void removeSelection()
        else if (point) props.onRequestDeletePoint?.(point)
      }}>
      {!embedded && <div className="flow-header">
        <h2><Workflow size={19} /> {heading}</h2>
        {roomContent && <button type="button" className="button button-quiet" onClick={toggleEditor}>
          {expanded ? <Minimize size={17} /> : <Maximize size={17} />} {expanded ? 'Свернуть' : 'На весь экран'}
        </button>}
      </div>}
      {enterpriseView?.navigation}
      <div id={enterpriseView?.viewportId} className={enterpriseView ? 'enterprise-flow-viewport' : undefined}>
        {!roomContent && loaded && <FlowTools disabled={!canWrite || !!draft || !!entityDraft}
          hasNodes={connectableIds.size > 0} activeKind={arrowTool ?? undefined}
          expanded={expanded} zoom={zoom}
          processMaps={showProcessMaps ? { id: processMapsId, count: processRoutes.routes.length } : undefined}
          onMove={() => { if (!busy && arrowTool) closeDraft() }}
          onArrange={() => void arrangeLayout()} onFit={() => diagram.current?.fit()} onZoomIn={() => diagram.current?.zoomIn()}
          onZoomOut={() => diagram.current?.zoomOut()} onExpand={toggleEditor} />}
        {!roomContent && (props.loadError || entityError || layoutLoadError) && <div className="flow-message" role="alert">
          <CircleAlert size={18} /> {props.loadError || entityError || layoutLoadError}
          <button type="button" className="button button-outline" onClick={() => {
            if (props.loadError) props.onRetry()
            if (entityError) { setEntityError(''); setEntityAttempt((step) => step + 1) }
            if (layoutLoadError) { setLayoutLoadError(''); setLayoutAttempt((step) => step + 1) }
          }}>Повторить</button>
        </div>}
        {!roomContent && !loaded && !props.loadError && !entityError && !layoutLoadError && <div className="flow-message" role="status">
          <LoaderCircle className="spinner" size={18} /> Загружаем схему…
        </div>}
        {roomContent ?? (loaded && (
          <div className="flow-workspace flow-workspace-detail vsm-editor-workspace">
            <div className="flow-diagram-area">
              <div className={`vsm-workarea${endpoint ? ' vsm-workarea-palette' : ''}`}>
                {endpoint && <aside className="vsm-palette" aria-label="Панель объектов VSM">
                  <h3>Фигуры</h3>
                  <VsmShapePicker disabled={!canWrite || !!draft || !!entityDraft} draggable annotations onSelect={addShape} />
                  <h3>Стрелки</h3>
                  <VsmArrowPicker selected={draft?.notation ?? undefined} disabled={!canWrite || !!draft || !!entityDraft} onSelect={addArrow} />
                </aside>}
                <div className="vsm-canvas">
                <VsmDiagram ref={diagram} points={graphNodes} flows={graphFlows}
                positions={positions ?? {}} routes={routes} editable={canWrite && !draft && !entityDraft}
                arrangeVersion={arrangeVersion}
                onPositionsChange={(changed, initial) => void saveLayout(changed, initial)}
                onDropShape={addShape}
                onDropArrow={addArrow}
                draftArrow={draft && draftGeometry ? { geometry: { ...draftGeometry,
                  sourceId: draft.source_id ? graphEndpoint(draft.source_id) : undefined,
                  targetId: draft.target_id ? graphEndpoint(draft.target_id) : undefined }, flow: draft,
                  disabled: !canWrite || uncertainSave, onCommit: changeDraftArrow } : undefined}
                onArrowChange={(flow, geometry) => void changeSavedArrow(flow, geometry)}
                reconnectArrow={(flow) => !embedded?.contextFlows.some((item) => item.id === flow.id)}
                selectedPointId={activeObject?.id ?? null}
                selectedFlow={graphFlows.find((flow) => flow.id === selected?.id)}
                label={embedded?.diagramLabel ?? (rooms ? 'Связи на уровне предприятия' : undefined)}
                connectionTool={draft && arrowTool && canWrite ? {
                  notation: draft.notation ?? defaultArrowNotation[arrowTool], nodeIds: connectableIds, onConnect: finishArrow,
                } : undefined}
                roomNavigation={enterpriseView && {
                  targetId: enterpriseView.viewportId, disabled: busy || !!draft || !!entityDraft,
                }}
                onPointClick={chooseNode}
                onPointDoubleClick={editObject}
                onFlowDoubleClick={editSelectedFlow}
                onCreateConnection={createConnection}
                onZoomChange={setZoom}
                onClearSelection={() => {
                  if (draft || busy || entityDraft || arrowTool) return
                  setNodeId(null)
                  setError('')
                  props.onClear()
                }}
                onFlowClick={(flow) => {
                  const original = props.flows.find((item) => item.id === flow.id)
                    ?? embedded?.contextFlows.find((item) => item.id === flow.id)
                  if (original) chooseFlow(original)
                }} />
              {(layoutBusy || layoutError) && <div className="vsm-layout-status" role={layoutError ? 'alert' : 'status'}>
                {layoutBusy ? <><LoaderCircle size={15} className="spinner" /> Сохраняем расположение…</> : <>
                  <CircleAlert size={16} /> {layoutError}
                  {pendingLayout.current && <button type="button" className="button button-outline" onClick={() => void saveLayout({})}>Повторить сохранение</button>}
                </>}
              </div>}
                </div>
              </div>
            </div>
            <aside className="vsm-inspector" aria-label="Свойства выбранного объекта">
            <h3 className="vsm-inspector-title">Свойства</h3>
            {entityDraft && entitiesEndpoint ? <EntityEditor key={entityDraft.entity?.id ?? 'new'}
              entity={entityDraft.entity} endpoint={entitiesEndpoint}
              onCancel={() => setEntityDraft(null)}
              onSave={(node) => {
                setEntities((items) => items?.some((item) => item.id === node.id)
                  ? items.map((item) => item.id === node.id ? node : item) : [...(items ?? []), node])
                props.onClear()
                setEntityDraft(null)
                setNodeId(node.id)
                panel.current?.focus({ preventScroll: true })
              }} /> : draft ? (
              <form className="flow-detail flow-form flow-edit-form" onSubmit={saveFlow}>
                <h3>{draft.id ? 'Изменить связь' : 'Новая связь'}</h3>
                <fieldset disabled={busy || uncertainSave || props.disabled}>
                  {draft.id ? <>
                    {endpointField('source_id', 'Откуда')}
                    {endpointField('target_id', 'Куда')}
                  </> : <>
                    <FlowEndpoints source={pointLabel(draft.source_id)} target={pointLabel(draft.target_id)} />
                    <p className="vsm-arrow-hint">Перетащите концы к блокам, а маркеры — для настройки маршрута. Shift и перетаскивание участка добавляют изгибы.</p>
                    {rooms && (endpointOptions('source_id').length > 1 || endpointOptions('target_id').length > 1) &&
                      <details className="flow-endpoint-options">
                        <summary>Уточнить точки интереса</summary>
                        {endpointOptions('source_id').length > 1 && endpointField('source_id', 'Откуда')}
                        {endpointOptions('target_id').length > 1 && endpointField('target_id', 'Куда')}
                      </details>}
                  </>}
                  <label>Обозначение стрелки
                    <select value={draft.notation ?? defaultArrowNotation[draft.kind]}
                      onChange={(event) => changeNotation(event.target.value as FlowNotation)}>
                      {(['material', 'information'] as const).map((kind) => <optgroup key={kind} label={`${flowNotation[kind].label} поток`}>
                        {(Object.keys(arrowNotation) as FlowNotation[]).filter((key) => arrowNotation[key].kind === kind)
                          .map((key) => <option key={key} value={key}>{arrowNotation[key].label}</option>)}
                      </optgroup>)}
                    </select>
                  </label>
                  <label>Что передаётся
                    <input value={draft.label} onChange={(event) => editDraft('label', event.target.value)}
                      autoFocus required maxLength={160} />
                  </label>
                  <div className="vsm-metric-fields">
                    <strong>Показатели на стрелке</strong>
                    {draft.kind === 'material' && <p className="vsm-arrow-hint">
                      Автоматическая шкала использует «Время передачи», «Время ожидания» и «Размер партии».
                    </p>}
                    <datalist id={`${formId}-flow-metrics`}>
                      {['Время передачи', 'Время ожидания', 'Размер партии', 'Максимум FIFO', 'Частота', 'Расстояние', 'Стоимость']
                        .map((name) => <option key={name} value={name} />)}
                    </datalist>
                    {(draft.metrics ?? []).map((metric, index) => <div key={index} className="practice-editor">
                      <div className="practice-editor-heading"><strong>Показатель {index + 1}</strong>
                        <button type="button" className="button button-quiet flow-delete" aria-label={`Удалить показатель ${index + 1}`}
                          onClick={() => editDraft('metrics', draft.metrics?.filter((_, current) => current !== index))}>
                          <Trash2 size={15} />
                        </button>
                      </div>
                      <label>Название показателя<input required maxLength={48} list={`${formId}-flow-metrics`}
                        value={metric.name} onChange={(event) => changeFlowMetric(index, { name: event.target.value })} /></label>
                      <div className="vsm-metric-value">
                        <label>Значение<input required maxLength={48} value={metric.value}
                          onChange={(event) => changeFlowMetric(index, { value: event.target.value })} /></label>
                        <label>Ед. изм.<input maxLength={20} value={metric.unit}
                          onChange={(event) => changeFlowMetric(index, { unit: event.target.value })} /></label>
                      </div>
                    </div>)}
                    <button type="button" className="button button-outline" disabled={(draft.metrics?.length ?? 0) >= 8}
                      onClick={() => editDraft('metrics', [...(draft.metrics ?? []), { name: '', value: '', unit: '' }])}>
                      <Plus size={15} /> Добавить показатель
                    </button>
                  </div>
                </fieldset>
                {error && <div className="error-message" role="alert"><CircleAlert size={17} /> {error}</div>}
                <div className="form-actions">
                  <button type="button" className="button button-outline" disabled={busy} onClick={closeDraft}>Отмена</button>
                  <button type="submit" className="button button-primary" disabled={!canWrite || !draft.source_id || !draft.target_id}>
                    {busy ? 'Сохранение…' : 'Сохранить связь'}
                  </button>
                </div>
              </form>
            ) : activeEntity ? (
              <div className="flow-detail">
                <div className="flow-detail-top">
                  <span className="flow-kind">{nodeNotation[activeEntity.node_type as NodeType]}</span>
                  <div className="record-title-actions">
                    <button type="button" className="button button-quiet icon-button" title="Изменить сущность"
                      aria-label="Изменить сущность" disabled={!canWrite}
                      onClick={() => setEntityDraft({ entity: activeEntity })}><Pencil size={16} /></button>
                    <button type="button" className="button button-quiet icon-button flow-delete" title="Удалить сущность (Delete)"
                      aria-keyshortcuts="Delete"
                      aria-label="Удалить сущность" disabled={!canWrite} onClick={() => void removeSelection()}>
                      <Trash2 size={16} />
                    </button>
                    <button type="button" className="button button-quiet flow-close" aria-label="Закрыть сведения о сущности"
                      disabled={busy} onClick={() => { setNodeId(null); setError('') }}><X size={17} /></button>
                  </div>
                </div>
                <h3>{activeEntity.title}</h3>
                {metricEntries(activeEntity.metrics).map(({ key, label, value, unit }) =>
                  <div key={key} className="vsm-inspector-metric"><span>{label}</span><strong>{value.toLocaleString('ru-RU')} {unit}</strong></div>)}
                {error && <div className="error-message" role="alert"><CircleAlert size={17} /> {error}</div>}
              </div>
            ) : selected ? (
              <div className="flow-detail">
                <div className="flow-detail-top">
                  <span className="flow-kind" style={{ color: flowNotation[selected.kind].color }}>
                    {arrowNotation[selected.notation ?? defaultArrowNotation[selected.kind]].label}
                  </span>
                  <div className="record-title-actions">
                    <button type="button" className="button button-quiet icon-button" title="Изменить связь"
                      aria-label="Изменить связь" disabled={!canInteract || !selectedFlowEndpoint}
                      onClick={() => editSelectedFlow(selected)}>
                      <Pencil size={16} />
                    </button>
                    <button type="button" className="button button-quiet icon-button flow-delete" title="Удалить связь (Delete)"
                      aria-keyshortcuts="Delete"
                      aria-label="Удалить связь" disabled={!canInteract || !selectedFlowEndpoint}
                      onClick={() => void removeSelection()}>
                      <Trash2 size={16} />
                    </button>
                    <button type="button" className="button button-quiet flow-close" aria-label="Закрыть сведения о связи"
                      disabled={busy} onClick={() => { setError(''); props.onClear() }}>
                      <X size={17} />
                    </button>
                  </div>
                </div>
                <h3>{selected.label}</h3>
                <FlowEndpoints source={pointLabel(selected.source_id)} target={pointLabel(selected.target_id)} />
                {!!selected.metrics?.length && <dl className="vsm-inspector-flow-metrics">
                  {selected.metrics.map((metric, index) => <div key={index} className="vsm-inspector-metric">
                    <dt>{metric.name}</dt><dd>{[metric.value, metric.unit].filter(Boolean).join(' ')}</dd>
                  </div>)}
                </dl>}
                {endpoint && <p className="vsm-arrow-hint">Квадраты на изгибах и ромбы на участках меняют маршрут. Shift и перетаскивание добавляют изгибы, правый щелчок по изгибу удаляет его.</p>}
                {props.onInspectFlow && <button type="button" className="button button-outline" onClick={() => {
                  setExpanded(false); props.onInspectFlow?.(selected, activeRoute?.id)
                  requestAnimationFrame(() => document.querySelector('.workspace')?.scrollIntoView({ block: 'start' }))
                }}><ArrowUpRight size={16} /> Показать в 3D</button>}
                {routes[selected.id] && <button type="button" className="button button-outline" disabled={!canWrite}
                  onClick={() => void restoreArrowRoute()}>Автоматический маршрут</button>}
                {canAttach && <label className="flow-field">
                  Подключить к точке
                  <select value="" disabled={!canInteract} onChange={(event) => void attachFlow(event.target.value)}>
                    <option value="">{busy ? 'Подключение…' : 'Выберите точку'}</option>
                    {props.points.map((point) => <option key={point.id} value={point.id}>{formatNode(point)}</option>)}
                  </select>
                </label>}
                {error && <div className="error-message" role="alert"><CircleAlert size={17} /> {error}</div>}
              </div>
            ) : activePoint ? <div className="flow-detail">
              <div className="flow-detail-top"><span className="flow-kind">{activePoint.origin === 'room' ? 'Помещение' : nodeNotation[activePoint.node_type as NodeType]}</span>
                <div className="record-title-actions">
                  {props.onRequestEditPoint && activePoint.origin !== 'room' && <button type="button" className="button button-quiet icon-button"
                    aria-label="Изменить точку" title="Изменить точку" disabled={!canInteract} onClick={() => editObject(activePoint)}><Pencil size={16} /></button>}
                  {props.onRequestDeletePoint && activePoint.origin !== 'room' && <button type="button" className="button button-quiet icon-button flow-delete"
                    aria-label="Удалить точку" title="Удалить точку" disabled={!canInteract} onClick={() => props.onRequestDeletePoint?.(activePoint)}><Trash2 size={16} /></button>}
                </div>
              </div>
              <h3>{activePoint.number !== undefined ? `${activePoint.number}. ` : ''}{activePoint.title}</h3>
              {metricEntries(activePoint.metrics).length > 0 && <dl className="flow-endpoints">{metricEntries(activePoint.metrics).map((metric) =>
                <div key={metric.key} className="vsm-inspector-metric"><dt>{metric.label}</dt><dd>{metric.value.toLocaleString('ru-RU')} {metric.unit}</dd></div>)}</dl>}
              <button type="button" className="button button-outline" onClick={() => openPoint(activePoint)}><ArrowUpRight size={16} />
                {activePoint.origin === 'room' ? 'Открыть помещение' : embedded ? 'Показать точку' : 'Показать в 3D'}</button>
            </div> : <div className="vsm-inspector-empty"><p>Выберите фигуру или связь.</p><p>Двойной щелчок открывает редактирование.</p>
              {error && <div className="error-message" role="alert"><CircleAlert size={17} /> {error}</div>}</div>}
            </aside>
          </div>
        ))}
        {!roomContent && loaded && showProcessMaps && <VsmProcessMaps id={processMapsId} data={processRoutes} selectedRoute={activeRoute?.id}
          selectedFlow={selected} selectedPointId={activeObject?.id ?? null} disabled={!canInteract || !!draft || !!entityDraft}
          onFlowClick={(flow, routeId) => {
            const original = props.flows.find((item) => item.id === flow.id) ?? contextFlows?.find((item) => item.id === flow.id)
            if (original) chooseFlow(original, routeId)
          }}
          onPointClick={chooseNode} onInspectFlow={props.onInspectFlow && ((flow, routeId) => {
            setExpanded(false)
            props.onInspectFlow?.(flow, routeId)
            requestAnimationFrame(() => document.querySelector('.workspace')?.scrollIntoView({ block: 'start' }))
          })} />}
      </div>
    </section>
  )
}
