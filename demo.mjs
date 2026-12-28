// A made-up warehouse, and simulated workers who use the same act() as people do.
import { once } from 'node:events'
import { availableParallelism } from 'node:os'
import { Worker } from 'node:worker_threads'
import { createTraffic } from './traffic.mjs'
import { DUE, WmsError } from './wms.mjs'
import { laneX, placesOf, walkway, waysOf } from './public/paths.js'
import { ALL, DEFAULTS, TIMES, TRUCKS, spacesIn } from './public/settings.js'

export const NAMES = ['Claw hammer', 'Tape measure', 'Work gloves', 'Safety glasses', 'Duct tape', 'Wood screws', 'Hex key set', 'Paint roller', 'Utility knife', 'LED torch',
  'Extension cord', 'Pipe wrench', 'Spirit level', 'Sandpaper pack', 'Cable ties', 'Drill bits', 'Hard hat', 'Ear plugs', 'Wire brush', 'Wall anchors',
  'Caulk gun', 'Pliers', 'Chisel set', 'Dust mask', 'Tool belt', 'Staple gun', 'Hand saw', 'Socket set', 'Door hinge', 'Padlock',
  'Garden hose', 'Hose nozzle', 'Trowel', 'Light bulb', 'Wall switch', 'Battery pack', 'Paint tray', 'Masking tape', 'Work light', 'Step stool']
const SUPPLIERS = ['Northgate Tools', 'Pine & Iron', 'Harbour Supply', 'Millbrook Works']
export const CUSTOMERS = ['Oak Street Hardware', 'Bluebird Builders', 'Corner Fix-It', 'Lakeside Homes', 'Ridge Contracting', 'Maple Repairs']
const MAX_BOTS = ALL.crew[2]
export const PRODUCTS = 120 // in the building of bulk.mjs. Each needs a pick shelf of its own
const FEWEST_PALLETS = 300 // room for two pallets of every product, and for pallets that are partly used
export const PX_PER_METRE = 12.5 // makes a rack bay 2.7 m wide and the building about 80 m long
// The floor plan. lane: where the cross aisle runs. reach: from a rack to the middle of its aisle. u: building width against the demo's.
const MAP = { lane: 398, u: 1, reach: 46, cell: [46, 28], labels: true }
const REORDER = 90, FULL = 150 // each delivery truck tops up products below REORDER to FULL
const PER_TRUCK = 2 // people who can work at one truck without getting in each other's way
const CLOSES = 3600, LOADS = 2700, LAST_WRAP = 900 // seconds before a carrier truck leaves: no more orders, loading starts at the latest, pallets are wrapped as they are
const PER_LOAD = 10 // packed orders moved to the carrier's truck in one go
const DAYS = Array.from({ length: 40 }, (_, i) => 11 * (i + 1)), GOOD = 35 // the planner's days, and on how many of them a crew has to reach the target. The live floor runs the first at the exact number of orders, with everyone in
const REPLAYS = DAYS.slice(0, 3) // for comparing with a real day
export const PACES = [10, 60, 240, 960] // simulated seconds per real second
const bot = (i) => `Bot ${String(i + 1).padStart(2, '0')}`

export function addPeople(db) {
  const add = (sql, rows) => { const s = db.prepare(sql); rows.forEach((r) => s.run(...r)) }
  add('INSERT INTO users VALUES(?,?)', [['Sam', 'operator'], ['Robin', 'supervisor'], ['Bot Lead', 'supervisor'], ...Array.from({ length: MAX_BOTS }, (_, i) => [bot(i), 'operator'])])
  return add
}
export const opening = (add, rows) => add("INSERT INTO moves(at,user,sku,qty,to_bin,reason) VALUES(?,'Robin',?,?,?,'opening')", rows.map((r) => [new Date().toISOString(), ...r]))

// Normal stock is what a warehouse in steady business holds. Without it, shelves start thin.
export function seed({ db }, normal = true) {
  db.exec('BEGIN')
  const add = addPeople(db)
  const racks = [...'ABCDEF'].flatMap((aisle, a) => Array.from({ length: 20 }, (_, i) => {
    const row = Math.floor(i / 2), side = i % 2
    // seq snakes up one aisle and down the next
    return [`${aisle}-${String(i + 1).padStart(2, '0')}`, 'rack', 95 + a * 162 + (side ? 46 : -46), 45 + row * 34, a * 100 + (a % 2 ? 10 - row : row) * 2 + side, 60]
  }))
  add('INSERT INTO bins VALUES(?,?,?,?,?,?)', [...racks, ['DOCK', 'dock', 180, 455, 900, null], ['HOLD', 'hold', 500, 455, 901, null], ['PACK', 'pack', 820, 455, 902, null]])
  const products = NAMES.map((name, i) => [`P${100 + i}`, name, racks[i * 3][0]])
  add('INSERT INTO products VALUES(?,?,?)', products)
  opening(add, products.flatMap(([sku], i) => {
    const units = normal ? REORDER - 15 + (i * 37) % (FULL - REORDER + 10) : 25 + (i * 7) % 30
    return [0, 1, 2].map((k) => [sku, Math.min(60, units - k * 60), racks[i * 3 + k][0]]).filter((m) => m[1] > 0)
  }))
  db.exec('COMMIT')
}

const seeded = (s) => () => (s = (s * 16807) % 2147483647) / 2147483647

export function settings(input) {
  const cfg = { ...DEFAULTS }
  for (const [k, [, min, max, label]] of Object.entries(ALL)) {
    if (input?.[k] === undefined) continue
    const v = input[k]
    if (typeof v !== 'number' || !(v >= min && v <= max) || (!(k in TIMES) && !['hours', 'wage', 'lift', 'table', 'shelving', 'floor', 'rack', 'haul'].includes(k) && !Number.isInteger(v))) throw new WmsError(`${label}: enter ${min} to ${max}`)
    cfg[k] = v
  }
  if (cfg.lunch + cfg.breaks * cfg.breakMin > cfg.hours * 30) throw new WmsError('Breaks cannot take more than half the shift')
  if (cfg.refillAt >= cfg.shelf) throw new WmsError('The refill level must be below what a pick shelf holds')
  const { pallets, shelves } = spacesIn(cfg)
  if (shelves < PRODUCTS) throw new WmsError(`${PRODUCTS} products need at least ${PRODUCTS} pick shelves, and this building has ${shelves}`)
  if (pallets && pallets < FEWEST_PALLETS) throw new WmsError(`This building has ${pallets} pallet spaces. Use at least ${FEWEST_PALLETS}, or no pallet aisles at all`)
  const truck = TRUCKS[cfg.reach]
  if (cfg.storeAisles && cfg.storeLevels > truck.levels) throw new WmsError(`A ${truck.name.toLowerCase()} reaches ${truck.levels} pallet levels. Use fewer levels${cfg.reach ? '' : ', or reach trucks'}`)
  if (cfg.cutoff > cfg.hours * 30) throw new WmsError('The carrier cannot leave before half the shift is done')
  return cfg
}

// When each carrier truck leaves, in seconds. The last one at the usual time, the others before it.
export function departures(cfg) {
  const leaves = Array.from({ length: cfg.carriers }, (_, i) => (cfg.hours * 60 - cfg.cutoff - cfg.between * (cfg.carriers - 1 - i)) * 60)
  if (leaves[0] < Math.max(CLOSES, cfg.hours * 900)) throw new WmsError('The first carrier truck would leave too early. Use fewer trucks or less time between them')
  return leaves
}

// The day's orders. A third wait at opening, the rest arrive evenly until an hour before the carrier leaves.
function demand(cfg, skus, random, house) {
  const between = (a, b) => a + Math.floor(random() * (b - a + 1)), pickOne = (l) => l[between(0, l.length - 1)]
  const early = Math.ceil(cfg.orders / 3), window = Math.max(0, cfg.hours * 3600 - cfg.cutoff * 60 - 3600)
  const order = house?.demand(cfg, random) ?? (() => ({
    kind: 'out', party: pickOne(CUSTOMERS), rush: random() < 0.1,
    lines: [...new Set(Array.from({ length: between(1, 4) }, () => pickOne(skus)))].map((sku) => ({ sku, qty: between(1, 8) })),
  }))
  return Array.from({ length: cfg.orders }, (_, i) => ({ at: i < early ? 0 : (window * (i - early + 1)) / (cfg.orders - early), ...order() }))
}

// Lunch goes in the middle, short breaks around it. Four groups start 20 minutes apart so the floor is never empty.
function breakPlan(cfg, i) {
  const list = Array(cfg.breaks).fill(cfg.breakMin)
  if (cfg.lunch) list.splice(cfg.breaks >> 1, 0, cfg.lunch)
  return list.filter(Boolean).map((min, k) => ({ at: (cfg.hours * 3600 * (k + 1)) / (list.length + 1) + (i % 4) * 1200, seconds: min * 60 }))
}

