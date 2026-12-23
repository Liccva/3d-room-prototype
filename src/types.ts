export type Vec3 = [number, number, number]

export interface DiagramPosition { x: number; y: number }
export interface DiagramNodePosition extends DiagramPosition { width?: number; height?: number }
export type DiagramPositions = Record<string, DiagramNodePosition>
export type DiagramRoutes = Record<string, { points: DiagramPosition[] }>

export interface ArrowGeometry {
  source: DiagramPosition
  target: DiagramPosition
  sourceId?: string
  targetId?: string
  waypoints?: DiagramPosition[]
}

export interface CameraPose {
  position: Vec3
  target: Vec3
}

export interface Pick {
  position: Vec3
  camera: CameraPose
}

export interface FlowNode {
  id: string
  title: string
  number?: number
  node_type?: NodeType | 'room'
  origin?: 'room' | 'point' | 'entity' | 'boundary' | 'unassigned'
  room_name?: string | null
  room_id?: string | null
  metrics?: OperationMetrics
  timeline?: TimelineStep[]
}

export interface TimelineStep {
  title: string
  waiting_minutes: number | null
  processing_minutes: number | null
}

export interface Point extends Pick, FlowNode {
  number: number
  description: string
  node_type: NodeType
  practices?: ImprovementPractice[]
}

export type OperationMetrics = Partial<Record<MetricKey, number | null>>

export const metricDefinitions = {
  cycle_seconds: { label: 'Время цикла', short: 'Цикл (C/T)', unit: 'с', max: 1e9, step: 'any' },
  changeover_minutes: { label: 'Время переналадки', short: 'Переналадка', unit: 'мин', max: 1e9, step: 'any' },
  output_hour: { label: 'Производительность', short: 'Выпуск', unit: 'шт/ч', max: 1e9, step: 'any' },
  operators: { label: 'Количество сотрудников', short: 'Сотрудники', unit: 'чел.', max: 1000000, step: '1' },
  waiting_minutes: { label: 'Время ожидания', short: 'Ожидание', unit: 'мин', max: 1e9, step: 'any' },
  inventory_units: { label: 'Запас', short: 'Запас', unit: 'шт.', max: 1e9, step: 'any' },
  uptime_percent: { label: 'Доступность оборудования', short: 'Доступность', unit: '%', max: 100, step: 'any' },
  scrap_percent: { label: 'Доля брака', short: 'Брак', unit: '%', max: 100, step: 'any' },
  cost_per_unit: { label: 'Стоимость на единицу', short: 'Стоимость', unit: '₽/шт.', max: 1e9, step: 'any' },
  takt_seconds: { label: 'Время такта', short: 'Такт', unit: 'с', max: 1e9, step: 'any' },
  demand_per_day: { label: 'Спрос в сутки', short: 'Спрос', unit: 'шт./сут.', max: 1e9, step: 'any' },
} as const

export type MetricKey = keyof typeof metricDefinitions

export function metricEntries(metrics?: OperationMetrics) {
  return (Object.keys(metricDefinitions) as MetricKey[]).flatMap((key) => {
    const value = metrics?.[key]
    return value == null ? [] : [{ key, value, ...metricDefinitions[key] }]
  })
}

export interface ImprovementPractice {
  title: string
  description: string
  result: string
}

export interface PointMedia {
  id: string
  filename: string
  content_type: string
  size: number
  url: string
}

export type NodeType = 'process' | 'external' | 'store' | 'supplier' | 'customer' | 'inventory'
  | 'production_control' | 'supermarket' | 'kaizen' | 'timeline'

export const nodeNotation = {
  process: 'Операция',
  supplier: 'Поставщик',
  customer: 'Потребитель',
  inventory: 'Запас / склад',
  supermarket: 'Супермаркет',
  production_control: 'Управление производством',
  external: 'Подразделение / управление',
  store: 'Информационная система',
  kaizen: 'Кайдзен',
  timeline: 'Временная шкала',
} satisfies Record<NodeType, string>

export function isAnnotation(kind?: FlowNode['node_type']) {
  return kind === 'kaizen' || kind === 'timeline'
}

export type FlowKind = 'material' | 'information'

export const flowBoundaries = {
  input: { id: 'dfd-input', title: 'Вход', origin: 'boundary' },
  output: { id: 'dfd-output', title: 'Выход', origin: 'boundary' },
} as const satisfies Record<'input' | 'output', FlowNode>

export const unassignedFlowEnd = 'dfd-unassigned-'

export interface FlowInput {
  source_id: string
  target_id: string
  kind: FlowKind
  label: string
  notation?: FlowNotation | null
  metrics?: FlowMetric[]
}

export interface FlowMetric {
  name: string
  value: string
  unit: string
}

export interface Flow extends FlowInput {
  id: string
  room_id?: string
}

export const flowNotation = {
  material: { label: 'Материальный', color: '#176a63', sceneColor: '#61c5ff', dashed: false },
  information: { label: 'Информационный', color: '#4568a0', sceneColor: '#f5cb6b', dashed: true },
} satisfies Record<FlowKind, { label: string; color: string; sceneColor: string; dashed: boolean }>

export const arrowNotation = {
  transfer: { kind: 'material', label: 'Передача', width: 3 },
  push: { kind: 'material', label: 'Выталкивание (Push)', width: 5, dash: '8 5' },
  pull: { kind: 'material', label: 'Вытягивание (Pull)', width: 2.5 },
  fifo: { kind: 'material', label: 'Очередь FIFO', width: 7 },
  shipment: { kind: 'material', label: 'Перевозка', width: 7 },
  manual: { kind: 'information', label: 'Ручная информация', width: 1.6 },
  electronic: { kind: 'information', label: 'Электронная информация', width: 1.6 },
  kanban: { kind: 'information', label: 'Сигнал канбан', width: 1.6, dash: '4 4' },
} as const satisfies Record<string, { kind: FlowKind; label: string; width: number; dash?: string }>

export type FlowNotation = keyof typeof arrowNotation
export const defaultArrowNotation = { material: 'transfer', information: 'manual' } as const

export function formatFlowMetric({ name, value, unit }: FlowMetric) {
  return `${name}: ${[value, unit].filter(Boolean).join(' ')}`
}

export interface Model {
  id: string
  filename: string
  size: number
  created_at: string
  url: string
  start_camera?: CameraPose | null
  preview_url: string | null
}

export interface PhotoBuild {
  state: 'queued' | 'running' | 'ready' | 'completed' | 'candidate' | 'failed'
  error: string | null
  log_url: string | null
  candidate_url: string | null
}

export interface PhotoSet {
  id: string
  filename: string
  photo_count: number
  ab_m: number
  ac_m: number
  created_at: string
  url: string
  build_enabled: boolean
  build: PhotoBuild | null
}

export interface RoomSummary {
  id: string
  name: string
  model: Model | null
  model_status?: 'ready' | 'building' | 'missing'
}

export interface Room extends RoomSummary {
  enterprise_id: string
  enterprise_name: string
}

export interface EnterpriseSummary {
  id: string
  name: string
  room_count: number
}

export interface Enterprise {
  id: string
  name: string
  rooms: RoomSummary[]
}
