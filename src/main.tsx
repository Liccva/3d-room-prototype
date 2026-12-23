import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, CSSProperties, FormEvent, ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Archive, ArrowUpRight, Box, ChevronDown, ChevronRight, CircleAlert, Crosshair, LoaderCircle,
  MapPin, Maximize, Minimize, Pencil, Plus, RotateCcw, Trash2, Upload, X,
} from 'lucide-react'
import { ApiError, request } from './api'
import { CreateEnterprisePage, CreateRoomPage, EnterprisePage, EnterprisesPage, useResource } from './Catalog'
import { DeleteConfirmation } from './DeleteConfirmation'
import { FlowPanel } from './FlowPanel'
import { isDeleteShortcut } from './keyboard'
import { PhotoIntakePage } from './PhotoSets'
import { PointDataFields, PointDetails } from './PointDetails'
import { RecordTitle } from './RecordTitle'
import { routeForFlow } from './processRoutes'
import type { ProcessRoutes } from './processRoutes'
import { Viewer } from './Viewer'
import type { ViewerControls, ViewerStatus } from './Viewer'
import { nodeNotation } from './types'
import type { CameraPose, Flow, ImprovementPractice, Model, NodeType, OperationMetrics, Pick, Point, Room } from './types'
import './styles.css'

interface PointDraft extends Pick {
  id?: string
  request_id: string
  number: string
  title: string
  description: string
  node_type: NodeType
  metrics: OperationMetrics
  practices: ImprovementPractice[]
}

interface ModelFlows {
  modelId: string
  flows: Flow[] | null
  error?: string
}

const EMPTY_FLOWS: Flow[] = []

function ErrorMessage({ children }: { children: string }) {
  return <div className="error-message" role="alert"><CircleAlert size={18} /> {children}</div>
}

function flowCamera(flow: Flow, points: Point[]) {
  return (points.find((point) => point.id === flow.source_id) ?? points.find((point) => point.id === flow.target_id))?.camera
}