// Orders that come in before the carrier leaves, and deliveries before the shift ends. The rest is the next shift's work.
function realDay({ due, opens }, cfg) {
  const [h, m] = opens.split(':'), end = cfg.hours * 3600
  if (h * 3600 + m * 60 + end > 86400) throw new WmsError('A shift that runs past midnight cannot be replayed yet')
  const isLate = (o) => o.at >= (o.kind === 'out' ? end - cfg.cutoff * 60 : end), late = due.filter(isLate), out = (list) => list.filter((o) => o.kind === 'out').length
  return { due: due.filter((o) => !isLate(o)), orders: out(due) - out(late), late: out(late), lateTrucks: late.length - out(late) }
}

// real: a day from yours.mjs. Without it, orders and deliveries are made up. house: houseOf() from bulk.mjs, for its map, orders and pallets.
export function createSim(wms, seedNumber = DAYS[0], real = null, house = null) {
  const { db } = wms, map = real?.map ?? house?.map ?? MAP
  const cache = new Map()
  const q = (sql) => cache.get(sql) ?? cache.set(sql, db.prepare(sql)).get(sql)
  const busyPallets = new Set() // outbound pallets someone is wrapping, moving or loading
  let planned = 0 // the last order the desk has given a truck
  const blocked = new Set() // orders that cannot be released until stock changes
  const waited = new Set() // orders held up by an empty pick shelf while bulk had stock
  const lost = new Map() // bin -> units that are missing in the "real" world
  let mustWait, faces, random, cfg, workers, clock, deskAt, noWork, trucks, tables = [], tableTime, shortBefore, cancelledBefore, due, today, last, open, busyOrders, busyLines, shippedBefore, refillTime, liftTime, refillsBefore, timer = null, pace = 60
  const between = (a, b) => a + Math.floor(random() * (b - a + 1))
  const chance = (p) => random() < p

  // A refusal is a normal answer from the rules: someone else got there first, or stock is short. Anything else is a bug.
  function attempt(user, name, payload) {
    try { return wms.act(user, name, payload) } catch (e) { if (!(e instanceof WmsError)) throw e; return null }
  }
  const place = (x, y, spread) => ({ x: (x + between(-spread, spread)) * map.u, y: map.lane + (y + between(-4, 8)) * map.u })
  const spot = (code) => {
    if (code === 'TRUCK') return place(820, 142, 60)
    if (code === 'BAY') return { x: places.BAY[0] * map.u, y: map.lane + places.BAY[1] * map.u }
    if (code === 'BREAK') return place(places.BREAK[0], 57, 35)
    if (code === 'MACHINE') return { ...spot('WRAP'), x: (places.WRAP[0] + 50) * map.u } // beside the spot where forklifts set down and pick up
    if (code === 'WRAP') return { x: places.WRAP[0] * map.u, y: map.lane + (map.yard.edge + 2) * map.u }
    if (/^(LANE|DOOR)/.test(code)) return { x: laneX(map, cfg.carriers, Number(code.slice(4)) - 1) * map.u, y: map.lane + (code.startsWith('LANE') ? map.yard.lanes[2] + 60 : map.yard.front - 16) * map.u }
    const b = q('SELECT * FROM bins WHERE code = ?').get(code)
    const reach = b.type === 'bulk' ? map.bulk.reach : map.reach
    return b.type === 'rack' || b.type === 'bulk' ? { x: b.x + (Number(code.split('-')[1]) % 2 ? reach : -reach), y: b.y } : { x: b.x + between(-90, 90) * (code === 'HOLD' ? 0.5 : 1) * map.u, y: b.y + between(-8, 8) * map.u }
  }
  const places = placesOf(map), lines = [waysOf(map), waysOf(map, true)]
  const route = (from, to, riding) => (map.yard ? walkway(from, to, lines[riding ? 1 : 0]).slice(1) : from.x === to.x ? [to] : [{ x: from.x, y: map.lane }, { x: to.x, y: map.lane }, to])
  const short = () => q("SELECT count(DISTINCT o.id) n FROM orders o JOIN lines l ON l.order_id = o.id WHERE o.kind = 'out' AND o.status = 'shipped' AND l.short > 0").get().n
  const cancelled = () => q("SELECT count(*) n FROM orders WHERE kind = 'out' AND status = 'cancelled'").get().n
  const shipped = () => q("SELECT count(*) n FROM orders WHERE status = 'shipped'").get().n

  const isBulk = (code) => !!house && q('SELECT type FROM bins WHERE code = ?').get(code).type === 'bulk'
  const picks = (id, type) => q("SELECT t.qty FROM tasks t JOIN bins b ON b.code = t.from_bin WHERE t.order_id = ? AND t.type = 'pick' AND t.status = 'done' AND b.type = ?").all(id, type)
  // Forklifts stand in a bay. Whoever needs one walks there, keeps it while there is pallet work, and parks it again.
  const freeLift = () => (house ? Array.from({ length: cfg.forklifts }, (_, i) => i).find((i) => !workers.some((w) => w.lift === i)) : undefined)

  // ---- jobs: where to walk, how long it takes there, and what is recorded at the end
  function taskJob(w, t) {
    const scan = { task: t.id, sku: t.sku, bin: t.type === 'putaway' ? t.to_bin : t.from_bin }
    const job = (stops, seconds, done) => ({ type: t.type, stops, seconds, done })
    const lifting = (code) => (isBulk(code) ? (Number(code.split('-')[2]) - 1) * cfg.raise : 0)
    if (t.type === 'refill') return job([t.from_bin, t.to_bin], cfg.refill + lifting(t.from_bin), () => { blocked.clear(); attempt(w.name, 'refill', { ...scan, bin: t.to_bin }) ?? attempt(w.name, 'unclaim') })
    const pallet = isBulk(t.type === 'putaway' ? t.to_bin : t.from_bin) && (t.type === 'putaway' || t.qty > cfg.shelf)
    if (t.type === 'pick' && pallet) return { ...job([t.from_bin], cfg.pallet + lifting(t.from_bin), () => { const got = attempt(w.name, 'pick', { ...scan, qty: t.qty }); if (got) { w.hauls = got; busyPallets.add(got.pallet) } }), pallet }
    if (t.type === 'putaway') return { ...job([t.from_bin, t.to_bin], pallet ? cfg.pallet + lifting(t.to_bin) : cfg.putaway, () => { blocked.clear(); attempt(w.name, 'putaway', scan) ?? attempt(w.name, 'unclaim') }), pallet }
    if (t.type === 'pick') return job([t.from_bin], cfg.pick + cfg.unit * t.qty + (cfg.cart > 1 ? cfg.box : 0), () => {
      // Without a stock file there is nothing on the shelves to replace a missing item, so none go missing.
      const missing = chance(0.02) && (!real || real.hasStock) ? between(1, t.qty) : 0
      const ok = attempt(w.name, 'pick', { ...scan, qty: t.qty - missing })
      if (ok && missing) lost.set(t.from_bin, missing)
      if (ok) w.cart.add(t.order_id)
    })
    return job([t.from_bin], cfg.count, () => {
      const booked = q('SELECT qty FROM stock WHERE bin = ? AND sku = ?').get(t.from_bin, t.sku)?.qty ?? 0
      const ok = attempt(w.name, 'count', { ...scan, qty: Math.max(0, booked - (lost.get(t.from_bin) ?? 0)) })
      if (ok) { lost.delete(t.from_bin); blocked.clear() }
    })
  }
  const spentOn = (kind) => workers.reduce((a, w) => a + w.spent[kind], 0)
  // The shelf someone stands at: on which side, and for a forklift at a pallet rack, which level.
  const atRack = (w) => { const b = q('SELECT * FROM bins WHERE code = ?').get(w.job.stops.at(-1) ?? ''); return b?.type === 'bulk' || (b?.type === 'rack' && !w.riding) ? { level: Number(b.code.split('-')[2] ?? 1) - 1, side: Math.sign(b.x - w.x) } : null }
  const truckLeaves = () => (cfg.hours * 60 - cfg.cutoff) * 60
  const atDoors = () => q("SELECT id, party FROM orders WHERE kind = 'in' AND status = 'open' ORDER BY id LIMIT ?").all(cfg.doors)

  // Go when a table will be free on arrival. With nothing else to do, line up, one person behind each table.
  function packJob(w, lineUp) {
    const coming = workers.filter((x) => x.job?.type === 'pack' && x.job.starts === undefined).length
    const free = tables.toSorted((a, b) => a - b)[coming], { x, y } = q("SELECT x, y FROM bins WHERE code = 'PACK'").get()
    const arrives = clock + (Math.abs(w.x - x) + Math.abs(w.y - map.lane) + Math.abs(y - map.lane)) / (cfg.walk * PX_PER_METRE)
    if (free === undefined || (free > arrives && (!lineUp || workers.filter((x) => x.job?.type === 'pack').length >= cfg.tables * 2))) return null
    const carrying = new Set(workers.filter((x) => x !== w).flatMap((x) => [...x.cart]))
    const o = q(`SELECT id FROM orders o WHERE kind = 'out' AND status = 'picked' ORDER BY rush DESC, ${DUE}, id`).all().find((x) => !busyOrders.has(x.id) && !carrying.has(x.id))
    if (!o) return null
    busyOrders.add(o.id)
    const units = house ? picks(o.id, 'rack').reduce((a, t) => a + t.qty, 0) : q('SELECT sum(done) n FROM lines WHERE order_id = ?').get(o.id).n // pallets stay wrapped
    return { type: 'pack', stops: ['PACK'], seconds: cfg.pack + cfg.packUnit * units, done: () => attempt(w.name, 'pack', { order: o.id }), end: () => busyOrders.delete(o.id) }
  }
  // ---- pallets for the carrier trucks: wrapped at the machine, set down in the truck's lane, then loaded with the last stop first
  const onPallet = (w, p, to, job) => { busyPallets.add(p.id); return { type: 'load', pallet: true, ...job, done: () => attempt(w.name, 'pallet', { pallet: p.id, to }), end: () => busyPallets.delete(p.id) } }
  function yardJob(w) {
    const open = q("SELECT p.*, t.status truck_status, t.stops, t.leaves FROM pallets p JOIN trucks t ON t.id = p.truck WHERE p.status IN ('built','wrapped','staged') AND t.status <> 'gone' ORDER BY t.leaves, p.id").all().filter((p) => !busyPallets.has(p.id))
    if (w.lift !== null || freeLift() !== undefined) {
      const stop = (p) => JSON.parse(p.stops).indexOf(p.party), at = (id) => workers.filter((x) => x.job?.truck === id).length, loaded = (id) => q("SELECT count(*) n FROM pallets WHERE truck = ? AND status = 'loaded'").get(id).n
      // One forklift fits in a truck's lane. A second would only queue, and might load out of order.
      const load = open.filter((p) => p.status === 'staged' && p.truck_status === 'loading' && !at(p.truck) && loaded(p.truck) < cfg.spaces).sort((a, b) => a.leaves - b.leaves || stop(b) - stop(a) || a.id - b.id)[0]
      if (load) { const job = onPallet(w, load, 'loaded', { stops: [`LANE${load.truck}`, `DOOR${load.truck}`], seconds: cfg.pallet, truck: load.truck }), { done } = job; return { ...job, done() { if (done()?.shipped) last = { at: clock, breaks: spentOn('break') } } } }
      const move = open.find((p) => p.status === 'wrapped')
      if (move) return onPallet(w, move, 'staged', { stops: ['WRAP', `LANE${move.truck}`], seconds: cfg.pallet })
    }
    const wrap = !workers.some((x) => x.job?.type === 'wrap') && open.find((p) => p.status === 'built') // one machine
    return wrap ? onPallet(w, wrap, 'wrapped', { type: 'wrap', pallet: false, stops: ['MACHINE'], seconds: cfg.wrap }) : null
  }
  // The desk's part: a truck for every order, and what happens as each departure comes closer.
  function yardDesk() {
    if (clock % 600 < 30 || q("SELECT 1 FROM orders o WHERE o.id > ? AND o.kind = 'out' LIMIT 1").get(planned)) { attempt('Bot Lead', 'planLoads'); planned = q('SELECT max(id) n FROM orders').get().n }
    for (const t of q("SELECT * FROM trucks WHERE status <> 'gone'").all()) {
      const left = t.leaves - clock, step = (to) => attempt('Bot Lead', 'truck', { truck: t.id, to })
      if (left <= 0) { step('gone'); continue }
      if (left > CLOSES) continue
      const waiting = (party) => q("SELECT count(*) n FROM loads l JOIN orders o ON o.id = l.order_id WHERE l.truck = ? AND l.pallet IS NULL AND o.status IN ('new','picking','picked') AND (?2 IS NULL OR o.party = ?2)").get(t.id, party).n
      for (const p of q("SELECT * FROM pallets WHERE truck = ? AND status = 'open'").all(t.id)) if (!waiting(p.party) || (left <= LAST_WRAP && (LAST_WRAP - left) % 600 < 30)) attempt('Bot Lead', 'pallet', { pallet: p.id, to: 'built' })
      if (t.status === 'waiting' && (left <= LOADS || (!waiting(null) && !q("SELECT 1 FROM pallets WHERE truck = ? AND status <> 'staged'").get(t.id)))) step('loading')
    }
  }
  function yardResult() {
    const trucks = q("SELECT t.*, (SELECT count(*) FROM pallets WHERE truck = t.id AND status = 'loaded') loaded, (SELECT count(*) FROM loads l JOIN orders o ON o.id = l.order_id WHERE l.truck = t.id AND o.status NOT IN ('shipped','cancelled')) missed FROM trucks t").all(), gone = trucks.filter((t) => t.status === 'gone')
    const sum = (list, k) => list.reduce((a, t) => a + t[k], 0)
    return { gone: gone.length, complete: gone.filter((t) => !t.missed).length, missed: sum(gone, 'missed'), fill: gone.length ? sum(gone, 'loaded') / sum(gone, 'spaces') : 0,
      noSpace: q("SELECT count(*) n FROM orders o WHERE kind = 'out' AND status IN ('new','picking','picked','packed') AND NOT EXISTS (SELECT 1 FROM loads WHERE order_id = o.id)").get().n }
  }
  // An order counts as shipped once it is on the carrier's truck. After the truck leaves, packed orders wait for the next shift.
  function loadJob(w, worthIt) {
    if (house) return yardJob(w)
    if (clock >= truckLeaves() || workers.filter((x) => x.job?.type === 'load').length >= PER_TRUCK) return null
    let ready = q("SELECT id FROM orders WHERE kind = 'out' AND status = 'packed' ORDER BY rush DESC, id").all().filter((o) => !busyOrders.has(o.id) && !workers.some((x) => x !== w && x.cart.has(o.id)))
    ready = ready.slice(0, PER_LOAD)
    if (!ready.length || (worthIt && ready.length < PER_LOAD && clock < truckLeaves() - 2700)) return null
    ready.forEach((o) => busyOrders.add(o.id))
    return {
      type: 'load', stops: ['PACK', 'TRUCK'], seconds: cfg.load * ready.length,
      done() {
        if (clock >= truckLeaves()) return
        ready.forEach((o) => attempt(w.name, 'ship', { order: o.id }))
        last = { at: clock, breaks: spentOn('break') }
      },
      end: () => ready.forEach((o) => busyOrders.delete(o.id)),
    }
  }
  // Trucks unload in the order they came. A truck keeps its door until every line is in.
  // With pallets, a forklift unloads the truck, one at a truck.
  function receiveJob(w) {
    if (house && w.lift === null && freeLift() === undefined) return null
    for (const { id } of atDoors()) {
      if ([...busyLines.values()].filter((o) => o === id).length >= (house ? 1 : PER_TRUCK)) continue
      const l = q('SELECT * FROM lines WHERE order_id = ? AND done < qty ORDER BY id').all(id).find((x) => !busyLines.has(x.id))
      if (!l) continue
      busyLines.set(l.id, id)
      const left = l.qty - l.done, damaged = Math.min(left, chance(0.05) ? between(1, 3) : 0)
      return { type: 'receive', pallet: !!house, stops: ['DOCK'], seconds: cfg.receive * (house ? Math.ceil(left / house.pallet) : 1), done: () => attempt(w.name, 'receive', { order: id, sku: l.sku, qty: left - damaged, damaged }), end: () => busyLines.delete(l.id) }
    }
    return null
  }
  const onTrip = (w) => q("SELECT 1 FROM tasks WHERE type = 'pick' AND status = 'open' AND user = ?").get(w.name)

  // Finish the trip in hand, then breaks, then packing, receiving and whatever the system hands out.
  function nextJob(w) {
    const trip = onTrip(w)
    let job = null
    if (w.hauls) { // set down the pallet that is on the forks
      const { pallet } = w.hauls, to = pallet && q('SELECT truck FROM pallets WHERE id = ?').get(pallet)?.truck
      w.hauls = null
      job = to ? onPallet(w, { id: pallet }, 'staged', { stops: [`LANE${to}`], seconds: 0, carries: true }) : { type: 'pick', stops: ['WRAP'], seconds: 0, pallet: true, carries: true, done() {} }
    } else if (w.lift !== null && !trip) {
      if (!(w.breaks[0]?.at <= clock)) {
        job = loadJob(w, true)
        if (job && !job.pallet) { job.end(); job = null }
        const task = !job && attempt(w.name, 'claim', { forklift: true })?.task
        if (task) job = taskJob(w, task)
        job ??= receiveJob(w)
      }
      job ??= { type: 'park', stops: ['BAY'], seconds: 0, done() { w.lift = null; w.riding = false; w.zone = null } }
    } else if (!trip) {
      if (w.breaks[0]?.at <= clock) job = { type: 'break', stops: ['BREAK'], seconds: w.breaks.shift().seconds, done() {} }
      else job = loadJob(w, true) ?? packJob(w) ?? receiveJob(w)
    }
    if (!job) {
      const task = attempt(w.name, 'claim', { cart: cfg.cart, ...(house && freeLift() === undefined && { forklift: false }) })?.task
      if (task) job = taskJob(w, task)
    }
    if (!job && !trip) job = (house ? null : loadJob(w, false)) ?? packJob(w, true)
    if (!job && !trip && w.cart.size) job = { type: 'idle', stops: [], seconds: 0, done() {} } // set the boxes down by the tables and wait
    if (!job && !trip && house && w.lift === null && ['BAY', 'MACHINE'].includes(w.at)) job = { type: 'idle', stops: ['BREAK'], seconds: 0, done() {} } // nobody stands about where forklifts drive
    if (!job) return null
    const drops = !trip && w.cart.size > 0
    const fetches = w.lift === null && (job.pallet || (['refill', 'pick'].includes(job.type) && isBulk(job.stops[0])))
    if (fetches) { w.lift = freeLift(); job.stops = ['BAY', ...job.stops] }
    if (drops) job.stops = [w.riding ? 'WRAP' : 'PACK', ...job.stops] // drop off the finished trip. A forklift does it from the road, not between the tables
    const end = job.stops.at(-1) ?? ''
    w.at = end
    if (/^[A-Z]+-\d/.test(end)) job.face = end.split('-', 2).join('-') // one person at a time in front of a bay
    let at = w
    const before = fetches ? (drops ? 2 : 1) : 0 // stops on foot, before the forklift
    const legs = job.stops.map((s, i) => { const to = spot(s), r = route(at, to, w.lift !== null && i >= before); at = to; return r })
    job.path = legs.flat()
    const onFoot = fetches ? legs.slice(0, before).flat().length : 0
    job.rides = () => w.lift !== null && job.path.length <= job.length - onFoot
    job.length = job.path.length
    // The boxes can be packed once they are at the tables, not before.
    job.drop = () => { if (drops && w.cart.size && job.path.length <= job.length - legs[0].length) { w.cart.clear(); noWork = false } }
    job.drop()
    // Only for the picture: a pallet is on the forks on the last stretch of a job that ends by setting it down.
    const final = legs.at(-1)?.length ?? 0
    job.hauling = () => { return w.riding && (job.carries || job.pallet || job.type === 'refill') && (job.type !== 'pick' || !!job.carries) && job.path.length <= final && job.type !== 'receive' }
    return job
  }

  function step(w, seconds) {
    const end = clock + seconds
    if (timer && !house) w.trail = [[clock, w.x, w.y]] // where to draw them between steps
    const spend = (kind, s) => { w.spent[w.job?.type === 'break' ? 'break' : kind] += s; seconds -= s; if (w.job?.type === 'refill') refillTime += s; if (w.riding) liftTime += s; if (timer && !house) w.trail.push([end - seconds, w.x, w.y]) }
    while (seconds > 1e-9) {
      if (!w.job && !(noWork && w.lift === null && !w.cart.size && !(w.breaks[0]?.at <= clock))) {
        w.job = nextJob(w)
        noWork = !w.job // nobody else needs to ask until something changes
      }
      if (!w.job) {
        const out = lines[w.riding ? 1 : 0].lane
        if (!house || w.y >= out) return spend('idle', seconds)
        const s = Math.min(seconds, (out - w.y) / (cfg.walk * PX_PER_METRE)) // out of the aisle first, so a forklift can use it
        w.y += s * cfg.walk * PX_PER_METRE
        if (out - w.y < 1e-6) { w.y = out; w.zone = null }
        spend('walk', s); continue
      }
      const [p] = w.job.path
      if (p) {
        w.riding ||= w.job.rides()
        w.held = !!house && mustWait(w, p)
        if (w.held) return spend('wait', seconds)
        const speed = (w.riding ? cfg.drive : cfg.walk) * PX_PER_METRE, d = Math.hypot(p.x - w.x, p.y - w.y), s = Math.min(seconds, d / speed)
        if (s * speed >= d - 1e-9) { w.x = p.x; w.y = p.y; w.job.path.shift(); w.job.drop() } else { w.x += ((p.x - w.x) / d) * s * speed; w.y += ((p.y - w.y) / d) * s * speed }
        spend('walk', s)
      } else {
        if (w.job.type === 'pack' && w.job.starts === undefined) { // at the tables: take the first one free
          const t = tables.indexOf(Math.min(...tables))
          w.job.starts = Math.max(end - seconds, tables[t])
          tables[t] = w.job.starts + w.job.seconds
        }
        if (w.job.face && w.job.starts === undefined) {
          w.job.starts = Math.max(end - seconds, faces.get(w.job.face) ?? 0)
          faces.set(w.job.face, w.job.starts + w.job.seconds)
        }
        const wait = (w.job.starts ?? 0) - (end - seconds)
        if (wait > 1e-9) { spend(w.job.face ? 'wait' : 'idle', Math.min(seconds, wait)); continue }
        const s = Math.min(seconds, w.job.seconds)
        w.job.seconds -= s
        if (w.job.type === 'pack') tableTime += s
        spend('work', s)
        if (w.job.seconds <= 1e-9) { w.job.done(); w.job.end?.(); w.job = null; noWork = false }
      }
    }
  }

  // The desk: books orders as they arrive, keeps stock coming and settles counts. It is not part of the crew.
  function office(seconds) {
    const lead = 'Bot Lead'
    noWork = false
    while (due.length && due[0].at <= clock) attempt(lead, 'createOrder', due.shift())
    if (clock % 600 < 30) blocked.clear() // people can change stock too
    for (; trucks.length && trucks[0] <= clock; trucks.shift()) {
      const have = q(`SELECT p.sku, coalesce(sum(s.qty - s.reserved),0) + coalesce((SELECT sum(l.qty - l.done) FROM lines l JOIN orders o ON o.id = l.order_id
        WHERE o.kind = 'in' AND o.status = 'open' AND l.sku = p.sku),0) have FROM products p LEFT JOIN stock s ON s.sku = p.sku AND s.bin <> 'HOLD' GROUP BY p.sku`).all()
      const lines = house ? house.delivery(have, cfg) : have.filter((h) => h.have < REORDER).map((h) => ({ sku: h.sku, qty: FULL - h.have }))
      if (lines.length) attempt(lead, 'createOrder', { kind: 'in', party: SUPPLIERS[between(0, SUPPLIERS.length - 1)], lines })
    }
    if (house) yardDesk()
    if (house?.stored) attempt(lead, 'planRefills', { below: cfg.refillAt, carton: house.carton })
    const wave = workers.length * Math.max(2, cfg.cart + 1) // enough released work to fill every cart
    let picking = q("SELECT count(*) n FROM orders WHERE status = 'picking'").get().n
    if (picking < wave) for (const o of q(`SELECT id FROM orders o WHERE status = 'new' ${house ? `AND ${DUE} < 1e9` : ''} ORDER BY rush DESC, ${DUE}, id`).all()) {
      if (picking >= wave) break
      if (blocked.has(o.id)) continue
      if (attempt(lead, 'release', { order: o.id })) picking++; else { blocked.add(o.id); if (house && inBulk(o.id)) waited.add(o.id) }
    }
    for (const r of q("SELECT id FROM tasks WHERE type = 'count' AND status = 'review'").all())
      if (chance(seconds / 600)) { blocked.clear(); attempt(lead, 'approveCount', { task: r.id }) ?? attempt(lead, 'approveCount', { task: r.id, recount: true }) }
  }

  // Enough in the building for every line, so only the pick shelf is short.
  const inBulk = (id) => !q(`SELECT 1 FROM lines l WHERE l.order_id = ? AND l.qty > (SELECT coalesce(sum(s.qty - s.reserved),0) FROM stock s JOIN bins b ON b.code = s.bin WHERE s.sku = l.sku AND b.type IN ('rack','bulk'))`).get(id)
  const refillsDone = () => q("SELECT count(*) n FROM moves WHERE reason = 'refill'").get().n
  const freeBots = () => db.exec("UPDATE tasks SET user = NULL WHERE status = 'open' AND user LIKE 'Bot%'")
  function reset() {
    clearInterval(timer); timer = null
    cfg = null; workers = []; clock = 0; deskAt = 0; due = []; busyOrders = new Set(); busyLines = new Map(); trucks = []; tableTime = 0; owed = lag = 0; cache.clear(); lost.clear(); blocked.clear(); waited.clear(); refillTime = liftTime = planned = 0; busyPallets.clear(); today = null; last = null
  }
  // Every speed takes the same steps as the planner, so the speed never changes the result.
  const STEP = house ? 1 : 10
  let owed = 0, lag = 0 // seconds not worked yet, and how far the picture is behind the clock, so people walk smoothly through a long step
  const seenAt = (w) => {
    const at = clock - lag, i = lag && w.trail ? w.trail.findIndex(([t]) => t >= at) : -1
    if (i < 1) return i ? w : { x: w.trail[0][1], y: w.trail[0][2] }
    const [t, x, y] = w.trail[i - 1], [t2, x2, y2] = w.trail[i], part = (at - t) / (t2 - t)
    return { x: x + (x2 - x) * part, y: y + (y2 - y) * part }
  }
  freeBots(); reset()

  const sim = {
    reset,
    start(input) {
      const next = settings(input), day = real && realDay(real, next), leaves = house && departures(next)
      const missing = new Map(lost)
      reset(); freeBots()
      missing.forEach((n, bin) => lost.set(bin, n)) // the shelves do not refill overnight
      cfg = next
      if (house) { db.prepare("UPDATE bins SET cap = ? WHERE type = 'rack'").run(cfg.shelf); refillsBefore = refillsDone() }
      const stops = (i) => CUSTOMERS.filter((_, n) => n % cfg.carriers === i)
      if (house) attempt('Bot Lead', 'openTrucks', { spaces: cfg.spaces, trucks: leaves.map((at, i) => ({ leaves: at, stops: stops(i) })) })
      random = seeded(seedNumber)
      today = day
      due = day ? day.due.map((o) => (o.kind === 'in' ? { ...o, at: o.at + cfg.late * 60 } : o)).sort((a, b) => a.at - b.at) : demand(cfg, q('SELECT sku FROM products').all().map((p) => p.sku), seeded(seedNumber + 1), house) // same orders for every crew size
      // Customers of an earlier truck order earlier: its orders close an hour before it leaves.
      if (house) due = due.map((o) => ({ ...o, at: o.at * ((leaves[leaves.findIndex((_, i) => stops(i).includes(o.party))] - CLOSES) / Math.max(1, leaves.at(-1) - CLOSES)) })).sort((a, b) => a.at - b.at)
      trucks = real ? [] : Array.from({ length: cfg.trucks }, (_, i) => (i * cfg.hours * 3600) / cfg.trucks + cfg.late * 60)
      tables = Array(cfg.tables).fill(0) // when each table is next free
      shippedBefore = shipped(); shortBefore = short(); cancelledBefore = cancelled()
      open = q("SELECT count(*) n FROM orders WHERE kind = 'out' AND status NOT IN ('shipped','cancelled')").get().n
      workers = Array.from({ length: cfg.crew }, (_, i) => ({ name: bot(i), x: (320 + i * 2) * map.u, y: map.lane + 32 * map.u, job: null, cart: new Set(), hauls: null, lift: null, riding: false, zone: null, held: false, breaks: breakPlan(cfg, i), spent: { work: 0, walk: 0, wait: 0, break: 0, idle: 0 } }))
      faces = new Map() // when the space in front of each bay is next free
      mustWait = map.yard && createTraffic({ workers: () => workers, racks: map.ends.racks, metre: PX_PER_METRE, drive: { ...lines[1], gates: [...lines[1].gates, places.BAY[0] * map.u, places.WRAP[0] * map.u] }, lanes: Array.from({ length: cfg.carriers }, (_, i) => laneX(map, cfg.carriers, i) * map.u) })
    },
    // Moves the shift forward. Small steps keep workers in time with each other, and a forklift covers 25 metres in ten seconds.
    advance(seconds) {
      lag = 0
      while (seconds > 1e-9 && !sim.over()) {
        const s = Math.min(seconds, STEP, cfg.hours * 3600 - clock)
        if (clock >= deskAt) { office(30); deskAt = clock + 30 }
        for (const w of workers) step(w, s)
        clock += s; seconds -= s
      }
      if (sim.over()) { sim.pause(); freeBots() }
    },
    over: () => !cfg || clock >= cfg.hours * 3600 - 1e-6,
    run(speed = pace) {
      if (!PACES.includes(speed)) throw new WmsError('Unknown speed')
      pace = speed
      clearInterval(timer)
      timer = sim.over() ? null : setInterval(() => {
        owed += pace / 10
        const now = owed - (owed % STEP)
        if (now) sim.advance(now)
        owed -= now
        lag = house || sim.over() ? 0 : STEP - owed
      }, 100)
    },
    pause() { clearInterval(timer); timer = null },
    result() {
      const spent = { work: 0, walk: 0, wait: 0, break: 0, idle: 0 }
      for (const w of workers) for (const k in spent) spent[k] += w.spent[k]
      const total = Object.values(spent).reduce((a, b) => a + b, 0) || 1
      const done = shipped() - shippedBefore, hours = (workers.length * clock) / 3600
      return {
        crew: workers.length, asked: (today?.orders ?? cfg.orders) + open, late: today?.late ?? 0, lateTrucks: today?.lateTrucks ?? 0, shipped: done, short: short() - shortBefore, cancelled: cancelled() - cancelledBefore, perHour: hours ? done / hours : 0,
        // When the last order was loaded, and the crew's hours up to then, without breaks.
        finish: last && { at: last.at, hours: (workers.length * last.at - last.breaks) / 3600 },
        tables: clock ? tableTime / (cfg.tables * clock) : 0,
        ...(house && { refills: { done: refillsDone() - refillsBefore, hours: refillTime / 3600, lifts: liftTime / Math.max(1, clock * cfg.forklifts), waited: waited.size, waiting: [...waited].filter((id) => q('SELECT status FROM orders WHERE id = ?').get(id).status === 'new').length } }),
        ...(house && { trucks: yardResult() }),
        left: Object.fromEntries(['new', 'picking', 'picked', 'packed'].map((s) => [s, q("SELECT count(*) n FROM orders WHERE kind = 'out' AND status = ?").get(s).n])),
        share: Object.fromEntries(Object.entries(spent).map(([k, v]) => [k, v / total])),
      }
    },
    view: () => ({
      on: !!timer, pace, clock, cfg, map, bulk: house && { pallet: house.pallet, carton: house.carton }, real: real && { day: real.day, id: real.id, opens: real.opens, orders: real.due.filter((o) => o.kind === 'out').length, hasStock: real.hasStock, hasDeliveries: real.hasDeliveries },
      site: cfg && { tables: tables.filter((t) => t > clock + 1e-6).length, doors: atDoors().length, queue: q("SELECT count(*) n FROM orders WHERE kind = 'in' AND status = 'open'").get().n - atDoors().length, truckLeaves: truckLeaves() }, over: !!cfg && sim.over(), result: cfg && sim.result(),
      workers: workers.map((w) => ({ name: w.name, x: seenAt(w).x, y: seenAt(w).y, type: w.job?.starts > clock + 1e-6 ? 'idle' : w.job?.type ?? 'idle', cart: w.cart.size, orders: [...w.cart], held: w.held, pallet: !!w.hauls || !!w.job?.hauling?.(), lift: w.riding ? w.lift : null, rack: w.job && !w.job.path.length ? atRack(w) : null })),
    }),
  }
  return sim
}

