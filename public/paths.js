// The way between two spots, along the lines of `ways` (see waysOf), so nobody glides through a rack.
// With a yard, whoever goes to the doors goes round the packing tables: through a gate and along a second aisle.
export function walkway(a, b, { lane, rear, gates, road, outside, crossing = (p) => p.x }) {
  const from = crossing(a), to = crossing(b), out = outside?.(b), leaves = outside?.(a) !== out
  if (Math.abs(from - to) < 1 && a.y < lane === b.y < lane && !leaves) return [a, b]
  const via = (y) => [{ x: from, y }, { x: to, y }], long = (y) => Math.abs(a.y - y) + Math.abs(b.y - y)
  const middle = () => {
    if (!gates) return via(lane)
    const gate = gates.reduce((p, q) => (Math.abs(from - q) + Math.abs(to - q) < Math.abs(from - p) + Math.abs(to - p) ? q : p)), line = out ? road : lane
    if (leaves && !gates.some((g) => Math.abs(a.x - g) < 1 && a.y > lane + 1)) return [{ x: from, y: out ? lane : road }, { x: gate, y: out ? lane : road }, { x: gate, y: line }, { x: to, y: line }]
    return via(!out && a.y < lane && b.y < lane && long(rear) < long(lane) ? rear : line) // from aisle to aisle, round the nearer end
  }
  const path = [a, { x: from, y: a.y }, ...middle(), { x: to, y: b.y }, b]
  return path.filter((p, i) => !i || i === path.length - 1 || Math.hypot(p.x - path[i - 1].x, p.y - path[i - 1].y) > 1e-6)
}
// Where the areas between the cross aisle and the doors are, measured from the aisle in units of u. A map's yard can move them.
export const PLACES = { DOCK: [180, 56], BREAK: [362, 56], HOLD: [500, 56], BAY: [638, 56], PACK: [820, 56] }
export const placesOf = (map) => ({ ...PLACES, ...map.yard?.places })
// The lines people keep to, and the lines forklifts keep to, so that they only meet at crossings. lane and rear: at the front and the back of
// the racks. gates and road: the way to the doors. Without a yard there is one line for everyone, the cross aisle.
export function waysOf({ lane, u, yard, ends }, riding = false) {
  if (!yard) return { lane }
  const who = riding ? 'drive' : 'foot', y = (n) => lane + n * u, outside = (p) => p.y > y(yard.edge)
  return { lane: ends[who][1], rear: ends[who][0], gates: yard.gates[who].map((x) => x * u), road: y(yard.road[who]), outside,
    ...(!riding && { crossing: (p) => (outside(p) && p.x < yard.lanes[0] * u ? yard.places.DOCK[0] * u : p.x) }) } // people cross the forklifts' road at the dock or at a lane
}
// The same lines for people, but never across the packing tables: packers go through the gap beside theirs, everyone else, with a trolley, round the end of the row.
export function roundTables(way, desks) { // desks: where packers stand and half the distance between two, { x, y, gap }
  const left = Math.min(...desks.map((d) => d.x - d.gap)) - 4, right = Math.max(...desks.map((d) => d.x + d.gap)) + 4, top = Math.min(...desks.map((d) => d.y)) - 12
  return { ...way, crossing(p) {
    const d = desks.find((o) => Math.hypot(o.x - p.x, o.y - p.y) < 1)
    if (d) return d.x + d.gap
    if (p.y > top && p.x > left && p.x < right && !way.outside?.(p)) return p.x - left < right - p.x ? left : right
    return way.crossing?.(p) ?? p.x
  } }
}
// The middle of the lane in front of carrier door i of n.
export const laneX = ({ yard: { lanes: [left, right] } }, n, i) => left + ((right - left) / n) * (i + 0.5)
export const span = (path) => path.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - path[i].x, p.y - path[i].y), 0)
// The point a share t of the way along, and the direction walked there.
export function along(path, t) {
  let left = span(path) * t
  for (const [i, b] of path.slice(1).entries()) {
    const a = path[i], leg = Math.hypot(b.x - a.x, b.y - a.y)
    if (left <= leg && leg) { const k = left / leg; return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, dx: (b.x - a.x) / leg, dy: (b.y - a.y) / leg } }
    left -= leg
  }
  return { ...path.at(-1), dx: 0, dy: 0 }
}
// People waiting at one spot would hide each other. Each takes the nearest free space around it, in rings.
export function freeSpot(at, taken, gap, inside = (p) => p) {
  for (let ring = 0; ring < 7; ring++) for (let i = 0; i < Math.max(1, ring * 6); i++) {
    const a = (i / Math.max(1, ring * 6)) * 2 * Math.PI, p = inside({ x: at.x + Math.cos(a) * ring * gap, y: at.y + Math.sin(a) * ring * gap })
    if (taken.every((t) => Math.hypot(t.x - p.x, t.y - p.y) > gap * 0.95)) return p
  }
  return at
}
// Nobody waits in the quarantine cage: to the nearest side of it.
export function outOfCage(map, p, room) {
  const { u, lane, yard } = map, [hx, hy] = placesOf(map).HOLD, half = (yard ? 52 : 65) * u + room
  return Math.abs(p.x - hx * u) < half && Math.abs(p.y - lane - hy * u) < 40 * u + room ? { ...p, x: hx * u + (p.x < hx * u ? -half : half) } : p
}
// How large people are drawn. In a large made-up hall larger than life, or nobody would see them, but two must be able to pass in an aisle.
export const sizeIn = ({ u, yard, reach, cell }) => (yard ? 1.2 : Math.max(1, Math.min(2.1, 1.12 + (80 * u) / 100, (2 * reach - cell[0]) / 12.5 / 1.15)))
// Where bodies really fit. Everyone is drawn where the shift says, moved just enough that nobody stands in someone else, a rack or a table.
// bodies: { x, z, heading, cart, fixed }, metres. boxes: { x0, x1, z0, z1 } on the floor. size: how large people are drawn. A trolley is ahead of whoever pushes it.
const BODY = [[0, 0.27]], WITH_CART = [...BODY, [0.87, 0.35], [1.19, 0.35]] // circles: metres ahead, radius
export function apart(bodies, boxes, size) {
  const all = bodies.map((b) => ({ ...b, parts: (b.cart ? WITH_CART : b.fixed ? [[-0.5, 0.75], [0.6, 0.75]] : BODY).map(([ahead, r]) => ({ dx: Math.sin(b.heading) * ahead * size, dz: Math.cos(b.heading) * ahead * size, r: r * size })) }))
  const near = all.map((b) => boxes.filter((o) => b.x > o.x0 - 4 && b.x < o.x1 + 4 && b.z > o.z0 - 4 && b.z < o.z1 + 4))
  for (let round = 0; round < 40; round++) {
    let moved = false
    for (let i = 0; i < all.length; i++) for (let j = 0; j < i; j++) {
      const a = all[i], b = all[j]
      if ((a.fixed && b.fixed) || Math.abs(a.x - b.x) + Math.abs(a.z - b.z) > 9) continue
      let deep = 0.005, nx = 0, nz = 0
      for (const p of a.parts) for (const q of b.parts) {
        const x = a.x + p.dx - b.x - q.dx, z = a.z + p.dz - b.z - q.dz, d = Math.hypot(x, z), over = p.r + q.r - d
        if (over > deep) { deep = over; [nx, nz] = d > 0.01 ? [x / d, z / d] : [Math.sin(a.heading), Math.cos(a.heading)] }
      }
      if (deep <= 0.005) continue
      const ahead = nx * Math.sin(a.heading) + nz * Math.cos(a.heading) // head on: step aside too, or neither gets past
      if (Math.abs(ahead) > 0.8 && !a.fixed && round < 20) { nx -= Math.cos(a.heading) * 0.6; nz += Math.sin(a.heading) * 0.6 }
      const share = a.fixed ? 0 : b.fixed ? 1 : 0.5
      a.x += nx * deep * share; a.z += nz * deep * share; b.x -= nx * deep * (1 - share); b.z -= nz * deep * (1 - share); moved = true
    }
    all.forEach((b, i) => {
      if (!b.fixed) for (const o of near[i]) for (const p of b.parts) {
        const x = b.x + p.dx, z = b.z + p.dz, ways = [[o.x0 - p.r - x, 0], [o.x1 + p.r - x, 0], [0, o.z0 - p.r - z], [0, o.z1 + p.r - z]]
        if (ways[0][0] >= -0.001 || ways[1][0] <= 0.001 || ways[2][1] >= -0.001 || ways[3][1] <= 0.001) continue
        const [mx, mz] = ways.reduce((m, w) => (Math.abs(w[0] + w[1]) < Math.abs(m[0] + m[1]) ? w : m)); b.x += mx; b.z += mz; moved = true
      }
    })
    if (!moved) break
  }
  return all.map(({ x, z }) => ({ x, z }))
}
