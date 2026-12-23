import { useRef } from 'react'
import { Scan, ZoomIn, ZoomOut } from 'lucide-react'
import { VsmDiagram } from './VsmDiagram'
import type { VsmDiagramControls } from './VsmDiagram'
import { representativeFlow } from './processRoutes'
import type { ProcessRoutes } from './processRoutes'
import type { DiagramPositions, DiagramRoutes, Flow, FlowNode } from './types'

const positions: DiagramPositions = {}
const routes: DiagramRoutes = {}
const noop = () => {}

export function VsmProcessMaps({ data, selectedRoute, selectedFlow, selectedPointId, disabled, onFlowClick, onFlowDoubleClick,
  onInspectFlow, onPointClick, onPointDoubleClick, onClearSelection }: {
  data: ProcessRoutes
  selectedRoute?: string
  selectedFlow?: Flow
  selectedPointId: string | null
  disabled: boolean
  onFlowClick: (flow: Flow, routeId: string) => void
  onFlowDoubleClick: (flow: Flow, routeId: string) => void
  onInspectFlow?: (flow: Flow, routeId: string) => void
  onPointClick: (point: FlowNode) => void
  onPointDoubleClick: (point: FlowNode) => void
  onClearSelection: () => void
}) {
  const diagrams = useRef(new Map<string, VsmDiagramControls>())
  return <section className="vsm-process-maps" aria-label="Параллельные маршруты">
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
          <div className="flow-zoom-tools vsm-route-zoom" role="group" aria-label={`Масштаб · ${route.label}`}>
            <button type="button" className="button flow-tool" aria-label="Уменьшить масштаб" onClick={() => diagrams.current.get(route.id)?.zoomOut()}><ZoomOut size={15} /></button>
            <button type="button" className="button flow-tool" aria-label="Увеличить масштаб" onClick={() => diagrams.current.get(route.id)?.zoomIn()}><ZoomIn size={15} /></button>
            <button type="button" className="button flow-tool" aria-label="Показать весь маршрут" onClick={() => diagrams.current.get(route.id)?.fit()}><Scan size={15} /></button>
          </div>
        </div>
        <VsmDiagram ref={(control) => {
          if (control) diagrams.current.set(route.id, control)
          else diagrams.current.delete(route.id)
        }} points={route.points} flows={route.flows} processPath={route.pathIds} positions={positions}
          routes={routes} editable={false} arrangeVersion={0} label={route.label}
          selectedPointId={selectedPointId} selectedFlow={active ? selectedFlow : undefined}
          onPointClick={onPointClick} onPointDoubleClick={onPointDoubleClick}
          onFlowClick={(flow) => onFlowClick(flow, route.id)} onFlowDoubleClick={(flow) => onFlowDoubleClick(flow, route.id)}
          onZoomChange={noop} onClearSelection={onClearSelection} onCreateConnection={noop} onPositionsChange={noop}
          onDropShape={noop} onDropArrow={noop} reconnectArrow={() => false} />
      </article>
    })}
  </section>
}
