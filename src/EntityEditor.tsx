import { useState } from 'react'
import type { FormEvent } from 'react'
import { CircleAlert, Plus, Trash2 } from 'lucide-react'
import { request } from './api'
import { VsmShapePicker } from './VsmShapes'
import { OperationMetricFields } from './PointDetails'
import { isAnnotation, metricEntries } from './types'
import type { FlowNode, NodeType, TimelineStep } from './types'

const timeFields = [
  ['waiting_minutes', 'Ожидание, мин'], ['processing_minutes', 'Обработка, мин'],
] as const

export function EntityEditor({ entity, endpoint, onSave, onCancel }: {
  entity: FlowNode
  endpoint: string
  onSave: (node: FlowNode) => void
  onCancel: () => void
}) {
  const [title, setTitle] = useState(entity.title)
  const [kind, setKind] = useState<NodeType>(entity.node_type === 'room' ? 'external' : entity.node_type ?? 'process')
  const [metrics, setMetrics] = useState(entity.metrics ?? {})
  const [timeline, setTimeline] = useState(entity.timeline ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !title.trim()) return
    setBusy(true)
    setError('')
    try {
      const saved = await request<FlowNode>(`${endpoint}/${entity.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: title.trim(), node_type: kind, metrics, timeline: kind === 'timeline' ? timeline : [] }),
      })
      onSave(saved)
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Не удалось сохранить сущность.')
    } finally {
      setBusy(false)
    }
  }

  function changeStep(index: number, change: Partial<TimelineStep>) {
    setTimeline((steps) => steps.map((step, current) => current === index ? { ...step, ...change } : step))
  }

  return <form className="flow-detail flow-form" onSubmit={(event) => void save(event)}>
    <h3>Редактирование фигуры</h3>
    <fieldset disabled={busy}>
      <label>Название объекта<input required autoFocus maxLength={120} value={title}
        onChange={(event) => { setTitle(event.target.value); setError('') }} /></label>
      <VsmShapePicker selected={kind} disabled={busy} annotations onSelect={setKind} />
      {!isAnnotation(kind) && <details className="point-data-editor" open={metricEntries(entity.metrics).length > 0 || undefined}>
        <summary>Таблица данных VSM</summary>
        <OperationMetricFields metrics={metrics} onChange={setMetrics} />
      </details>}
      {kind === 'timeline' && <div className="vsm-metric-fields">
        {timeline.map((step, index) => <div key={index} className="practice-editor">
          <div className="practice-editor-heading"><strong>Этап {index + 1}</strong>
            <button type="button" className="button button-quiet flow-delete" aria-label={`Удалить этап ${index + 1}`}
              onClick={() => setTimeline((steps) => steps.filter((_, current) => current !== index))}><Trash2 size={15} /></button>
          </div>
          <label>Название этапа<input required maxLength={80} value={step.title}
            onChange={(event) => changeStep(index, { title: event.target.value })} /></label>
          {timeFields.map(([field, label]) => <label key={field}>{label}
            <input type="number" min="0" max={1e9} step="any" placeholder="—" value={step[field] ?? ''}
              onChange={(event) => changeStep(index, { [field]: event.target.value === '' ? null : event.target.valueAsNumber })} />
          </label>)}
        </div>)}
        <button type="button" className="button button-outline" disabled={timeline.length >= 12}
          onClick={() => setTimeline([...timeline, { title: '', waiting_minutes: null, processing_minutes: null }])}>
          <Plus size={15} /> Добавить этап
        </button>
      </div>}
    </fieldset>
    {error && <div className="error-message" role="alert"><CircleAlert size={16} /> {error}</div>}
    <div className="form-actions">
      <button type="button" className="button button-outline" disabled={busy} onClick={onCancel}>Отмена</button>
      <button type="submit" className="button button-primary" disabled={busy || !title.trim()}>
        {busy ? 'Сохранение…' : 'Сохранить объект'}
      </button>
    </div>
  </form>
}
