import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dayOf, planMix, runDay } from './demo.mjs'
import { DEFAULTS } from './public/settings.js'

const onTime = async (s, day, bulk = false) => { const cfg = { ...DEFAULTS, ...s }, r = await runDay({ day, real: null, bulk, cfg: { ...cfg, ...dayOf(cfg, day) } }); return r.shipped * 100 >= r.asked * 98 }
const DAYS = Array.from({ length: 40 }, (_, i) => 11 * (i + 1))
// Counted without the planner: 35 of 40 days. Six misses settle it.
const copes = async (cfg, bulk) => {
  let missed = 0
  for (const days of [DAYS.slice(0, 6), DAYS.slice(6, 16), DAYS.slice(16)]) { missed += (await Promise.all(days.map((d) => onTime(cfg, d, bulk)))).filter((ok) => !ok).length; if (missed > 5) return false }
  return true
}

test('no cheaper mix of people and tables copes than the one it names', async () => {
  const { now, best, less } = await planMix({ orders: 200, tables: 6 }), price = (crew, tables) => 8 * (25 * crew + 2 * tables)
  assert.equal(best.cost, price(best.crew, best.tables)); assert.ok(best.cost < now.cost)
  assert.deepEqual((await planMix({ orders: 200, tables: 6 })).best, best, 'the same question gets the same answer')
  assert.ok(await copes({ ...best, orders: 200 }))
  const cheaper = [1, 4].flatMap((cart) => Array.from({ length: best.crew }, (_, c) => Array.from({ length: 8 }, (_, t) => ({ cart, crew: c + 1, tables: t + 1 }))).flat()).filter((s) => price(s.crew, s.tables) < best.cost)
  for (let i = 0; i < cheaper.length; i += 4) assert.ok(!(await Promise.all(cheaper.slice(i, i + 4).map((s) => copes({ orders: 200, ...s })))).some(Boolean))
  assert.ok(less.every((l) => l.reached < 35), 'one step less of anything falls short')
})

test('with bulk aisles it also weighs forklifts and shelf size, and checks itself on new days', async () => {
  const input = { orders: 150, forklifts: 3 }, { now, best, less, bulk } = await planMix(input, null, true)
  assert.ok(bulk && best.forklifts < 3 && best.cost < now.cost)
  assert.ok(Math.abs(best.cost - (8 * (25 * best.crew + 2 * best.tables + 8 * best.forklifts) + (120 * best.shelf * 5) / 1000 + (42 * (1.2 + 4 + 24 + 4 + 0.6 + 0.48 * 42) * 110 + 640 * 12) / 250 + 100 * best.carriers)) < 1e-6)
  assert.ok(Math.abs(Object.values(best.costs).reduce((a, b) => a + b) - best.cost) < 1e-6, 'the parts add up')
  assert.ok(await copes({ ...input, ...best }, true))
  assert.ok(best.reached >= 35 && best.check.reached <= 40 && best.check.average > 0.9)
  assert.ok(less.some((l) => l.what === 'crew'))
})

test('a building that falls short as it is still gets a mix that works, and an impossible day gets none', async () => {
  const short = await planMix({ orders: 400, tables: 1 })
  assert.equal(short.now, null); assert.ok(short.best.tables > 1)
  const never = await planMix({ orders: 300, hours: 1, lunch: 0, breaks: 0, pick: 600 })
  assert.equal(never.best, null); assert.deepEqual(never.less, [])
})

test('when orders do not fit on the trucks, it adds trucks, and says so when even that is not enough', async () => {
  const { now, best, less } = await planMix({ spaces: 8, carriers: 2, orders: 200 }, null, true)
  assert.equal(now, null)
  assert.ok(best.carriers > 2 && await copes({ spaces: 8, orders: 200, ...best }, true))
  assert.ok(less.some((l) => l.what === 'carriers' && l.reached < 35), 'one truck less falls short')
  const never = await planMix({ spaces: 1, carriers: 2, orders: 200 }, null, true)
  assert.equal(never.best, null); assert.equal(never.limit, 'space')
})

test('smaller shelves are tried again with every number of tables, as more tables do not always ship more', async () => {
  const { best } = await planMix({}, null, true), found = { crew: 6, cart: 4, tables: 2, forklifts: 1, shelf: 120 } // all 432 cheaper setups with 4 or more workers were run, and none copes
  assert.ok(await copes({ ...found, orders: 300 }, true))
  assert.ok(best.cost < 2695.91, `${best.cost}`) // what that one costs, building and trucks included
  assert.ok(best.carriers > 3 && await copes({ orders: 300, ...best }, true), 'a fourth truck costs less than the people it saves')
})
