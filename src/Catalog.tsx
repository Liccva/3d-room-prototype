import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  ArrowUpRight, Building2, ChevronRight, CircleAlert, CircleCheck, LoaderCircle, Plus, Upload,
} from 'lucide-react'
import { request } from './api'
import { FlowPanel } from './FlowPanel'
import { RecordTitle } from './RecordTitle'
import { RoomPreview } from './RoomPreview'
import type { Enterprise, EnterpriseSummary, Flow, FlowNode, RoomSummary } from './types'

const EMPTY_FLOWS: Flow[] = []
const MODEL_STATUS = {
  ready: { icon: CircleCheck, label: 'Модель готова' },
  building: { icon: LoaderCircle, label: 'Модель строится' },
  missing: { icon: Upload, label: 'Загрузите модель' },
} as const
const hasModelBuilds = (enterprise: Enterprise) => enterprise.rooms.some((room) => room.model_status === 'building')

export function useResource<T>(url: string | null, message: string, refreshWhile?: (result: T) => boolean) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!url) return
    const endpoint = url
    const abort = new AbortController()
    let timer: number | undefined
    async function load(polling = false) {
      try {
        const result = await request<T>(endpoint, { signal: abort.signal })
        if (abort.signal.aborted) return
        setData(result)
        if (!refreshWhile?.(result)) return
      } catch {
        if (abort.signal.aborted) return
        if (!polling) { setError(message); return }
      }
      timer = window.setTimeout(() => void load(true), 5000)
    }
    void load()
    return () => { abort.abort(); window.clearTimeout(timer) }
  }, [url, message, attempt, refreshWhile])
  const retry = useCallback(() => { setError(''); setAttempt((value) => value + 1) }, [])
  return { data, setData, error, retry }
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

interface EnterpriseProcessMap {
  nodes: FlowNode[]
  flows: Flow[]
  local_flows: Flow[]
}

export function EnterprisePage({ enterpriseId, focusFlow }: { enterpriseId: string; focusFlow?: string }) {
  const base = `/api/enterprises/${enterpriseId}`
  const enterprise = useResource<Enterprise>(base, 'Не удалось открыть карточку предприятия.', hasModelBuilds)
  const process = useResource<EnterpriseProcessMap>(`${base}/process-map`, 'Не удалось загрузить карту предприятия.')
  const [selectedId, setSelectedId] = useState<string | null>(focusFlow ?? null)
  const data = enterprise.data
  const versions = data?.rooms.map((room) => `${room.id}:${room.model?.id ?? ''}`).join(',')
  const previousVersions = useRef<string | undefined>(undefined)
  const retryProcess = process.retry
  useEffect(() => {
    if (versions === undefined) return
    if (previousVersions.current !== undefined && previousVersions.current !== versions) retryProcess()
    previousVersions.current = versions
  }, [versions, retryProcess])
  const flows = process.data?.flows ?? EMPTY_FLOWS
  const localFlows = process.data?.local_flows ?? EMPTY_FLOWS
  const nodes = useMemo(() => {
    const linked = new Set(flows.flatMap((flow) => [flow.source_id, flow.target_id]))
    return process.data?.nodes.filter((node) => node.origin === 'room' ? linked.has(node.id)
      : node.origin !== 'entity' || node.room_id) ?? []
  }, [flows, process.data?.nodes])
  const processLoaded = process.data !== null
  useEffect(() => {
    if (focusFlow && processLoaded) document.querySelector('.flow-card')?.scrollIntoView({ block: 'start' })
  }, [focusFlow, processLoaded])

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
          {data.rooms.map((room) => {
            const status = room.model_status ?? (room.model ? 'ready' : 'missing')
            const { icon: Icon, label } = MODEL_STATUS[status]
            return <a className="catalog-card room-card" key={room.id} href={`#/rooms/${room.id}`}>
              <RoomPreview key={room.model?.id} model={room.model} />
              <div className="catalog-room-label">
                <div className="catalog-card-text">
                  <h3>{room.name}</h3>
                  <p className={`model-status-${status}`}>
                    <Icon size={14} className={status === 'building' ? 'spinner' : undefined} aria-hidden="true" /> {label}
                  </p>
                </div>
                <ArrowUpRight size={18} className="catalog-arrow" />
              </div>
            </a>
          })}
        </div>}
    </section>
    <FlowPanel endpoint={`${base}/flows`} points={nodes} flows={flows} enterprise
      context={{ flows: localFlows, onEdit: (flow) => {
        if (flow.room_id) window.location.hash = `/rooms/${flow.room_id}/flows/${flow.id}`
      } }}
      loaded={processLoaded} loadError={process.error} disabled={false}
      selectedPointId={null} selectedFlow={flows.find((flow) => flow.id === selectedId)
        ?? localFlows.find((flow) => flow.id === selectedId)}
      onRetry={retryProcess} onClear={() => setSelectedId(null)}
      onPointClick={(node) => {
        if (node.room_id) window.location.hash = node.origin === 'point'
          ? `/rooms/${node.room_id}/points/${node.id}` : `/rooms/${node.room_id}`
        else if (node.origin === 'room') window.location.hash = `/rooms/${node.id}`
      }}
      onFlowClick={(flow) => setSelectedId(flow.id)}
      onSave={(flow) => {
        process.setData((current) => current && { ...current, flows: current.flows.some((item) => item.id === flow.id)
          ? current.flows.map((item) => item.id === flow.id ? flow : item) : [...current.flows, flow] })
        setSelectedId(flow.id)
      }}
      onDelete={(id) => {
        process.setData((current) => current && { ...current, flows: current.flows.filter((flow) => flow.id !== id) })
        setSelectedId((current) => current === id ? null : current)
      }} />
  </main>
}
