import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dayOf, planCrew, runDay, settings, tester } from './demo.mjs'
import { DEFAULTS } from './public/settings.js'

const steady = { vary: 0, away: 0 } // every day the same number of orders, and everyone in

test('the planner finds the smallest crew for each picking method', async () => {
  const { plans } = await planCrew({ orders: 300, cart: 4 })
  assert.deepEqual(plans.map((p) => p.cart), [1, 4])
  for (const { need, rows } of plans) {
    const row = (n) => rows.find((r) => r.crew === n)
    assert.ok(row(need).ok && row(need).sure >= 0.98 && row(need).reached >= 35)
    assert.ok(!row(need - 1).ok)
  }
  assert.ok(plans[1].need < plans[0].need)
  assert.deepEqual(plans[0].rows.map((r) => r.crew), plans[1].rows.map((r) => r.crew), 'same crew sizes side by side')
})

test('the planner names the bottleneck when more people do not help', async () => {
  const [tables, stock] = await Promise.all([planCrew({ ...steady, orders: 400, cart: 1, tables: 1 }), planCrew({ ...steady, orders: 600, cart: 1, tables: 12, trucks: 1 })])
  assert.equal(tables.plans[0].need, null, 'one table packs at most 300 orders of 90 seconds in the 7.5 hours before the truck leaves')
  assert.equal(tables.plans[0].limit, 'picked', 'orders pile up in front of the tables')
  assert.ok(tables.plans[0].rows.find((r) => r.crew === tables.plans[0].stuck).tables > 0.7)
  assert.equal(stock.plans[0].limit, 'new', 'orders wait for stock')
  const tight = await planCrew({ ...steady, orders: 310, cart: 1, tables: 1 })
  assert.equal(tight.plans[0].limit, 'picked', 'orders miss the truck because the table is full, so the table is to blame')
})

test('the planner says so when 50 workers are not enough, and refuses bad settings', async () => {
  const { plans } = await planCrew({ orders: 300, hours: 1, lunch: 0, breaks: 0, pick: 600, cart: 1 })
  assert.equal(plans.length, 1, 'nothing to compare without a cart')
  assert.equal(plans[0].need, null)
  assert.equal(plans[0].stuck, 50)
  await assert.rejects(planCrew({ orders: 5 }), /10 to 1000/)
  await assert.rejects(planCrew({ hours: 1 }), /half the shift/)
})

test('the planner does not give up while more people still help', async () => {
  const { plans: [p] } = await planCrew({ ...steady, orders: 300, cart: 1, tables: 1 })
  assert.ok(p.need > 16, 'a crowd of 32 ships 294 or more on 35 of 40 days, 16 do not')
  assert.ok(p.rows.find((r) => r.crew === p.need).sure >= 0.98)
})

test('a higher service target takes a bigger crew, and every level has its price', async () => {
  const [low, high] = await Promise.all([90, 99].map((target) => planCrew({ ...steady, orders: 350, cart: 1, target, wage: 22.5, lift: 500 })))
  assert.equal(low.plans[0].need, 6); assert.equal(high.plans[0].need, 7)
  assert.deepEqual(low.plans[0].levels, high.plans[0].levels, 'the price of a level does not depend on the target')
  assert.deepEqual(low.plans[0].levels.map((l) => l.level), [90, 95, 98, 99, 100])
  assert.equal(low.plans[0].levels[0].cost, 6 * 8 * 22.5 + 3 * 8 * 2, 'six people and three tables for eight hours, and no forklifts or pick shelves in this warehouse')
  const { plans: [other] } = await planCrew({ orders: 200, cart: 1, target: 85 })
  assert.deepEqual(other.levels.map((l) => l.level), [85, 90, 95, 98, 99, 100], 'your own target is in the list')
})

test('forklifts are paid for too, and orders with missing items are on time but not complete', async () => {
  const { plans: [p] } = await planCrew({ orders: 100, cart: 1, wage: 30, lift: 10, table: 2, shelving: 5, forklifts: 3 }, null, true)
  for (const r of p.rows) assert.ok(Math.abs(r.cost - (8 * (r.crew * 30 + 3 * 10 + 3 * 2) + 120 * 0.12 * 5 + (42 * (1.2 + 4 + 24 + 4 + 0.6 + 0.48 * 42) * 110 + 640 * 12) / 250 + 3 * 100)) < 1e-6, 'people, forklifts and tables by the hour, 120 shelves of 120 units, 42 by 53.96 metres with 640 pallet spaces over 250 shifts, and three trucks')
  const { plans: [busy] } = await planCrew({ orders: 300, cart: 1 }, null, true), row = busy.rows.find((r) => r.crew === busy.need)
  assert.ok(row.complete < row.shipped / 300 && row.complete > 0.97, `${row.complete} complete, ${row.shipped} shipped`)
  // Both average the days the same way: dividing the average orders instead once showed more orders complete than on time.
  for (const r of busy.rows) assert.ok(r.average >= r.complete && r.average <= 1, `${r.crew} workers: ${r.average} on time, ${r.complete} complete`)
})

