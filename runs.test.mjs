import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULTS, addRun, against, differ, outcome, payback, safe } from './public/settings.js'

test('settings read back from storage keep only known numbers in range', () => {
  assert.deepEqual(safe({ orders: 600, crew: 'abc', tables: 999, zz: 1, walk: NaN, hours: null }), { orders: 600 })
  for (const broken of [null, undefined, 'x', []]) assert.deepEqual(safe(broken), {})
  assert.deepEqual(safe(DEFAULTS), DEFAULTS)
})
test('only the settings asked about count as different', () => {
  const now = { ...DEFAULTS, orders: 600, wrap: 1 }
  assert.deepEqual(differ(now, DEFAULTS), ['orders', 'wrap'])
  assert.deepEqual(differ(now, DEFAULTS, ['orders', 'tables']), ['orders'])
})

const about = { cfg: { target: 98 }, days: 40, good: 35 }, row = (crew, cost, reached) => ({ crew, cost, reached, shipped: 390 })
test('a crew plan is feasible with the fewest workers of either method, and carts win a tie', () => {
  const one = { cart: 1, need: 7, rows: [row(6, 60, 20), row(7, 70, 36)] }, cart = { cart: 4, need: 6, rows: [row(5, 50, 9), row(6, 60, 35)] }
  assert.deepEqual(outcome('plan', { ...about, plans: [one, cart] }), { days: 40, good: 35, target: 98, ok: true, crew: 6, cart: 4, cost: 60, reached: 35, shipped: 390, orders: null, limit: null })
  assert.equal(outcome('plan', { ...about, plans: [{ ...one, need: 6 }, cart] }).cart, 4)
  assert.equal(outcome('plan', { ...about, plans: [one, { ...cart, need: null, stuck: 6 }] }).cart, 1)
})
test('a crew plan that falls short says how far the biggest crew came and what is in the way', () => {
  const p = { cart: 4, need: null, stuck: 50, limit: 'packed', rows: [row(50, 500, 12)] }, o = outcome('plan', { ...about, plans: [p] })
  assert.deepEqual([o.ok, o.crew, o.reached, o.limit], [false, 50, 12, 'packed'])
})
test('a mix is feasible when one was found', () => {
  assert.equal(outcome('mix', { ...about, best: { crew: 4, cart: 4, cost: 2432, reached: 35 } }).cost, 2432)
  assert.deepEqual([outcome('mix', { ...about, best: null, limit: 'space' }).ok, outcome('mix', { ...about, best: null, limit: 'space' }).limit], [false, 'space'])
})
test('a mix that fails on new days is not feasible, and is no saving', () => {
  const mix = (again) => outcome('mix', { ...about, best: { crew: 4, cart: 4, cost: 2432, reached: 35, shipped: 296, check: { reached: again } } }), base = { ok: true, crew: 7, cost: 2976, reached: 35, target: 98 }
  assert.deepEqual([mix(35).ok, mix(35).unproven], [true, false])
  assert.deepEqual([mix(34).ok, mix(34).unproven, mix(34).again, mix(34).crew], [false, true, 34, 4])
  assert.deepEqual([against(mix(35), base).cost, against(mix(34), base).cost], [-544, null])
})
test('when the truck leaves later, the days on target are not compared, but the orders shipped are', () => {
  const today = (orders, reached, shipped) => outcome('today', { cfg: { target: 98, orders }, days: 40, good: 35, real: { day: '2026-03-05' }, now: { crew: 6, cart: 4, cost: 1248, reached, shipped } })
  assert.deepEqual(against(today(408, 33, 398), today(395, 31, 381)), { crew: 0, cost: 0, reached: null, shipped: 17 })
  assert.deepEqual(against(today(395, 33, 385), today(395, 31, 381)), { crew: 0, cost: 0, reached: 2, shipped: null })
})
test('a bad-day check counts the problems the crew copes with and reports the worst day', () => {
  const now = { crew: 7, cart: 4, cost: 70, reached: 40 }, r = { ...about, now, troubles: [{ reached: 35 }, { reached: 34 }, { reached: 0 }] }, o = outcome('trouble', r)
  assert.deepEqual([o.ok, o.copes, o.of, o.reached], [false, 1, 3, 0])
  assert.equal(outcome('trouble', { ...about, now: null, limit: 'new', troubles: [] }).ok, false)
})
test('a run is compared with the baseline only on figures that mean the same', () => {
  const base = { ok: true, crew: 7, cost: 2975.9, reached: 35, target: 98 }
  assert.deepEqual(against({ ...base, crew: 6, cost: 2696.4, reached: 37 }, base), { crew: -1, cost: -280, reached: 2, shipped: null })
  assert.deepEqual(against(base, base), { crew: 0, cost: 0, reached: 0, shipped: null })
  assert.deepEqual(against({ ...base, ok: false, crew: 8, reached: 17 }, base), { crew: null, cost: null, reached: -18, shipped: null }, 'a crew that is not enough is no saving')
  assert.deepEqual(against({ ...base, target: 95 }, base), { crew: 0, cost: 0, reached: null, shipped: null }, 'days on another target are other days')
  assert.deepEqual(against({ ...base, ok: false, copes: 2, reached: 30 }, base), { crew: 0, cost: 0, reached: null, shipped: null }, 'the worst bad day is not a normal day')
  assert.deepEqual(against({ ok: false, crew: null, cost: null, reached: null, target: 98 }, base), { crew: null, cost: null, reached: null, shipped: null })
})
test('the baseline stays when the list is full, and when its setup is run again', () => {
  const run = (at, orders, base) => ({ at, kind: 'plan', setup: { orders }, ...(base && { base }) }), ats = (list) => list.map((r) => r.at)
  const full = [run(3, 300), run(2, 200), run(1, 100, true)]
  assert.deepEqual(ats(addRun(full, run(4, 400), 3)), [4, 3, 1])
  const again = addRun(full, run(4, 100), 3)
  assert.deepEqual([ats(again), again[0].base], [[4, 3, 2], true])
  assert.equal(addRun(full, { ...run(4, 100), kind: 'mix' }, 9).filter((r) => r.base).length, 1)
})
test('today\'s crew can be the baseline, even when it falls short', () => {
  const now = outcome('today', { ...about, now: { crew: 5, cart: 4, cost: 2576, reached: 33 } })
  assert.deepEqual([now.ok, now.crew, now.reached], [false, 5, 33])
  assert.deepEqual(against({ ok: true, crew: 7, cost: 2976, reached: 35, target: 98 }, now), { crew: 2, cost: 400, reached: 2, shipped: null })
  assert.equal(outcome('today', { ...about, now: { crew: 9, cart: 4, cost: 3376, reached: 36 } }).ok, true)
})
test('a one-time cost is paid back by what a setup saves in a year', () => {
  const base = { ok: true, crew: 7, cost: 3000.4, reached: 36, target: 98, shipped: 390, setup: {} }, run = { ...base, crew: 6, cost: 2799.6 }
  assert.deepEqual(payback(run, base, 25000, 250), { save: 50000, months: 6 }) // $3,000 - $2,800 = $200 a shift, 250 shifts
  assert.deepEqual(payback(run, base, 0, 250), { save: 50000, months: null })
  assert.deepEqual(payback(base, run, 25000, 250), { save: -50000, months: null }, 'a setup that costs more never pays back')
  assert.deepEqual(payback(base, base, 25000, 250), { save: 0, months: null })
})
test('a lower cost is no saving when the service, the work or the prices are not the same', () => {
  const base = { ok: true, crew: 7, cost: 3000, reached: 36, target: 98, shipped: 390, setup: {} }, run = { ...base, crew: 5, cost: 2000 }, why = (r, b = base) => payback(r, b, 1000, 250).why
  assert.equal(why({ ...run, ok: false, own: true }), 'short')
  assert.equal(why({ ...run, ok: false, unproven: true }), 'short')
  assert.equal(why({ ...run, copes: 5 }), 'bad')
  assert.deepEqual(payback({ ...run, setup: { orders: 200, wage: 20 } }, base, 1000, 250), { why: 'other', other: ['orders', 'wage'] })
  assert.equal(why({ ...run, shipped: 300 }), 'fewer')
  assert.equal(why(run, { ...base, ok: false }), 'base')
  assert.equal(payback(run, { ...base, ok: false, own: true }, 1000, 250).save, 250000, "today's crew counts, enough or not")
})
test('a run made again keeps its one-time cost', () => {
  const run = (at, once) => ({ at, kind: 'plan', setup: { orders: 300 }, ...(once && { once }) })
  assert.equal(addRun([run(1, 5000)], run(2), 9)[0].once, 5000)
})
