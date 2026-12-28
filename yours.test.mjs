import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from './server.mjs'
import { PACES, compareDay, createSim, planCrew, planToday, planTrouble } from './demo.mjs'
import { openWms } from './wms.mjs'
import { DEFAULTS, against, outcome } from './public/settings.js'
import { checkFiles, openDay, seedDay, summary } from './yours.mjs'

const HEAD = 'Order,Date,Product,Quantity\n', LAYOUT = { aisles: 2, bays: 5, levels: 1, cap: 60, bay: 2.7, gap: 5, opens: '07:00' }
const load = (orders, more = {}) => checkFiles({ orders: HEAD + orders, ...more })
const start = (real, cfg = {}) => { const w = openWms(); seedDay(w, real); const sim = createSim(w, 11, real); sim.start({ ...DEFAULTS, ...cfg }); return { w, sim } }

test('every row is accepted or rejected with its line number and a reason', () => {
  const { reports: [r], days } = load(['1,2026-03-02 08:00,a1,2', ',2026-03-02,A1,2', '2,2026-02-30,A1,2', '3,2026-03-02,,2', '4,2026-03-02,A1,', '5,2026-03-02,A1,-3', '6,2026-03-02,A1,1.5', '7,2026-03-02,A1,"1,200"', '8,2026-03-02 25:00,A1,1', '9,2026-03-02,A1,1,extra', '', '1,2026-03-02 07:30,A1,3'].join('\r\n'))
  assert.deepEqual([r.rows, r.accepted, r.rejected, r.units, r.merged], [11, 2, 9, 5, 1])
  assert.deepEqual(r.problems.map((p) => p.line), [3, 4, 5, 6, 7, 8, 9, 10, 11])
  assert.match(r.problems[1].reason, /"2026-02-30" is not a date/)
  assert.deepEqual(days[0].orders[0], { id: '1', day: '2026-03-02', at: 7.5 * 3600, lines: [['A1', 5]] }, 'same product twice is one line, at the earliest time')
})

test('other ways to write the same file give the same result', () => {
  const plain = load('1,2026-04-23 13:05,A1,2\n2,2026-04-03 00:30,B2,1').days
  const same = (orders) => assert.deepEqual(checkFiles({ orders }).days, plain)
  same('\uFEFFOrder No.;Order date;Time;SKU;Qty\r\n1;23/04/2026;13:05;A1;2\r\n2;03/04/2026;0:30;B2;1\r\n')
  same('Material\tUnits\tSales order\tCreated at\nA1\t2\t1\t4/23/2026 1:05 PM\nB2\t1\t2\t4/3/2026 12:30 am')
  same('Customer,Order,Date,Product,Quantity\n"Two\nlines, and a ""quote""",1,2026-04-23T13:05:00.000Z,A1,2\nx,2,2026-04-03T00:30,B2,1')
})

test('a number used on two dates is reported, and counts on the first', () => {
  const { reports: [r], days } = load('1,2026-03-02 08:00,A1,5\n1,2026-03-03 08:00,A1,7\n2,2026-03-03 09:00,A1,1')
  assert.equal(r.split, 1); assert.deepEqual(days.map((d) => [d.day, d.orders.length]), [['2026-03-02', 1], ['2026-03-03', 1]])
  assert.equal(load('1,2026-03-02 08:00,A1,5\n1,2026-03-02 09:00,A2,7').reports[0].split, 0)
})
test('every speed gives the same result as the planner, and people walk smoothly', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const csv = (name) => readFileSync(new URL(`sample/${name}.csv`, import.meta.url), 'utf8')
  const real = openDay(checkFiles({ orders: csv('orders'), deliveries: csv('deliveries'), stock: csv('stock') }), { ...LAYOUT, aisles: 6, bays: 12, levels: 2, day: '2026-03-05' })
  const expected = start(real, { crew: 12 }); expected.sim.advance(1e6)
  for (const pace of PACES) {
    const { sim } = start(real, { crew: 12 }); let before = null, most = 0
    sim.run(pace)
    while (!sim.over()) {
      t.mock.timers.tick(100)
      const { workers, clock } = sim.view()
      if (pace === 10 && clock < 3600) { before?.forEach((b, i) => { most = Math.max(most, Math.hypot(workers[i].x - b.x, workers[i].y - b.y) / 12.5) }); before = workers }
    }
    assert.deepEqual(sim.result(), expected.sim.result())
    if (pace === 10) assert.ok(most > 0 && most <= DEFAULTS.walk + 1e-6, `${most} metres in one second`)
  }
})
test('files that cannot be read say why', () => {
  assert.throws(() => load('1,03/04/2026,A1,2'), /two ways/)
  assert.throws(() => load('1,23/04/2026,A1,2\n2,04/23/2026,A1,2'), /two ways/)
  assert.throws(() => load(''), /empty/)
  assert.throws(() => load('1,nonsense,A1,2'), /none of the 1 row can be used. Line 2/)
  assert.throws(() => load('1,2026-03-02,"A1,2'), /never closed/)
  assert.throws(() => checkFiles({ orders: 'PK\u0003\u0004' }), /Excel/)
  assert.throws(() => checkFiles({ orders: 'Order,Date,Product\n1,2026-03-02,A1' }), /no column for quantity. The file has: Order, Date, Product/)
  assert.throws(() => checkFiles({}), /choose a CSV file/)
  const { reports } = load('1,2026-03-02,A1,2', { stock: 'Product,Quantity,Bin\nA1,5,A-01\nB2,5,A-01' })
  assert.match(reports[1].problems[0].reason, /A-01 already holds A1/)
})

