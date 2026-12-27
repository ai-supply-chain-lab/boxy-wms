import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openWms, WmsError } from './wms.mjs'
import { createSim, seed } from './demo.mjs'
import { createApp } from './server.mjs'

const fresh = (normal = false) => { const w = openWms(); seed(w, normal); return w }
const qty = (w, bin, sku) => w.db.prepare('SELECT qty FROM stock WHERE bin = ? AND sku = ?').get(bin, sku)?.qty ?? 0
const status = (w, id) => w.db.prepare('SELECT status FROM orders WHERE id = ?').get(id).status
const clean = (w) => assert.deepEqual(w.audit(), [])
const outbound = (w, sku, n) => { const { order } = w.act('Sam', 'createOrder', { kind: 'out', party: 'X', lines: [{ sku, qty: n }] }); w.act('Sam', 'release', { order }); return order }
const HOME = 'A-01', SKU = 'P100' // seeded with 25

test('a full day: receive, put away, short pick, pack, ship, count', () => {
  const w = fresh()
  const { order: inb } = w.act('Sam', 'createOrder', { kind: 'in', party: 'S', lines: [{ sku: SKU, qty: 50 }] })
  assert.throws(() => w.act('Sam', 'receive', { order: inb, sku: SKU, qty: 51 }), /supervisor/)
  w.act('Sam', 'receive', { order: inb, sku: SKU, qty: 48, damaged: 2 })
  assert.equal(qty(w, 'HOLD', SKU), 2)
  for (let t; (t = w.act('Sam', 'claim').task);) w.act('Sam', 'putaway', { task: t.id, bin: t.to_bin, sku: SKU })
  assert.equal(qty(w, HOME, SKU), 60, 'home bin fills to capacity, the rest overflows')
  clean(w)

  const out = outbound(w, SKU, 10)
  const { task } = w.act('Sam', 'claim')
  assert.throws(() => w.act('Sam', 'pick', { task: task.id, bin: 'B-01', sku: SKU, qty: 10 }), /Wrong bin/)
  assert.deepEqual(w.act('Sam', 'pick', { task: task.id, bin: HOME, sku: SKU, qty: 7 }), { short: 0 })
  const count = w.act('Robin', 'claim').task
  assert.equal(count.type, 'count')
  assert.equal(count.qty, null, 'the counter is not told the expected number')
  const second = w.act('Sam', 'claim').task
  assert.notEqual(second.from_bin, HOME, 'the rest comes from another bin')
  w.act('Sam', 'pick', { task: second.id, bin: second.from_bin, sku: SKU, qty: second.qty })
  w.act('Sam', 'pack', { order: out }); w.act('Sam', 'ship', { order: out })
  assert.equal(status(w, out), 'shipped')

  assert.deepEqual(w.act('Robin', 'count', { task: count.id, bin: HOME, qty: 50 }), { review: true })
  assert.throws(() => w.act('Sam', 'approveCount', { task: count.id }), /supervisor/)
  w.act('Robin', 'approveCount', { task: count.id })
  assert.equal(qty(w, HOME, SKU), 50)
  clean(w)
})

test('stock cannot be promised twice, go negative or be edited behind the ledger', () => {
  const w = fresh()
  outbound(w, SKU, 20)
  assert.throws(() => outbound(w, SKU, 6), /Not enough P100: 1 short/)
  assert.throws(() => w.act('Robin', 'adjust', { bin: HOME, sku: SKU, change: -6, reason: 'x' }), /promised/)
  assert.throws(() => w.act('Robin', 'adjust', { bin: HOME, sku: SKU, change: -26, reason: 'x' }), /Not enough/)
  assert.throws(() => w.db.exec('UPDATE moves SET qty = 1'), /cannot be edited/)
  clean(w)
})

test('repeating a request changes nothing, and reusing its key for something else is refused', () => {
  const w = fresh(), change = { bin: HOME, sku: SKU, change: -5, reason: 'x' }
  w.act('Robin', 'adjust', change, 'k'); w.act('Robin', 'adjust', change, 'k')
  assert.equal(qty(w, HOME, SKU), 20)
  assert.throws(() => w.act('Robin', 'adjust', { ...change, change: -1 }, 'k'), /already used/)
})

