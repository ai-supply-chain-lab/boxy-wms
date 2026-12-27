import assert from 'node:assert/strict'
import { test } from 'node:test'
import { houseOf, seedBulk } from './bulk.mjs'
import { createSim, planCrew, settings } from './demo.mjs'
import { waysOf, walkway } from './public/paths.js'
import { TRUCKS, spacesIn } from './public/settings.js'
import { createApp } from './server.mjs'
import { openWms } from './wms.mjs'

const worked = (shape, seed = 11) => { const cfg = settings({ crew: 8, ...shape }), w = openWms(); seedBulk(w, cfg); const sim = createSim(w, seed, null, houseOf(cfg)); sim.start(cfg); sim.advance(8 * 3600); return { w, sim, count: (sql) => w.db.prepare(sql).get().n } }

test('any shape of building works a whole shift with honest books', () => {
  for (const shape of [{ storeAisles: 0, pickAisles: 4 }, { storeAisles: 3, storeBays: 10 }, { storeAisles: 1, storeBays: 40, pickAisles: 1, pickBays: 24, forklifts: 3 /* two cannot also unload the deliveries in time */ }, { storeAisles: 8, storeBays: 40, storeLevels: 7, reach: 1, pickAisles: 8, pickBays: 24, pickLevels: 5 }, { slot: 1 }, { slot: 1, storeAisles: 0, pickAisles: 4 }]) {
    const { w, sim, count } = worked(shape), name = JSON.stringify(shape), cfg = settings(shape)
    assert.equal(count("SELECT count(*) n FROM bins WHERE type = 'bulk'"), cfg.storeAisles * cfg.storeBays * 2 * cfg.storeLevels, name)
    assert.equal(count("SELECT count(*) n FROM bins WHERE type = 'rack'"), cfg.pickAisles * cfg.pickBays * 2 * cfg.pickLevels, name)
    assert.ok(sim.result().shipped >= 270, `${name} shipped ${sim.result().shipped}`)
    assert.equal(count("SELECT count(*) n FROM orders WHERE kind = 'in' AND status = 'open'"), 0, `${name}: everything delivered found a place`)
    assert.deepEqual(w.audit(), [], name)
  }
})
test('without pallet aisles there are no refills, and small orders still leave on pallets', () => {
  const { sim, count } = worked({ storeAisles: 0, pickAisles: 4 })
  assert.equal(count("SELECT count(*) n FROM moves WHERE reason = 'refill'"), 0)
  assert.equal(count('SELECT max(qty) n FROM lines JOIN orders o ON o.id = order_id WHERE o.kind = \'out\''), 8)
  assert.ok(count("SELECT count(*) n FROM moves WHERE reason = 'putaway'") > 0)
  assert.equal(sim.result().trucks.gone, 3)
  assert.ok(count("SELECT max(qty) n FROM pallets") <= 480)
})
test('a small building holds less stock, and a building that cannot work is refused', async () => {
  const held = (shape) => houseOf(settings(shape)).stock.reduce((a, b) => a + b)
  assert.ok(held({ storeAisles: 3, storeBays: 10 }) < held({}))
  assert.equal(held({ storeAisles: 8 }), held({}), 'more room than it needs changes nothing')
  assert.throws(() => settings({ pickAisles: 1 }), /120 products need at least 120 pick shelves, and this building has 60/)
  assert.throws(() => settings({ storeAisles: 1, storeBays: 4 }), /40 pallet spaces/)
  assert.throws(() => settings({ storeLevels: 6 }), /counterbalance reaches 5 pallet levels.*reach trucks/)
  await assert.rejects(planCrew({ pickAisles: 1 }, null, true), /pick shelves/)
})
test('the planner plans for the building it is given', async () => {
  const { plans: [p], limit } = await planCrew({ storeAisles: 0, pickAisles: 2, cart: 1 }, null, true), last = p.rows.at(-1)
  assert.equal(p.need, null, 'one shelf for each product cannot feed the day')
  assert.ok(last.left.new > 50, 'orders wait for stock')
  const cost = async (pickAisles) => { const { plans: [q] } = await planCrew({ storeAisles: 0, pickAisles, cart: 1, orders: 100 }, null, true); return q.rows.find((r) => r.crew === 5)?.cost ?? q.rows[0].cost - q.rows[0].crew * 200 + 1000 }
  assert.equal(Math.round(await cost(6) - await cost(4)), 72, '120 more shelves of 120 units at $5 for each 1,000')
})
test('the floor shows the building you describe, and a new shape is built at the next shift', async (t) => {
  const { server, wms } = createApp()
  server.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r)); t.after(() => server.close())
  const url = `http://127.0.0.1:${server.address().port}`, post = (path, b) => fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }), state = async () => (await fetch(`${url}/api/state`)).json()
  const before = JSON.stringify(wms.state()), shelves = { storeAisles: 0, pickAisles: 4 }
  await post('/api/demo', { bulk: true, cfg: shelves })
  assert.equal((await state()).bins.length, 240); assert.equal((await state()).house.pickAisles, 4)
  await post('/api/reset', {}); assert.equal((await state()).bins.length, 240, 'a reset keeps the shape')
  await post('/api/sim', { do: 'start', cfg: shelves, pace: 10 }); await post('/api/sim', { do: 'pause' })
  assert.equal((await state()).bins.length, 240)
  await post('/api/sim', { do: 'start', cfg: {}, pace: 10 }); await post('/api/sim', { do: 'pause' })
  assert.equal((await state()).bins.length, 760)
  assert.equal((await post('/api/demo', { bulk: true, cfg: { pickAisles: 1 } })).status, 400)
  assert.equal(JSON.stringify(wms.state()), before, 'the first demo is never touched')
})
test('fast sellers near the packing tables save walking, high levels take time, and reach trucks take less floor', () => {
  const walked = (s) => [11, 22, 5].reduce((sum, seed) => sum + worked({ crew: 5, ...s }, seed).sim.result().share.walk, 0) // one shift alone can be off by a few percent
  assert.ok(walked({ slot: 1 }) < walked({}) * 0.9)
  const handling = (s) => worked({ crew: 5, ...s }).sim.result().share.work
  assert.ok(handling({ raise: 30 }) > handling({ raise: 0 }))
  assert.equal(spacesIn(settings({})).pallets, spacesIn(settings({ reach: 1 })).pallets)
  assert.ok(spacesIn(settings({ storeAisles: 8, reach: 1 })).area < spacesIn(settings({ storeAisles: 8 })).area * 0.92)
})
test('without pallets, a product is ordered when it runs low and not topped up by every truck', () => {
  const { count } = worked({ storeAisles: 0, pickAisles: 4 })
  assert.ok(count("SELECT count(*) n FROM lines JOIN orders o ON o.id = order_id WHERE o.kind = 'in'") < 60)
})

