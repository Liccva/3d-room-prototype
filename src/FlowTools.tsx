import { GitBranch, LayoutGrid, Maximize, Minimize, MousePointer2, Scan, ZoomIn, ZoomOut } from 'lucide-react'
import type { FlowKind } from './types'

export function FlowTools({ disabled, hasNodes, activeKind, expanded, zoom, maps, onMove, onArrange, onFit, onZoomIn, onZoomOut, onExpand }: {
  disabled: boolean
  hasNodes: boolean
  activeKind: FlowKind | undefined
  expanded: boolean
  zoom: number
  maps?: { id: string; count: number; split: boolean; onChange: (split: boolean) => void }
  onMove: () => void
  onArrange: () => void
  onFit: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onExpand: () => void
}) {
  return <div className="flow-tools" role="group" aria-label="Инструменты схемы">
    {maps && <div className="flow-zoom-tools" role="group" aria-label="Отображение карты">
      <button type="button" className="button flow-tool" aria-controls={maps.id} aria-pressed={maps.split}
        disabled={disabled} onClick={() => maps.onChange(true)}><GitBranch size={16} aria-hidden="true" /> Маршруты ({maps.count})</button>
      <button type="button" className="button flow-tool" aria-controls={maps.id} aria-pressed={!maps.split}
        disabled={disabled} onClick={() => maps.onChange(false)}>Общая карта</button>
    </div>}
    {!maps?.split && <>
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
    </>}
    <button type="button" className="button flow-tool vsm-expand-tool" onClick={onExpand}>
      {expanded ? <Minimize size={17} /> : <Maximize size={17} />} {expanded ? 'Свернуть' : 'На весь экран'}
    </button>
  </div>
}