test('the planner never names a bigger crew than one it saw cope', async () => {
  const { plans } = await planCrew({ orders: 400, target: 100 })
  for (const p of plans) {
    assert.equal(p.need, p.rows.find((r) => r.ok).crew)
    p.levels.reduce((a, b) => { assert.ok(a.need <= b.need, 'more service never takes fewer people'); return b })
  }
})

test('impossible targets and costs are refused', async () => {
  for (const [bad, why] of [[{ target: 101 }, /50 to 100/], [{ target: 97.5 }, /50 to 100/], [{ wage: -1 }, /0 to 1000/], [{ lift: '8' }, /0 to 1000/]]) await assert.rejects(planCrew(bad), why)
})

test('a crew has to reach the target on 35 of 40 days that differ, not just on a few lucky ones', async () => {
  const input = { ...DEFAULTS, cart: 1, orders: 300 }, { days, good, plans: [p] } = await planCrew(input, null, true)
  assert.deepEqual([days, good], [40, 35])
  const list = await Promise.all(Array.from({ length: 40 }, async (_, i) => { const day = 11 * (i + 1), cfg = { ...input, crew: 5 }, r = await runDay({ day, real: null, bulk: true, cfg: { ...cfg, ...dayOf(cfg, day) } }); return r.shipped / r.asked }))
  const five = p.rows.find((r) => r.crew === 5)
  assert.equal(five.reached, list.filter((n) => n >= 0.98).length)
  assert.equal(five.sure, list.toSorted((a, b) => a - b)[5])
  assert.ok(five.reached > 20 && five.reached < 35 && !five.ok && p.need > 5)
})

test('days differ in orders and in who is away, the same way for every setup', () => {
  const cfg = settings({ crew: 6 }), all = Array.from({ length: 40 }, (_, i) => 11 * (i + 1)), days = all.map((d) => dayOf(cfg, d)), mean = days.reduce((a, d) => a + d.orders, 0) / 40
  assert.ok(Math.abs(mean - 300) < 2, `${mean} on average`)
  const spread = Math.sqrt(days.reduce((a, d) => a + (d.orders - mean) ** 2, 0) / 40); assert.ok(spread > 27 && spread < 32, `${spread}`)
  const seven = all.map((d) => dayOf({ ...cfg, crew: 7 }, d))
  assert.deepEqual(seven.map((d) => d.orders), days.map((d) => d.orders))
  assert.ok(seven.every((d, i) => [0, 1].includes(d.crew - days[i].crew)), 'one more person never changes who else is away')
  const away = Array.from({ length: 1000 }, (_, i) => 50 - dayOf({ ...cfg, crew: 50 }, i + 1).crew).reduce((a, b) => a + b, 0) / 50000
  assert.ok(Math.abs(away - 0.05) < 0.005, `${away} away`)
  assert.deepEqual(dayOf({ ...cfg, ...steady }, 33), { orders: 300, crew: 6 })
  assert.equal(dayOf(cfg, 33, {}).orders, 300, 'a real day keeps its own orders')
})
test('a crew between two that fail is still found when a crowd gets in its own way', async () => {
  const { need, stuck } = await tester({ target: 98 }, null, false, async (cfg, real, bulk, days) => days.map((day) => { const good = { 6: 30, 7: 40, 8: 40, 9: 40, 10: 32 }[cfg.crew] ?? 0; return { asked: 100, shipped: day / 11 <= good ? 100 : 95 } })).smallest({}, 98, 6, 10)
  assert.deepEqual([need, stuck], [7, undefined])
})
test('when units are in the building but not on the shelf, refilling is the limit and not stock', async () => {
  const { plans } = await planCrew({ shelf: 60, tables: 4 }, null, true)
  assert.ok(plans.every((p) => p.need === null && ['refill', 'traffic'].includes(p.limit)), JSON.stringify(plans.map((p) => p.limit)))
})