test('every aisle has two ways out, and people and forklifts have room apart from each other', () => {
  const M = 12.5
  for (const shape of [{}, { reach: 1, storeLevels: 7 }, { storeAisles: 0, pickAisles: 4 }, { storeAisles: 1, storeBays: 40, pickAisles: 1, pickBays: 24 }, { storeAisles: 8, storeBays: 40, pickAisles: 8, pickBays: 24 }]) {
    const cfg = settings(shape), { map, spaces, picks } = houseOf(cfg), { ends: { foot, drive, racks }, yard, lane, u } = map, y = (n) => lane + n * u, { aisle } = TRUCKS[cfg.reach]
    for (const [, type, , at] of [...spaces, ...picks]) { const half = ((type === 'bulk' ? 1.5 : 2.4) * M) / 2; assert.ok(at - half > racks[0] - 1e-6 && at + half < racks[1] + 1e-6, 'racks stay clear of both cross aisles') }
    const strip = 0.6 * M // half a walkway
    assert.ok(foot[0] >= strip - 1e-9 && racks[0] - (foot[0] + strip) >= aisle * M - 1e-6 && foot[1] - strip - racks[1] >= aisle * M - 1e-6, 'a forklift can turn at both ends without using the walkway')
    for (const [a, b] of [[foot[0], drive[0]], [foot[1], drive[1]], [y(yard.road.foot), y(yard.road.drive)]]) assert.ok(Math.abs(a - b) >= 2.5 * M, 'nobody walks beside a moving forklift')
    assert.ok(y(yard.lanes[2]) - y(yard.road.drive) >= 2 * M && y(yard.front) - y(yard.lanes[3]) >= 2.39 * M, 'pallets keep off the road and clear of the truck doors')
    assert.ok(yard.gates.foot.every((x) => yard.gates.drive.every((g) => Math.abs(x - g) * u >= 1.7 * M)), 'people have gates of their own')
    const far = [...spaces, ...picks].filter((b) => b[3] - racks[0] < 5 * M && racks[1] - racks[0] > 12 * M), [p, q] = [far[0], far.at(-1)].map(([, , x, at]) => ({ x, y: at }))
    if (far.length && p.x !== q.x) for (const riding of [false, true]) assert.equal(walkway(p, q, waysOf(map, riding))[1].y, (riding ? drive : foot)[0], 'round the back when that is nearer')
  }
})
