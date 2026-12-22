import { VsmDiagram } from './VsmDiagram'
import { representativeFlow } from './processRoutes'
import type { ProcessRoutes } from './processRoutes'
import type { DiagramPositions, DiagramRoutes, Flow, FlowNode } from './types'

const positions: DiagramPositions = {}
const routes: DiagramRoutes = {}
const noop = () => {}

export function VsmProcessMaps({ id, data, selectedRoute, selectedFlow, selectedPointId, disabled, onFlowClick, onInspectFlow, onPointClick }: {
  id: string
  data: ProcessRoutes
  selectedRoute?: string
  selectedFlow?: Flow
  selectedPointId: string | null
  disabled: boolean
  onFlowClick: (flow: Flow, routeId: string) => void
  onInspectFlow?: (flow: Flow, routeId: string) => void
  onPointClick: (point: FlowNode) => void
}) {
  const frameLength = Math.max(...data.routes.map((route) => Math.max(route.pathIds.length, route.points.length - route.pathIds.length + 2)))
  return <section id={id} className="vsm-process-maps" aria-label="Параллельные схемы" tabIndex={-1}>
    <h3>Параллельные схемы</h3>
    {data.truncated && <p role="status">Показаны первые {data.routes.length} маршрута по порядку связей.</p>}
    {data.hasCycle && <p role="status">Участки с замкнутым материальным потоком пропущены при расчёте маршрутов.</p>}
    {data.routes.map((route) => {
      const active = selectedRoute === route.id
      const representative = representativeFlow(route, data.routes)
      const points = new Set(route.points.filter((point) => point.origin === 'point' || point.number !== undefined).map((point) => point.id))
      const sceneFlow = onInspectFlow && representativeFlow(route, data.routes,
        (flow) => points.has(flow.source_id) && points.has(flow.target_id))
      return <article key={route.id} className={`vsm-process-map${active ? ' vsm-process-map-active' : ''}`}>
        <div className="vsm-process-map-header">
          <h4><button type="button" className="button button-quiet" aria-pressed={active} disabled={disabled}
            onClick={() => { if (representative) onFlowClick(representative, route.id) }}>
            <span className="process-color" style={{ backgroundColor: route.color }} aria-hidden="true" />
            {route.label}
          </button></h4>
          {onInspectFlow && sceneFlow && <button type="button" className="button button-outline" disabled={disabled}
            onClick={() => onInspectFlow(sceneFlow, route.id)}>Показать маршрут в 3D</button>}
        </div>
        <VsmDiagram points={route.points} flows={route.flows} processPath={route.pathIds} processFrameLength={frameLength} positions={positions}
          routes={routes} editable={false} arrangeVersion={0} label={route.label}
          selectedPointId={selectedPointId} selectedFlow={active ? selectedFlow : undefined}
          onPointClick={onPointClick} onPointDoubleClick={onPointClick}
          onFlowClick={(flow) => onFlowClick(flow, route.id)} onFlowDoubleClick={(flow) => onFlowClick(flow, route.id)}
          onZoomChange={noop} onClearSelection={noop} onCreateConnection={noop} onPositionsChange={noop}
          onDropShape={noop} onDropArrow={noop} reconnectArrow={() => false} />
      </article>
    })}
  </section>
}
