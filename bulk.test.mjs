import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bulkHouse, seedBulk } from './bulk.mjs'
import { createSim, planCrew } from './demo.mjs'
import { DEFAULTS } from './public/settings.js'
import { createApp } from './server.mjs'
import { openWms } from './wms.mjs'

const open = (cfg) => { const w = openWms(); seedBulk(w, cfg); return w }
const get = (w, sql, ...a) => w.db.prepare(sql).get(...a), all = (w, sql, ...a) => w.db.prepare(sql).all(...a)
const clean = (w) => assert.deepEqual(w.audit(), [])
const stock = (w, bin) => get(w, 'SELECT coalesce(sum(qty),0) n FROM stock WHERE bin = ?', bin).n
const act = (w, name, p, user = 'Robin') => w.act(user, name, p, crypto.randomUUID())
const REFILL = { below: 40, carton: 12 }
// Leaves n units on the pick shelf of the first product.
const shelfAt = (n) => { const w = open(), { sku, bin } = get(w, 'SELECT * FROM products ORDER BY sku LIMIT 1'); act(w, 'adjust', { bin, sku, change: n - stock(w, bin), reason: 'test' }); return { w, sku, bin } }
const order = (w, sku, qty) => act(w, 'createOrder', { kind: 'out', party: 'Test', lines: [{ sku, qty }] }).order
const next = (w, user = 'Robin') => act(w, 'claim', { cart: 1 }, user).task
const statusOf = (w, id) => get(w, 'SELECT status FROM orders WHERE id = ?', id).status
const tasks = (w, type) => all(w, "SELECT * FROM tasks WHERE type = ? AND status = 'open' ORDER BY id", type)

