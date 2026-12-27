import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openWms } from './wms.mjs'
import { bulkHouse, seedBulk } from './bulk.mjs'
import { createSim, planCrew } from './demo.mjs'
import { createTraffic } from './traffic.mjs'
import { waysOf } from './public/paths.js'
import { DEFAULTS } from './public/settings.js'
import { checkFiles, openDay, seedDay } from './yours.mjs'

const LANE = 100, AISLE = { x: 50, y: 40 }, MOUTH = { x: 50, y: LANE }
const at = (x, y, more = {}) => ({ x, y, zone: null, riding: false, held: false, job: { path: [{ x: 0, y: 0 }] }, ...more })
const rules = (...workers) => createTraffic({ workers: () => workers, racks: [0, LANE - 1], metre: 1, drive: { gates: [20], road: 130 }, lanes: [80] })

test('a forklift has a narrow place to itself, people share it', () => {
  for (const [from, to] of [[MOUTH, AISLE], [{ x: 20, y: LANE }, { x: 20, y: 130 }], [{ x: 80, y: 130 }, { x: 80, y: 160 }]]) {
    const [ann, ben, lift] = [at(from.x, from.y), at(from.x, from.y), at(from.x, from.y, { riding: true })], mustWait = rules(ann, ben, lift)
    assert.equal(mustWait(ann, to), false)
    assert.equal(mustWait(ben, to), false, 'people share')
    assert.equal(mustWait(lift, to), true, 'the forklift waits for people')
  }
  const [one, two, ann] = [at(50, LANE, { riding: true }), at(50, LANE, { riding: true }), at(50, LANE)], mustWait = rules(one, two, ann)
  assert.deepEqual([one, two, ann].map((w) => mustWait(w, AISLE)), [false, true, true], 'and everyone waits for a forklift')
})

test('first come, first served, and leaving is always allowed', () => {
  const [ann, lift, ben] = [at(50, LANE), at(50, LANE, { riding: true }), at(50, LANE)], mustWait = rules(ann, lift, ben)
  mustWait(ann, AISLE)
  assert.equal(mustWait(lift, AISLE), true)
  assert.equal(mustWait(ben, AISLE), true, 'nobody slips in before a forklift that was there first')
  ann.y = 40
  assert.equal(mustWait(ann, MOUTH), false)
  ann.y = LANE; mustWait(ann, { x: 90, y: LANE })
  assert.equal(mustWait(ben, AISLE), true)
  assert.equal(mustWait(lift, AISLE), false)
})

test('a forklift keeps a gate until it is out on the other side', () => {
  const [lift, ann] = [at(20, LANE, { riding: true }), at(20, 130)], mustWait = rules(lift, ann), over = { x: 20, y: 130 }
  mustWait(lift, over); lift.y = 115
  assert.equal(mustWait(lift, over), false)
  assert.equal(mustWait(ann, { x: 20, y: LANE }), true, 'the forklift is still inside')
  lift.y = 130; mustWait(lift, { x: 60, y: 130 })
  assert.equal(mustWait(ann, { x: 20, y: LANE }), false)
})

test('one person at a time works at a bay', () => {
  const orders = 'Order,Date,Product,Quantity\n' + Array.from({ length: 12 }, (_, i) => `${i},2026-03-02,A1,3`).join('\n')
  const real = openDay(checkFiles({ orders }), { aisles: 2, bays: 5, levels: 1, cap: 60, bay: 2.7, gap: 5, opens: '07:00', day: '2026-03-02' })
  const w = openWms(); seedDay(w, real); const sim = createSim(w, 11, real); sim.start({ ...DEFAULTS, crew: 6, cart: 1 })
  const bay = w.db.prepare("SELECT y FROM bins WHERE code = (SELECT bin FROM products WHERE sku = 'A1')").get().y; let queued = 0
  for (let s = 0; s < 3600; s += 5) {
    sim.advance(5)
    const here = sim.view().workers.filter((x) => x.y === bay), busy = here.filter((x) => x.type === 'pick')
    assert.ok(busy.length <= 1, `${busy.length} people pick at one bay`); queued += here.length - busy.length
  }
  assert.ok(queued > 0, 'the others wait behind')
  assert.ok(sim.result().share.wait > 0)
})

