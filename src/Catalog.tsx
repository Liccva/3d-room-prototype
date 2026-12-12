import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  ArrowLeft, ArrowUpRight, Box, Building2, ChevronRight, CircleAlert, DoorOpen, LoaderCircle, Plus,
} from 'lucide-react'
import { request } from './api'
import { DeleteConfirmation } from './DeleteConfirmation'
import { FlowPanel } from './FlowPanel'
import { RecordTitle } from './RecordTitle'
import { flowBoundaries, unassignedFlowEnd } from './types'
import type { Enterprise, EnterpriseSummary, Flow, FlowNode, RoomSummary } from './types'

const EMPTY_FLOWS: Flow[] = []

export function useResource<T>(url: string | null, message: string) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!url) return
    const abort = new AbortController()
    request<T>(url, { signal: abort.signal })
      .then((result) => { if (!abort.signal.aborted) setData(result) })
      .catch(() => { if (!abort.signal.aborted) setError(message) })
    return () => abort.abort()
  }, [url, message, attempt])
  return {
    data, setData, error,
    retry: () => { setError(''); setAttempt((value) => value + 1) },
  }
}

export function ResourceStatus({ error, retry, loading }: { error: string; retry: () => void; loading: string }) {
  return error ? <div className="catalog-status" role="alert">
    <CircleAlert size={18} /> {error}
    <button className="button button-outline" type="button" onClick={retry}>Повторить</button>
  </div> : <div className="catalog-status" role="status"><LoaderCircle size={18} className="spinner" /> {loading}</div>
}

function CreateRecordPage<T>({ endpoint, heading, label, action, back, breadcrumbs, onSave }: {
  endpoint: string; heading: string; label: string; action: string;
  back: string; breadcrumbs?: ReactNode; onSave: (item: T) => void
}) {
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !name.trim()) return
    setSaving(true)
    setError('')
    try {
      const item = await request<T>(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim() }),
      })
      onSave(item)
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Не удалось сохранить.')
    } finally {
      setSaving(false)
    }
  }
  return <main className="page record-page create-page">
    <div className="breadcrumb"><a href="#/enterprises">Предприятия</a><ChevronRight size={14} />
      {breadcrumbs}<span>{heading}</span></div>
    <div className="record-title"><h1>{heading}</h1></div>
    <form className="create-record-form" onSubmit={(event) => void submit(event)}>
      <label>{label}<input required maxLength={120} value={name} autoFocus
        onChange={(event) => { setName(event.target.value); setError('') }} disabled={saving} /></label>
      {error && <div className="error-message" role="alert"><CircleAlert size={18} /> {error}</div>}
      <div className="create-record-actions">
        <button className="button button-primary" type="submit" disabled={saving || !name.trim()}>
          {saving ? 'Сохранение…' : action}
        </button>
        <button className="button button-quiet" type="button" disabled={saving}
          onClick={() => { window.location.hash = back }}>Отмена</button>
      </div>
    </form>
  </main>
}

export function CreateEnterprisePage() {
  return <CreateRecordPage<EnterpriseSummary> endpoint="/api/enterprises" heading="Новое предприятие"
    label="Название предприятия" action="Создать предприятие" back="/enterprises"
    onSave={(enterprise) => { window.location.hash = `/enterprises/${enterprise.id}` }} />
}

export function CreateRoomPage({ enterpriseId }: { enterpriseId: string }) {
  const base = `/api/enterprises/${enterpriseId}`
  const enterprise = useResource<Enterprise>(base, 'Не удалось открыть карточку предприятия.')
  if (!enterprise.data) return <main className="page"><ResourceStatus error={enterprise.error}
    retry={enterprise.retry} loading="Загружаем предприятие…" /></main>
  return <CreateRecordPage<RoomSummary> endpoint={`${base}/rooms`} heading="Новое помещение"
    label="Название помещения" action="Создать помещение" back={`/enterprises/${enterpriseId}`}
    breadcrumbs={<><a href={`#/enterprises/${enterpriseId}`}>{enterprise.data.name}</a><ChevronRight size={14} /></>}
    onSave={(room) => { window.location.hash = `/rooms/${room.id}` }} />
}

