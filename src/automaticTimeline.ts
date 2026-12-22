import type { Flow, FlowMetric, FlowNode, TimelineStep } from './types'

const transferNames = ['перенос', 'время переноса', 'время передачи', 'время перемещения', 'время транспортировки']
const waitingNames = ['ожидание', 'время ожидания']
const batchNames = ['партия', 'размер партии']
const minutesPerUnit: Record<string, number> = {
  'с': 1 / 60, 'сек': 1 / 60, 'мин': 1, 'ч': 60, 'час': 60, 'сут': 1440, 'дн': 1440,
}
const countUnits = new Set(['', 'шт', 'ед', 'компл', 'комплект', 'комплектов'])

function metricNamed(flow: Flow, names: string[]) {
  return (flow.metrics ?? []).filter(({ name }) => names.includes(name.trim().toLowerCase()))
}

function unitOf(metric: FlowMetric) {
  return metric.unit.trim().toLowerCase().replace(/\./g, '')
}

function numericValue({ value }: FlowMetric) {
  const text = value.trim().replace(/[\s\u202f]+/g, '').replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(text)) return null
  const number = Number(text)
  return Number.isFinite(number) ? number : null
}

function duration(metrics: FlowMetric[]) {
  if (metrics.length !== 1) return null
  const [metric] = metrics
  const value = numericValue(metric)
  const unit = unitOf(metric)
  const factor = Object.prototype.hasOwnProperty.call(minutesPerUnit, unit) ? minutesPerUnit[unit] : undefined
  return value === null || factor === undefined ? null : value * factor
}

function isOperation(node: FlowNode) {
  return node.node_type === 'process' || node.node_type === 'room'
}

export function automaticTimeline(nodes: FlowNode[], flows: Flow[], includeEmpty = false) {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const material = flows.filter((flow) => flow.kind === 'material')
  const incoming = new Set<string>()
  const outgoing = new Map<string, Flow>()
  for (const flow of material) {
    const source = byId.get(flow.source_id)
    const target = byId.get(flow.target_id)
    if (!source || !target || source.origin === 'unassigned' || target.origin === 'unassigned'
      || outgoing.has(flow.source_id) || incoming.has(flow.target_id)) return null
    outgoing.set(flow.source_id, flow)
    incoming.add(flow.target_id)
  }
  const starts = [...outgoing.keys()].filter((id) => !incoming.has(id))
  if (starts.length !== 1) return null

  const path = [byId.get(starts[0])!]
  const transfers: Flow[] = []
  for (let flow = outgoing.get(starts[0]); flow; flow = outgoing.get(flow.target_id)) {
    path.push(byId.get(flow.target_id)!)
    transfers.push(flow)
  }
  if (transfers.length !== material.length) return null
  const firstOperation = path.findIndex(isOperation)
  if (firstOperation < 0 && !includeEmpty) return null
  // Inventory preceding the first operation marks the start of this process. Its replenishment is upstream.
  const preceding = path[firstOperation - 1]
  const start = preceding?.node_type === 'inventory' || preceding?.node_type === 'supermarket' ? firstOperation - 1 : 0
  const batchByFlow = new Map<string, number | null>()
  for (const flow of transfers.slice(start)) {
    const metrics = metricNamed(flow, batchNames)
    if (!metrics.length) continue
    const quantities = metrics.map((metric) => countUnits.has(unitOf(metric)) ? numericValue(metric) : null)
    const [first] = quantities
    batchByFlow.set(flow.id, first !== null && Number.isSafeInteger(first) && first > 0
      && quantities.every((quantity) => quantity === first) ? first : null)
  }
  const declared = [...new Set(batchByFlow.values())]
  const batch = declared.length > 1 ? null : declared.length === 1 ? declared[0] : 1
  let stageBatch = batchByFlow.size ? batchByFlow.values().next().value ?? null : 1

  const steps: TimelineStep[] = []
  let partial = declared.includes(null)
  let waiting: number | null = null
  let hasMeasurement = false
  function addDelay(value: number | null | undefined) {
    if (value == null) return
    hasMeasurement = true
    waiting = (waiting ?? 0) + value
  }

  path.slice(start).forEach((node, offset) => {
    const index = start + offset
    const flow = offset === 0 ? undefined : transfers[index - 1]
    if (flow) {
      if (batchByFlow.has(flow.id)) stageBatch = batchByFlow.get(flow.id) ?? null
      const travel = duration(metricNamed(flow, transferNames))
      const queueMetrics = metricNamed(flow, waitingNames)
      const queue = duration(queueMetrics)
      if (travel === null || (queue === null && (queueMetrics.length > 0 || flow.notation === 'fifo' && node.metrics?.waiting_minutes == null))) partial = true
      addDelay(travel)
      addDelay(queue)
    }
    if (offset > 0 || isOperation(node)) addDelay(node.metrics?.waiting_minutes)
    if (offset > 0 && (node.node_type === 'inventory' || node.node_type === 'supermarket')
      && node.metrics?.waiting_minutes == null) partial = true
    if (isOperation(node)) {
      const cycle = node.metrics?.cycle_seconds
      if (cycle == null || stageBatch === null) partial = true
      else hasMeasurement = true
      steps.push({ title: node.title, waiting_minutes: offset === 0 ? waiting ?? 0 : waiting,
        processing_minutes: cycle == null || stageBatch === null ? null : cycle * stageBatch / 60 })
      waiting = null
    } else if (index === path.length - 1) {
      steps.push({ title: node.node_type === 'customer' ? 'Выдача' : node.title, waiting_minutes: waiting, processing_minutes: 0 })
    }
  })
  if (!hasMeasurement && !includeEmpty) return null

  return { steps, partial, batch, start: path[start].title, end: path[path.length - 1].title,
    nodeIds: path.slice(start).map((node) => node.id) }
}