function RoomPage({ roomId, focusPoint, focusFlow }: { roomId: string; focusPoint?: string; focusFlow?: string }) {
  const viewerStorageKey = `room3d:viewer-open:${roomId}`
  const [room, setRoom] = useState<Room | null>(null)
  const [roomError, setRoomError] = useState('')
  const [roomAttempt, setRoomAttempt] = useState(0)
  const [viewerRequested, setViewerRequested] = useState(() => {
    if (focusPoint || focusFlow) return false
    try {
      return window.localStorage.getItem(viewerStorageKey) === '1'
    } catch {
      return false
    }
  })
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [viewerStatus, setViewerStatus] = useState<ViewerStatus>('loading')
  const [viewerError, setViewerError] = useState('')
  const [viewerAttempt, setViewerAttempt] = useState(0)
  const [points, setPoints] = useState<Point[]>([])
  const [pointsLoaded, setPointsLoaded] = useState(false)
  const [pointsError, setPointsError] = useState('')
  const [pointsAttempt, setPointsAttempt] = useState(0)
  const [flowState, setFlowState] = useState<ModelFlows | null>(null)
  const boundary = useResource<Flow[]>(`/api/rooms/${roomId}/boundary-flows`, 'Не удалось загрузить входы и выходы помещения.')
  const [flowAttempt, setFlowAttempt] = useState(0)
  const [selectedFlowId, setSelectedFlowId] = useState<string | null>(null)
  const [processRoutes, setProcessRoutes] = useState<ProcessRoutes>({ routes: [], hasCycle: false, truncated: false })
  const [preferredRoute, setPreferredRoute] = useState<string>()
  const [choosing, setChoosing] = useState(false)
  const [draft, setDraft] = useState<PointDraft | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [saveError, setSaveError] = useState('')
  const [uncertainSave, setUncertainSave] = useState(false)
  const [saving, setSaving] = useState(false)
  const [confirmPoint, setConfirmPoint] = useState<Point | null>(null)
  const [nativeFullscreen, setNativeFullscreen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const viewer = useRef<ViewerControls>(null)
  const workspace = useRef<HTMLDivElement>(null)
  const queuedPose = useRef<CameraPose | null>(null)
  const focusApplied = useRef(false)
  const activeModel = useRef<string | undefined>(undefined)

  const model = room?.model
  const modelId = model?.id
  const opened = !!model && viewerRequested && (pointsLoaded || !!pointsError)
  const ready = opened && viewerStatus === 'ready'
  const fullscreen = nativeFullscreen || expanded
  const modelFlows = flowState?.modelId === modelId ? flowState : null
  const flows = modelFlows?.flows ?? EMPTY_FLOWS
  const boundaryFlows = boundary.data ?? EMPTY_FLOWS
  const roomFlows = useMemo(() => [...flows, ...boundaryFlows], [flows, boundaryFlows])
  const sceneFlows = useMemo(() => {
    const ids = new Set(points.map((point) => point.id))
    return flows.filter((flow) => ids.has(flow.source_id) && ids.has(flow.target_id))
  }, [flows, points])
  const selectedFlow = roomFlows.find((flow) => flow.id === selectedFlowId)
  const selectedSceneFlow = sceneFlows.find((flow) => flow.id === selectedFlowId)
  const selectedRoute = routeForFlow(processRoutes.routes, selectedFlow?.id, preferredRoute)
  const canAdd = ready && pointsLoaded && !uploading && !saving && !draft
  const sortedPoints = useMemo(() => [...points].sort((a, b) => a.number - b.number), [points])

  useEffect(() => {
    const abort = new AbortController()
    request<Room>(`/api/rooms/${roomId}`, { signal: abort.signal })
      .then(setRoom)
      .catch(() => {
        if (!abort.signal.aborted) setRoomError('Не удалось открыть карточку помещения.')
      })
    return () => abort.abort()
  }, [roomId, roomAttempt])

  useEffect(() => {
    if (!opened) return
    try {
      window.localStorage.setItem(viewerStorageKey, '1')
    } catch {
      // The viewer still works if browser storage is unavailable.
    }
  }, [opened, viewerStorageKey])

  useEffect(() => {
    function syncFullscreen() {
      setNativeFullscreen(workspace.current !== null && document.fullscreenElement === workspace.current)
    }
    document.addEventListener('fullscreenchange', syncFullscreen)
    return () => document.removeEventListener('fullscreenchange', syncFullscreen)
  }, [])

  useEffect(() => {
    if (!expanded) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    function exitOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setExpanded(false)
    }
    window.addEventListener('keydown', exitOnEscape)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', exitOnEscape)
    }
  }, [expanded])

  useEffect(() => {
    if (!modelId) return
    const abort = new AbortController()
    request<Point[]>(`/api/models/${modelId}/points`, { signal: abort.signal })
      .then((result) => {
        if (abort.signal.aborted) return
        setPoints(result)
        setPointsLoaded(true)
        if (focusPoint && !focusApplied.current) {
          focusApplied.current = true
          const point = result.find((item) => item.id === focusPoint)
          if (point) {
            queuedPose.current = point.camera
            setSelectedId(point.id)
            setViewerRequested(true)
          }
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) setPointsError('Не удалось загрузить точки.')
      })
    return () => abort.abort()
  }, [modelId, pointsAttempt, focusPoint])

  useEffect(() => {
    activeModel.current = modelId
    if (!modelId) return
    const abort = new AbortController()
    request<Flow[]>(`/api/models/${modelId}/flows`, { signal: abort.signal })
      .then((result) => {
        if (!abort.signal.aborted) setFlowState({ modelId, flows: result })
      })
      .catch(() => {
        if (!abort.signal.aborted) setFlowState({ modelId, flows: null, error: 'Не удалось загрузить связи.' })
      })
    return () => abort.abort()
  }, [modelId, flowAttempt])

  useEffect(() => {
    if (!focusFlow || focusApplied.current || !pointsLoaded || !modelFlows?.flows || !boundary.data) return
    const flow = roomFlows.find((item) => item.id === focusFlow)
    if (!flow) return
    focusApplied.current = true
    setSelectedFlowId(flow.id)
    if (sceneFlows.some((item) => item.id === flow.id)) {
      queuedPose.current = flowCamera(flow, points) ?? null
      setViewerRequested(true)
    } else requestAnimationFrame(() => document.querySelector('.flow-card')?.scrollIntoView({ block: 'start' }))
  }, [focusFlow, pointsLoaded, points, modelFlows?.flows, boundary.data, roomFlows, sceneFlows])

  function openViewer() {
    if (opened) return
    setViewerStatus('loading')
    setViewerRequested(true)
  }

  function beginPlacement() {
    if (!canAdd) return
    setSelectedId(null)
    setSelectedFlowId(null)
    setChoosing(true)
    viewer.current?.focus()
  }

  function cancelPlacement() {
    setChoosing(false)
    setDraft(null)
    setSaveError('')
    setUncertainSave(false)
    setConfirmPoint(null)
  }

  function pickLocation(pick: Pick) {
    if (!choosing || draft) return
    const nextNumber = points.reduce((max, point) => Math.max(max, point.number), 0) + 1
    setChoosing(false)
    setDraft({ ...pick, request_id: crypto.randomUUID(), number: String(nextNumber),
      title: '', description: '', node_type: 'process', metrics: {}, practices: [] })
  }

  function updateDraftField<K extends 'number' | 'title' | 'description' | 'node_type' | 'metrics' | 'practices'>(field: K, value: PointDraft[K]) {
    setDraft((current) => current && { ...current, [field]: value })
    setSaveError('')
  }

  function editPoint(point: Point) {
    if (!modelId || draft || choosing || saving || uploading) return
    setSelectedId(point.id)
    setSelectedFlowId(null)
    setDraft({ ...point, request_id: crypto.randomUUID(), number: String(point.number),
      metrics: point.metrics ?? {}, practices: point.practices ?? [] })
  }

  async function savePoint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || !modelId || saving || confirmPoint) return
    const number = Number(draft.number)
    if (!Number.isInteger(number) || number < 1 || number > 999999) {
      setSaveError('Введите целый номер от 1 до 999999.')
      return
    }
    if (!draft.title.trim() || !draft.description.trim()) {
      setSaveError('Заполните название рабочего места и описание операции.')
      return
    }
    if (draft.practices.some((practice) => !practice.title.trim() || !practice.description.trim() || !practice.result.trim())) {
      setSaveError('Заполните название, описание и результат каждой практики.')
      return
    }
    setSaving(true)
    setSaveError('')
    try {
      const base = `/api/models/${modelId}/points`
      const saved = await request<Point>(draft.id ? `${base}/${draft.id}` : base, {
        method: draft.id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft.id ? {
          number, title: draft.title, description: draft.description, node_type: draft.node_type,
          metrics: draft.metrics, practices: draft.practices,
        } : { ...draft, number }),
      })
      setPoints((items) => items.some((point) => point.id === saved.id)
        ? items.map((point) => point.id === saved.id ? saved : point) : [...items, saved])
      setSelectedId(saved.id)
      cancelPlacement()
    } catch (error) {
      const definitive = error instanceof ApiError && error.status < 500
      setUncertainSave(!definitive)
      setSaveError(definitive ? error.message : 'Не удалось подтвердить сохранение. Повторите отправку.')
    } finally {
      setSaving(false)
    }
  }

  function requestPointDeletion(point: Point) {
    if (!modelId || draft || choosing || saving || uploading || confirmPoint) return
    setSaveError('')
    setConfirmPoint(point)
  }

  async function deletePoint() {
    if (!confirmPoint || !modelId || saving) return
    const id = confirmPoint.id
    setSaving(true)
    setSaveError('')
    try {
      await request<void>(`/api/models/${modelId}/points/${id}`, { method: 'DELETE' })
      setPoints((items) => items.filter((point) => point.id !== id))
      setFlowState((current) => current && current.modelId === modelId && current.flows
        ? { ...current, flows: current.flows.filter((flow) => flow.source_id !== id && flow.target_id !== id) } : current)
      boundary.setData((items) => items?.filter((flow) => flow.source_id !== id && flow.target_id !== id) ?? [])
      setSelectedId((current) => current === id ? null : current)
      setSelectedFlowId((current) => roomFlows.some((flow) => flow.id === current
        && (flow.source_id === id || flow.target_id === id)) ? null : current)
      cancelPlacement()
    } catch (issue) {
      setSaveError(issue instanceof Error ? issue.message : 'Не удалось удалить точку.')
    } finally {
      setSaving(false)
    }
  }

  async function uploadFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || uploading) return
    setUploadError('')
    if (!file.name.toLowerCase().endsWith('.glb')) {
      setUploadError('Выберите файл с расширением .glb.')
      return
    }
    setUploading(true)
    try {
      const uploaded = await request<Model>(`/api/rooms/${roomId}/model?filename=${encodeURIComponent(file.name)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'model/gltf-binary' },
        body: file,
      })
      cancelPlacement()
      setSelectedId(null)
      setSelectedFlowId(null)
      queuedPose.current = null
      activeModel.current = uploaded.id
      setPoints([])
      setPointsLoaded(false)
      setPointsError('')
      setViewerStatus('loading')
      setRoom((current) => current && { ...current, model: uploaded })
      boundary.retry()
      setViewerRequested(true)
    } catch (error) {
      setUploadError(error instanceof ApiError ? error.message : 'Не удалось загрузить файл. Попробуйте ещё раз.')
    } finally {
      setUploading(false)
    }
  }

  function chooseFromList(point: Point) {
    if (draft || choosing) return
    setSelectedFlowId(null)
    setSelectedId(point.id)
    if (ready) viewer.current?.goTo(point.camera)
    else {
      queuedPose.current = point.camera
      openViewer()
    }
  }

  function selectFlow(flow: Flow, routeId?: string) {
    if (draft || choosing) return
    queuedPose.current = null
    setSelectedId(null)
    setSelectedFlowId(flow.id)
    setPreferredRoute(routeId ?? selectedRoute?.id)
  }

  function chooseFlow(flow: Flow, routeId?: string) {
    if (draft || choosing) return
    selectFlow(flow, routeId)
    const pose = flowCamera(flow, points)
    if (ready) {
      if (pose) viewer.current?.goTo(pose)
      else viewer.current?.reset()
    } else {
      queuedPose.current = pose ?? null
      openViewer()
    }
  }

  function storeFlow(versionId: string, flow: Flow) {
    if (activeModel.current !== versionId) return
    setFlowState((current) => {
      if (current?.modelId !== versionId || !current.flows) return current
      const exists = current.flows.some((item) => item.id === flow.id)
      return { ...current, flows: exists
        ? current.flows.map((item) => item.id === flow.id ? flow : item)
        : [...current.flows, flow] }
    })
    selectFlow(flow)
  }

  function removeFlow(versionId: string, flowId: string) {
    if (activeModel.current !== versionId) return
    setFlowState((current) => current?.modelId === versionId && current.flows
      ? { ...current, flows: current.flows.filter((flow) => flow.id !== flowId) }
      : current)
    setSelectedFlowId((current) => current === flowId ? null : current)
  }

  function viewerStatusChanged(status: ViewerStatus, message?: string) {
    setViewerStatus(status)
    setViewerError(message ?? '')
    if (status === 'ready' && queuedPose.current) {
      viewer.current?.goTo(queuedPose.current)
      queuedPose.current = null
    }
  }

  function retryViewer() {
    setViewerError('')
    setViewerStatus('loading')
    setViewerAttempt((attempt) => attempt + 1)
  }

  async function toggleFullscreen() {
    const stage = workspace.current
    if (!stage) return
    if (expanded) {
      setExpanded(false)
      return
    }
    if (document.fullscreenElement === stage) {
      await document.exitFullscreen().catch(() => undefined)
      return
    }
    try {
      if (!stage.requestFullscreen) throw new Error('Fullscreen unavailable')
      await stage.requestFullscreen()
    } catch {
      setExpanded(true)
    }
    viewer.current?.focus()
  }

  const pointEditor = draft && <form className="point-form" onSubmit={savePoint} onInvalidCapture={(event) => {
    const details = (event.target as HTMLElement).closest('details')
    if (details) details.open = true
  }}>
    <h3>{draft.id ? 'Редактировать точку' : 'Новая точка'}</h3>
    <fieldset disabled={saving || uncertainSave}>
      <label>Номер<input type="number" min="1" max="999999" step="1" required
        value={draft.number} onChange={(event) => updateDraftField('number', event.target.value)} /></label>
      <label>Название рабочего места<input type="text" required autoFocus maxLength={120}
        placeholder="Например, Зона комплектации" value={draft.title}
        onChange={(event) => updateDraftField('title', event.target.value)} /></label>
      <label>Описание операции<textarea required maxLength={2000}
        placeholder="Что делают на рабочем месте"
        value={draft.description} onChange={(event) => updateDraftField('description', event.target.value)} /></label>
      <div className="flow-field">
        <label htmlFor="point-node-type">Тип объекта VSM</label>
        <select id="point-node-type" value={draft.node_type}
          onChange={(event) => updateDraftField('node_type', event.target.value as NodeType)}>
          {Object.entries(nodeNotation).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
        </select>
      </div>
      <PointDataFields metrics={draft.metrics} practices={draft.practices}
        onMetrics={(metrics) => updateDraftField('metrics', metrics)}
        onPractices={(practices) => updateDraftField('practices', practices)} />
      {!draft.id && <p className="media-hint">Фото и видео можно добавить после сохранения точки.</p>}
    </fieldset>
    {saveError && <ErrorMessage>{saveError}</ErrorMessage>}
    <div className="form-actions">
      <button type="button" className="button button-outline" onClick={cancelPlacement} disabled={saving}>Отмена</button>
      <button type="submit" className="button button-primary" disabled={saving}>
        {saving && <LoaderCircle size={17} className="spinner" />}
        {saving ? 'Сохранение…' : 'Сохранить'}
      </button>
    </div>
  </form>

  return (
      <main className="page record-page">
        {roomError && <div className="room-error">
          <ErrorMessage>{roomError}</ErrorMessage>
          <button type="button" className="button button-outline" onClick={() => {
            setRoomError('')
            setRoomAttempt((attempt) => attempt + 1)
          }}>Повторить</button>
        </div>}
        {!room && !roomError && <div className="room-loading" role="status">
          <LoaderCircle className="spinner" size={22} /> Открываем карточку помещения…
        </div>}

        {room && <>
          <div className="breadcrumb">
            <a href="#/enterprises">Предприятия</a><ChevronRight size={14} />
            <a href={`#/enterprises/${room.enterprise_id}`}>{room.enterprise_name}</a><ChevronRight size={14} />
            <span>{room.name}</span>
          </div>
          <RecordTitle<Room> name={room.name} fieldLabel="Название помещения" editLabel="Переименовать помещение"
            endpoint={`/api/rooms/${roomId}`}
            onSaved={(updated) => setRoom((current) => current && { ...current, name: updated.name })}
            deletion={{ label: 'Удалить помещение',
              message: `Удалить «${room.name}» вместе с моделями, фотокомплектами, точками и связями?`,
              onDeleted: () => { window.location.hash = `/enterprises/${room.enterprise_id}` } }} />
          <div className="room-actions">
            <a href={`#/rooms/${roomId}/photo-sets`} className="button button-quiet">
              <Archive size={17} /> Фотосъёмка и загрузка ZIP
            </a>
            <input ref={fileInput} type="file" accept=".glb,model/gltf-binary"
              onChange={uploadFile} aria-label="Выберите GLB" hidden />
            <button type="button" className="button button-quiet" onClick={() => fileInput.current?.click()}
              disabled={uploading || saving || !!draft}>
              {uploading ? <LoaderCircle size={17} className="spinner" /> : <Upload size={17} />}
              {uploading ? 'Загрузка файла…' : 'Загрузить GLB'}
            </button>
          </div>
          {uploadError && <ErrorMessage>{uploadError}</ErrorMessage>}

          <div ref={workspace} className={`workspace ${fullscreen ? 'workspace-fullscreen' : ''}
              ${expanded ? 'workspace-expanded' : ''}`} onKeyDown={(event) => {
            if (!isDeleteShortcut(event)) return
            const point = points.find((item) => item.id === selectedId)
            if (!point) return
            event.preventDefault()
            requestPointDeletion(point)
          }}>
            {confirmPoint && <DeleteConfirmation message={`Удалить точку «${confirmPoint.title}» и её связи?`}
              busy={saving} error={saveError}
              onCancel={() => { setConfirmPoint(null); setSaveError('') }} onConfirm={() => void deletePoint()} />}
            <section className="viewer-card" aria-label="Просмотр 3D-модели">
              <div className="viewer-header">
                <h2><Box size={19} /> 3D-модель</h2>
                <div className="viewer-actions">
                  <button type="button" className="button button-quiet fullscreen-button" disabled={!ready && !fullscreen}
                    title={fullscreen ? 'Выйти из полноэкранного режима' : 'На весь экран'}
                    aria-label={fullscreen ? 'Выйти из полноэкранного режима' : 'На весь экран'}
                    onClick={() => void toggleFullscreen()}>
                    {fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
                  </button>
                  <button type="button" className="button button-quiet" disabled={!ready}
                    onClick={() => { viewer.current?.reset(); viewer.current?.focus() }}>
                    <RotateCcw size={16} /> <span>Исходный вид</span>
                  </button>
                  <button type="button" className="button button-primary"
                    disabled={!canAdd}
                    onClick={choosing ? cancelPlacement : beginPlacement}>
                    {choosing ? <X size={17} /> : <Plus size={18} />}
                    {choosing ? 'Отмена' : 'Добавить точку'}
                  </button>
                </div>
              </div>

              <div className="viewport">
                {model && opened && (
                  <Viewer key={`${model.id}:${viewerAttempt}`} ref={viewer} url={model.url} modelId={model.id}
                    startCamera={model.start_camera ?? sortedPoints[0]?.camera}
                    choosingPoint={choosing} draftPosition={draft && !draft.id ? draft.position : null}
                    showPointInfo={fullscreen && !draft && !choosing} onEditPoint={editPoint}
                    onDeletePoint={requestPointDeletion}
                    points={points} flows={sceneFlows} selectedPoint={selectedId} selectedFlow={selectedSceneFlow}
                    processRoutes={processRoutes.routes} selectedRoute={selectedSceneFlow ? selectedRoute : undefined}
                    onPick={pickLocation} onFlowClick={selectFlow}
                    onPointClick={(point) => {
                      if (draft || choosing) return
                      setSelectedId((current) => current === point.id ? null : point.id)
                      setSelectedFlowId(null)
                    }}
                    onStatus={viewerStatusChanged} />
                )}
                {!opened && (
                  <div className={`viewport-overlay ${model?.preview_url ? 'has-preview' : ''}`}
                    style={model?.preview_url
                      ? { '--preview': `url("${model.preview_url}")` } as CSSProperties : undefined}>
                    <div className="preview-content">
                      <span className="preview-icon"><Box size={30} strokeWidth={1.6} /></span>
                      {!model && <h3>Модель ещё не загружена</h3>}
                      <button type="button" className="button button-preview"
                        onClick={model ? openViewer : () => fileInput.current?.click()}
                        disabled={uploading}>
                        {model ? 'Открыть 3D-модель' : 'Выбрать GLB'}
                        {model ? <ArrowUpRight size={18} /> : <Upload size={17} />}
                      </button>
                    </div>
                  </div>
                )}
                {opened && viewerStatus === 'loading' && <div className="viewport-overlay" role="status">
                  <div className="preview-content"><LoaderCircle className="spinner" size={30} /> Загружаем 3D-модель…</div>
                </div>}
                {opened && viewerStatus === 'error' && <div className="viewport-overlay">
                  <div className="preview-content" role="alert">
                    <CircleAlert size={30} />
                    <h3>{viewerError}</h3>
                    <button type="button" className="button button-preview" onClick={retryViewer}>Повторить загрузку</button>
                  </div>
                </div>}
                {ready && choosing && <div className="pick-banner" role="status">
                  <Crosshair size={19} /> Нажмите на место на поверхности модели
                </div>}
                {fullscreen && pointEditor && <div className="scene-point-editor">{pointEditor}</div>}
              </div>

            </section>

            {!fullscreen && <aside className="points-card" aria-label="Точки интереса">
              <div className="points-header">
                <h2><MapPin size={19} /> Точки интереса</h2>
                <span className="point-count" aria-label={`Количество точек: ${points.length}`}>{points.length}</span>
              </div>
              {pointEditor ?? (pointsError ? (
                <div className="points-notice">
                  <ErrorMessage>{pointsError}</ErrorMessage>
                  <button type="button" className="button button-outline" onClick={() => {
                    setPointsError('')
                    setPointsAttempt((attempt) => attempt + 1)
                  }}>Повторить</button>
                </div>
              ) : model && !pointsLoaded ? (
                <div className="points-notice" role="status">
                  <LoaderCircle size={20} className="spinner" /> Загружаем точки…
                </div>
              ) : points.length === 0 ? (
                <div className="points-empty">
                  <span className="empty-icon"><MapPin size={25} strokeWidth={1.7} /></span>
                  <h3>Здесь пока нет точек</h3>
                  <p>{choosing ? 'Выберите поверхность в 3D-сцене.' :
                    ready ? 'Отметьте рабочее место на модели.' : 'Откройте модель, чтобы отметить рабочие места.'}</p>
                  {canAdd && !choosing && <button type="button" className="button button-outline" onClick={beginPlacement}>
                    <Plus size={16} /> Добавить точку
                  </button>}
                </div>
              ) : (
                <div className="point-list">
                  {sortedPoints.map((point) => {
                    const active = selectedId === point.id
                    const descriptionId = `point-description-${point.id}`
                    return <div key={point.id} className={`point-item ${active ? 'point-item-active' : ''}`}>
                      <div className="point-item-top">
                        <button type="button" className="point-row" aria-expanded={active} aria-controls={descriptionId}
                          onClick={() => active ? setSelectedId(null) : chooseFromList(point)}>
                          <span className={`point-number point-number-${point.node_type}`}>{point.number}</span>
                          <span>{point.title}</span>
                          {active ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                        </button>
                        <div className="point-item-actions">
                          <button type="button" className="button button-quiet icon-button" onClick={() => editPoint(point)}
                            title="Изменить точку" aria-label="Изменить точку" disabled={uploading || saving || choosing}>
                            <Pencil size={15} />
                          </button>
                          <button type="button" className="button button-quiet icon-button flow-delete"
                            title="Удалить точку" aria-label="Удалить точку" disabled={uploading || saving || choosing}
                            onClick={() => requestPointDeletion(point)}><Trash2 size={15} /></button>
                        </div>
                      </div>
                      <div id={descriptionId} className="point-description" hidden={!active}>
                        {active && modelId && <PointDetails modelId={modelId} point={point} disabled={uploading || saving || choosing} />}
                      </div>
                    </div>
                  })}
                </div>
              ))}
            </aside>}
          </div>
          {modelId && <FlowPanel key={modelId} endpoint={`/api/models/${modelId}/flows`} points={sortedPoints} flows={flows}
            context={{ flows: boundaryFlows, endpoint: room ? `/api/enterprises/${room.enterprise_id}/flows` : undefined,
              onEdit: (flow) => { if (room) window.location.hash = `/enterprises/${room.enterprise_id}/flows/${flow.id}` },
              onDelete: (id) => boundary.setData((items) => items?.filter((item) => item.id !== id) ?? []) }}
            loaded={pointsLoaded && !!modelFlows?.flows && boundary.data !== null} loadError={modelFlows?.error || pointsError || boundary.error}
            disabled={uploading || saving || !!draft || !!confirmPoint || choosing}
            selectedFlow={selectedFlow} selectedPointId={selectedId} selectedRouteId={selectedRoute?.id}
            onRoutesChange={setProcessRoutes}
            onPointClick={chooseFromList} onRequestEditPoint={editPoint} onRequestDeletePoint={requestPointDeletion}
            onFlowClick={selectFlow} onInspectFlow={chooseFlow}
            onClear={() => { setSelectedId(null); setSelectedFlowId(null) }}
            onSave={(flow) => storeFlow(modelId, flow)}
            onDelete={(flowId) => removeFlow(modelId, flowId)}
            onRetry={() => {
              if (boundary.error) boundary.retry()
              if (pointsError) {
                setPointsError('')
                setPointsAttempt((attempt) => attempt + 1)
              }
              if (modelFlows?.error) {
                setFlowState(null)
                setFlowAttempt((attempt) => attempt + 1)
              }
            }} />}
        </>}
      </main>
  )
}

function App() {
  const [location, setLocation] = useState(window.location.hash)
  useEffect(() => {
    function navigate() {
      setLocation(window.location.hash)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])
  const [section, id, action, step, ...extra] = location.replace(/^#\/?|\/$/g, '').split('/')
  let page: ReactNode = <EnterprisesPage />
  if (id && /^[a-z0-9-]{1,48}$/.test(id) && extra.length === 0) {
    if (section === 'enterprises') {
      if (id === 'new' && !action) page = <CreateEnterprisePage />
      else if (action === 'rooms' && step === 'new') page = <CreateRoomPage key={id} enterpriseId={id} />
      else if (action === 'flows' && /^[a-f0-9]{32}$/.test(step ?? '')) {
        page = <EnterprisePage key={`${id}:${step}`} enterpriseId={id} focusFlow={step} />
      }
      else if (!action) page = <EnterprisePage key={id} enterpriseId={id} />
    } else if (section === 'rooms') {
      if (action === 'photo-sets' && !step) page = <PhotoIntakePage key={id} roomId={id} />
      else if (action === 'points' && /^[a-f0-9]{32}$/.test(step ?? '')) {
        page = <RoomPage key={`${id}:${step}`} roomId={id} focusPoint={step} />
      }
      else if (action === 'flows' && /^[a-f0-9]{32}$/.test(step ?? '')) {
        page = <RoomPage key={`${id}:${step}`} roomId={id} focusFlow={step} />
      }
      else if (!action) page = <RoomPage key={id} roomId={id} />
    }
  }
  return <>
    <header className="topbar">
      <div className="topbar-content">
        <a href="#/enterprises" className="brand">Производственный обзор</a>
        <a href="#/enterprises" className="topbar-section">Предприятия</a>
      </div>
    </header>
    {page}
  </>
}

createRoot(document.getElementById('root')!).render(<App />)