const roomsPlural = new Intl.PluralRules('ru')
const roomWords: Record<string, string> = { one: 'помещение', few: 'помещения', many: 'помещений' }

export function EnterprisesPage() {
  const list = useResource<EnterpriseSummary[]>('/api/enterprises', 'Не удалось загрузить предприятия.')
  return <main className="page catalog-page">
    <div className="catalog-band">
      <h1>Предприятия</h1>
      <a href="#/enterprises/new" className="button button-inverse"><Plus size={18} /> Добавить предприятие</a>
    </div>
    {!list.data ? <ResourceStatus error={list.error} retry={list.retry} loading="Загружаем предприятия…" />
      : <div className="catalog-grid">
        {list.data.map((enterprise) => <a className="catalog-card enterprise-card" key={enterprise.id}
          href={`#/enterprises/${enterprise.id}`}>
          <span className="catalog-symbol"><Building2 size={26} strokeWidth={1.7} /></span>
          <div className="catalog-card-text">
            <h2>{enterprise.name}</h2>
            <p>{enterprise.room_count} {roomWords[roomsPlural.select(enterprise.room_count)] ?? 'помещения'}</p>
          </div>
          <ArrowUpRight size={19} className="catalog-arrow" />
        </a>)}
      </div>}
  </main>
}

function RoomFlowContents({
  room, enterpriseEndpoint, enterpriseFlows, onEditEnterpriseFlow, onDeleteEnterpriseFlow, onAttachEnterpriseFlow, onDeletePoint,
}: {
  room: RoomSummary
  enterpriseEndpoint: string
  enterpriseFlows: Flow[]
  onEditEnterpriseFlow: (flow: Flow) => void
  onDeleteEnterpriseFlow: (id: string) => void
  onAttachEnterpriseFlow: (id: string, pointId: string) => Promise<void>
  onDeletePoint: (id: string) => void
}) {
  const base = room.model ? `/api/models/${room.model.id}` : null
  const diagram = useResource<FlowNode[]>(base && `${base}/diagram-nodes`, 'Не удалось загрузить узлы помещения.')
  const connections = useResource<Flow[]>(base && `${base}/flows`, 'Не удалось загрузить связи помещения.')
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null)
  const [selectedFlowId, setSelectedFlowId] = useState<string | null>(null)
  const [pointToDelete, setPointToDelete] = useState<FlowNode | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const flows = connections.data ?? EMPTY_FLOWS
  const points = useMemo(() => diagram.data?.filter((node) => node.origin === 'point') ?? [], [diagram.data])

  async function removePoint() {
    if (!pointToDelete || deleting || !base) return
    const { id } = pointToDelete
    setDeleting(true)
    setDeleteError('')
    try {
      await request<void>(`${base}/points/${id}`, { method: 'DELETE' })
      diagram.setData((items) => items?.filter((item) => item.id !== id) ?? [])
      connections.setData((items) => items?.filter((flow) => flow.source_id !== id && flow.target_id !== id) ?? [])
      setSelectedPointId(null)
      setPointToDelete(null)
      onDeletePoint(id)
    } catch (issue) {
      setDeleteError(issue instanceof Error ? issue.message : 'Не удалось удалить точку.')
    } finally {
      setDeleting(false)
    }
  }

  if (!base && !enterpriseFlows.length) {
    return <p className="room-flow-notice">У помещения пока нет связанных потоков или 3D-модели.</p>
  }

  return <><FlowPanel endpoint={base ? `${base}/flows` : undefined} points={points} flows={flows}
    loaded={!base || (diagram.data !== null && connections.data !== null)} loadError={diagram.error || connections.error}
    embedded={{ diagramLabel: `Внутренняя схема помещения «${room.name}»`,
      contextFlows: enterpriseFlows, contextEndpoint: enterpriseEndpoint,
      onEditContextFlow: onEditEnterpriseFlow, onDeleteContextFlow: onDeleteEnterpriseFlow,
      onAttachContextFlow: onAttachEnterpriseFlow }}
    disabled={!!pointToDelete}
    selectedPointId={selectedPointId} selectedFlow={flows.find((flow) => flow.id === selectedFlowId)
      ?? enterpriseFlows.find((flow) => flow.id === selectedFlowId)}
    onRetry={() => {
      if (diagram.error) diagram.retry()
      if (connections.error) connections.retry()
    }}
    onPointClick={(point) => { setSelectedPointId(point.id); setSelectedFlowId(null) }}
    onRequestDeletePoint={(point) => { setDeleteError(''); setPointToDelete(point) }}
    onFlowClick={(flow) => { setSelectedFlowId(flow.id); setSelectedPointId(null) }}
    onClear={() => { setSelectedPointId(null); setSelectedFlowId(null) }}
    onSave={(flow) => {
      connections.setData((current) => current?.some((item) => item.id === flow.id)
        ? current.map((item) => item.id === flow.id ? flow : item) : [...(current ?? []), flow])
      setSelectedFlowId(flow.id)
    }}
    onDelete={(id) => {
      connections.setData((current) => current?.filter((item) => item.id !== id) ?? [])
      setSelectedFlowId(null)
    }} />
    {pointToDelete && <DeleteConfirmation message={`Удалить точку «${pointToDelete.title}» и её связи?`}
      busy={deleting} error={deleteError}
      onConfirm={() => void removePoint()} onCancel={() => { setPointToDelete(null); setDeleteError('') }} />}
  </>
}

