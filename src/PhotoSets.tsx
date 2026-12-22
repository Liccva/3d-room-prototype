import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowDown, Archive, ChevronRight, CircleAlert, CloudUpload, Download, LoaderCircle } from 'lucide-react'
import { request } from './api'
import { ResourceStatus, useResource } from './Catalog'
import type { PhotoBuild, PhotoSet, Room } from './types'

const roomPhoto = new URL('./assets/intake-room.webp', import.meta.url).href
const marksPhoto = new URL('./assets/intake-markers.webp', import.meta.url).href
const firstAngle = new URL('./assets/intake-angle-a.webp', import.meta.url).href
const secondAngle = new URL('./assets/intake-angle-b.webp', import.meta.url).href
const marksPdf = new URL('./assets/markers-abc.pdf', import.meta.url).href

const meters = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 12 })
const buildLabels: Record<PhotoBuild['state'], string> = {
  queued: 'Ожидает обработки',
  running: 'Строится 3D-модель',
  ready: 'Публикуется 3D-модель',
  completed: 'Модель опубликована',
  candidate: 'Модель не прошла проверку по фотографиям',
  failed: 'Не удалось построить 3D-модель',
}

function parseMeters(value: string) {
  const trimmed = value.trim().replace(',', '.')
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) return null
  const number = Number(trimmed)
  return Number.isFinite(number) && number > 0 ? number : null
}

function ShootingGuide() {
  return <section className="intake-guide" aria-labelledby="intake-guide-heading">
    <div className="catalog-section-header">
      <h2 id="intake-guide-heading">Как подготовить съёмку</h2>
      <a href={marksPdf} download="Метки-ABC.pdf" className="button button-outline">
        <Download size={17} /> Скачать метки ABC
      </a>
    </div>
    <ol className="guide-grid">
      <li className="guide-step">
        <div className="guide-visual guide-markers"><img src={marksPhoto} alt="Три печатные метки разложены на полу помещения" /></div>
        <h3>Разложите метки</h3>
        <p>Распечатайте метки A, B и C и положите их на ровный пол буквой Г. Метка A — в углу. Оставьте метки на местах до конца съёмки.</p>
      </li>
      <li className="guide-step">
        <div className="guide-visual measurement-visual" role="img"
          aria-label="Вид сверху. Метка A в углу, B справа, C сверху. Отрезки AB и AC идут между центрами меток.">
          <div className="measurement-layout" aria-hidden="true">
            <span className="measurement-line measurement-horizontal" /><span className="measurement-line measurement-vertical" />
            <span className="measurement-ab">AB</span><span className="measurement-ac">AC</span>
            <span className="measurement-marker measurement-a">A</span>
            <span className="measurement-marker measurement-b">B</span>
            <span className="measurement-marker measurement-c">C</span>
          </div>
        </div>
        <h3>Снимите две мерки</h3>
        <p>Измерьте рулеткой расстояния от центра A до центров B и C. Запишите AB и AC в метрах.</p>
      </li>
      <li className="guide-step">
        <div className="guide-visual guide-overlap">
          <img src={firstAngle} alt="Первый ракурс помещения с меткой на переднем плане" />
          <img src={secondAngle} alt="Соседний ракурс с теми же столами и меткой" />
        </div>
        <h3>Снимите помещение</h3>
        <p>Обойдите комнату. Снимайте соседние кадры с общими ориентирами. Каждая метка должна читаться на нескольких снимках. Рекомендуется 150–200 кадров.</p>
      </li>
    </ol>
  </section>
}

