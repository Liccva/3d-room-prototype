import type { Flow, FlowNode } from './types'

const routeColors = ['#61c5ff', '#ff9c58', '#65db9e', '#d1a3ff', '#ff879e', '#e9cf67', '#59ded9', '#a9d45b']
const routeLimit = 24

export interface ProcessRoute {
  id: string
  label: string
  color: string
  points: FlowNode[]
  flows: Flow[]
  material: Flow[]
  flowIds: ReadonlySet<string>
  pathIds: string[]
}

export interface ProcessRoutes {
  routes: ProcessRoute[]
  hasCycle: boolean
  truncated: boolean
}

interface Path {
  flow: Flow
  previous: Path | undefined
}

export function buildProcessRoutes(nodes: FlowNode[], flows: Flow[]): ProcessRoutes {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const knownFlows = flows.filter((flow) => byId.has(flow.source_id) && byId.has(flow.target_id))
  const material = knownFlows.filter((flow) => flow.kind === 'material')
  const information = knownFlows.filter((flow) => flow.kind === 'information')
  const outgoing = new Map<string, Flow[]>()
  const inbound = new Map<string, number>()
  for (const flow of material) {
    const links = outgoing.get(flow.source_id)
    if (links) links.push(flow)
    else outgoing.set(flow.source_id, [flow])
    if (!inbound.has(flow.source_id)) inbound.set(flow.source_id, 0)
    inbound.set(flow.target_id, (inbound.get(flow.target_id) ?? 0) + 1)
  }

  const starts = [...inbound.keys()].filter((id) => inbound.get(id) === 0)
  const ordered = [...starts]
  for (const id of ordered) {
    for (const flow of outgoing.get(id) ?? []) {
      const remaining = inbound.get(flow.target_id)! - 1
      inbound.set(flow.target_id, remaining)
      if (remaining === 0) ordered.push(flow.target_id)
    }
  }
  const hasCycle = ordered.length < inbound.size
  const leadsToEnd = new Set<string>()
  for (const id of ordered.reverse()) {
    const links = outgoing.get(id)
    if (!links || links.some((flow) => leadsToEnd.has(flow.target_id))) leadsToEnd.add(id)
  }

  const informationAt = new Map<string, Flow[]>()
  for (const flow of information) {
    for (const id of [flow.source_id, flow.target_id]) {
      const links = informationAt.get(id)
      if (links) links.push(flow)
      else informationAt.set(id, [flow])
    }
  }
  const pending = starts.filter((id) => leadsToEnd.has(id)).reverse()
    .map((id): { id: string; path: Path | undefined } => ({ id, path: undefined }))
  const routes: ProcessRoute[] = []
  while (pending.length && routes.length < routeLimit) {
    const { id, path } = pending.pop()!
    const links = outgoing.get(id)
    if (links) {
      for (let index = links.length - 1; index >= 0; index--) {
        const flow = links[index]
        if (leadsToEnd.has(flow.target_id)) pending.push({ id: flow.target_id, path: { flow, previous: path } })
      }
      continue
    }
    if (!path) continue
    const orderedMaterial: Flow[] = []
    for (let entry: Path | undefined = path; entry; entry = entry.previous) orderedMaterial.push(entry.flow)
    orderedMaterial.reverse()
    const pathIds = [orderedMaterial[0].source_id, ...orderedMaterial.map((flow) => flow.target_id)]
    const pathSet = new Set(pathIds)
    const relevantNodes = new Set(pathIds)
    const relevantInfo = new Map<string, Flow>()
    for (const nodeId of relevantNodes) {
      for (const flow of informationAt.get(nodeId) ?? []) {
        const other = nodeId === flow.source_id ? flow.target_id : flow.source_id
        if (inbound.has(other) && !pathSet.has(other)) continue
        relevantInfo.set(flow.id, flow)
        relevantNodes.add(other)
      }
    }
    const forks = orderedMaterial.filter((flow) => (outgoing.get(flow.source_id)?.length ?? 0) > 1)
    const endpoint = byId.get(id)!
    const forkTarget = forks.length ? byId.get(forks[forks.length - 1].target_id) : undefined
    const index = routes.length
    const label = forkTarget && forkTarget.id !== id ? `${forkTarget.title} → ${endpoint.title}`
      : forkTarget?.title ?? `${byId.get(pathIds[0])!.title} → ${endpoint.title}`
    const routeFlows = [...orderedMaterial, ...relevantInfo.values()]
    routes.push({
      id: orderedMaterial.map((flow) => flow.id).join('/'),
      color: routeColors[index] ?? `hsl(${(index * 137.5) % 360}, 76%, ${index % 2 ? 65 : 76}%)`,
      label: `Маршрут ${index + 1} · ${label}`,
      points: [...relevantNodes].map((nodeId) => byId.get(nodeId)!),
      flows: routeFlows,
      material: orderedMaterial,
      flowIds: new Set(routeFlows.map((flow) => flow.id)),
      pathIds,
    })
  }
  return { routes, hasCycle, truncated: pending.length > 0 }
}

export function routeForFlow(routes: ProcessRoute[], flowId: string | undefined, preferred?: string | null) {
  if (!flowId) return undefined
  const candidates = routes.filter((route) => route.flowIds.has(flowId))
  return candidates.find((route) => route.id === preferred) ?? candidates[0]
}

export function representativeFlow(route: ProcessRoute, routes: ProcessRoute[], filter?: (flow: Flow) => boolean) {
  const links = filter ? route.material.filter(filter) : route.material
  return links.find((flow) => !routes.some((other) => other.id !== route.id && other.flowIds.has(flow.id))) ?? links[0]
}