test('the building holds one shelf per product, and a few products make most of the orders', () => {
  const w = open(), n = (sql) => get(w, sql).n
  assert.equal(n("SELECT count(*) n FROM bins WHERE type = 'bulk'"), 640)
  assert.equal(n("SELECT count(*) n FROM bins WHERE type = 'rack'"), 120)
  assert.equal(n('SELECT count(DISTINCT bin) n FROM products'), 120)
  let seed = 7; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647, next = bulkHouse.demand(DEFAULTS, random), units = new Map(), orders = Array.from({ length: 6000 }, next)
  for (const o of orders) for (const l of o.lines) units.set(l.sku, (units.get(l.sku) ?? 0) + l.qty)
  const sorted = [...units.values()].sort((a, b) => b - a), sum = (l) => l.reduce((a, b) => a + b, 0), share = sum(sorted.slice(0, 24)) / sum(sorted), big = orders.filter((o) => o.lines[0].qty === 480).length / orders.length
  assert.ok(share > 0.6 && share < 0.75, `top fifth of products: ${share}`)
  assert.ok(big > 0.04 && big < 0.06, `pallet orders: ${big}`)
  clean(w)
})
test('a delivery is put away one pallet to a space', () => {
  const w = open(), sku = 'B100', id = act(w, 'createOrder', { kind: 'in', party: 'Test', lines: [{ sku, qty: 1000 }] }).order
  act(w, 'receive', { order: id, sku, qty: 1000, damaged: 0 })
  const put = tasks(w, 'putaway')
  assert.deepEqual(put.map((t) => t.qty), [480, 480, 40])
  assert.equal(new Set(put.map((t) => t.to_bin)).size, 3)
  assert.ok(put.every((t) => stock(w, t.to_bin) === 0))
  clean(w)
})
test('a full pallet comes straight from bulk and skips the packing tables', () => {
  const { w, sku, bin } = shelfAt(100), id = order(w, sku, 480)
  act(w, 'release', { order: id })
  const t = next(w)
  assert.equal(get(w, 'SELECT type FROM bins WHERE code = ?', t.from_bin).type, 'bulk')
  act(w, 'pick', { task: t.id, bin: t.from_bin, sku, qty: 480 })
  assert.equal(statusOf(w, id), 'packed')
  act(w, 'ship', { order: id })
  assert.equal(stock(w, bin), 100)
  clean(w)
})
test('a refill moves full cartons up to the shelf size, and only once', () => {
  const { w, sku, bin } = shelfAt(39)
  act(w, 'planRefills', REFILL); act(w, 'planRefills', REFILL)
  const [t, ...more] = tasks(w, 'refill').filter((x) => x.sku === sku)
  assert.equal(more.length, 0)
  assert.equal(t.qty, 72) // 39 + 72 = 111. One more carton would not fit
  clean(w)
  let mine; while ((mine = next(w)).id !== t.id) act(w, 'refill', { task: mine.id, bin: mine.to_bin, sku: mine.sku })
  assert.throws(() => act(w, 'refill', { task: t.id, bin: 'A-01-1', sku }), /Wrong bin/)
  act(w, 'refill', { task: t.id, bin, sku })
  assert.equal(stock(w, bin), 111)
  clean(w)
})
test('an order waits for the refill its shelf needs, then goes out', () => {
  const { w, sku, bin } = shelfAt(3), id = order(w, sku, 8)
  assert.throws(() => act(w, 'release', { order: id }), /Not enough/)
  act(w, 'planRefills', { ...REFILL, below: 1 }) // far under the level, so only the order asks for it
  const [t, ...more] = tasks(w, 'refill')
  assert.deepEqual([t.to_bin, more.length], [bin, 0])
  assert.equal(next(w).id, t.id)
  act(w, 'refill', { task: t.id, bin, sku })
  act(w, 'release', { order: id })
  assert.equal(statusOf(w, id), 'picking')
  clean(w)
})
test('stock on a pallet is never promised to a refill and an order at once', () => {
  const { w, sku } = shelfAt(10)
  const pallets = all(w, "SELECT s.bin, s.qty FROM stock s JOIN bins b ON b.code = s.bin WHERE b.type = 'bulk' AND s.sku = ?", sku)
  for (const p of pallets.slice(1)) act(w, 'adjust', { bin: p.bin, sku, change: -p.qty, reason: 'test' })
  act(w, 'planRefills', REFILL) // takes 108 of the only pallet
  assert.throws(() => act(w, 'release', { order: order(w, sku, 480) }), /Not enough/)
  assert.equal(get(w, 'SELECT count(*) n FROM stock WHERE reserved > qty').n, 0)
  clean(w)
})
test('a cancelled order gives its units back to the shelf, or its pallet back to bulk', () => {
  for (const [qty, type] of [[5, 'rack'], [480, 'bulk']]) {
    const { w, sku } = shelfAt(100), id = order(w, sku, qty)
    act(w, 'release', { order: id })
    const t = next(w); act(w, 'pick', { task: t.id, bin: t.from_bin, sku, qty })
    act(w, 'cancelOrder', { order: id })
    const [back] = tasks(w, 'putaway')
    assert.equal(get(w, 'SELECT type FROM bins WHERE code = ?', back.to_bin).type, type)
    clean(w)
  }
})
test('three shifts in a row ship everything, with no shelf overfilled and no order left waiting', () => {
  const w = open(), sim = createSim(w, 22, null, bulkHouse)
  for (let shift = 0; shift < 3; shift++) {
    sim.start({ ...DEFAULTS })
    while (!sim.over()) { sim.advance(300); assert.equal(get(w, 'SELECT count(*) n FROM stock s JOIN bins b ON b.code = s.bin WHERE s.qty > b.cap').n, 0) }
    const { shipped, asked, refills } = sim.result()
    assert.equal(shipped, asked)
    assert.equal(refills.waiting, 0)
    assert.ok(refills.done > 20 && refills.done < 80, `${refills.done} refills`)
    clean(w)
  }
  const one = "SELECT count(*) n FROM (SELECT bin FROM stock s JOIN bins b ON b.code = s.bin WHERE s.qty > 0 AND b.cap IS NOT NULL GROUP BY bin HAVING count(*) > 1)"
  assert.equal(get(w, one).n, 0)
})
test('nobody moves a pallet without a forklift, and there are never more drivers than forklifts', () => {
  const w = open(), sim = createSim(w, 22, null, bulkHouse); let most = 0, raised = 0
  sim.start({ ...DEFAULTS, orders: 300, crew: 14, tables: 6, forklifts: 1, spaces: 33 })
  while (!sim.over()) {
    sim.advance(20)
    const { workers } = sim.view(), drivers = workers.filter((x) => x.lift !== null)
    most = Math.max(most, drivers.length); raised += drivers.filter((x) => x.rack?.level > 0).length
    assert.ok(workers.every((x) => !x.pallet || x.lift === 0))
  }
  const { shipped, asked, refills } = sim.result()
  assert.equal(most, 1)
  assert.ok(raised > 0)
  assert.ok(refills.lifts > 0.3 && refills.lifts <= 1, `${refills.lifts}`)
  assert.equal(shipped, asked)
  clean(w)
})
test('small pick shelves mean more refills', async () => {
  const refills = async (input) => { const { plans: [p] } = await planCrew({ ...DEFAULTS, cart: 1, orders: 200, ...input }, null, true); return p.rows.find((r) => r.crew === p.need).refills.done }
  const [small, usual] = await Promise.all([refills({ shelf: 48, refillAt: 16 }), refills({})])
  assert.ok(small > usual * 1.5, `${small} against ${usual}`)
  await assert.rejects(refills({ shelf: 40, refillAt: 40 }), /refill level/)
})
test('the second warehouse never touches the demo', async (t) => {
  const { server, wms } = createApp()
  server.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r)); t.after(() => server.close())
  const url = `http://127.0.0.1:${server.address().port}`, post = async (path, b) => { const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); assert.ok(r.ok, await r.clone().text()) }, state = async () => (await fetch(`${url}/api/state`)).json()
  const before = JSON.stringify(wms.state())
  await post('/api/demo', { bulk: true })
  assert.equal((await state()).bins.length, 760)
  await post('/api/sim', { do: 'start', cfg: DEFAULTS, pace: 240 }); await post('/api/reset', {})
  await post('/api/demo', {})
  assert.equal((await state()).bins.length, 120)
  assert.equal(JSON.stringify(wms.state()), before)
})