test('walking distances come from the layout', () => {
  // One worker, one order, one unit, in the first bay of the first aisle of a one-aisle building.
  const day = (bays, bay) => {
    const data = load('1,2026-03-02,A1,1', { stock: `Product,Quantity,Bin\nA1,5,A-${String(bays * 2 - 1).padStart(2, '0')}` })
    const { sim } = start(openDay(data, { ...LAYOUT, aisles: 1, bays, bay, day: '2026-03-02' }), { crew: 1, cart: 1, walk: 1, lunch: 0, breaks: 0 })
    let last, far = 0
    for (let i = 0; i < 600; i++) { sim.advance(1); const { map, workers: [w] } = sim.view(); if (last === undefined) last = map.lane; far = Math.max(far, (map.lane - w.y) / 12.5) }
    return far
  }
  // The last-numbered bay is next to the cross aisle: half a bay and two metres away, however long the aisle is.
  assert.ok(Math.abs(day(5, 2) - 3) < 0.01); assert.ok(Math.abs(day(40, 2) - 3) < 0.01)
  const { racks, map } = openDay(load('1,2026-03-02,A1,1'), { ...LAYOUT, aisles: 30, bays: 20, levels: 3, day: '2026-03-02' })
  assert.equal(racks.length, 30 * 20 * 2 * 3); assert.equal(new Set(racks.map((r) => r[0])).size, racks.length); assert.equal(racks.at(-1)[0], 'AD-40-3')
  assert.ok(Math.abs((map.lane - racks[0][3]) / 12.5 - (19.5 * 2.7 + 2)) < 1e-9, 'the far end is 19.5 bays and two metres from the cross aisle')
})

test('a real day is replayed exactly: these orders, these deliveries, this stock', () => {
  const data = load('EARLY,2026-03-02 05:00,A1,2\nNOON,2026-03-02 12:00,A1,3\nNOON,2026-03-02 12:00,B2,1\nLATE,2026-03-02 14:45,A1,9\nNEXT,2026-03-03 09:00,A1,9', {
    deliveries: 'Delivery,Date,Product,Quantity\nD1,2026-03-02 08:00,C3,70\nD2,2026-03-02 15:30,C3,1', stock: 'Product,Quantity,Bin\nA1,40,A-03\nB2,0,',
  })
  const { w, sim } = start(openDay(data, { ...LAYOUT, day: '2026-03-02' }), { crew: 3 })
  const parties = () => w.db.prepare('SELECT party FROM orders ORDER BY id').all().map((o) => o.party)
  sim.advance(60); assert.deepEqual(parties(), ['EARLY'])
  assert.deepEqual(w.db.prepare("SELECT to_bin bin, qty FROM moves WHERE reason = 'opening'").all().map((m) => ({ ...m })), [{ bin: 'A-03', qty: 40 }])
  sim.advance(1e6); assert.deepEqual(parties(), ['EARLY', 'D1', 'NOON'])
  const { asked, late, lateTrucks, shipped, left } = sim.result()
  assert.deepEqual({ asked, late, lateTrucks, shipped, new: left.new }, { asked: 2, late: 1, lateTrucks: 1, shipped: 1, new: 1 }, 'NOON waits for B2, which has no stock')
  assert.deepEqual(w.state().orders.find((o) => o.party === 'NOON').lacking, ['B2'])
  assert.equal(w.db.prepare("SELECT sum(qty) n FROM moves WHERE sku = 'C3' AND from_bin IS NULL").get().n, 70)
  assert.deepEqual(w.audit(), [])
})

