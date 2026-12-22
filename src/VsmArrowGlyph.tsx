import { useId } from 'react'
import { arrowNotation, flowNotation, formatFlowMetric } from './types'
import type { DiagramPosition, FlowInput, FlowNotation } from './types'
import { pathFromPoints } from './vsmRouting'

export function VsmArrowGlyph({ notation, points, path, anchor }: {
  notation: FlowNotation
  points: DiagramPosition[]
  path?: string
  anchor?: DiagramPosition
}) {
  const marker = useId()
  const style = arrowNotation[notation]
  const color = flowNotation[style.kind].color
  const outlined = notation === 'shipment' || notation === 'fifo'
  const symbolWidth = notation === 'fifo' ? 34 : notation === 'shipment' ? 26 : 22
  let segment = 0
  let length = 0
  let bestScore = -Infinity
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1]
    const to = points[index]
    const distance = Math.hypot(to.x - from.x, to.y - from.y)
    const score = anchor && distance >= symbolWidth
      ? 1 / (1 + Math.hypot((from.x + to.x) / 2 - anchor.x, (from.y + to.y) / 2 - anchor.y))
      : anchor ? -1 / (1 + distance) : distance
    if (score > bestScore) { segment = index - 1; length = distance; bestScore = score }
  }
  const start = points[segment]
  const end = points[segment + 1] ?? start
  const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }
  let line = path ?? pathFromPoints(points)
  if (notation === 'electronic' && length >= 22) {
    const dx = (end.x - start.x) / length
    const dy = (end.y - start.y) / length
    const offset = (along: number, across: number) => ({
      x: middle.x + dx * along - dy * across, y: middle.y + dy * along + dx * across,
    })
    line = pathFromPoints([...points.slice(0, segment + 1), offset(-10, 0), offset(1, -6),
      offset(-1, 6), offset(10, 0), ...points.slice(segment + 1)])
  }
  return <g aria-hidden="true" pointerEvents="none">
    <defs><marker id={marker} markerUnits="userSpaceOnUse" markerWidth="14" markerHeight="16"
      refX="13" refY="8" orient="auto">
      <path d="M1 3 L12 8 L1 13 Z" fill={outlined ? '#fff' : color} stroke={color} strokeWidth="1.5" />
    </marker></defs>
    <path d={line} fill="none" stroke={color} strokeWidth={style.width} strokeLinejoin="round"
      strokeDasharray={'dash' in style ? style.dash : undefined} markerEnd={outlined ? undefined : `url(#${marker})`} />
    {outlined && <path d={line} fill="none" stroke="#fff" strokeWidth="4" strokeLinejoin="round" markerEnd={`url(#${marker})`} />}
    {notation === 'fifo' && length >= 34 && <g transform={`translate(${middle.x} ${middle.y})`}>
      <rect x="-15" y="-7" width="30" height="14" fill="#fff" stroke={color} />
      <text textAnchor="middle" dominantBaseline="central" fontWeight="700" fontSize="9" fill={color}>FIFO</text>
    </g>}
    {notation === 'shipment' && length >= 26 && <g transform={`translate(${middle.x} ${middle.y})`}
      fill="#fff" stroke={color} strokeWidth="1.5">
      <path d="M-11 4V-6H3v3h4l4 4v3Z M3 -3v7" /><circle cx="-6" cy="5" r="2" /><circle cx="7" cy="5" r="2" />
    </g>}
    {notation === 'pull' && length >= 22 && <g transform={`translate(${middle.x} ${middle.y})`}>
      <circle r="9" fill="#fff" />
      <path d="M5-2A6 6 0 1 0 4 5 M1-2h5v-5" fill="none" stroke={color} strokeWidth="1.6" />
    </g>}
    {notation === 'kanban' && length >= 22 && <path transform={`translate(${middle.x} ${middle.y})`}
      d="M-8-6h10l6 5v7H-8Z M-4-1h5 M-4 2h8" fill="#fff" stroke={color} strokeWidth="1.2" />}
  </g>
}

export const FLOW_LABEL_LINE_HEIGHT = 16
export const FLOW_LABEL_OFFSET = 13

export function flowLabelLines(flow: Pick<FlowInput, 'label' | 'metrics'>, limit = Infinity) {
  return [flow.label.trim(), ...(flow.metrics ?? []).filter((metric) => metric.name.trim() && metric.value.trim())
    .map(formatFlowMetric)].filter(Boolean).map((line) => {
    const normalized = line.replace(/\s+/g, ' ')
    return normalized.length > limit ? `${normalized.slice(0, limit - 1)}…` : normalized
  })
}

export function VsmFlowLabel({ lines, x, y, color }: {
  lines: string[]
  x: number
  y: number
  color: string
}) {
  return <text x={x} y={y} textAnchor="middle" className="vsm-arrow-preview-label" fill={color} pointerEvents="none">
    {lines.map((line, index) => <tspan key={index} x={x} y={y - (lines.length - 1 - index) * FLOW_LABEL_LINE_HEIGHT}
      fontWeight={index === 0 ? 650 : 450}>{line}</tspan>)}
  </text>
}
