import type { TimelineStep } from './types'

const minutes = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 })

function time(value: number | null) {
  return value === null ? '—' : `${minutes.format(value)} мин`
}

export function VsmTimeline({ steps, incomplete = false, automatic = false }: {
  steps: TimelineStep[]
  incomplete?: boolean
  automatic?: boolean
}) {
  if (!steps.length) return <p className="vsm-timeline-empty">Добавьте этапы в свойствах шкалы</p>
  const allTimes = steps.flatMap((step) => [step.waiting_minutes, step.processing_minutes])
  const partial = incomplete || allTimes.some((value) => value === null)
  const known = allTimes.filter((value) => value !== null)
  const processing = steps.flatMap((step) => step.processing_minutes === null ? [] : [step.processing_minutes])
  const sum = (values: number[]) => values.length ? time(values.reduce((total, value) => total + value, 0)) : '—'
  return <div className="vsm-timeline">
    <div className="vsm-timeline-steps" role="list">
      {steps.map((step, index) => <div key={index} className="vsm-timeline-step" role="listitem">
        <strong title={step.title}>{step.title}</strong>
        <span title={automatic ? 'Ожидание и перенос' : 'Ожидание'}>{time(step.waiting_minutes)}</span>
        <svg viewBox="0 0 100 16" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 1H50V15H100V1" fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />
        </svg>
        <span title="Обработка">{time(step.processing_minutes)}</span>
      </div>)}
    </div>
    <div className="vsm-timeline-total">
      <span>{automatic ? 'Ожидание и перенос' : 'Ожидание'} сверху · обработка снизу</span>
      <strong>{partial ? 'По известным данным' : 'Итого'} · Сквозное время {sum(known)} · Обработка {sum(processing)}</strong>
    </div>
  </div>
}
