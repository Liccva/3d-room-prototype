import * as THREE from 'three'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import { flowNotation } from './types'
import type { Flow, Point, Vec3 } from './types'
import type { ProcessRoute } from './processRoutes'

export interface SceneFlow {
  id: string
  key: string
  routeId?: string
  sourceId: string
  targetId: string
  color: string
  line: Line2
  arrow: THREE.Mesh<THREE.ConeGeometry, THREE.MeshBasicMaterial>
  labelPosition: Vec3
}

const up = new THREE.Vector3(0, 1, 0)
const xAxis = new THREE.Vector3(1, 0, 0)

export function sceneFlowKey(flowId: string, routeId?: string) {
  return routeId ? `${flowId}:${routeId}` : flowId
}

export function makeSceneFlows(flows: Flow[], points: Point[], sceneScale: number, routes: ProcessRoute[]): SceneFlow[] {
  const pointsById = new Map(points.map((point) => [point.id, point]))
  const groups = new Map<string, { flow: Flow; route?: ProcessRoute }[]>()
  const routeMembership = new Map<string, ProcessRoute[]>()
  for (const route of routes) {
    for (const id of route.flowIds) {
      const membership = routeMembership.get(id)
      if (membership) membership.push(route)
      else routeMembership.set(id, [route])
    }
  }
  for (const flow of flows) {
    if (!pointsById.has(flow.source_id) || !pointsById.has(flow.target_id)) continue
    const key = [flow.source_id, flow.target_id].sort().join(':')
    const group = groups.get(key) ?? []
    const membership = routeMembership.get(flow.id)
    if (membership) membership.forEach((route) => group.push({ flow, route }))
    else group.push({ flow })
    groups.set(key, group)
  }

  const objects: SceneFlow[] = []
  for (const group of groups.values()) {
    for (const [index, { flow, route }] of group.entries()) {
      const source = pointsById.get(flow.source_id)
      const target = pointsById.get(flow.target_id)
      if (!source || !target) continue
      const start = new THREE.Vector3().fromArray(source.position)
      const end = new THREE.Vector3().fromArray(target.position)
      const spacing = sceneScale * 0.028
      start.y += spacing * 0.23
      end.y += spacing * 0.23
      if (start.distanceToSquared(end) < (spacing * 0.5) ** 2) {
        start.addScaledVector(xAxis, -spacing * 0.35)
        end.addScaledVector(xAxis, spacing * 0.35)
      }

      const direction = end.clone().sub(start)
      const distance = direction.length()
      const lane = index - (group.length - 1) / 2
      const side = direction.clone().cross(up)
      if (side.lengthSq() < 1e-12) side.copy(xAxis)
      side.normalize().multiplyScalar(flow.source_id < flow.target_id ? 1 : -1)
      const middle = start.clone().lerp(end, 0.5)
        .addScaledVector(side, lane * spacing * 2.4)
        .addScaledVector(up, Math.max(spacing * 1.6, distance * 0.24) + index * spacing * 0.85)
      const curve = new THREE.QuadraticBezierCurve3(start, middle, end)

      const notation = flowNotation[flow.kind]
      const color = route?.color ?? notation.sceneColor
      const geometry = new LineGeometry().setPositions(curve.getPoints(24).flatMap((point) => point.toArray()))
      const lineMaterial = new LineMaterial({
        color, linewidth: 2.8, dashed: notation.dashed,
        dashSize: spacing * 0.47, gapSize: spacing * 0.32,
        depthTest: false, depthWrite: false, toneMapped: false, transparent: true,
      })
      const line = new Line2(geometry, lineMaterial)
      line.computeLineDistances()
      line.renderOrder = 20
      const headLength = Math.min(distance * 0.24, spacing * 0.68)
      const arrow = new THREE.Mesh(new THREE.ConeGeometry(headLength * 0.43, headLength, 9),
        new THREE.MeshBasicMaterial({
          color, depthTest: false, depthWrite: false, toneMapped: false, transparent: true,
        }))
      arrow.position.copy(curve.getPoint(0.9))
      arrow.quaternion.setFromUnitVectors(up, curve.getTangent(0.9).normalize())
      arrow.renderOrder = 21
      const object = {
        id: flow.id, key: sceneFlowKey(flow.id, route?.id), routeId: route?.id,
        sourceId: flow.source_id, targetId: flow.target_id, color, line, arrow, labelPosition: curve.getPoint(0.5).toArray(),
      }
      line.userData.sceneFlow = object
      arrow.userData.sceneFlow = object
      objects.push(object)
    }
  }
  return objects
}

export function highlightSceneFlows(objects: SceneFlow[], selectedFlow: string | null, selectedPoint: string | null, selectedRoute?: string) {
  for (const object of objects) {
    const active = selectedRoute ? selectedRoute === object.routeId : selectedFlow ? selectedFlow === object.id
      : selectedPoint === object.sourceId || selectedPoint === object.targetId
    const primary = active && selectedFlow === object.id
    const opacity = (selectedRoute || selectedFlow || selectedPoint) && !active ? 0.22 : 1
    const color = active && !object.routeId ? '#ffdb83' : object.color
    object.line.material.linewidth = primary ? 6 : active ? 4.5 : 2.8
    object.line.material.color.set(color)
    object.line.material.opacity = opacity
    object.arrow.material.color.set(color)
    object.arrow.material.opacity = opacity
    object.line.renderOrder = active ? 22 : 20
    object.arrow.renderOrder = active ? 23 : 21
  }
}

export function disposeSceneFlows(objects: SceneFlow[]) {
  for (const object of objects) {
    object.line.removeFromParent()
    object.arrow.removeFromParent()
    object.line.geometry.dispose()
    object.line.material.dispose()
    object.arrow.geometry.dispose()
    object.arrow.material.dispose()
  }
}
