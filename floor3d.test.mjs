import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { along, apart, freeSpot, outOfCage, roundTables, sizeIn, walkway } from './public/paths.js'

test('people walk by the cross aisle, never through a rack', () => {
  const path = walkway({ x: 95, y: 100 }, { x: 255, y: 200 }, { lane: 398 }), spot = ({ x, y }) => ({ x, y })
  assert.deepEqual(spot(along(path, 0)), { x: 95, y: 100 })
  assert.deepEqual(spot(along(path, 1)), { x: 255, y: 200 })
  for (let t = 0; t <= 1; t += 0.05) { const p = along(path, t); assert.ok([95, 255].some((x) => Math.abs(p.x - x) < 1e-6) || Math.abs(p.y - 398) < 1e-6) }
  assert.deepEqual(along(walkway({ x: 5, y: 5 }, { x: 5, y: 5 }, { lane: 398 }), 0.5), { x: 5, y: 5, dx: 0, dy: 0 }) // standing still
})
test('fifty people sent to one spot can all be counted', () => {
  const taken = []
  for (let i = 0; i < 50; i++) taken.push(freeSpot({ x: 0, y: 0 }, taken, 20))
  for (const [i, a] of taken.entries()) for (const b of taken.slice(i + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 18)
})
test('nobody stands in someone else, and no trolley goes under a rack', () => {
  const size = 1.2, racks = [-1.05, 1.05].map((x) => ({ x0: Math.min(x, x * 1.8), x1: Math.max(x, x * 1.8), z0: -20, z1: 20 })) // an aisle of 2.1 metres
  const circles = (b, at) => (b.cart ? [[0, 0.27], [0.87, 0.35], [1.19, 0.35]] : [[0, 0.27]]).map(([a, r]) => [at.x + Math.sin(b.heading) * a * size, at.z + Math.cos(b.heading) * a * size, r * size])
  const check = (bodies, why) => {
    const at = apart(bodies, racks, size), all = bodies.map((b, i) => circles(b, at[i]))
    all.forEach((a, i) => { for (const [x, , r] of a) assert.ok(Math.abs(x) + r < 1.05 + 0.03, `${why}: in the rack`); for (const b of all.slice(0, i)) for (const p of a) for (const q of b) assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) > p[2] + q[2] - 0.05, `${why}: in each other`) })
    return at
  }
  const picker = (x, z, heading = 0, cart = true) => ({ x, z, heading, cart })
  assert.deepEqual(check([picker(0, 0)], 'alone'), [{ x: 0, z: 0 }], 'someone with room stays where they are')
  check([picker(0.6, 0)], 'close to the shelf'); check([picker(0, 0), picker(0, 0)], 'two at one shelf'); check([picker(0, 0), picker(0, 0.4, Math.PI)], 'face to face'); check([picker(0, 0), picker(0, 1), picker(0, 2)], 'three in a row')
  const desk = { x: 100, y: 440, gap: 12 }, round = walkway({ x: 50, y: 300 }, desk, roundTables({ lane: 398 }, [desk]))
  assert.ok(round.some((p) => p.x === 112 && p.y === 398) && round.some((p) => p.x === 112 && p.y === 440), 'to a packing table through the gap beside it')
  assert.ok(walkway({ x: 50, y: 300 }, { x: 103, y: 460 }, roundTables({ lane: 398 }, [desk])).some((p) => p.x === 116 && p.y === 398), 'with a trolley round the end of the tables')
  const map = { lane: 398, u: 1 }, inCage = { x: 490, y: 454 }
  assert.deepEqual(outOfCage(map, inCage, 10), { x: 425, y: 454 }, 'nobody waits in the quarantine cage'); assert.deepEqual(outOfCage(map, { x: 300, y: 454 }, 10), { x: 300, y: 454 })
  assert.deepEqual(apart([{ x: 0, z: 0, heading: 0, fixed: true }, picker(0, 1, 0, false)], [], 1.2)[0], { x: 0, z: 0 }, 'a forklift is never pushed')
})
test('every surface of the worker faces outward, so nobody looks hollow', async () => {
  // Browsers find three through the page's import map; Node needs the same pointer.
  const three = new URL('./public/vendor/three.module.js', import.meta.url).href
  registerHooks({ resolve: (name, context, next) => (name === 'three' ? { url: three, format: 'module', shortCircuit: true } : next(name, context)) })
  const { workerShapes } = await import('./public/figures3d.js'), { Vector3 } = await import('three')
  for (const g of Object.values(workerShapes()).flat()) {
    const at = (name, i) => new Vector3().fromBufferAttribute(g.attributes[name], i), corners = g.index.array
    let out = 0, inward = 0
    for (let i = 0; i < corners.length; i += 3) { const [a, b, c] = [0, 1, 2].map((k) => at('position', corners[i + k])), face = b.sub(a).cross(c.sub(a)); if (face.length() > 1e-9) face.dot(at('normal', corners[i])) > 0 ? out++ : inward++ }
    assert.ok(out > inward * 10, `${out} out, ${inward} in`)
  }
})
test('the drone follows a real order in every building, and never flies through a rack, a wall or the floor', async () => {
  const { createFlight } = await import('./public/drone.js'), { Box3, Vector3 } = await import('three'), { laneX } = await import('./public/paths.js')
  const { houseOf, seedBulk } = await import('./bulk.mjs'), { openWms } = await import('./wms.mjs'), { createSim, seed: seedDemo, settings } = await import('./demo.mjs'), shape = (s) => [houseOf(settings(s)), (w) => seedBulk(w, settings(s)), settings(s)]
  const M = 12.5, step = 0.05
  let arrived = 0
  for (const [house, seed, cfg = settings()] of [[undefined, seedDemo], shape({}), shape({ storeAisles: 0, pickAisles: 4 }), shape({ storeAisles: 1, storeBays: 40, pickAisles: 1, pickBays: 24 }), shape({ reach: 1 }), shape({ storeAisles: 8, storeBays: 40, storeLevels: 7, reach: 1, pickAisles: 8, pickBays: 24, pickLevels: 5 }), shape({ storeAisles: 8, storeBays: 4, pickAisles: 8, pickBays: 4 })]) for (const on of [false, true]) {
    const w = openWms(); seed(w); const sim = createSim(w, 7, null, house), { map } = sim.view(), { u, yard } = map
    const W = (1000 * u) / M, D = (map.lane + (yard?.front ?? 165) * u) / M, U = (n) => (n * u) / M, X = (x) => x / M - W / 2, Z = (y) => y / M - D / 2, K = sizeIn(map)
    const places = Object.values(Object.groupBy(w.state().bins, (b) => `${b.x} ${b.y}`)).map((all) => { const b = all[0], [cw, cd] = (b.type === 'bulk' ? map.bulk : map).cell.map((n) => n / M), H = (b.type === 'bulk' ? map.bulk.H : map.H) ?? Math.min(2.3, Math.max(1.4, cw * 0.95)); return { box: new Box3(new Vector3(X(b.x) - cw / 2, 0, Z(b.y) - cd / 2), new Vector3(X(b.x) + cw / 2, H * all.length, Z(b.y) + cd / 2)) } })
    if (on) { sim.start(cfg); sim.pause(); sim.advance(5400) }
    const flight = createFlight({ W, D, K, laneZ: Z(map.lane), U, X, places, doorH: 4.4 }, map, { position: new Vector3(W, W, W), target: new Vector3(), fov: 28, roll: 0 })
    const people = new Map(), told = [], paces = new Set(), speeds = []
    let state = w.state(), view = sim.view(), pace = null, before = null, clear = Infinity, turn = 0, lowest = Infinity, tight = Infinity, seen = 0, looked = 0, busy = 0
    for (let s = 0; s < (on ? 130 : 60); s += step) {
      if (on && Math.round(s / step) % 4 === 0) { sim.advance((pace ?? 60) * step * 4); view = sim.view(); state = w.state() }
      for (const p of view.workers) { const at = people.get(p.name), to = { x: X(p.x), z: Z(p.y) }; people.set(p.name, { ...p, x: at ? at.x + (to.x - at.x) * 0.3 : to.x, z: at ? at.z + (to.z - at.z) * 0.3 : to.z }) } // as the floor draws them: gliding from one place to the next
      const truck = (id) => { const i = id === null ? 0 : state.loading.findIndex((t) => t.orders.some((o) => o.id === id)), t = state.loading[i]; return t ? { name: `truck ${t.id}`, leaves: t.leaves, x: X(laneX(map, state.loading.length, i) * u) } : null }
      const order = (id) => { const o = state.orders.find((x) => x.id === id); return o ? { status: o.status, lines: o.lines.length, done: o.lines.filter((l) => l.done >= l.qty).length } : state.loading.flatMap((t) => t.orders).find((x) => x.id === id) }
      const p = flight.step(step, { on, people: [...people.values()], order, truck, door: yard ? X(135 * u) : null, shipped: 0, units: 0 }), way = p.target.clone().sub(p.position).normalize()
      pace = p.pace; paces.add(pace); if (told.at(-1) !== p.about) told.push(p.about)
      assert.ok(p.position.z > -D / 2 + 1, `through the back wall at ${s}`); assert.ok(p.fov > 25 && p.fov < 62)
      clear = Math.min(clear, ...places.map((x) => x.box.distanceToPoint(p.position))); lowest = Math.min(lowest, p.position.y); tight = Math.min(tight, p.target.distanceTo(p.position))
      if (before) { turn = Math.max(turn, (way.angleTo(before.way) * 180) / Math.PI / step); speeds.push(p.position.distanceTo(before.position) / step) }
      const id = Number(/^Order (\d+):/.exec(p.about)?.[1]), who = id && [...people.values()].find((x) => x.orders.includes(id))
      busy = who ? busy + step : 0
      if (busy > 3) { looked++; if (way.angleTo(new Vector3(who.x, K, who.z).sub(p.position).normalize()) < 0.6) seen++ }
      before = { position: p.position.clone(), way }
    }
    speeds.sort((a, b) => a - b)
    const slow = speeds[Math.floor(speeds.length * 0.2)], fast = speeds[Math.floor(speeds.length * 0.98)], name = `${yard ? 'bulk' : 'demo'} ${on ? 'working' : 'still'} ${W.toFixed(0)} by ${D.toFixed(0)}`
    if (process.env.SHOW) console.log(name, { K: +K.toFixed(2), clear: +clear.toFixed(2), lowest: +lowest.toFixed(2), tight: +tight.toFixed(1), turn: +turn.toFixed(1), slow: +slow.toFixed(1), fast: +fast.toFixed(1), max: +speeds.at(-1).toFixed(1), seen: `${seen}/${looked}`, paces: [...paces], ...(process.env.SHOW > 1 && { told }) })
    assert.ok(clear > 0.5, `${name}: ${clear} m from a rack`); assert.ok(lowest > 2 * K, `${name}: ${lowest} m, not above everyone's head`); assert.ok(turn < 60, `${name}: ${turn} degrees a second`); assert.ok(tight > 3)
    assert.ok(fast > 5 * slow, `${name}: it has to rush and to linger`)
    if (!on) { assert.deepEqual([...paces], [null], 'a shift that is not running keeps its speed'); continue }
    assert.ok(looked > 60 && seen / looked > 0.85, `${name}: whoever picks the order is in the picture, ${seen} of ${looked}`)
    const first = told.find((x) => x.startsWith('Order')).split(':')[0], story = told.filter((x) => x.startsWith(`${first}:`)).map((x) => ['picking', 'picked', 'packed', 'on '].findIndex((s) => x.split(': ')[1].startsWith(s))) // a part a forklift has to fetch can keep an order at picking
    assert.ok(story[0] === 0 && story.every((n, i) => n >= (story[i - 1] ?? 0)), `${name}: the order goes forward only, ${story}`)
    if (story.at(-1) === 3) arrived++
  }
  assert.ok(arrived >= 6, `${arrived} orders seen on their truck`)
})
test('bin tags carry real Code 128 barcodes', async () => {
  const { code128 } = await import('./public/figures3d.js')
  const all = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), one = (c) => code128(c).slice(6, 12)
  assert.equal(new Set(all.map(one)).size, 95); assert.ok(all.every((c) => [...one(c)].reduce((a, n) => a + +n, 0) === 11)) // no two letters alike, and all as wide
  assert.equal(code128('PJJ123C').slice(48, 54), code128(String.fromCharCode(32 + (104 + 48 + 2 * 42 + 3 * 42 + 4 * 17 + 5 * 18 + 6 * 19 + 7 * 35) % 103)).slice(6, 12)) // the check letter, worked by hand
  assert.throws(() => code128('\u00e9'), /cannot hold/)
})