test('a forklift stops for someone walking or working in front of it, not for someone behind, beside or standing aside', () => {
  const stops = (x, y, more) => { const lift = at(10, LANE, { riding: true }); return rules(lift, at(x, y, more))(lift, { x: 60, y: LANE }) }
  assert.equal(stops(12, LANE), true)
  assert.equal(stops(12, LANE, { job: { path: [] } }), true, 'someone at work there')
  for (const [x, y, more] of [[8, LANE], [12, LANE + 2], [15, LANE], [12, LANE, { held: true }], [12, LANE, { job: null }], [12, LANE, { riding: true }]]) assert.equal(stops(x, y, more), false)
})

test('through a whole busy shift the rules hold, nobody gets stuck and every order ships', () => {
  const w = openWms(); seedBulk(w)
  const sim = createSim(w, 22, null, bulkHouse), { map } = bulkHouse, M = 12.5, [foot, drive] = [waysOf(map), waysOf(map, true)], tables = (map.yard.places.PACK[0] - 100) * map.u, before = new Map(), waits = new Map(); let longest = 0, close = 0
  sim.start({ ...DEFAULTS, crew: 12, forklifts: 4 })
  while (!sim.over()) {
    sim.advance(1)
    const { workers, clock } = sim.view(), inside = workers.filter((o) => o.y > map.ends.racks[0] && o.y < map.ends.racks[1] && o.type !== 'idle')
    for (const o of inside.filter((x) => x.lift !== null)) assert.ok(inside.every((x) => x === o || Math.abs(x.x - o.x) > 1), `${o.name} shares an aisle at ${clock}`)
    for (const o of workers) {
      const was = before.get(o.name), along = was && was.y === o.y && was.x !== o.x, wrong = o.lift === null ? drive : foot
      if (along) assert.ok(![wrong.lane, wrong.rear, wrong.road].some((y) => Math.abs(y - o.y) < 1), `${o.name} is on the ${o.lift === null ? 'forklift road' : 'walkway'} at ${clock}`)
      if (o.lift === null) continue
      assert.ok(!(o.x > tables && o.y > map.lane + 1 && !foot.outside(o)), `a forklift between the packing tables at ${clock}`)
      if (was && (was.x !== o.x || was.y !== o.y) && workers.some((p) => p.lift === null && Math.hypot(p.x - o.x, p.y - o.y) < 2 * M)) close++
    }
    for (const o of workers) if (o.type === 'receive' && o.y > map.lane + 300 * map.u) assert.ok(o.lift !== null, `${o.name} unloads a pallet by hand at ${clock}`)
    const crossing = workers.filter((o) => o.y > map.lane + 1 && o.y < map.lane + map.yard.places.BAY[1] * map.u - 1 && Math.abs(o.x - map.yard.places.BAY[0] * map.u) < 1)
    assert.ok(crossing.length < 2 || crossing.every((o) => o.lift === null) || crossing.every((o) => o.lift !== null), `a forklift and a person cross at the forklift bay at ${clock}`)
    for (const o of workers) before.set(o.name, { x: o.x, y: o.y })
    for (const o of workers) { const n = o.held ? (waits.get(o.name) ?? 0) + 1 : 0; waits.set(o.name, n); longest = Math.max(longest, n) }
  }
  const r = sim.result()
  assert.equal(r.shipped, r.asked)
  assert.ok(r.share.wait > 0.01, 'waiting is counted')
  assert.ok(close < 40, `moving forklifts were within 2 m of someone for ${close} seconds`) // 388 on average when they shared the aisles, 12 workers and 4 forklifts
  assert.ok(longest < 1800, `someone waited ${longest} seconds`)
  assert.ok(Math.abs(Object.values(r.share).reduce((a, b) => a + b) - 1) < 1e-9)
  assert.deepEqual(w.audit(), [])
})

test('the planner says when traffic is the limit', async () => {
  const { plans: [p] } = await planCrew({ ...DEFAULTS, cart: 1, orders: 700, tables: 12, spaces: 33 }, null, true)
  assert.equal(p.need, null)
  assert.equal(p.limit, 'traffic')
})
