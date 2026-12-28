import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bulkHouse, seedBulk } from './bulk.mjs'
import { createSim, planCrew } from './demo.mjs'
import { walkway, waysOf } from './public/paths.js'
import { DEFAULTS } from './public/settings.js'
import { openWms } from './wms.mjs'

const SKU = 'B100'
const act = (w, name, p = {}, user = 'Robin') => w.act(user, name, p)
const clean = (w) => assert.deepEqual(w.audit(), [])
const TRUCKS = [{ leaves: 3600, stops: ['Ann', 'Ben'] }, { leaves: 7200, stops: ['Cat'] }]
const open = (spaces = 3) => { const w = openWms(); seedBulk(w); act(w, 'openTrucks', { spaces, trucks: TRUCKS }); return w }
const order = (w, party, qty) => act(w, 'createOrder', { kind: 'out', party, lines: [{ sku: SKU, qty }] }).order
const plan = (w) => { act(w, 'planLoads'); return (id) => w.state().loading.find((t) => t.orders.some((o) => o.id === id))?.id ?? null }
const pickAll = (w, id) => { act(w, 'release', { order: id }); for (let t; (t = act(w, 'claim', { cart: 1 }).task);) act(w, 'pick', { task: t.id, bin: t.from_bin, sku: t.sku, qty: t.qty }) }
const pallets = (w) => w.state().loading.flatMap((t) => t.pallets)
const move = (w, pallet, ...steps) => steps.map((to) => act(w, 'pallet', { pallet, to })).at(-1)
const status = (w, id) => w.db.prepare('SELECT status FROM orders WHERE id = ?').get(id).status