// Shifts wait for a free processor, and one is left for the rest of the computer. Threads are kept for the next shift, as starting one takes about as long as a shift.
const queue = [], idle = []
let free = Math.max(1, availableParallelism() - 1)
export async function runDay(job) {
  if (free) free--; else await new Promise((go) => queue.push(go))
  try {
    const thread = idle.pop() ?? new Worker(new URL('day.mjs', import.meta.url))
    thread.ref(); thread.postMessage(job)
    const [result] = await once(thread, 'message') // a thread that failed is not used again
    thread.unref(); idle.push(thread)
    return result
  } finally { const next = queue.shift(); if (next) next(); else free++ }
}
const runDays = (cfg, real, bulk, days) => // the same settings every day
  Promise.all(days.map((day) => runDay({ day, real, cfg, bulk })))

// Every job, walking and driving, taking `by` times as long.
const paced = (cfg, by) => ({ ...cfg, ...Object.fromEntries(Object.entries(TIMES).map(([k, [, min, max]]) => [k, Math.min(max, Math.max(min, k === 'walk' || k === 'drive' ? cfg[k] / by : cfg[k] * by))])) })

// The real day against the same day replayed three times with the same crew. diff: how far the replay is off, as a share of what happened.
export async function compareDay(input, real, { shipped, hours, finish } = {}) {
  const fail = (message) => { throw new WmsError(message) }
  if (!real) fail('Open one of your own days first')
  const cfg = settings(input)
  if (!Number.isInteger(shipped) || shipped < 1 || shipped > 1e6) fail('Orders shipped: enter a whole number, 1 or more')
  if (!(typeof hours === 'number' && hours > 0 && hours <= 1e4)) fail('Hours worked: enter a number above 0')
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(finish)) fail('Enter the time the last order was loaded, such as 14:20')
  const seconds = (t) => t.split(':').reduce((a, n) => a * 60 + Number(n), 0) * 60, at = seconds(finish) - seconds(real.opens)
  if (at <= 0) fail(`The last order must be loaded after the shift starts at ${real.opens}`)
  const [runs, slow, fast] = await Promise.all([cfg, paced(cfg, 1.25), paced(cfg, 0.75)].map((c) => runDays(c, real, false, REPLAYS)))
  if (runs.some((r) => !r.finish)) fail('The replay shipped nothing with these settings, so there is nothing to compare')
  const line = (actual, read) => { const all = runs.map(read), mean = all.reduce((a, b) => a + b, 0) / all.length; return { actual, replay: mean, low: Math.min(...all), high: Math.max(...all), diff: (mean - actual) / actual } }
  const measures = [(r) => r.shipped, (r) => r.finish?.hours ?? 0, (r) => r.finish?.at ?? 0], total = (list, read) => list.reduce((a, r) => a + read(r), 0)
  const change = (other) => Math.max(...measures.map((read) => Math.abs(total(other, read) / total(runs, read) - 1))) // the measure that moves most
  return {
    day: real.day, opens: real.opens, crew: cfg.crew, asked: runs[0].asked, late: runs[0].late, lateTrucks: runs[0].lateTrucks,
    shipped: line(shipped, (r) => r.shipped), hours: line(hours, (r) => r.finish.hours), finish: line(at, (r) => r.finish.at),
    slower: change(slow), faster: change(fast), // how much this day would notice jobs taking 25% more or less time
    noStock: runs.reduce((a, r) => a + r.noStock, 0) / runs.length, // orders still waiting for stock at the end
    most: (cfg.crew * at) / 3600, // hours that crew can have worked by then
  }
}

