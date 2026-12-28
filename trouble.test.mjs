import test from 'node:test'
import assert from 'node:assert/strict'
import { dayOf, planToday, planTrouble, runDay } from './demo.mjs'
import { DEFAULTS } from './public/settings.js'

const DAYS = Array.from({ length: 40 }, (_, i) => 11 * (i + 1))
// Counted without the planner. A problem day is otherwise a plain one, a normal day goes up and down.
const hits = async (s, bulk = false) => { const cfg = { ...DEFAULTS, vary: 0, away: 0, ...s }; return (await Promise.all(DAYS.map((day) => runDay({ day, real: null, bulk, cfg: { ...cfg, ...dayOf(cfg, day) } })))).filter((d) => d.shipped * 100 >= d.asked * 98).length }

test('each problem is tried on the crew of a normal day, and the crew it takes is the smallest that copes', async () => {
  const { now, troubles } = await planTrouble({ orders: 200, cart: 1, peak: 50, absent: 1, delay: 240, slow: 50 }), base = { orders: 200, cart: 1, crew: now.crew }
  assert.ok(now.reached >= 35 && (await hits({ ...base, vary: 10, away: 5, crew: now.crew - 1 })) < 35)
  const [absent, peak, delay, slow] = troubles
  assert.deepEqual(troubles.map((t) => t.what), ['absent', 'peak', 'delay', 'slow'], 'one at a time, and forklifts only in the bulk warehouse')
  assert.equal(absent.reached, await hits({ ...base, crew: now.crew - 1 }))
  assert.ok(await hits({ ...base, crew: absent.need - 1 }) >= 35, 'the crew to book copes without one')
  assert.ok(absent.need === now.crew || await hits({ ...base, crew: absent.need - 2 }) < 35); assert.equal(absent.extra, (absent.need - now.crew) * 8 * 25)
  assert.equal(peak.reached, await hits({ ...base, orders: 300 }))
  assert.ok(peak.need > now.crew && (await hits({ ...base, orders: 300, crew: peak.need })) >= 35 && (await hits({ ...base, orders: 300, crew: peak.need - 1 })) < 35)
  assert.equal(peak.extra, (peak.need - now.crew) * 8 * 25)
  assert.equal(delay.reached, await hits({ ...base, late: 240 }))
  const longer = { walk: 0.8, drive: 2.5 / 1.5, ...Object.fromEntries(['pick', 'unit', 'box', 'pack', 'packUnit', 'load', 'receive', 'putaway', 'count', 'pallet', 'refill', 'wrap', 'raise'].map((k) => [k, DEFAULTS[k] * 1.5])) }
  assert.equal(slow.reached, await hits({ ...base, ...longer })); assert.ok(slow.need > now.crew && await hits({ ...base, ...longer, crew: slow.need }) >= 35 && await hits({ ...base, ...longer, crew: slow.need - 1 }) < 35)
})
test('losing the only forklift stops the bulk warehouse, and a problem set to zero is left out', async () => {
  const { troubles } = await planTrouble({ orders: 150, cart: 1, forklifts: 1, broken: 1, absent: 0, peak: 0, delay: 0, slow: 0 }, null, true)
  assert.deepEqual(troubles, [{ what: 'broken', n: 1, reached: 0, shipped: 0, need: null, limit: 'lifts' }])
})
test('deliveries that are already very late can only be delayed up to the latest the form allows', async () => {
  const { troubles } = await planTrouble({ orders: 50, late: 400, delay: 120, absent: 0, peak: 0, slow: 0 })
  assert.deepEqual(troubles.map((t) => [t.what, t.n]), [['delay', 80]])
})
test('a crew with nobody left ships nothing, and a normal day that falls short is said first', async () => {
  const { now, troubles: [absent] } = await planTrouble({ orders: 50, absent: 20, peak: 0, delay: 0, slow: 0 })
  assert.deepEqual([absent.reached, absent.shipped], [0, 0]); assert.ok(absent.need > 20 && absent.need <= now.crew + 20)
  const short = await planTrouble({ orders: 300, hours: 1, lunch: 0, breaks: 0, pick: 600 })
  assert.equal(short.now, null); assert.ok(short.limit)
  await assert.rejects(planTrouble({ orders: 900 }), /over 1000 orders/)
})
test('late deliveries arrive later', async () => {
  const { openWms } = await import('./wms.mjs'), { createSim, seed } = await import('./demo.mjs')
  const first = (late) => { const w = openWms(); seed(w); const s = createSim(w); s.start({ ...DEFAULTS, late }); for (let t = 0; t < 480; t += 5) { s.advance(300); if (w.db.prepare("SELECT 1 FROM orders WHERE kind = 'in'").get()) return t } return null }
  const usual = first(0), later = first(120)
  assert.ok(usual !== null && later >= 120 && later > usual, `${usual} then ${later}`)
})
test('a peak day more people can handle is never called hopeless', async () => {
  const s = { orders: 360, cart: 1, carriers: 4, tables: 5, spaces: 20, forklifts: 1 }, { troubles: [peak] } = await planTrouble({ ...s, peak: 20, absent: 0, broken: 0, delay: 0, slow: 0 }, null, true)
  assert.ok(peak.need, 'eight people do it')
  assert.ok(await hits({ ...s, orders: 432, crew: peak.need }, true) >= 35)
})
test('when trucks are too few on a peak day, it says how many it takes and what that costs', async () => {
  const s = { orders: 300, cart: 1 }, { now, troubles: [peak] } = await planTrouble({ ...s, peak: 30, absent: 0, broken: 0, delay: 0, slow: 0 }, null, true)
  assert.equal(peak.need, null); assert.equal(peak.limit, 'space')
  assert.ok(peak.more.carriers > 3 && peak.more.crew >= now.crew, 'nobody is sent home on a busy day')
  assert.ok(await hits({ ...s, orders: 390, ...peak.more, cart: now.cart }, true) >= 35)
  assert.ok(Math.abs(peak.extra - ((peak.more.carriers - 3) * 100 + (peak.more.crew - now.crew) * 200)) < 1e-6)
})
test('the crew you have today is run as it is, whether or not it is enough', async () => {
  for (const have of [3, 8]) {
    const { now, cfg } = await planToday({ orders: 200, cart: 1, have, crew: 20 }), reached = await hits({ orders: 200, cart: 1, vary: 10, away: 5, crew: have })
    assert.deepEqual([now.crew, now.cart, now.reached, now.cost, cfg.target], [have, 1, reached, have * 8 * 25 + 3 * 8 * 2, 98])
    assert.equal(reached >= 35, have === 8)
    assert.ok(now.average >= now.complete && now.average <= 1)
  }
  await assert.rejects(planToday({ have: 0 }), /Workers you have today/)
})