test('orders without stock do not hold up the ones behind them', () => {
  const rows = [...Array.from({ length: 80 }, (_, i) => `S${i},2026-03-02,GONE,1`), ...Array.from({ length: 10 }, (_, i) => `T${i},2026-03-02,A1,1`)]
  const { sim } = start(openDay(load(rows.join('\n'), { stock: 'Product,Quantity\nA1,50' }), { ...LAYOUT, day: '2026-03-02' }), { crew: 3 })
  sim.advance(1e6)
  const { shipped, cancelled, left } = sim.result() // an order for one unit is cancelled if that unit turns out to be missing
  assert.equal(shipped + cancelled, 10); assert.ok(shipped >= 8); assert.equal(left.new, 80)
})

test('a layout or day that cannot work is refused with a reason', () => {
  const data = load('1,2026-03-02,A1,2000', { stock: 'Product,Quantity,Bin\nA1,70,A-01\nA1,5,Z-09' }), bare = load('1,2026-03-02,A1,2000')
  const open = (d, extra) => () => openDay(d, { ...LAYOUT, day: '2026-03-02', ...extra })
  assert.throws(open(data), /2 bins in the stock file do not fit this layout. A-01 holds 70 units and a bin takes 60/)
  assert.throws(open(data, { cap: 80 }), /Z-09 is not in it. Bins run from A-01 to B-10/)
  assert.throws(open(bare), /needs about 34 bins and it has 20/)
  assert.throws(open(bare, { day: '2026-03-09' }), /Choose a day/)
  assert.throws(open(bare, { aisles: 0 }), /Aisles: enter 1 to 40/)
  assert.throws(open(bare, { aisles: 40, bays: 60, levels: 8 }), /38,400 bins/)
  assert.throws(open(bare, { opens: '7' }), /time the shift starts/)
  assert.throws(() => start(openDay(bare, { ...LAYOUT, cap: 200, day: '2026-03-02', opens: '22:00' })), /past midnight/)
})

test('the planner sizes the crew for the real day', async () => {
  const sample = Object.fromEntries(['orders', 'deliveries', 'stock'].map((n) => [n, readFileSync(new URL(`sample/${n}.csv`, import.meta.url), 'utf8')]))
  const data = checkFiles(sample), lines = sample.orders.trim().split('\n').slice(1).map((l) => l.split(','))
  assert.ok(data.reports.every((r) => r.rejected === 0))
  assert.equal(summary(data).days.reduce((a, d) => a + d.units, 0), lines.reduce((a, l) => a + Number(l[4]), 0), 'units by day add up to the file')
  const inTime = new Set(lines.filter((l) => l[1] === '2026-03-05' && l[2] < '14:30').map((l) => l[0])).size
  const real = openDay(data, { ...LAYOUT, aisles: 6, bays: 12, levels: 2, day: '2026-03-05' }), { cfg, plans: [one, cart], real: note } = await planCrew({}, real)
  assert.equal(cfg.orders, inTime); assert.equal(note.late, 420 - inTime)
  assert.ok(cart.need && one.need && cart.need <= one.need)
  assert.ok(cart.rows.find((r) => r.crew === cart.need).sure >= 0.98)
  const at = async (cutoff) => planToday({ have: 6, cutoff }, real), early = await at(30), later = await at(0)
  for (const r of [early, later]) assert.equal(r.cfg.orders + r.real.late, 420, 'every order of the day either counts or is named as late')
  const gap = against(outcome('today', later), outcome('today', early))
  assert.equal(gap.reached, null, 'a later truck brings other orders'); assert.equal(gap.shipped, later.now.shipped - early.now.shipped)
  const bad = await planTrouble({ delay: 60 }, real)
  assert.equal(bad.now.crew, cart.need); assert.deepEqual(bad.troubles.map((t) => t.what), ['absent', 'delay', 'slow'], 'more orders cannot be tried on a loaded day')
  const first = (late) => { const { w, sim } = start(real, { late }); for (let t = 0; t < 480; t++) { sim.advance(60); if (w.db.prepare("SELECT 1 FROM orders WHERE kind = 'in'").get()) return t } return null }
  assert.equal(first(60) - first(0), 60, 'its deliveries come an hour later')
})