// What a shift costs. Everyone booked, every forklift and every table is paid for the whole shift, breaks and absence included.
function costsOf(cfg, bulk) {
  const people = cfg.hours * cfg.crew * cfg.wage, tables = cfg.hours * cfg.tables * cfg.table
  if (!bulk) return { people, equipment: tables }
  const { pallets, shelves, area } = spacesIn(cfg)
  return {
    people, equipment: tables + cfg.hours * cfg.forklifts * cfg.lift * TRUCKS[cfg.reach].rate + (cfg.shelf * shelves * cfg.shelving) / 1000,
    building: (area * cfg.floor + pallets * cfg.rack) / cfg.year, trucks: cfg.carriers * cfg.haul,
  }
}
const costOf = (cfg, bulk) => Object.values(costsOf(cfg, bulk)).reduce((a, b) => a + b, 0)
// Every day is judged on its own number of orders.
const part = (d) => d.shipped / d.asked
const meets = (d, level) => d.shipped * 100 >= d.asked * level

// The day and the settings to plan with. With a real day, the runs share its orders and differ only in chance: missing items, damage and timing.
function planFor(input, real, bulk) {
  const cfg = settings(input), today = real && realDay(real, cfg)
  if (today) cfg.orders = today.orders
  if (bulk) departures(cfg)
  if (!real && Math.max(...DAYS.map((day) => dayOf(cfg, day).orders)) > ALL.orders[2]) throw new WmsError(`The busiest days go over ${ALL.orders[2]} orders. Use fewer orders, or let them change less from day to day`)
  if (!cfg.orders) throw new WmsError('No orders came in before the carrier leaves')
  return { cfg, today }
}
// A fixed random number from 0 to 1 for a person on a day.
function luck(day, person) {
  let h = Math.imul(day * 1000 + person + 1, 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32
}
// The orders and the people on one of the planner's days. They depend on the day only, so every setup meets the same busy days, and one more person never changes who else is away.
// The orders follow a bell curve, spread evenly over the days so that they average what was asked for. A real day keeps its own.
export function dayOf(cfg, day, real = null) {
  const u = ((((day % 1000) / 11) * 17) % DAYS.length + 0.5) / DAYS.length, z = 4.91 * (u ** 0.14 - (1 - u) ** 0.14)
  const here = Array.from({ length: cfg.crew }, (_, i) => luck(day, i)).filter((n) => n >= cfg.away / 100).length
  return { orders: real ? DEFAULTS.orders : Math.max(1, Math.round(cfg.orders * (1 + (cfg.vary / 100) * z))), crew: Math.max(1, here) } // someone always comes in
}
const simulate = (cfg, real, bulk, days) => Promise.all(days.map((day) => runDay({ day, real, bulk, cfg: { ...cfg, ...dayOf(cfg, day, real) } })))
const mean = (list, read) => list.reduce((a, d) => a + read(d), 0) / list.length
const STAGES = [[4, 3], [12, 5], [24, 5], [DAYS.length, DAYS.length - GOOD]] // days run so far, and the most of them that may fall short to go on. Only the first can stop a setup that would have passed, and that takes all four to fall short

// Runs setups (crew, cart, tables, forklifts, shelf, carriers) on the same days, and keeps what it ran.
export function tester(cfg, real, bulk, run = simulate) {
  const kept = new Map(), key = (s) => { const { crew, cart, tables, forklifts, shelf, carriers } = { ...cfg, ...s }; return [crew, cart, tables, forklifts, shelf, carriers].join() }
  const known = (s) => kept.get(key(s)) ?? []
  // all: run every day, even when the setup already fell short.
  async function days(s, level = cfg.target, all = false) {
    let list = known(s)
    while (list.length < DAYS.length && (all || !list.length || short(list, level) <= STAGES.find(([n]) => n === list.length)[1])) {
      list = [...list, ...(await run({ ...cfg, ...s }, real, bulk, DAYS.slice(list.length, STAGES.find(([n]) => n > list.length)[0])))]
      kept.set(key(s), list)
    }
    return list
  }
  const short = (list, level) => list.filter((d) => !meets(d, level)).length, reached = (list, level = cfg.target) => list.length === DAYS.length && short(list, level) <= DAYS.length - GOOD
  // The smallest crew, from `lo` up, that reaches a level. Or the size where more people stop helping.
  async function smallest(s, level = cfg.target, lo = 1, hi = 4) {
    const max = ALL.crew[2], from = lo, tried = []
    for (;;) {
      const list = await days({ ...s, crew: hi }, level), last = tried.at(-1), now = { crew: hi, part: mean(list.slice(0, STAGES[0][0]), part) }
      if (reached(list, level)) break
      tried.push(now)
      // Twice the people, hardly more shipped, and gaining as much again would still miss the goal: people are not the limit.
      // But too many people get in each other's way, so when that one came within 5 points, a crew in between can still make it: try up to 8 sizes around it, then the ones just below the first that does.
      // shortcut: a crew that copes on its own between two of those sizes is missed, try them all if that ever happens
      if (hi === max || (last && now.part < last.part * 1.1 && 2 * now.part - last.part < level / 100)) {
        const most = Math.max(...tried.map((t) => t.part)), i = tried.findIndex((t) => t.part >= most * 0.99), low = (tried[i - 1]?.crew ?? from - 1) + 1, high = tried[i + 1]?.crew ?? max
        const close = most > level / 100 - 0.05, step = Math.ceil((high - low + 1) / 8), near = Array.from({ length: close ? Math.ceil((high - low + 1) / step) : 0 }, (_, n) => low + n * step).filter((n) => !tried.some((t) => t.crew === n)), lists = await Promise.all(near.map((crew) => days({ ...s, crew }, level)))
        let need = near.find((_, n) => reached(lists[n], level))
        while (need > low && reached(await days({ ...s, crew: need - 1 }, level), level)) need--
        return need ? { need } : { need: null, stuck: tried[i].crew }
      }
      lo = hi + 1; hi = Math.min(max, hi * 2)
    }
    while (lo < hi) { const mid = (lo + hi) >> 1; if (reached(await days({ ...s, crew: mid }, level), level)) hi = mid; else lo = mid + 1 }
    return { need: lo }
  }
  return { kept, known, days, reached, smallest }
}
// Why a setup falls short, from the days on which it did.
function limitOf(list, cfg) {
  const bad = list.filter((d) => !meets(d, cfg.target)), left = Object.fromEntries(Object.keys(list[0].left).map((k) => [k, mean(bad, (d) => d.left[k])])), missing = mean(bad, (d) => d.asked - d.shipped), noSpace = mean(bad, (d) => d.trucks?.noSpace ?? 0), share = (k) => mean(bad, (d) => d.share[k])
  if (noSpace * 2 > missing) return 'space'
  if (mean(bad, (d) => d.tables) > 0.9) return 'picked'
  if (share('wait') > 0.15 && share('wait') > share('idle')) return 'traffic'
  const most = Object.keys(left).reduce((a, b) => (left[b] > left[a] ? b : a))
  return most === 'new' && list[0].refills && mean(bad, (d) => d.inHouse) * 2 > left.new ? 'refill' : most
}

// Truck space is the limit: the cheapest crew with one more carrier truck, or else with two.
async function moreTrucks(cfg, real, bulk, setups, from = 1) { // from: the crew that is there anyway
  for (const carriers of [cfg.carriers + 1, cfg.carriers + 2]) {
    const c = { ...cfg, carriers }
    try { settings({ ...c, orders: DEFAULTS.orders }); departures(c) } catch (e) { if (e instanceof WmsError) return null; throw e } // no room in the day for another truck
    const { smallest } = tester(c, real, bulk), found = (await Promise.all(setups.map(async (s) => ({ ...s, crew: (await smallest(s, cfg.target, from, Math.max(4, from))).need })))).filter((s) => s.crew).map((s) => ({ ...s, carriers, cost: costOf({ ...c, ...s }, bulk) }))
    if (found.length) return found.reduce((a, b) => (b.cost < a.cost ? b : a))
  }
  return null
}

// For one order at a time, and for carts: the smallest crew that ships the target share of the day's orders on GOOD of the simulated days.
const LEVELS = [90, 95, 98, 99, 100] // on-time shares to put a price on, along with the target
export async function planCrew(input, real = null, bulk = false) {
  const { cfg, today } = planFor(input, real, bulk), [, min, max] = ALL.crew, { known, days, reached, smallest } = tester(cfg, real, bulk)
  const cost = (crew) => costOf({ ...cfg, crew }, bulk), sizesOf = (p) => Array.from({ length: max }, (_, i) => i + 1).filter((crew) => known({ ...p.setup, crew }).length)
  const crewFor = (p, level) => sizesOf(p).find((crew) => reached(known({ ...p.setup, crew }), level)) ?? null
  const plans = [...new Set([1, cfg.cart])].map((cart) => ({ cart, setup: { cart } }))
  const rowOf = async (p, crew) => {
    const list = await days({ ...p.setup, crew }, cfg.target, true), each = (keys, read) => Object.fromEntries(keys.map((k) => [k, mean(list, (d) => read(d)[k])]))
    return {
      crew, cost: cost(crew), shipped: Math.round(mean(list, (d) => d.shipped)), average: mean(list, part), sure: list.map(part).sort((a, b) => a - b)[DAYS.length - GOOD], reached: list.filter((d) => meets(d, cfg.target)).length, ok: reached(list), complete: mean(list, (d) => (d.shipped - d.short) / d.asked), perHour: mean(list, (d) => d.perHour),
      tables: mean(list, (d) => d.tables), left: each(Object.keys(list[0].left), (d) => d.left), share: each(Object.keys(list[0].share), (d) => d.share),
      ...(bulk && { trucks: each(['missed', 'noSpace', 'fill'], (d) => d.trucks), refills: each(['done', 'hours', 'waited', 'lifts'], (d) => d.refills) }),
    }
  }
  const levels = [...new Set([...LEVELS, cfg.target])].sort((a, b) => a - b)
  await Promise.all(plans.map(async (p) => {
    Object.assign(p, await smallest(p.setup))
    for (const level of levels.filter((l) => l < cfg.target).reverse()) { const hi = crewFor(p, level) ?? p.stuck; if (hi) await smallest(p.setup, level, min, hi) }
    for (const level of p.need ? levels.filter((l) => l > cfg.target) : []) await smallest(p.setup, level, p.need, crewFor(p, level) ?? p.need)
    if (p.need) p.need = crewFor(p, cfg.target)
  }))
  // Both methods get the same crew sizes, so the two lines compare like with like.
  const needs = plans.map((p) => p.need ?? p.stuck), from = Math.max(min, Math.min(...needs) - 3), to = Math.min(max, Math.max(...needs) + 1)
  const gap = Math.ceil((to - from) / 8), crews = new Set(plans.flatMap((p) => (p.need ? [Math.max(min, p.need - 1), p.need] : [p.stuck])))
  if (plans.some((p) => p.stuck)) [4, 8, 16, 32, max].filter((n) => plans.some((p) => sizesOf(p).includes(n))).forEach((n) => crews.add(n)) // the sizes tried first already show the plateau
  else for (let n = from; n <= to; n += gap) crews.add(n)
  const sizes = [...crews].sort((a, b) => a - b)
  await Promise.all(plans.map(async (p) => { p.rows = await Promise.all(sizes.map((n) => rowOf(p, n))) }))
  // Read every answer from all the crews tried: more people do not always ship more, so the search alone can pass over a smaller crew that copes.
  for (const p of plans) {
    p.need = crewFor(p, cfg.target)
    if (p.need) p.stuck = undefined
    else p.limit = limitOf(known({ ...p.setup, crew: p.stuck }), cfg)
    p.levels = levels.map((level) => { const need = crewFor(p, level); return { level, need, cost: need && cost(need) } })
  }
  const extra = plans.every((p) => p.limit === 'space') ? await moreTrucks(cfg, real, bulk, plans.map((p) => p.setup)) : null
  return { cfg, bulk, extra, costs: costsOf({ ...cfg, crew: Math.min(...plans.map((p) => p.need ?? Infinity)) }, bulk), days: DAYS.length, good: GOOD, real: today && { day: real.day, late: today.late, lateTrucks: today.lateTrucks, hasStock: real.hasStock, hasDeliveries: real.hasDeliveries }, plans: plans.map(({ cart, need, stuck, limit, levels, rows }) => ({ cart, need, stuck, limit, levels, rows })) }
}

// The cheapest mix of people, method, packing tables, forklifts, pick shelf size and carrier trucks that reaches the target on GOOD of the days.
// Cost needs no simulation, so only setups cheaper than the best one so far are run.
// shortcut: a table count is skipped when more tables already failed with as many people, except around the best answer, and shelves go in steps of SHELF_STEP; try every setup if that ever misses a cheaper one
const SHELF_STEP = 60, AT_ONCE = 6, NEW_DAYS = DAYS.map((d) => 1000 + d)
export async function planMix(input, real = null, bulk = false) {
  const { cfg, today } = planFor(input, real, bulk), maxCrew = ALL.crew[2], maxTables = ALL.tables[2], cost = (s) => costOf({ ...cfg, ...s }, bulk)
  const { kept, days, reached, smallest } = tester(cfg, real, bulk), copes = async (s) => reached(await days(s))
  const carts = [...new Set([1, cfg.cart])], own = { tables: cfg.tables, forklifts: cfg.forklifts, shelf: cfg.shelf, carriers: cfg.carriers }
  const shelves = bulk ? [...new Set([...Array.from({ length: ALL.shelf[2] / SHELF_STEP }, (_, i) => (i + 1) * SHELF_STEP), cfg.shelf])].filter((n) => n > cfg.refillAt).sort((a, b) => a - b) : [cfg.shelf]
  const lifts = bulk ? Array.from({ length: ALL.forklifts[2] }, (_, i) => i + 1) : [cfg.forklifts]
  const fits = (carriers) => { try { departures({ ...cfg, carriers }); return true } catch (e) { if (e instanceof WmsError) return false; throw e } } // time in the day for that many trucks
  const trucks = bulk ? [cfg.carriers, ...Array.from({ length: ALL.carriers[2] }, (_, i) => i + 1).filter((n) => n !== cfg.carriers && fits(n))] : [cfg.carriers]
  const cheaper = (a, b) => (b && (!a || cost(b) < cost(a)) ? b : a)
  let limit = null
  const starts = (list) => Promise.all(list.map(async (s) => {
    const { need, stuck } = await smallest(s)
    if (stuck) limit = limitOf(await days({ ...s, crew: stuck }), cfg)
    return need && { ...s, crew: need }
  })).then((found) => found.reduce(cheaper, null))
  const now = await starts(carts.map((cart) => ({ ...own, cart })))
  let best = now
  // One more truck can save people, and two can help when the trucks are full. A low price to beat early also makes the search below shorter.
  const full = !now && limit === 'space'
  for (const n of now ? [1] : full ? [1, 2] : []) if ((now || !best) && trucks.includes(cfg.carriers + n)) best = cheaper(best, await starts(carts.map((cart) => ({ ...own, cart, carriers: cfg.carriers + n }))))
  if (full && !best) limit = 'space'
  // Nothing works as it is: start from plenty of tables and the biggest shelves instead.
  for (const cart of now || full ? [] : carts) best = cheaper(best, await starts(lifts.map((forklifts) => ({ ...own, cart, forklifts, tables: maxTables, shelf: shelves.at(-1) }))))
  if (best) {
    const busy = Math.max(...(await days(best)).map((d) => d.tables)) * best.tables, most = Math.min(maxTables, Math.ceil(busy * 2) + 2)
    // The biggest crew that still costs less than `limit`.
    const affordable = (s, limit) => { const spare = limit - 1e-6 - cost({ ...s, crew: 0 }); return spare < 0 ? 0 : Math.min(maxCrew, cfg.wage ? Math.floor(spare / (cfg.wage * cfg.hours)) : maxCrew) }
    async function explore(unit, limit) {
      let found = null, failed = 0
      for (let tables = most; tables > 0; tables--) {
        const s = { ...unit, tables }
        for (let crew = affordable(s, limit); crew > failed; crew = Math.min(crew - 1, affordable(s, limit))) {
          if (!(await copes({ ...s, crew }))) { failed = crew; break }
          found = { ...s, crew }; limit = cost(found)
        }
      }
      return found
    }
    const units = trucks.flatMap((carriers) => carts.flatMap((cart) => lifts.flatMap((forklifts) => shelves.map((shelf) => ({ cart, forklifts, shelf, carriers })))))
    // Fixed groups, so the same question always gets the same answer, however fast the computer is.
    for (let i = 0; i < units.length; i += AT_ONCE) { const limit = cost(best); best = (await Promise.all(units.slice(i, i + AT_ONCE).map((u) => explore(u, limit)))).reduce(cheaper, best) }
  }
  // One step less of each, to show what breaks first. If one of them still copes, or any mix of fewer tables, fewer forklifts and smaller shelves does, that is the better answer.
  let less = []
  while (best) {
    const near = await Promise.all(carts.flatMap((cart) => lifts.filter((n) => n <= best.forklifts).flatMap((forklifts) => shelves.filter((n) => n <= best.shelf).flatMap((shelf) => Array.from({ length: best.tables }, (_, i) => ({ ...best, cart, forklifts, shelf, tables: i + 1 }))))).filter((s) => cost(s) < cost(best)).map(async (s) => ((await copes(s)) ? s : null)))
    best = near.reduce(cheaper, best)
    const steps = [['crew', best.crew - 1], ['tables', best.tables - 1], ...(bulk ? [['forklifts', best.forklifts - 1], ['shelf', shelves[shelves.indexOf(best.shelf) - 1]], ['carriers', trucks.find((n) => n === best.carriers - 1)]] : [])].filter(([, n]) => n > 0)
    less = await Promise.all(steps.map(async ([what, n]) => ({ what, n, setup: { ...best, [what]: n }, days: await days({ ...best, [what]: n }, cfg.target, true) })))
    const better = less.filter((l) => reached(l.days)).map((l) => l.setup).reduce(cheaper, null)
    if (!better || cost(better) >= cost(best)) break
    best = better
  }
  // How the answer does on days the search never saw.
  const onTarget = (list) => list.filter((d) => meets(d, cfg.target)).length
  const report = async (s) => {
    if (!s) return null
    const list = await days(s), fresh = await simulate({ ...cfg, ...s }, real, bulk, NEW_DAYS)
    return { ...s, cost: cost(s), shipped: Math.round(mean(list, (d) => d.shipped)), reached: onTarget(list), costs: costsOf({ ...cfg, ...s }, bulk), complete: mean(list, (d) => (d.shipped - d.short) / d.asked), check: { reached: onTarget(fresh), average: mean(fresh, part) } }
  }
  return { cfg, bulk, days: DAYS.length, good: GOOD, real: today && { day: real.day, late: today.late }, now: await report(now), best: await report(best), limit: best ? null : limit, less: less.map(({ what, n, days: list }) => ({ what, n, reached: onTarget(list), shipped: mean(list, part) })), tried: kept.size }
}

// The crew someone has today, on the planner's days: how it does, enough or not.
export async function planToday(input, real = null, bulk = false) {
  const { cfg, today } = planFor(input, real, bulk), now = { crew: cfg.have, cart: cfg.cart }, list = await tester(cfg, real, bulk).days(now, cfg.target, true), costs = costsOf({ ...cfg, ...now }, bulk)
  return { cfg, bulk, days: DAYS.length, good: GOOD, real: today && { day: real.day, late: today.late }, costs, now: { ...now, cost: costOf({ ...cfg, ...now }, bulk), shipped: Math.round(mean(list, (d) => d.shipped)), reached: list.filter((d) => meets(d, cfg.target)).length, average: mean(list, part), complete: mean(list, (d) => (d.shipped - d.short) / d.asked) } }
}

// The smallest crew that copes on a normal day, put through days on which one thing goes wrong for the whole shift, and the crew each of those days would take.
// Those days are otherwise plain ones, with the exact number of orders and everyone else in: a peak on top of a busy day would count it twice.
export async function planTrouble(input, real = null, bulk = false) {
  const { cfg, today } = planFor(input, real, bulk), plain = { ...cfg, vary: 0, away: 0 }, normal = tester(cfg, real, bulk), ordinary = tester(plain, real, bulk), max = ALL.crew[2]
  const found = await Promise.all([...new Set([1, cfg.cart])].map(async (cart) => ({ cart, ...(await normal.smallest({ cart })) })))
  const { cart, need: crew, stuck } = found.reduce((a, b) => ((b.need ?? Infinity) < (a.need ?? Infinity) ? b : a))
  if (!real && cfg.orders * (1 + cfg.peak / 100) > ALL.orders[2]) throw new WmsError(`The peak day goes over ${ALL.orders[2]} orders. Use a smaller peak`)
  const about = { cfg, bulk, days: DAYS.length, good: GOOD, real: today && { day: real.day, late: today.late } }
  if (!crew) return { ...about, now: null, limit: limitOf(await normal.days({ cart, crew: stuck }), cfg), troubles: [] }
  const read = (list) => ({ reached: list.filter((d) => meets(d, cfg.target)).length, shipped: mean(list, part) })
  const price = (n) => costOf({ ...cfg, crew: n }, bulk), extra = (need) => need && price(need) - price(crew)
  const changes = [
    ...(real ? [] : [['peak', cfg.peak, { orders: Math.ceil(cfg.orders * (1 + cfg.peak / 100)) }]]), // a real day's orders are what they were
    ...(bulk ? [['broken', cfg.broken, { forklifts: cfg.forklifts - cfg.broken }]] : []),
    ['delay', Math.min(cfg.delay, ALL.late[2] - cfg.late), { late: Math.min(cfg.late + cfg.delay, ALL.late[2]) }], // no later than the form allows
    ['slow', cfg.slow, Object.fromEntries(Object.keys(TIMES).map((k) => [k, paced(cfg, 1 + cfg.slow / 100)[k]]))],
  ].filter(([, n]) => n)
  const troubles = await Promise.all(changes.map(async ([what, n, change]) => {
    if (change.forklifts < 1) return { what, n, reached: 0, shipped: 0, need: null, limit: 'lifts' } // bulk stock and pallets cannot move at all
    const c = { ...plain, ...settings({ ...plain, ...change, ...(real && { orders: DEFAULTS.orders }) }), orders: change.orders ?? cfg.orders }, { days, reached, smallest } = tester(c, real, bulk)
    const list = await days({ cart, crew }, c.target, true), { need, stuck } = reached(list) ? { need: crew } : crew < max ? await smallest({ cart }, c.target, crew + 1, Math.min(max, crew * 2)) : { need: null, stuck: crew }
    const limit = need ? null : limitOf(await days({ cart, crew: stuck }), c), more = limit === 'space' ? await moreTrucks(c, real, bulk, [{ cart }], crew) : null
    return { what, n, ...read(list), need, extra: more ? more.cost - price(crew) : extra(need), limit, ...(more && { more: { crew: more.crew, carriers: more.carriers } }) }
  }))
  if (cfg.absent) {
    const { days, reached, smallest } = ordinary, left = crew - cfg.absent, list = left > 0 ? await days({ cart, crew: left }, cfg.target, true) : []
    const here = reached(list) ? left : (await smallest({ cart }, cfg.target, Math.max(1, left + 1), crew)).need, need = here && here + cfg.absent <= max ? here + cfg.absent : null
    troubles.unshift({ what: 'absent', n: cfg.absent, ...(left > 0 ? read(list) : { reached: 0, shipped: 0 }), need, extra: extra(need), limit: need ? null : 'people' })
  }
  return { ...about, now: { cart, crew, cost: price(crew), ...read(await ordinary.days({ cart, crew }, cfg.target, true)) }, limit: null, troubles }
}
