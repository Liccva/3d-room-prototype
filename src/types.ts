export type Vec3 = [number, number, number]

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
}

export interface Point extends Pick, FlowNode {
  number: number
  description: string
  node_type: NodeType
}

export type NodeType = 'process' | 'external' | 'store'

export const nodeNotation = {
  process: 'Процесс',
  external: 'Внешняя сущность',
  store: 'Хранилище данных',
} satisfies Record<NodeType, string>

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
}

export interface Flow extends FlowInput {
  id: string
}

export const flowNotation = {
  material: { label: 'Материальный', color: '#135c8f', sceneColor: '#61c5ff', dashed: false },
  information: { label: 'Информационный', color: '#135c8f', sceneColor: '#61c5ff', dashed: true },
} satisfies Record<FlowKind, { label: string; color: string; sceneColor: string; dashed: boolean }>

export interface Model {
  id: string
  filename: string
  size: number
  created_at: string
  url: string
  preview_url: string | null
}

export interface PhotoSet {
  id: string
  filename: string
  photo_count: number
  ab_m: number
  ac_m: number
  created_at: string
  url: string
}

export interface RoomSummary {
  id: string
  name: string
  model: Model | null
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
