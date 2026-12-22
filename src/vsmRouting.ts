import type { ArrowGeometry, DiagramPosition } from './types'

const PORT_LENGTH = 24

function same(first: DiagramPosition, second: DiagramPosition) {
  return first.x === second.x && first.y === second.y
}

function horizontal(first: DiagramPosition, second: DiagramPosition) {
  return first.y === second.y
}

export function simplifyRoute(points: DiagramPosition[]) {
  const result: DiagramPosition[] = []
  for (const point of points) {
    if (result.length && same(result[result.length - 1], point)) continue
    while (result.length >= 2) {
      const first = result[result.length - 2]
      const middle = result[result.length - 1]
      const collinear = first.x === middle.x && middle.x === point.x
        && (middle.y - first.y) * (point.y - middle.y) >= 0
        || first.y === middle.y && middle.y === point.y
        && (middle.x - first.x) * (point.x - middle.x) >= 0
      if (!collinear) break
      result.pop()
    }
    result.push(point)
  }
  return result
}

export function orthogonalize(points: DiagramPosition[]) {
  if (!points.length) return []
  const result = [points[0]]
  for (const point of points.slice(1)) {
    const previous = result[result.length - 1]
    if (same(previous, point)) continue
    if (previous.x !== point.x && previous.y !== point.y) {
      const last = result[result.length - 2]
      result.push(last && horizontal(last, previous)
        ? { x: previous.x, y: point.y } : { x: point.x, y: previous.y })
    }
    result.push(point)
  }
  return simplifyRoute(result)
}

export function arrowPoints(geometry: ArrowGeometry): DiagramPosition[] {
  const { source, target } = geometry
  if (!geometry.waypoints?.length) {
    if ((geometry.sourceId || geometry.targetId) && target.x - source.x < 2 * PORT_LENGTH) {
      const above = Math.min(source.y, target.y) - 48
      return simplifyRoute([source, { x: source.x + PORT_LENGTH, y: source.y }, { x: source.x + PORT_LENGTH, y: above },
        { x: target.x - PORT_LENGTH, y: above }, { x: target.x - PORT_LENGTH, y: target.y }, target])
    }
    const middle = (source.x + target.x) / 2
    return simplifyRoute([source, { x: middle, y: source.y }, { x: middle, y: target.y }, target])
  }
  const guide = [source, ...geometry.waypoints, target]
  const first = guide[1]
  if (geometry.sourceId && (first.y !== source.y || first.x <= source.x)) {
    guide.splice(1, 0, { x: source.x + PORT_LENGTH, y: source.y })
  }
  const last = guide[guide.length - 2]
  if (geometry.targetId && (last.y !== target.y || last.x >= target.x)) {
    guide.splice(guide.length - 1, 0, { x: target.x - PORT_LENGTH, y: target.y })
  }
  return orthogonalize(guide)
}

export function pathFromPoints(points: DiagramPosition[]) {
  return points.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ')
}

export function segmentMiddle(first: DiagramPosition, second: DiagramPosition) {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 }
}

export function routeMiddle(points: DiagramPosition[]) {
  const lengths = points.slice(1).map((point, index) => Math.hypot(point.x - points[index].x, point.y - points[index].y))
  let distance = lengths.reduce((sum, length) => sum + length, 0) / 2
  for (let index = 0; index < lengths.length; index += 1) {
    const length = lengths[index]
    if (length && distance <= length) {
      const first = points[index]
      const second = points[index + 1]
      return { x: first.x + (second.x - first.x) * distance / length, y: first.y + (second.y - first.y) * distance / length }
    }
    distance -= length
  }
  return points[0] ?? { x: 0, y: 0 }
}

export function nearestSegment(points: DiagramPosition[], point: DiagramPosition) {
  let best = 0
  let distance = Infinity
  for (let index = 0; index + 1 < points.length; index += 1) {
    const first = points[index]
    const second = points[index + 1]
    const x = Math.max(Math.min(first.x, second.x), Math.min(Math.max(first.x, second.x), point.x))
    const y = Math.max(Math.min(first.y, second.y), Math.min(Math.max(first.y, second.y), point.y))
    const candidate = Math.hypot(point.x - x, point.y - y)
    if (candidate < distance) { distance = candidate; best = index }
  }
  return best
}

export function moveCorner(points: DiagramPosition[], index: number, point: DiagramPosition) {
  const result = points.map((item) => ({ ...item }))
  if (index <= 0 || index >= result.length - 1) return result
  const previous = result[index - 1]
  const next = result[index + 1]
  const corner = { ...point }
  const before = horizontal(points[index - 1], points[index]) ? 'y' : 'x'
  const after = horizontal(points[index], points[index + 1]) ? 'y' : 'x'
  const replacement: DiagramPosition[] = []
  // Keep the ports attached, but allow a corner next to either port to move
  // in both directions by inserting the additional elbow it needs.
  if (index === 1) {
    if (previous[before] !== corner[before]) replacement.push({ ...corner, [before]: previous[before] })
  } else previous[before] = corner[before]
  replacement.push(corner)
  if (index === result.length - 2) {
    if (next[after] !== corner[after]) replacement.push({ ...corner, [after]: next[after] })
  } else next[after] = corner[after]
  result.splice(index, 1, ...replacement)
  return simplifyRoute(result)
}

export function moveSegment(points: DiagramPosition[], index: number, delta: DiagramPosition, detour: boolean) {
  const result = points.map((point) => ({ ...point }))
  const first = result[index]
  const second = result[index + 1]
  if (!first || !second) return result
  const axis = horizontal(first, second) ? 'y' : 'x'
  if (detour || index === 0 || index === points.length - 2) {
    const split = (fraction: number) => ({ x: first.x + (second.x - first.x) * fraction, y: first.y + (second.y - first.y) * fraction })
    const entry = split(0.25)
    const exit = split(0.75)
    const raisedEntry = { ...entry, [axis]: entry[axis] + delta[axis] }
    const raisedExit = { ...exit, [axis]: exit[axis] + delta[axis] }
    result.splice(index + 1, 0, entry, raisedEntry, raisedExit, exit)
  } else {
    first[axis] += delta[axis]
    second[axis] += delta[axis]
  }
  return result
}

export function removeCorner(points: DiagramPosition[], index: number) {
  const result = [...points]
  if (index <= 0 || index >= result.length - 1) return result
  if (index + 1 < result.length - 1) result.splice(index, 2)
  else if (index > 1) result.splice(index - 1, 2)
  else result.splice(index, 1)
  return orthogonalize(result)
}