test('finish time and hours are counted until the last order is loaded', () => {
  const real = openDay(load('1,2026-03-02,A1,2\n2,2026-03-02,A1,3'), { ...LAYOUT, day: '2026-03-02' })
  const { w, sim } = start(real, { crew: 1, lunch: 0, breaks: 0 })
  let loaded = null
  for (let i = 0; i < 2880; i++) { sim.advance(10); if (loaded === null && w.db.prepare("SELECT count(*) n FROM orders WHERE status = 'shipped'").get().n === 2) loaded = (i + 1) * 10 }
  const { finish } = sim.result()
  assert.ok(loaded && Math.abs(finish.at - loaded) <= 10, 'the moment the last order shipped')
  assert.ok(Math.abs(finish.hours - finish.at / 3600) < 1e-9, 'one worker without breaks worked exactly until then')
  // An order at noon keeps both people there past every break: hours are two people's time minus 2 x 60 minutes.
  const late = start(openDay(load('1,2026-03-02,A1,2\n2,2026-03-02 14:00,A1,3'), { ...LAYOUT, day: '2026-03-02' }), { crew: 2, breaks: 2, breakMin: 15, lunch: 30 }).sim
  late.advance(1e6)
  const f = late.result().finish, walked = 2 * f.at / 3600 - 2 - f.hours // walking to the break room counts as break
  assert.ok(f.at > 7 * 3600 && walked >= 0 && walked < 0.1)
})

test('without a stock file nothing goes missing, so no order is cancelled for it', () => {
  const { w, sim } = start(openDay(load(Array.from({ length: 300 }, (_, i) => `${i},2026-03-02,P${i % 50},1`).join('\n')), { ...LAYOUT, aisles: 6, day: '2026-03-02' }))
  sim.advance(1e6)
  const { shipped, cancelled, short } = sim.result()
  assert.deepEqual({ shipped, cancelled, short }, { shipped: 300, cancelled: 0, short: 0 }); assert.deepEqual(w.audit(), [])
})

test('the comparison reports how far the replay is from what happened', async () => {
  const real = openDay(load(Array.from({ length: 60 }, (_, i) => `${i},2026-03-02,A1,2`).join('\n')), { ...LAYOUT, day: '2026-03-02' })
  const cfg = { ...DEFAULTS, crew: 2 }, first = await compareDay(cfg, real, { shipped: 60, hours: 10, finish: '12:00' })
  const mean = [11, 22, 33].map((d) => { const w = openWms(); seedDay(w, real); const s = createSim(w, d, real); s.start(cfg); s.advance(1e6); return s.result() }).reduce((a, r) => a + r.finish.at / 3, 0)
  assert.ok(Math.abs(first.finish.replay - mean) < 1e-6, 'the average of the three runs')
  assert.equal(first.finish.actual, 5 * 3600)
  assert.ok(Math.abs(first.hours.diff - (first.hours.replay - 10) / 10) < 1e-12)
  const again = await compareDay(cfg, real, { shipped: 60, hours: first.hours.replay / 2, finish: '12:00' })
  assert.ok(Math.abs(again.hours.diff - 1) < 1e-9, 'twice what happened is 100% over')
  assert.ok(first.most === 10)
  assert.ok(first.slower > 0.1 && first.faster > 0.1, 'all orders wait at opening, so the finish follows the pace of work')
  const calm = openDay(load('1,2026-03-02,A1,2\n2,2026-03-02 13:00,A1,2'), { ...LAYOUT, day: '2026-03-02' }), idle = await compareDay(cfg, calm, { shipped: 2, hours: 10, finish: '13:05' })
  assert.ok(idle.slower < 0.05 && idle.faster < 0.05, 'the finish follows the last order, whatever the pace')
  const quick = { ...cfg, crew: 1, walk: 2, pick: 1, unit: 1, box: 1, pack: 1, packUnit: 1, load: 1 }, tiny = await compareDay(quick, real, { shipped: 60, hours: 1, finish: '12:00' })
  assert.ok(tiny.slower > 0.15 && tiny.faster > 0.15, 'one second jobs also get 25% slower and faster')
  assert.equal(first.noStock, 0)
  const half = openDay(checkFiles({ orders: HEAD + Array.from({ length: 60 }, (_, i) => `${i},2026-03-02,A1,2`).join('\n'), stock: 'Product,Quantity\nA1,60' }), { ...LAYOUT, day: '2026-03-02' })
  assert.ok((await compareDay(cfg, half, { shipped: 60, hours: 10, finish: '12:00' })).noStock >= 30, 'orders the stock could not fill are counted')
  const refuse = (actual, message) => assert.rejects(compareDay(cfg, real, { shipped: 60, hours: 10, finish: '12:00', ...actual }), message)
  await refuse({ shipped: 0 }, /Orders shipped/); await refuse({ hours: '10' }, /Hours worked/); await refuse({ finish: '25:00' }, /last order/); await refuse({ finish: '06:30' }, /after the shift starts at 07:00/)
  await assert.rejects(compareDay(cfg, null, {}), /Open one of your own days/)
})

