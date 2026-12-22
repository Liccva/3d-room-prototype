import { arrowNotation, isAnnotation, nodeNotation } from './types'
import type { FlowNotation, NodeType } from './types'
import { VsmArrowGlyph } from './VsmArrowGlyph'

export const VSM_SHAPE_TRANSFER = 'application/x-room3d-vsm-shape'
export const VSM_ARROW_TRANSFER = 'application/x-room3d-vsm-arrow'
const shortShapeLabels: Partial<Record<NodeType, string>> = {
  production_control: 'Планирование',
  external: 'Подразделение',
  store: 'ИТ-система',
  timeline: 'Шкала вручную',
}

export function isVsmArrow(value: string): value is FlowNotation {
  return Object.prototype.hasOwnProperty.call(arrowNotation, value)
}

export function isVsmShape(value: string): value is NodeType {
  return Object.prototype.hasOwnProperty.call(nodeNotation, value)
}

export function VsmShape({ kind }: { kind: NodeType }) {
  return <svg className={`vsm-symbol vsm-symbol-${kind}`} viewBox="0 0 48 34" aria-hidden="true"
    fill="var(--symbol-fill, white)" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
    {kind === 'inventory' && <>
      <path d="M24 3 44 31H4Z" /><text x="24" y="26" textAnchor="middle" fill="currentColor" stroke="none" fontSize="16" fontWeight="700">I</text>
    </>}
    {(kind === 'supplier' || kind === 'customer') && <path d="M4 30V15L17 5v10L30 5v10L44 5v25Z" />}
    {kind === 'process' && <><rect x="5" y="5" width="38" height="24" /><path d="M5 14H43" /></>}
    {kind === 'external' && <><rect x="5" y="5" width="38" height="24" /><path d="M14 14H34M14 21H30" /></>}
    {kind === 'store' && <><rect x="5" y="5" width="38" height="24" /><path d="M14 13h20v9H14Z M20 25h8" /></>}
    {kind === 'production_control' && <><rect x="5" y="5" width="38" height="24" /><path d="m12 14 2 2 4-5m-6 11 2 2 4-5m5-5h13m-13 8h13" fill="none" /></>}
    {kind === 'supermarket' && <path d="M8 4v26h31v-7H17v-5h22v-7H17V4Z" />}
    {kind === 'kaizen' && <path d="m24 2 4 8 10-6-1 9 9 1-6 5 6 5-10 1 2 7-10-5-4 6-4-6-10 5 2-7-10-1 6-5-6-5 9-1-1-9 10 6Z" />}
    {kind === 'timeline' && <path d="M4 9h9v16h9V9h8v16h9V9h5" fill="none" />}
  </svg>
}

export function VsmShapePicker({ selected, disabled, draggable = false, annotations = false, onSelect }: {
  selected?: NodeType
  disabled?: boolean
  draggable?: boolean
  annotations?: boolean
  onSelect: (kind: NodeType) => void
}) {
  return <div className="vsm-shape-picker" role="group" aria-label="Формы объектов VSM">
    {(Object.keys(nodeNotation) as NodeType[]).filter((kind) => annotations || !isAnnotation(kind)).map((kind) => <button key={kind} type="button"
      className="vsm-shape-choice" disabled={disabled} draggable={draggable && !disabled}
      aria-label={nodeNotation[kind]}
      aria-pressed={selected === undefined ? undefined : selected === kind}
      title={draggable ? `Добавить или перетащить: ${nodeNotation[kind]}` : nodeNotation[kind]}
      onClick={() => onSelect(kind)} onDragStart={(event) => {
        if (!draggable || disabled) { event.preventDefault(); return }
        event.dataTransfer.setData(VSM_SHAPE_TRANSFER, kind)
        event.dataTransfer.effectAllowed = 'copy'
      }}>
      <VsmShape kind={kind} /><span>{shortShapeLabels[kind] ?? nodeNotation[kind]}</span>
    </button>)}
  </div>
}

export function VsmArrowPicker({ selected, disabled, onSelect }: {
  selected?: FlowNotation
  disabled?: boolean
  onSelect: (notation: FlowNotation) => void
}) {
  return <div className="vsm-shape-picker" role="group" aria-label="Стрелки VSM">
    {(Object.keys(arrowNotation) as FlowNotation[]).map((kind) => {
      const notation = arrowNotation[kind]
      return <button key={kind} type="button" className="vsm-shape-choice vsm-arrow-choice"
        disabled={disabled} draggable={!disabled} aria-pressed={kind === selected}
        title={`Добавить или перетащить: ${notation.label}`}
        onClick={() => onSelect(kind)} onDragStart={(event) => {
          if (disabled) { event.preventDefault(); return }
          event.dataTransfer.setData(VSM_ARROW_TRANSFER, kind)
          event.dataTransfer.effectAllowed = 'copy'
        }}>
        <svg viewBox="0 0 46 24" width="46" height="24" aria-hidden="true">
          <VsmArrowGlyph notation={kind} points={[{ x: 2, y: 12 }, { x: 44, y: 12 }]} />
        </svg><span>{notation.label}</span>
      </button>
    })}
  </div>
}
