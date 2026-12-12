import { Plus } from 'lucide-react'
import { flowNotation } from './types'
import type { FlowKind } from './types'

const flowKinds = ['material', 'information'] as const

export function FlowTools({ disabled, hasNodes, activeKind, onArrow, onEntity }: {
  disabled: boolean
  hasNodes: boolean
  activeKind: FlowKind | undefined
  onArrow: (kind: FlowKind) => void
  onEntity: () => void
}) {
  return <div className="flow-tools" role="group" aria-label="Инструменты схемы">
    {flowKinds.map((kind) => {
      const notation = flowNotation[kind]
      return <button key={kind} type="button" className="button flow-tool"
        disabled={disabled || !hasNodes} aria-pressed={kind === activeKind}
        title={`Добавить ${notation.label.toLowerCase()} поток`} onClick={() => onArrow(kind)}>
        <svg viewBox="0 0 30 16" width="30" height="16" style={{ color: notation.color }} aria-hidden="true">
          <path d="M1 8h23" stroke="currentColor" strokeWidth="2" strokeDasharray={notation.dashed ? '4 3' : undefined} />
          <path d="m22 3 7 5-7 5Z" fill="currentColor" />
        </svg>
        {notation.label} поток
      </button>
    })}
    <button type="button" className="button flow-tool" disabled={disabled} onClick={onEntity}>
      <Plus size={16} aria-hidden="true" /> Добавить сущность
    </button>
  </div>
}