test('your files stay apart from the demo, survive a restart and can be deleted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wms-')), file = join(dir, 'yours.json')
  const run = async (work) => {
    const { server, wms } = createApp(undefined, file)
    server.listen(0, '127.0.0.1'); await once(server, 'listening')
    const call = async (path, body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() } }
    try { await work(call, wms) } finally { server.close() }
  }
  try {
    await run(async (call, demo) => {
      const before = demo.state()
      assert.equal((await call('/api/day', { ...LAYOUT, day: '2026-03-02' })).data.error, 'Load your files first')
      const big = `${HEAD}1,2026-03-02,É1,2\n${`2,2026-03-02,${'é'.repeat(50)},1\n`.repeat(4000)}`
      assert.equal((await call('/api/files', { orders: big })).data.reports[0].accepted, 4001, 'larger than one chunk, with letters of two bytes')
      assert.equal((await call('/api/files', { orders: 'bad' })).status, 400)
      assert.equal((await call('/api/data')).data.days[0].orders, 2, 'a bad file leaves the good one in place')
      assert.equal((await call('/api/day', { ...LAYOUT, cap: 5000, day: '2026-03-02' })).status, 200)
      for (let i = 0; i < 2; i++) await call('/api/sim', { do: 'start', cfg: { ...DEFAULTS }, pace: 240 })
      const { data: s } = await call('/api/state')
      assert.deepEqual(s.products.map((p) => p.sku), ['É1', 'É'.repeat(50)]); assert.equal(s.sim.real.day, '2026-03-02')
      assert.ok(s.kpi.onHand <= 4002, 'starting twice does not double the stock')
      assert.deepEqual(demo.state(), before, 'the demo is untouched')
      await call('/api/sim', { do: 'pause' })
      assert.equal((await call('/api/compare', { cfg: { ...DEFAULTS, unit: 0, packUnit: 0 }, actual: { shipped: 2, hours: 70, finish: '14:00' } })).status, 200)
    })
    await run(async (call) => {
      const { data } = await call('/api/data')
      assert.equal(data.days[0].units, 4002); assert.equal(data.setup.cap, 5000)
      assert.deepEqual(data.actual, { '2026-03-02': { shipped: 2, hours: 70, finish: '14:00', crew: 10 } })
      assert.equal((await call('/api/state')).data.sim.real, null, 'it opens on the demo')
      await call('/api/forget', {}); assert.equal(existsSync(file), false); assert.equal((await call('/api/data')).data, null)
    })
  } finally { rmSync(dir, { recursive: true }) }
})

test('a bin listed with nothing in it can be used', () => {
  const bins = openDay(load('1,2026-03-02,A1,1'), { ...LAYOUT, aisles: 3, bays: 20, day: '2026-03-02' }).racks.map((r) => r[0])
  for (const n of [118, 120]) {
    const stock = `Product,Quantity,Bin\n${bins.slice(0, n).map((bin, i) => `Z${i},0,${bin}`).join('\n')}\nA1,5,\nB2,5,\nC3,5,`
    const day = openDay(load('1,2026-03-02,A1,1', { stock }), { ...LAYOUT, aisles: 3, bays: 20, day: '2026-03-02' })
    assert.equal(new Set(day.placed.map((p) => p[2])).size, 3, `${n} empty bins`)
    seedDay(openWms(), day)
  }
})

test('a line that takes an order past the most one line can hold is rejected', () => {
  const { reports: [r], days } = load('1,2026-03-02,A1,600000\n1,2026-03-02,A1,600000\n1,2026-03-02,A1,400000')
  assert.deepEqual([r.rows, r.accepted, r.rejected, r.units, r.merged], [3, 2, 1, 1000000, 1])
  assert.equal(r.problems[0].line, 3); assert.match(r.problems[0].reason, /more than 1,000,000/)
  assert.deepEqual(days[0].orders[0].lines, [['A1', 1000000]])
})

test('a day has its own mark, which changes with the file and with the layout', () => {
  const mark = (rows, extra) => openDay(load(rows), { ...LAYOUT, day: '2026-03-02', ...extra }).id
  const usual = mark('1,2026-03-02,A1,1')
  assert.ok(usual)
  assert.equal(mark('1,2026-03-02,A1,1'), usual)
  assert.notEqual(mark('1,2026-03-02,A1,2'), usual)
  assert.notEqual(mark('1,2026-03-02,A1,1', { bays: LAYOUT.bays + 1 }), usual)
})