export function PhotoIntakePage({ roomId }: { roomId: string }) {
  const { data: room, error: roomError, retry: retryRoom } = useResource<Room>(
    `/api/rooms/${roomId}`, 'Не удалось открыть карточку помещения.',
  )
  const endpoint = `/api/rooms/${roomId}/photo-sets`
  const [sets, setSets] = useState<PhotoSet[]>([])
  const [file, setFile] = useState<File | null>(null)
  const [ab, setAb] = useState('')
  const [ac, setAc] = useState('')
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [fieldErrors, setFieldErrors] = useState<{ ab?: string; ac?: string }>({})
  const [uploading, setUploading] = useState(false)
  const [startingBuild, setStartingBuild] = useState<string | null>(null)
  const [buildError, setBuildError] = useState('')
  const requestId = useRef<string | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const uploadTitle = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const items = await request<PhotoSet[]>(endpoint, { signal: abort.signal })
        if (!abort.signal.aborted) {
          setSets(items)
          setLoadError('')
        }
      } catch {
        if (!abort.signal.aborted) setLoadError('Не удалось загрузить список фотокомплектов.')
      }
      if (!abort.signal.aborted) timer = setTimeout(() => void refresh(), 5000)
    }
    void refresh()
    return () => { abort.abort(); clearTimeout(timer) }
  }, [endpoint, loadAttempt])

  function changeField() {
    requestId.current = null
    setFieldErrors({})
    setError('')
  }

  function chooseFile(files: FileList | null) {
    if (!files?.length || uploading) return
    changeField()
    if (files.length !== 1 || !files[0].name.toLowerCase().endsWith('.zip')) {
      setFile(null)
      setError('Выберите один архив с расширением .zip.')
      return
    }
    setFile(files[0])
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (uploading) return
    const abMeters = parseMeters(ab)
    const acMeters = parseMeters(ac)
    setFieldErrors({
      ab: abMeters === null ? 'Введите положительное расстояние AB.' : undefined,
      ac: acMeters === null ? 'Введите положительное расстояние AC.' : undefined,
    })
    if (abMeters === null || acMeters === null) return
    if (!file?.name.toLowerCase().endsWith('.zip')) {
      setError('Выберите архив с расширением .zip.')
      return
    }

    setUploading(true)
    setError('')
    requestId.current ??= crypto.randomUUID()
    const query = new URLSearchParams({
      filename: file.name, ab_m: String(abMeters), ac_m: String(acMeters), request_id: requestId.current,
    })
    try {
      const saved = await request<PhotoSet>(`${endpoint}?${query}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: file,
      })
      setSets((items) => [saved, ...items.filter((item) => item.id !== saved.id)])
      setLoadAttempt((step) => step + 1)
      setFile(null)
      setAb('')
      setAc('')
      changeField()
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Не удалось сохранить фотокомплект.')
    } finally {
      setUploading(false)
    }
  }

  async function startBuild(photoId: string) {
    if (startingBuild) return
    setStartingBuild(photoId)
    setBuildError('')
    try {
      const saved = await request<PhotoSet>(`${endpoint}/${photoId}/build`, { method: 'POST' })
      setSets((items) => items.map((item) => item.id === saved.id ? saved : item))
      setLoadAttempt((step) => step + 1)
    } catch (issue) {
      setBuildError(issue instanceof Error ? issue.message : 'Не удалось запустить построение модели.')
    } finally {
      setStartingBuild(null)
    }
  }

  if (!room) return <main className="page"><ResourceStatus error={roomError} retry={retryRoom}
    loading="Открываем страницу фотокомплекта…" /></main>

  return <main className="page intake-page">
    <div className="breadcrumb">
      <a href="#/enterprises">Предприятия</a><ChevronRight size={14} />
      <a href={`#/enterprises/${room.enterprise_id}`}>{room.enterprise_name}</a><ChevronRight size={14} />
      <a href={`#/rooms/${room.id}`}>{room.name}</a><ChevronRight size={14} />
      <span>Фотокомплект</span>
    </div>
    <div className="intake-hero">
      <div className="intake-hero-content">
        <h1>Фотосъёмка помещения</h1>
        <p>Подготовьте снимки и две мерки для построения 3D-модели.</p>
        <button type="button" className="button button-inverse" onClick={() => {
          uploadTitle.current?.focus({ preventScroll: true })
          uploadTitle.current?.scrollIntoView({ block: 'start' })
        }}>К загрузке <ArrowDown size={16} /></button>
      </div>
      <img src={roomPhoto} alt="" className="intake-hero-image" />
    </div>

    <ShootingGuide />

    <section className="intake-upload" aria-labelledby="intake-upload-heading">
      <h2 id="intake-upload-heading" ref={uploadTitle} tabIndex={-1}>Загрузить фотокомплект</h2>
      <form className="photo-form" onSubmit={(event) => void upload(event)}>
        <div className="photo-file">
          <input ref={picker} type="file" accept=".zip,application/zip" hidden aria-label="ZIP с фотографиями"
            disabled={uploading} onChange={(event) => {
              chooseFile(event.target.files)
              event.target.value = ''
            }} />
          <div className="photo-drop" onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
            event.preventDefault()
            chooseFile(event.dataTransfer.files)
          }}>
            <CloudUpload size={27} strokeWidth={1.6} />
            <div className="photo-drop-message">
              <strong>{file ? file.name : 'Перетащите ZIP сюда'}</strong>
              <button type="button" className="text-button" disabled={uploading}
                onClick={() => picker.current?.click()}>{file ? 'Заменить ZIP' : 'Выбрать ZIP'}</button>
            </div>
          </div>
          <p className="form-hint">30–300 JPEG в корне архива. От 3000 × 2000 пикселей, до 20 МБ на снимок и до 2 ГБ после распаковки.</p>
        </div>
        <div className="photo-measures">
          <fieldset disabled={uploading}>
            <legend>Расстояния в метрах</legend>
            <div className="photo-distances">
              <label className="photo-field"><span>AB, м</span>
                <input inputMode="decimal" value={ab} placeholder="2,50" aria-invalid={!!fieldErrors.ab}
                  onChange={(event) => { setAb(event.target.value); changeField() }} />
                {fieldErrors.ab && <span className="field-error" role="alert">{fieldErrors.ab}</span>}
              </label>
              <label className="photo-field"><span>AC, м</span>
                <input inputMode="decimal" value={ac} placeholder="1,80" aria-invalid={!!fieldErrors.ac}
                  onChange={(event) => { setAc(event.target.value); changeField() }} />
                {fieldErrors.ac && <span className="field-error" role="alert">{fieldErrors.ac}</span>}
              </label>
            </div>
          </fieldset>
          <button type="submit" className="button button-primary" disabled={uploading}>
            {uploading && <LoaderCircle size={16} className="spinner" />}
            {uploading ? 'Загрузка и проверка…' : 'Загрузить фотокомплект'}
          </button>
        </div>
        {error && <div className="error-message photo-form-error" role="alert"><CircleAlert size={18} /> {error}</div>}
      </form>
      {sets.map((item) => <div className="photo-summary" key={item.id}>
        <Archive size={20} />
        <div>
          <strong>{item.filename}</strong>
          <p>{item.photo_count} фото · AB {meters.format(item.ab_m)} м · AC {meters.format(item.ac_m)} м</p>
          <p role="status">{item.build ? buildLabels[item.build.state] : 'Фотокомплект принят'}</p>
          {item.build?.error && <p>{item.build.error}</p>}
        </div>
        {item.build_enabled && (!item.build || ['failed', 'candidate'].includes(item.build.state)) &&
          <button type="button" disabled={startingBuild !== null} className="button button-outline"
            onClick={() => void startBuild(item.id)}>{item.build ? 'Повторить построение' : 'Построить 3D-модель'}</button>}
        {item.build?.state === 'completed' && <a href={`#/rooms/${room.id}`} className="button button-primary">
          К модели помещения <ChevronRight size={16} />
        </a>}
        {item.build?.candidate_url && <a href={item.build.candidate_url} download className="button button-outline">
          <Download size={16} /> Скачать черновой GLB
        </a>}
        {item.build?.log_url && <a href={item.build.log_url} download className="button button-outline">Журнал</a>}
        <a href={item.url} download className="button button-outline"><Download size={16} /> Скачать ZIP</a>
      </div>)}
      {buildError && <div className="error-message" role="alert"><CircleAlert size={18} /> {buildError}</div>}
      {loadError && <div className="photo-summary" role="alert">
        <span>{loadError}</span>
        <button type="button" className="button button-outline"
          onClick={() => { setLoadError(''); setLoadAttempt((step) => step + 1) }}>Повторить</button>
      </div>}
    </section>
  </main>
}
