// Turns recorded positions into movement that can be asked for at any moment, in any order.
import { along, apart, freeSpot, outOfCage, placesOf, roundTables, span, walkway, waysOf } from '../../public/paths.js'

const unit = (dx, dy) => { const l = Math.hypot(dx, dy) || 1; return [dx / l, dy / l] }
// steps: for every moment, each person as [x, y, job, orders on the cart, side of the shelf they work at]. scale: how large people are drawn. desks: where packers stand.
// stations: the work stations, where nobody waits either.
export function track(steps, map, scale, desks, stations) {
  const { lane, u } = map, way = roundTables(waysOf(map), desks), [px, py] = placesOf(map).PACK, front = lane + 20 * u
  const gap = 11 * scale, depth = lane + 165 * u, inside = (p) => ({ x: p.x, y: Math.min(depth - 6 * u, Math.max(lane + 46 * u, p.y)) })
  const packs = ([x, y, type]) => type === 'pack' && Math.abs(x - px * u) < 100 * u && Math.abs(y - lane - py * u) < 30 * u
  const spots = [], tables = []
  for (const [s, people] of steps.entries()) {
    const now = s ? [...spots[s - 1]] : [], before = tables[s - 1] ?? [], at = people.map((p, i) => (packs(p) ? before[i] ?? -1 : null))
    at.forEach((d, i) => { if (d === -1) { const free = desks.findIndex((_, k) => !at.includes(k)); at[i] = free < 0 ? null : free } })
    people.forEach(([x, y, type], i) => {
      const rests = type === 'idle' || type === 'break', keepOut = (p) => (rests ? outOfCage(map, p, gap / 2) : p)
      if (at[i] !== null) { now[i] = desks[at[i]]; return }
      if (s && steps[s - 1][i][0] === x && steps[s - 1][i][1] === y && (before[i] ?? null) === null && keepOut(now[i]) === now[i]) return
      now[i] = y > front ? freeSpot({ x, y }, [...desks, ...stations, ...now.filter((p, j) => p && j !== i && p.y > front)], gap, (p) => keepOut(inside(p))) : { x, y }
    })
    spots.push(now); tables.push(at)
  }
  const legs = spots.slice(1).map((now, s) => now.map((to, i) => { const path = walkway(spots[s][i], to, way); return { path, far: span(path) } })), walked = [spots[0].map(() => 0)]
  legs.forEach((l, s) => walked.push(l.map((leg, i) => walked[s][i] + leg.far)))
  const last = legs.length
  // Which way a trolley was left pointing: the way its picker last walked.
  const left = [], end = (leg) => { const p = along(leg.path, 0.999); return unit(p.dx, p.dy) }
  legs.forEach((l, s) => left.push(l.map((leg, i) => (leg.far > 1 ? end(leg) : left[s - 1]?.[i] ?? [0, 1]))))
  const at = (t, i) => {
    const s = Math.min(last - 1, Math.max(0, Math.floor(t))), k = Math.min(1, Math.max(0, t - s)), leg = legs[s][i], p = along(leg.path, k), moves = leg.far > 1, [, , type, cart, side] = steps[s][i]
    const parked = [1, 2, 3].some((n) => (tables[s + n]?.[i] ?? null) !== null) // the trolley stays in front of the tables, the last steps are with a carton in hand
    const head = moves && (p.dx || p.dy) ? unit(p.dx, p.dy) : left[s][i]
    const faces = moves ? head : tables[s][i] !== null ? [0, -1] : side ? [side, 0] : cart ? head : unit(Math.sin(i * 2.4), Math.cos(i * 2.4))
    return { x: p.x, y: p.y, moves, way: faces, head, side, far: walked[s][i] + leg.far * k, type, cart: parked ? 0 : cart, hands: parked && cart > 0 }
  }
  return (t, i) => { // people turn and start walking over a moment, not in an instant
    const near = [-0.24, -0.12, 0, 0.12, 0.24].map((d) => at(Math.min(last, Math.max(0, t + d)), i)), now = near[2], turned = (k) => Math.atan2(near.reduce((a, n) => a + n[k][0], 0), near.reduce((a, n) => a + n[k][1], 0))
    return { ...now, turn: turned('way'), heading: turned('head'), walk: near.filter((n) => n.moves).length / 5 }
  }
}
// Where the whole crew is drawn: beside the shelf or on the right of the aisle, and nobody in anybody else. hall: X, Z, K and blocks of the building.
// It averages a short while, so whoever makes room steps aside instead of jumping.
export function placed(where, count, t, hall, lane, during = 0.36) {
  const times = during ? [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1].map((k) => t + k * during) : [t], all = times.map((at) => settled(Array.from({ length: count }, (_, i) => where(at, i)), hall, lane)), mean = (i, k) => all.reduce((a, p) => a + p[i][k], 0) / all.length
  return Array.from({ length: count }, (_, i) => ({ x: mean(i, 'x'), z: mean(i, 'z') }))
}
function settled(crew, hall, lane) {
  const close = crew.map((p) => {
    const aisle = Math.min(1, Math.max(0, (lane - p.y) / 20)) * hall.K, right = p.walk * 0.42 * aisle
    return { x: hall.X(p.x) - Math.cos(p.heading) * right + p.side * (1 - p.walk) * 0.5 * aisle, z: hall.Z(p.y) + Math.sin(p.heading) * right, heading: p.heading, cart: p.cart > 0 }
  })
  return apart(close, hall.blocks, hall.K)
}
