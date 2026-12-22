import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { CircleAlert, ImagePlus, Plus, Trash2 } from 'lucide-react'
import { request } from './api'
import { metricDefinitions, metricEntries } from './types'
import type { ImprovementPractice, MetricKey, OperationMetrics, Point, PointMedia } from './types'

export function OperationMetricFields({ metrics, onChange }: {
  metrics: OperationMetrics
  onChange: (metrics: OperationMetrics) => void
}) {
  return <div className="metric-fields">
    {(Object.keys(metricDefinitions) as MetricKey[]).map((key) => {
      const definition = metricDefinitions[key]
      return <label key={key}>{definition.label}, {definition.unit}
        <input type="number" min="0" max={definition.max} step={definition.step} placeholder="—"
          value={metrics[key] ?? ''} onChange={(event) => onChange({ ...metrics,
            [key]: event.target.value === '' ? null : event.target.valueAsNumber })} />
      </label>
    })}
  </div>
}

export function PointDataFields({ metrics, practices, onMetrics, onPractices }: {
  metrics: OperationMetrics
  practices: ImprovementPractice[]
  onMetrics: (metrics: OperationMetrics) => void
  onPractices: (practices: ImprovementPractice[]) => void
}) {
  function changePractice(index: number, field: keyof ImprovementPractice, value: string) {
    onPractices(practices.map((practice, current) => current === index ? { ...practice, [field]: value } : practice))
  }

  return <>
    <details className="point-data-editor" open={metricEntries(metrics).length > 0 || undefined}>
      <summary>Показатели операции</summary>
      <OperationMetricFields metrics={metrics} onChange={onMetrics} />
    </details>
    <details className="point-data-editor" open={practices.length > 0 || undefined}>
      <summary>Лучшие практики и улучшения ({practices.length})</summary>
      {practices.map((practice, index) => <div key={index} className="practice-editor">
        <div className="practice-editor-heading"><strong>Практика {index + 1}</strong>
          <button type="button" className="button button-quiet flow-delete" aria-label={`Удалить практику ${index + 1}`}
            onClick={() => onPractices(practices.filter((_, current) => current !== index))}><Trash2 size={15} /></button>
        </div>
        <label>Название<input required maxLength={120} value={practice.title}
          onChange={(event) => changePractice(index, 'title', event.target.value)} /></label>
        <label>Что улучшили<textarea required maxLength={2000} value={practice.description}
          onChange={(event) => changePractice(index, 'description', event.target.value)} /></label>
        <label>Достигнутый результат<textarea required maxLength={1000} value={practice.result}
          placeholder="Например, время цикла сократилось с 60 до 45 с"
          onChange={(event) => changePractice(index, 'result', event.target.value)} /></label>
      </div>)}
      <button type="button" className="button button-outline" disabled={practices.length >= 20}
        onClick={() => onPractices([...practices, { title: '', description: '', result: '' }])}>
        <Plus size={15} /> Добавить практику
      </button>
    </details>
  </>
}

export function PointDetails({ modelId, point, disabled = false }: { modelId: string; point: Point; disabled?: boolean }) {
  const endpoint = `/api/models/${modelId}/points/${point.id}/media`
  const [media, setMedia] = useState<PointMedia[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const metrics = metricEntries(point.metrics)

  useEffect(() => {
    const abort = new AbortController()
    request<PointMedia[]>(endpoint, { signal: abort.signal })
      .then((items) => { if (!abort.signal.aborted) setMedia(items) })
      .catch(() => { if (!abort.signal.aborted) setError('Не удалось загрузить фотографии и видео.') })
    return () => abort.abort()
  }, [endpoint, attempt])

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (!files.length || busy || disabled) return
    setBusy(true)
    setError('')
    const errors: string[] = []
    for (const file of files) {
      try {
        if (file.size > 100 * 1024 ** 2) throw new Error('Размер файла превышает 100 МБ.')
        const query = new URLSearchParams({ filename: file.name, request_id: crypto.randomUUID() })
        const saved = await request<PointMedia>(`${endpoint}?${query}`, { method: 'POST', body: file })
        setMedia((items) => [...(items ?? []).filter((item) => item.id !== saved.id), saved])
      } catch (issue) {
        errors.push(`${file.name}: ${issue instanceof Error ? issue.message : 'Ошибка загрузки.'}`)
      }
    }
    setError(errors.join('\n'))
    setAttempt((current) => current + 1)
    setBusy(false)
  }

  async function remove(id: string) {
    setBusy(true)
    setError('')
    try {
      await request<void>(`${endpoint}/${id}`, { method: 'DELETE' })
      setMedia((items) => items?.filter((item) => item.id !== id) ?? [])
      setConfirmId(null)
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Не удалось удалить файл.')
    } finally {
      setBusy(false)
    }
  }

  return <div className="point-details">
    <p>{point.description}</p>
    {metrics.length > 0 && <section className="point-detail-section">
      <h4>Показатели операции</h4>
      <dl className="point-metrics">{metrics.map(({ key, label, value, unit }) => <div key={key}>
        <dt>{label}</dt><dd>{value.toLocaleString('ru-RU')} {unit}</dd>
      </div>)}</dl>
    </section>}
    {!!point.practices?.length && <section className="point-detail-section">
      <h4>Лучшие практики и улучшения</h4>
      {point.practices.map((practice, index) => <article key={index} className="practice-card">
        <strong>{practice.title}</strong><p>{practice.description}</p>
        <div><b>Результат</b><p>{practice.result}</p></div>
      </article>)}
    </section>}
    <section className="point-detail-section">
      <h4>Фото и видео</h4>
      {media === null && !error && <p>Загружаем файлы…</p>}
      {media?.length === 0 && <p>Файлы ещё не добавлены.</p>}
      {media?.map((item) => <article key={item.id} className="point-media-item">
        {item.content_type.startsWith('image/')
          ? <a href={item.url} target="_blank" rel="noreferrer" title="Открыть фотографию">
            <img src={item.url} alt={item.filename} loading="lazy" /></a>
          : <video src={item.url} controls playsInline preload="metadata" />}
        <div className="point-media-caption"><span title={item.filename}>{item.filename}</span>
          <button type="button" className="button button-quiet flow-delete" disabled={disabled || busy}
            aria-label={`Удалить ${item.filename}`} onClick={() => setConfirmId(item.id)}><Trash2 size={15} /></button></div>
        {confirmId === item.id && <div className="media-confirm"><p>Удалить файл из точки?</p>
          <button type="button" className="button button-outline" disabled={busy} onClick={() => setConfirmId(null)}>Отмена</button>
          <button type="button" className="button button-outline" disabled={disabled || busy} onClick={() => void remove(item.id)}>Удалить</button>
        </div>}
      </article>)}
      {error && <div className="error-message" role="alert"><CircleAlert size={16} /> {error}</div>}
      {media === null && error && <button className="button button-outline" type="button" onClick={() => {
        setError(''); setAttempt((current) => current + 1)
      }}>Повторить</button>}
      <input ref={input} hidden type="file" multiple accept=".jpg,.jpeg,.png,.webp,.mp4,.webm" onChange={upload} />
      <button type="button" className="button button-outline" disabled={disabled || busy || media === null}
        onClick={() => input.current?.click()}><ImagePlus size={16} /> {busy ? 'Обработка…' : 'Добавить фото и видео'}</button>
      <p className="media-hint">JPEG, PNG, WebP, MP4, WebM · до 100 МБ на файл</p>
    </section>
  </div>
}
