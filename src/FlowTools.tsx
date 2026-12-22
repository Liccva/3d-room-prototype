import { GitBranch, LayoutGrid, Maximize, Minimize, MousePointer2, Scan, ZoomIn, ZoomOut } from 'lucide-react'
import type { FlowKind } from './types'

export function FlowTools({ disabled, hasNodes, activeKind, expanded, zoom, processMaps, onMove, onArrange, onFit, onZoomIn, onZoomOut, onExpand }: {
  disabled: boolean
  hasNodes: boolean
  activeKind: FlowKind | undefined
  expanded: boolean
  zoom: number
  processMaps?: { id: string; count: number }
  onMove: () => void
  onArrange: () => void
  onFit: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onExpand: () => void
}) {
  return <div className="flow-tools" role="group" aria-label="Инструменты схемы">
    <button type="button" className="button flow-tool" disabled={disabled && !activeKind} aria-pressed={!activeKind} onClick={onMove}>
      <MousePointer2 size={16} /> Выбор
    </button>
    <button type="button" className="button flow-tool" disabled={disabled || !hasNodes} onClick={onArrange}>
      <LayoutGrid size={16} aria-hidden="true" /> Авторасстановка
    </button>
    <div className="flow-zoom-tools" role="group" aria-label="Масштаб схемы">
      <button type="button" className="button flow-tool" title="Уменьшить масштаб" aria-label="Уменьшить масштаб" onClick={onZoomOut}><ZoomOut size={17} /></button>
      <span className="vsm-zoom-value" aria-label={`Масштаб ${zoom}%`}>{zoom}%</span>
      <button type="button" className="button flow-tool" title="Увеличить масштаб" aria-label="Увеличить масштаб" onClick={onZoomIn}><ZoomIn size={17} /></button>
      <button type="button" className="button flow-tool" title="Показать всю схему" aria-label="Показать всю схему" onClick={onFit}><Scan size={17} /></button>
    </div>
    {processMaps && <button type="button" className="button flow-tool" aria-controls={processMaps.id}
      onClick={() => {
        const maps = document.getElementById(processMaps.id)
        maps?.scrollIntoView({ block: 'start' })
        maps?.focus({ preventScroll: true })
      }}><GitBranch size={16} aria-hidden="true" /> Маршруты ({processMaps.count})</button>}
    <button type="button" className="button flow-tool vsm-expand-tool" onClick={onExpand}>
      {expanded ? <Minimize size={17} /> : <Maximize size={17} />} {expanded ? 'Свернуть' : 'На весь экран'}
    </button>
  </div>
}