test('orders go on the truck that visits their customer, then on one with room, and are flagged when none has', () => {
  const w = open(1), [a, b, c] = ['Ann', 'Ann', 'Ann'].map((p) => order(w, p, 480)), at = plan(w)
  assert.deepEqual([at(a), at(b), at(c)], [1, 2, null])
  assert.deepEqual(w.state().noTruck.map((o) => o.id), [c])
  assert.throws(() => act(w, 'moveOrder', { order: c, truck: 2 }), /no space left/)
  clean(w)
})
test('cartons for one customer share a pallet, which is wrapped, staged and loaded before the order counts as shipped', () => {
  const w = open(), ids = [order(w, 'Ann', 5), order(w, 'Ann', 6)]; plan(w)
  for (const id of ids) { pickAll(w, id); act(w, 'pack', { order: id }) }
  const [p, ...more] = pallets(w)
  assert.equal(more.length, 0); assert.equal(p.qty, 11); assert.equal(p.status, 'open')
  assert.throws(() => move(w, p.id, 'staged'), /is open/)
  assert.throws(() => act(w, 'ship', { order: ids[0] }), /leaves with its truck/)
  move(w, p.id, 'built', 'wrapped', 'staged')
  assert.throws(() => move(w, p.id, 'loaded'), /not loading/)
  act(w, 'truck', { truck: 1, to: 'loading' })
  assert.equal(move(w, p.id, 'loaded').shipped, 2)
  assert.deepEqual(ids.map((id) => status(w, id)), ['shipped', 'shipped'])
  clean(w)
})
test('an order never leaves in part: its loaded pallets come off when the truck goes', () => {
  const w = open(), id = order(w, 'Ann', 960); plan(w); pickAll(w, id); act(w, 'truck', { truck: 1, to: 'loading' })
  const [a, b] = pallets(w)
  move(w, a.id, 'staged', 'loaded'); move(w, b.id, 'staged')
  assert.equal(status(w, id), 'packed')
  act(w, 'truck', { truck: 1, to: 'gone' })
  assert.deepEqual(pallets(w).map((p) => p.status), ['staged', 'staged'])
  assert.throws(() => move(w, b.id, 'loaded'), /not loading/)
  act(w, 'openTrucks', { spaces: 3, trucks: TRUCKS }) // the next shift takes them along
  act(w, 'truck', { truck: 1, to: 'loading' }); pallets(w).forEach((p) => move(w, p.id, 'loaded'))
  assert.equal(status(w, id), 'shipped')
  clean(w)
})
test('orders that shared a loaded pallet but did not leave each take off only their own units', () => {
  const w = open(9), ids = [order(w, 'Ann', 485), order(w, 'Ann', 487), order(w, 'Ann', 6)]; plan(w)
  for (const id of ids) { pickAll(w, id); if (status(w, id) !== 'packed') act(w, 'pack', { order: id }) }
  act(w, 'truck', { truck: 1, to: 'loading' })
  const shared = pallets(w).find((p) => p.status === 'open')
  assert.equal(shared.qty, 5 + 7 + 6)
  move(w, shared.id, 'built', 'wrapped', 'staged', 'loaded') // the full pallets of the first two stay behind
  assert.deepEqual(ids.map((id) => status(w, id)), ['packed', 'packed', 'shipped'])
  act(w, 'truck', { truck: 1, to: 'gone' })
  assert.equal(pallets(w).find((p) => p.id === shared.id).qty, 6)
  clean(w)
})
test('cancelling takes an order off its pallet, and a truck never takes more than it holds', () => {
  const w = open(), [a, b] = [order(w, 'Ann', 5), order(w, 'Ann', 6)]; plan(w)
  for (const id of [a, b]) { pickAll(w, id); act(w, 'pack', { order: id }) }
  act(w, 'cancelOrder', { order: a }); assert.equal(pallets(w)[0].qty, 6); clean(w)
  act(w, 'cancelOrder', { order: b }); assert.equal(pallets(w).length, 0); clean(w)
  assert.throws(() => act(w, 'moveOrder', { order: a, truck: 2 }, 'Sam'), /supervisor/)
})
test('a normal shift ships everything on time, with the last stop loaded first', () => {
  const w = openWms(); seedBulk(w); const sim = createSim(w, 11, null, bulkHouse), loaded = new Map()
  sim.start(DEFAULTS)
  while (!sim.over()) { sim.advance(30); for (const t of w.state().loading) for (const p of t.pallets) if (p.status === 'loaded' && !loaded.has(p.id)) loaded.set(p.id, [t.id, t.stops.indexOf(p.party), sim.view().clock > t.leaves]) }
  const { shipped, asked, trucks } = sim.result()
  assert.equal(shipped, asked); assert.equal(trucks.complete, 3); assert.equal(trucks.missed + trucks.noSpace, 0)
  for (const id of [1, 2, 3]) { const stops = [...loaded.values()].filter(([t]) => t === id).map(([, s]) => s); assert.ok(stops.length); assert.deepEqual(stops, stops.toSorted((a, b) => b - a)) }
  assert.ok([...loaded.values()].every(([, , late]) => !late))
  clean(w)
})
test('too little truck space is named as the limit, and trucks cannot leave before orders can reach them', async () => {
  const { plans } = await planCrew({ ...DEFAULTS, spaces: 5, carriers: 2 }, null, true)
  assert.ok(plans.every((p) => p.need === null && p.limit === 'space'))
  await assert.rejects(planCrew({ ...DEFAULTS, carriers: 6, between: 240 }, null, true), /too early/)
})
test('the way to the doors goes through a gate, never across the packing tables', () => {
  const { map } = bulkHouse, [x0, x1] = [728, 948].map((x) => x * map.u), [y0, y1] = [16, 90].map((y) => map.lane + y * map.u)
  for (const riding of [false, true]) {
  const path = walkway({ x: 825 * map.u, y: 300 }, { x: 820 * map.u, y: map.lane + 270 * map.u }, waysOf(map, riding))
  for (const [i, b] of path.slice(1).entries()) { const a = path[i]; assert.ok(a.x === b.x || a.y === b.y); assert.ok(!(Math.max(a.x, b.x) > x0 && Math.min(a.x, b.x) < x1 && Math.max(a.y, b.y) > y0 && Math.min(a.y, b.y) < y1), JSON.stringify([a, b])) }
  }
})