test('an order can be cancelled at every stage before shipping', () => {
  for (const stage of ['picking', 'picked', 'packed']) {
    const w = fresh(), order = outbound(w, SKU, 5)
    if (stage !== 'picking') { const { task: t } = w.act('Sam', 'claim'); w.act('Sam', 'pick', { task: t.id, bin: t.from_bin, sku: SKU, qty: 5 }) }
    if (stage === 'packed') w.act('Sam', 'pack', { order })
    w.act('Robin', 'cancelOrder', { order })
    clean(w)
    for (let t; (t = w.act('Sam', 'claim').task);) w.act('Sam', 'putaway', { task: t.id, bin: t.to_bin, sku: SKU })
    assert.equal(qty(w, HOME, SKU), 25, stage)
    clean(w)
  }
})

test('50 pickers scanning at once over HTTP, every scan sent twice', async () => {
  const { server, wms: w } = createApp()
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}/api/act`
  const post = async (user, name, payload, key = crypto.randomUUID()) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user, name, payload, key }) })
    return { status: r.status, body: await r.json() }
  }
  try {
    // 200 orders want more than there is. Sent 50 at a time, because macOS drops bigger bursts of new connections.
    const burst = async (list, send) => { const out = []; while (out.length < list.length) out.push(...await Promise.all(list.slice(out.length, out.length + 50).map(send))); return out }
    const made = await burst([...Array(200).keys()], (i) => post('Sam', 'createOrder', { kind: 'out', party: 'X', lines: [{ sku: `P${100 + (i < 10 ? 0 : i % 40)}`, qty: 20 }] }))
    const released = await burst(made, (m) => post('Sam', 'release', { order: m.body.order }))
    const good = released.filter((r) => r.status === 200).length
    assert.ok(good > 100 && good < 200, `${good} released`)
    clean(w)
    let picks = 0
    await Promise.all(Array.from({ length: 50 }, async (_, i) => {
      const user = `Bot ${String(i + 1).padStart(2, '0')}`
      for (;;) {
        const { task: t } = (await post(user, 'claim', {})).body
        if (!t) return
        const key = crypto.randomUUID(), scan = { task: t.id, bin: t.from_bin, sku: t.sku, qty: t.qty }
        const twice = await Promise.all([post(user, 'pick', scan, key), post(user, 'pick', scan, key)])
        assert.deepEqual(twice.map((r) => r.status), [200, 200])
        picks++
      }
    }))
    assert.ok(picks >= good)
    assert.equal(w.db.prepare("SELECT sum(qty) n FROM moves WHERE reason = 'pick'").get().n, good * 20)
    assert.equal(w.db.prepare("SELECT count(*) n FROM orders WHERE status = 'picked'").get().n, good)
    clean(w)
    assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 415, 'cross-site style posts are refused')
  } finally { server.close() }
})

const shift = (cfg) => { const w = fresh(true), sim = createSim(w); sim.start(cfg); return { w, sim, hours: (h) => sim.advance(h * 3600) } }

test('a cart trip takes whole orders, walks in bin order and stays with one person', () => {
  const w = fresh()
  const ids = [['P139', 'P100'], ['P120', 'P101'], ['P102']].map((skus) => {
    const { order } = w.act('Sam', 'createOrder', { kind: 'out', party: 'X', lines: skus.map((sku) => ({ sku, qty: 2 })) })
    w.act('Sam', 'release', { order })
    return order
  })
  assert.throws(() => w.act('Sam', 'claim', { cart: 13 }), /up to 12/)
  const trip = w.act('Sam', 'claim', { cart: 2 })
  assert.deepEqual(trip.orders, ids.slice(0, 2))
  assert.deepEqual(w.act('Robin', 'claim', { cart: 5 }).orders, ids.slice(2), 'the next person gets only what is left')
  const seq = (b) => w.db.prepare('SELECT seq FROM bins WHERE code = ?').get(b).seq
  assert.throws(() => w.act('Sam', 'pick', { task: trip.task.id, bin: trip.task.from_bin, sku: trip.task.sku, qty: 2, order: ids[2] }), /Wrong box/)
  const route = []
  for (let t; (t = w.act('Sam', 'claim', { cart: 2 }).task) && t.order_id !== ids[2];) {
    if (route.length === 3) break
    route.push(seq(t.from_bin))
    w.act('Sam', 'pick', { task: t.id, bin: t.from_bin, sku: t.sku, qty: 2, order: t.order_id })
  }
  const last = w.act('Sam', 'claim', { cart: 2 }).task
  route.push(seq(last.from_bin))
  assert.deepEqual(route, [...route].sort((a, b) => a - b))
  w.act('Sam', 'unclaim')
  assert.equal(w.act('Sam', 'claim').task.id, last.id, 'work given back can be taken again')
  clean(w)
})

test('carts cut walking per order, and cost box time', () => {
  const run = (cfg) => { const { w, sim, hours } = shift({ crew: 4, orders: 600, ...cfg }); hours(8); clean(w); return sim.result() }
  const single = run({ cart: 1 }), carts = run({ cart: 4 })
  assert.ok(carts.shipped > single.shipped * 1.1, `${carts.shipped} against ${single.shipped}`)
  assert.ok(carts.share.walk / carts.shipped < single.share.walk / single.shipped)
  assert.ok(run({ cart: 4, box: 60 }).shipped < carts.shipped)
})

test('an 8 hour shift accounts for every minute and keeps clean books', () => {
  const { w, sim, hours } = shift({ crew: 12, orders: 300 })
  for (let i = 0; i < 16; i++) { hours(0.5); clean(w) }
  const { result, over, workers } = sim.view()
  assert.ok(over)
  assert.equal(workers.length, 12)
  assert.ok(result.shipped >= 294, `${result.shipped} shipped`)
  assert.ok(Math.abs(Object.values(result.share).reduce((a, b) => a + b) - 1) < 1e-9)
  const minutes = result.share.break * 480
  assert.ok(minutes >= 60 && minutes < 70, `${minutes} break minutes: an hour, plus the walk there`)
  assert.equal(w.db.prepare("SELECT count(*) n FROM tasks WHERE status = 'open' AND user IS NOT NULL").get().n, 0, 'nobody keeps a task after the shift')
  hours(5)
  assert.equal(sim.view().clock, 8 * 3600)
  sim.start({ crew: 12, orders: 50 }); sim.advance(1e6); clean(w)
})

test('breaks and slower work cost output, and more workers add it', () => {
  const run = (cfg) => { const { sim, hours } = shift({ crew: 4, orders: 600, ...cfg }); hours(8); return sim.result() }
  const base = run({})
  assert.ok(run({ lunch: 0, breaks: 0 }).shipped > base.shipped * 1.08)
  assert.ok(run({ pack: 300 }).shipped < base.shipped * 0.8)
  assert.ok(run({ crew: 8 }).shipped > base.shipped * 1.8)
  assert.equal(run({ lunch: 0, breaks: 0 }).share.break, 0)
})

test('one worker does the arithmetic: time on an order is walking plus the set durations', () => {
  const { w, sim } = shift({ crew: 1, orders: 10, cart: 3, lunch: 0, breaks: 0, walk: 3 })
  sim.advance(8 * 3600)
  const n = (sql) => w.db.prepare(sql).get().n
  assert.equal(sim.result().shipped, 10)
  const expected = (45 + 20) * 10 + 4 * n("SELECT sum(l.done) n FROM lines l JOIN orders o ON o.id = l.order_id WHERE o.status = 'shipped'") + 90 * n("SELECT count(*) n FROM lines l JOIN orders o ON o.id = l.order_id WHERE o.kind = 'in' AND l.done > 0") +
    45 * n("SELECT count(*) n FROM tasks WHERE type = 'putaway' AND status = 'done'") + 60 * n("SELECT count(*) n FROM tasks WHERE type = 'count' AND status = 'done'") +
    n("SELECT coalesce(sum(20 + 5 + 3 * qty),0) n FROM tasks WHERE type = 'pick' AND status = 'done'")
  assert.ok(Math.abs(sim.result().share.work * 8 * 3600 - expected) <= 90, 'within one unfinished job')
})

test('a normal day ends with about the stock it started with', () => {
  const { w, sim, hours } = shift({ crew: 7, orders: 300 }), units = () => w.db.prepare('SELECT sum(qty) n FROM stock').get().n
  const before = units()
  hours(8)
  assert.ok(sim.result().shipped >= 294)
  assert.ok(Math.abs(units() / before - 1) < 0.15, `${before} to ${units()}`)
})

test('packing tables, doors and people per truck are never exceeded', () => {
  const { w, sim } = shift({ crew: 30, orders: 600, tables: 2, doors: 1, trucks: 8 })
  let busiest = 0, queued = 0, tableTime = 0
  while (!sim.over()) {
    sim.advance(10)
    const { workers, site } = sim.view(), doing = (type) => workers.filter((x) => x.type === type).length
    const used = sim.result().tables * 2 * sim.view().clock
    assert.ok(used - tableTime <= 2 * 10 + 1e-6, 'two tables give at most 20 seconds of packing every 10 seconds')
    tableTime = used
    const there = workers.filter((x) => x.type === 'pack' && x.y > 420 && x.x > 700).length // seated, or on the last steps
    assert.ok(site.tables <= there, 'a busy table has a packer at it')
    assert.ok(site.tables <= 2 && doing('receive') <= 2 && doing('load') <= 2 && site.doors <= 1)
    busiest = Math.max(busiest, site.tables); queued = Math.max(queued, site.queue)
  }
  assert.equal(busiest, 2)
  assert.ok(sim.result().tables > 0.7 && sim.result().tables <= 1)
  clean(w)
})

test('nothing ships after the carrier has left, and the rest goes out next shift', () => {
  const { w, sim, hours } = shift({ crew: 3, orders: 400, cutoff: 120 })
  hours(6)
  const atCutoff = sim.result().shipped
  hours(2)
  const { shipped, left } = sim.result()
  assert.equal(shipped, atCutoff)
  assert.ok(left.packed > 0, 'work goes on after the truck leaves')
  sim.start({ crew: 8, orders: 10 }); hours(8)
  assert.equal(sim.result().left.packed, 0)
  clean(w)
})

test('big orders take longer to pack', () => {
  const at = (packUnit) => { const { sim, hours } = shift({ crew: 4, orders: 600, packUnit }); hours(8); return sim.result().shipped }
  assert.ok(at(20) < at(4) * 0.8)
})

test('a queue keeps the only packing table busy', () => {
  const { w, sim } = shift({ crew: 8, orders: 300, tables: 1 })
  sim.advance(3600)
  const before = sim.result().tables * 3600
  sim.advance(3 * 3600)
  assert.ok(sim.result().left.picked > 0)
  assert.ok((sim.result().tables * 4 * 3600 - before) / (3 * 3600) > 0.97)
  clean(w)
})

test('orders shipped with items missing are counted', () => {
  const { w, sim, hours } = shift({ crew: 20, orders: 900, tables: 8 })
  hours(8)
  const short = new Set(w.db.prepare("SELECT l.order_id id FROM lines l JOIN orders o ON o.id = l.order_id WHERE o.status = 'shipped' AND l.done < l.qty").all().map((r) => r.id))
  assert.ok(short.size > 0)
  assert.equal(sim.result().short, short.size)
  const { asked, shipped, cancelled, left } = sim.result()
  assert.equal(shipped + cancelled + left.new + left.picking + left.picked + left.packed, asked, 'every order is accounted for')
})

test('a truck list that is not one is refused with a reason', () => {
  const w = fresh()
  for (const trucks of [[{ leaves: 100 }], [null], [{ leaves: 100, stops: 'X' }]]) assert.throws(() => w.act('Robin', 'openTrucks', { spaces: 10, trucks }), WmsError)
})
