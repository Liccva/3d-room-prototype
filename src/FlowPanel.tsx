import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { CircleAlert, LoaderCircle, Pencil, Trash2, Workflow, X } from 'lucide-react'
import { ApiError, request } from './api'
import { DfdDiagram } from './DfdDiagram'
import { EntityEditor } from './EntityEditor'
import { FlowTools } from './FlowTools'
import { isDeleteShortcut } from './keyboard'
import { flowBoundaries, flowNotation, nodeNotation, unassignedFlowEnd } from './types'
import type { Flow, FlowInput, FlowKind, FlowNode, NodeType } from './types'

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
  onRetry: () => void
  onPointClick: (point: T) => void
  onRequestDeletePoint?: (point: T) => void
  onFlowClick: (flow: Flow) => void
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
  const [entityId, setEntityId] = useState<string | null>(null)
  const [entityDraft, setEntityDraft] = useState<{ entity?: FlowNode } | null>(null)
  const [arrowTool, setArrowTool] = useState<FlowKind | null>(null)
  const panel = useRef<HTMLElement>(null)
  const formId = useId()
  const selected = props.selectedFlow
  const { embedded, endpoint, enterpriseView } = props
  const entitiesEndpoint = endpoint?.replace(/\/flows$/, '/entities')
  const nodes = useMemo(() => [...props.points, ...(entities ?? [])], [entities, props.points])
  const pointsById = useMemo(() => new Map(nodes.map((point) => [point.id, point])), [nodes])
  const activeEntity = selected || props.selectedPointId ? undefined : entities?.find((entity) => entity.id === entityId)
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
  const connectableIds = new Set(graph.nodes.filter((node) => pointsById.has(node.id)).map((node) => node.id))
  const contextSelected = embedded?.contextFlows.some((flow) => flow.id === selected?.id)
  const canAttach = contextSelected && selected?.source_id === flowBoundaries.input.id
    && selected.target_id.startsWith(unassignedFlowEnd) && props.points.length > 0
  const previewDraft = draft?.id ? null : draft
  const previewId = previewDraft?.request_id
  const previewSource = previewDraft && graphEndpoint(previewDraft.source_id)
  const previewTarget = previewDraft && graphEndpoint(previewDraft.target_id)
  const previewKind = previewDraft?.kind
  const graphFlows = useMemo(() => {
    if (!previewId || !previewSource || !previewTarget || previewSource === previewTarget || !previewKind) return graph.flows
    return [...graph.flows, {
      id: previewId, source_id: previewSource, target_id: previewTarget,
      label: 'Новый поток', kind: previewKind,
    }]
  }, [graph.flows, previewId, previewSource, previewTarget, previewKind])
  const graphNodes = useMemo(() => {
    const freeEnds: FlowNode[] = (contextFlows ?? []).flatMap((flow) =>
      [flow.source_id, flow.target_id].filter((id) => id.startsWith(unassignedFlowEnd))
        .map((id) => ({ id, title: 'Точка не назначена', origin: 'unassigned' })))
    return [...graph.nodes, ...freeEnds, ...boundaryNodes.filter((node) =>
      arrowTool || graphFlows.some((flow) => flow.source_id === node.id || flow.target_id === node.id))]
  },
  [arrowTool, contextFlows, graph.nodes, graphFlows])
  const heading = rooms ? 'Схема предприятия' : 'Схема потоков'
  const loaded = props.loaded && (!entitiesEndpoint || entities !== null)
  const canInteract = loaded && !props.disabled && !busy
  const canWrite = canInteract && !!endpoint
  const selectedFlowEndpoint = contextSelected ? embedded?.contextEndpoint : endpoint

  useEffect(() => {
    if (!entitiesEndpoint) return
    const abort = new AbortController()
    request<FlowNode[]>(entitiesEndpoint, { signal: abort.signal })
      .then((items) => { if (!abort.signal.aborted) setEntities(items) })
      .catch(() => { if (!abort.signal.aborted) setEntityError('Не удалось загрузить сущности.') })
    return () => abort.abort()
  }, [entitiesEndpoint, entityAttempt])

  function formatNode(point: FlowNode) {
    const title = point.number === undefined ? point.title : `№ ${point.number} · ${point.title}`
    return point.room_name ? `${point.room_name} · ${title}` : title
  }

  function pointLabel(id: string) {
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
    if (draft.id) return boundaryNodes.some((point) => point.id === otherId) ? nodes : [boundary, ...nodes]
    return draft[key] === boundary.id ? [boundary]
      : nodes.filter((point) => graphEndpoint(point.id) === graphEndpoint(draft[key]))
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
    setDraft({ ...flow, request_id: crypto.randomUUID() })
  }

  function selectTool(kind: FlowKind) {
    props.onClear()
    setEntityId(null)
    setArrowTool((current) => current === kind ? null : kind)
  }

  function finishArrow(source_id: string, target_id: string) {
    if (!arrowTool || !canWrite || source_id === target_id) return
    openDraft({ source_id, target_id, kind: arrowTool, label: '' })
    setArrowTool(null)
  }

  function editDraft<K extends keyof FlowInput>(key: K, value: FlowInput[K]) {
    setDraft((current) => current && { ...current, [key]: value })
    setError('')
  }

  function closeDraft() {
    setDraft(null)
    setError('')
    setUncertainSave(false)
  }

  async function saveFlow(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || !canWrite || !endpoint) return
    const { id, request_id, source_id, target_id, kind, label } = draft
    if (source_id === target_id) {
      setError('Выберите два разных узла.')
      return
    }
    if (!label.trim()) {
      setError('Укажите, что передаётся.')
      return
    }
    setBusy(true)
    setError('')
    const input: FlowInput = { source_id, target_id, kind, label }
    try {
      const saved = await request<Flow>(id ? `${endpoint}/${id}` : endpoint, {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(id ? input : { ...input, request_id }),
      })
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
        setEntityId(null)
      }
      panel.current?.focus({ preventScroll: true })
    } catch (issue) {
      setError(issue instanceof ApiError ? issue.message : 'Не удалось подтвердить удаление. Повторите запрос.')
    } finally {
      setBusy(false)
    }
  }

  function chooseFlow(flow: Flow) {
    if (draft || busy || entityDraft || arrowTool) return
    setEntityId(null)
    setError('')
    props.onFlowClick(flow)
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
    setError('')
    if (node.origin === 'entity') {
      props.onClear()
      setEntityId(node.id)
      panel.current?.focus({ preventScroll: true })
      return
    }
    setEntityId(null)
    const point = props.points.find((item) => item.id === node.id)
    if (point) {
      if (point.origin !== 'room') panel.current?.focus({ preventScroll: true })
      props.onPointClick(point)
    }
  }

  return (
    <section ref={panel} tabIndex={-1} className={embedded ? 'flow-subpanel' : 'flow-card'}
      aria-label={embedded?.diagramLabel ?? heading} onKeyDown={(event) => {
        if (event.key === 'Escape' && arrowTool) setArrowTool(null)
        if (roomContent || !canInteract || draft || entityDraft || arrowTool || !isDeleteShortcut(event)) return
        const point = props.points.find((item) => item.id === props.selectedPointId)
        if (!selected && !activeEntity && (!point || !props.onRequestDeletePoint)) return
        event.preventDefault()
        event.stopPropagation()
        if (selected || activeEntity) void removeSelection()
        else if (point) props.onRequestDeletePoint?.(point)
      }}>
      {!embedded && <div className="flow-header">
        <h2><Workflow size={19} /> {heading}</h2>
      </div>}
      {enterpriseView?.navigation}
      <div id={enterpriseView?.viewportId} className={enterpriseView ? 'enterprise-flow-viewport' : undefined}>
        {!roomContent && endpoint && <FlowTools disabled={!canWrite || !!draft || !!entityDraft}
          hasNodes={connectableIds.size > 0} activeKind={arrowTool ?? undefined}
          onArrow={selectTool}
          onEntity={() => {
            props.onClear()
            setEntityId(null)
            setArrowTool(null)
            setEntityDraft({})
          }} />}
        {!roomContent && (props.loadError || entityError) && <div className="flow-message" role="alert">
          <CircleAlert size={18} /> {props.loadError || entityError}
          <button type="button" className="button button-outline" onClick={() => {
            if (props.loadError) props.onRetry()
            if (entityError) { setEntityError(''); setEntityAttempt((step) => step + 1) }
          }}>Повторить</button>
        </div>}
        {!roomContent && !loaded && !props.loadError && !entityError && <div className="flow-message" role="status">
          <LoaderCircle className="spinner" size={18} /> Загружаем схему…
        </div>}
        {roomContent ?? (loaded && (
          <div className={`flow-workspace ${draft || selected || entityDraft || activeEntity ? 'flow-workspace-detail' : ''}`}>
            <div className="flow-diagram-area">
              {graphNodes.length > 0 ? <DfdDiagram points={graphNodes} flows={graphFlows}
                selectedPointId={props.selectedPointId ?? activeEntity?.id ?? null}
                selectedFlow={graphFlows.find((flow) => flow.id === (previewId ?? selected?.id))}
                label={embedded?.diagramLabel ?? (rooms ? 'Связи на уровне предприятия' : undefined)}
                connectionTool={arrowTool && canWrite ? {
                  kind: arrowTool, nodeIds: connectableIds, onConnect: finishArrow,
                } : undefined}
                roomNavigation={enterpriseView && {
                  targetId: enterpriseView.viewportId, disabled: busy || !!draft || !!entityDraft,
                }}
                onPointClick={chooseNode}
                onClearSelection={() => {
                  if (draft || busy || entityDraft || arrowTool) return
                  setEntityId(null)
                  setError('')
                  props.onClear()
                }}
                onFlowClick={(flow) => {
                  const original = props.flows.find((item) => item.id === flow.id)
                    ?? embedded?.contextFlows.find((item) => item.id === flow.id)
                  if (original) chooseFlow(original)
                }} />
                : <div className="flow-empty">
                  <Workflow size={24} />
                  <p>Добавьте сущность{rooms ? ' или помещение' : ' или поставьте точку в 3D'}.</p>
                </div>}
              {!arrowTool && !draft && graph.nodes.length > 0 && graph.flows.length === 0 && <p className="flow-diagram-hint">
                {rooms ? 'На уровне предприятия пока нет связей.' : nodes.length < 2
                  ? 'Добавьте входящий или исходящий поток.' : 'Выберите тип потока, чтобы связать блоки.'}
              </p>}
            </div>
            {entityDraft && entitiesEndpoint ? <EntityEditor key={entityDraft.entity?.id ?? 'new'}
              entity={entityDraft.entity} endpoint={entitiesEndpoint}
              onCancel={() => setEntityDraft(null)}
              onSave={(node) => {
                setEntities((items) => items?.some((item) => item.id === node.id)
                  ? items.map((item) => item.id === node.id ? node : item) : [...(items ?? []), node])
                props.onClear()
                setEntityDraft(null)
                setEntityId(node.id)
                panel.current?.focus({ preventScroll: true })
              }} /> : draft ? (
              <form className="flow-detail flow-form flow-edit-form" onSubmit={saveFlow}>
                <h3>{draft.id ? 'Изменить связь' : 'Новая связь'}</h3>
                <fieldset disabled={busy || uncertainSave || props.disabled}>
                  {draft.id ? <>
                    {endpointField('source_id', 'Откуда')}
                    {endpointField('target_id', 'Куда')}
                    <div className="flow-field">
                      <label htmlFor={`${formId}-kind`}>Тип потока</label>
                      <select id={`${formId}-kind`} value={draft.kind}
                        onChange={(event) => editDraft('kind', event.target.value as FlowKind)}>
                        {Object.entries(flowNotation).map(([kind, notation]) => (
                          <option key={kind} value={kind}>{notation.label}</option>
                        ))}
                      </select>
                    </div>
                  </> : <>
                    <FlowEndpoints source={pointLabel(draft.source_id)} target={pointLabel(draft.target_id)} />
                    {rooms && (endpointOptions('source_id').length > 1 || endpointOptions('target_id').length > 1) &&
                      <details className="flow-endpoint-options">
                        <summary>Уточнить точки интереса</summary>
                        {endpointOptions('source_id').length > 1 && endpointField('source_id', 'Откуда')}
                        {endpointOptions('target_id').length > 1 && endpointField('target_id', 'Куда')}
                      </details>}
                  </>}
                  <label>Что передаётся
                    <input value={draft.label} onChange={(event) => editDraft('label', event.target.value)}
                      autoFocus required maxLength={160} />
                  </label>
                </fieldset>
                {error && <div className="error-message" role="alert"><CircleAlert size={17} /> {error}</div>}
                <div className="form-actions">
                  <button type="button" className="button button-outline" disabled={busy} onClick={closeDraft}>Отмена</button>
                  <button type="submit" className="button button-primary" disabled={!canWrite}>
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
                      disabled={busy} onClick={() => { setEntityId(null); setError('') }}><X size={17} /></button>
                  </div>
                </div>
                <h3>{activeEntity.title}</h3>
                {error && <div className="error-message" role="alert"><CircleAlert size={17} /> {error}</div>}
              </div>
            ) : selected && (
              <div className="flow-detail">
                <div className="flow-detail-top">
                  <span className="flow-kind" style={{ color: flowNotation[selected.kind].color }}>
                    {flowNotation[selected.kind].label} поток
                  </span>
                  <div className="record-title-actions">
                    <button type="button" className="button button-quiet icon-button" title="Изменить связь"
                      aria-label="Изменить связь" disabled={!canInteract || !selectedFlowEndpoint}
                      onClick={() => contextSelected ? embedded?.onEditContextFlow(selected) : openDraft(selected)}>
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
                {canAttach && <label className="flow-field">
                  Подключить к точке
                  <select value="" disabled={!canInteract} onChange={(event) => void attachFlow(event.target.value)}>
                    <option value="">{busy ? 'Подключение…' : 'Выберите точку'}</option>
                    {props.points.map((point) => <option key={point.id} value={point.id}>{formatNode(point)}</option>)}
                  </select>
                </label>}
                {error && <div className="error-message" role="alert"><CircleAlert size={17} /> {error}</div>}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}