export function EnterprisePage({ enterpriseId }: { enterpriseId: string }) {
  const base = `/api/enterprises/${enterpriseId}`
  const enterprise = useResource<Enterprise>(base, 'Не удалось открыть карточку предприятия.')
  const connections = useResource<Flow[]>(`${base}/flows`, 'Не удалось загрузить связи помещений.')
  const diagram = useResource<FlowNode[]>(`${base}/diagram-nodes`, 'Не удалось загрузить узлы схемы.')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [roomId, setRoomId] = useState<string | null>(null)
  const viewportId = useId()
  const levelNavigation = useRef<HTMLElement>(null)
  const data = enterprise.data
  const flows = connections.data ?? EMPTY_FLOWS
  const nodes = useMemo(() => diagram.data?.filter((node) => node.origin !== 'entity') ?? [], [diagram.data])
  const activeRoom = data?.rooms.find((room) => room.id === roomId)
  const roomContextFlows = useMemo(() => {
    if (!activeRoom) return EMPTY_FLOWS
    const pointIds = nodes.filter((node) => node.room_id === activeRoom.id).map((node) => node.id)
    const ids = new Set([activeRoom.id, ...pointIds])
    return flows.flatMap((flow) => {
      const sourceInside = ids.has(flow.source_id)
      const targetInside = ids.has(flow.target_id)
      if (!sourceInside && !targetInside) return []
      return [{
        ...flow,
        source_id: flow.source_id === activeRoom.id ? `${unassignedFlowEnd}${flow.id}-source`
          : sourceInside ? flow.source_id : flowBoundaries.input.id,
        target_id: flow.target_id === activeRoom.id ? `${unassignedFlowEnd}${flow.id}-target`
          : targetInside ? flow.target_id : flowBoundaries.output.id,
      }]
    })
  }, [activeRoom, nodes, flows])

  function showLevel(nextRoomId: string | null) {
    levelNavigation.current?.focus()
    setRoomId(nextRoomId)
  }

  function removeFlow(id: string) {
    connections.setData((current) => current?.filter((flow) => flow.id !== id) ?? [])
    setSelectedId((current) => current === id ? null : current)
  }

  if (!data) return <main className="page"><ResourceStatus error={enterprise.error}
    retry={enterprise.retry} loading="Открываем карточку предприятия…" /></main>

  return <main className="page catalog-page record-page">
    <div className="breadcrumb"><a href="#/enterprises">Предприятия</a><ChevronRight size={14} /><span>{data.name}</span></div>
    <RecordTitle<Enterprise> name={data.name} endpoint={base} fieldLabel="Название предприятия"
      editLabel="Переименовать предприятие" onSaved={enterprise.setData}
      deletion={{ label: 'Удалить предприятие',
        message: `Удалить «${data.name}» вместе с помещениями, моделями, фотокомплектами и связями?`,
        onDeleted: () => { window.location.hash = '/enterprises' } }} />
    <section className="enterprise-rooms" aria-label="Доступные помещения">
      <div className="catalog-section-header">
        <h2>Доступные помещения</h2>
        <a href={`#/enterprises/${enterpriseId}/rooms/new`} className="button button-outline">
          <Plus size={17} /> Добавить помещение
        </a>
      </div>
      {data.rooms.length === 0 ? <p className="catalog-status">В карточке пока нет помещений.</p>
        : <div className="catalog-grid">
          {data.rooms.map((room) => <a className="catalog-card room-card" key={room.id} href={`#/rooms/${room.id}`}>
            {room.model?.preview_url ? <img className="catalog-preview" src={room.model.preview_url} alt="" />
              : <div className="catalog-preview catalog-preview-empty"><DoorOpen size={29} strokeWidth={1.6} /></div>}
            <div className="catalog-room-label">
              <div className="catalog-card-text">
                <h3>{room.name}</h3>
                <p>{room.model ? <><Box size={14} /> 3D-модель</> : 'Модель не загружена'}</p>
              </div>
              <ArrowUpRight size={18} className="catalog-arrow" />
            </div>
          </a>)}
        </div>}
    </section>
    <FlowPanel endpoint={`${base}/flows`} points={nodes} flows={flows}
      enterpriseView={{
        viewportId,
        navigation: <nav ref={levelNavigation} tabIndex={-1} aria-label="Уровни схемы" className="flow-levels">
          {activeRoom ? <>
            <button type="button" className="button button-quiet"
              aria-label={`На уровень предприятия «${data.name}»`} aria-controls={viewportId}
              onClick={() => showLevel(null)}>
              <ArrowLeft size={16} aria-hidden="true" /> {data.name}
            </button>
            <ChevronRight size={14} aria-hidden="true" />
          </> : <Building2 size={16} aria-hidden="true" />}
          <span aria-current="location">{activeRoom?.name ?? data.name}</span>
        </nav>,
        roomContent: activeRoom && <RoomFlowContents key={activeRoom.model?.id ?? activeRoom.id} room={activeRoom}
            enterpriseEndpoint={`${base}/flows`} enterpriseFlows={roomContextFlows}
            onEditEnterpriseFlow={(flow) => {
              setSelectedId(flow.id)
              showLevel(null)
            }}
            onDeleteEnterpriseFlow={removeFlow}
            onAttachEnterpriseFlow={async (id, pointId) => {
              const original = flows.find((flow) => flow.id === id && flow.target_id === activeRoom.id)
              if (!original) throw new Error('Входящая связь уже изменилась.')
              const { source_id, kind, label } = original
              const saved = await request<Flow>(`${base}/flows/${id}`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ source_id, target_id: pointId, kind, label }),
              })
              connections.setData((items) => items?.map((flow) => flow.id === saved.id ? saved : flow) ?? [])
            }}
            onDeletePoint={(id) => {
              diagram.setData((current) => current?.filter((node) => node.id !== id) ?? [])
              connections.setData((current) => current?.filter((flow) => flow.source_id !== id && flow.target_id !== id) ?? [])
            }} />,
      }}
      loaded={connections.data !== null && diagram.data !== null}
      loadError={connections.error || diagram.error} disabled={false}
      selectedPointId={null} selectedFlow={flows.find((flow) => flow.id === selectedId)}
      onRetry={() => {
        if (connections.error) connections.retry()
        if (diagram.error) diagram.retry()
      }} onClear={() => setSelectedId(null)}
      onPointClick={(node) => { if (node.origin === 'room') showLevel(node.id) }}
      onFlowClick={(flow) => setSelectedId(flow.id)}
      onSave={(flow) => {
        connections.setData((current) => {
          const items = current ?? []
          return items.some((item) => item.id === flow.id)
            ? items.map((item) => item.id === flow.id ? flow : item) : [...items, flow]
        })
        setSelectedId(flow.id)
      }}
      onDelete={removeFlow} />
  </main>
}
