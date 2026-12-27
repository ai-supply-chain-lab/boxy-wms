// The made-up building you can shape: pallets in bulk aisles, small quantities on pick shelves, and refills between them.
// Without pallet aisles the shelves hold everything, and a product that sells well has more than one.
import { CUSTOMERS, NAMES, PRODUCTS, PX_PER_METRE, addPeople, opening } from './demo.mjs'
import { placesOf } from './public/paths.js'
import { DEFAULTS, DRIVE, FOOT, PALLET_BAY, RACKS_DEEP, SHELF_BAY, SHELF_PITCH, TRUCKS, YARD, spacesIn } from './public/settings.js'

const PALLET = 480, CARTON = 12, ORDERS = 300
const STOCK_DAYS = 15, FULL = 0.85 // days of sales a building aims to hold, and how full it gets at most
const PALLET_ORDERS = 0.05 // the share of orders that ask for full pallets
const M = PX_PER_METRE, PALLET_DEEP = 1.35 // metres
const REORDER = 0.5 // without pallets, a product is ordered once it is down to this part of what the shelves aim to hold
const PICK = { type: 'rack', pitch: SHELF_PITCH * M, reach: 1.45 * M, bay: SHELF_BAY * M }

// A few products make most of the volume. Popularity is spread over the product list, as nobody has placed fast movers with care yet.
const popular = Array.from({ length: PRODUCTS }, (_, i) => 1 / (((i * 47) % PRODUCTS) + 1) ** 0.95), all = popular.reduce((a, b) => a + b)
const sku = (i) => `B${100 + i}`, sum = (list) => list.reduce((a, b) => a + b, 0)
// What a day of 300 orders takes, on average: small orders of 2.5 lines of 4.5 units, pallet orders of 1.5 pallets.
const perDay = (i) => (popular[i] / all) * ORDERS * ((1 - PALLET_ORDERS) * 2.5 * 4.5 + PALLET_ORDERS * 1.5 * PALLET)
const palletsFor = (days) => Array.from({ length: PRODUCTS }, (_, i) => Math.max(2, Math.ceil((perDay(i) * days) / PALLET)))

const racks = ({ type, left, pitch, reach, bays, bay, top, levels, aisles, cap }, first) => Array.from({ length: aisles }, (_, a) => Array.from({ length: bays * 2 }, (_, i) => {
  const row = i >> 1, side = i % 2, name = String.fromCharCode(65 + first + a)
  return Array.from({ length: levels }, (_, l) => [`${name}-${String(i + 1).padStart(2, '0')}-${l + 1}`, type, left + (a + 0.5) * pitch + (side ? reach : -reach), top + (row + 0.5) * bay,
    (first + a) * 10000 + (a % 2 ? row : bays - row) * 20 + side * 10 + l, cap])
}).flat()).flat()

export function houseOf(cfg = DEFAULTS) {
  const { pallets, shelves, right, needs, ...size } = spacesIn(cfg), { aisle } = TRUCKS[cfg.reach], width = size.width * M
  const back = FOOT + DRIVE, end = (back + size.length) * M, lane = end + (DRIVE + FOOT / 2) * M // behind the racks, their front end, and the walkway in front of them
  const STORE = { type: 'bulk', pitch: (aisle + RACKS_DEEP) * M, reach: ((aisle + PALLET_DEEP) / 2) * M, bay: PALLET_BAY * M }
  const left = (2 + (size.width - needs) / 2) * M // a few aisles stand in the middle
  // As in the demo's MAP. bulk: the same measures for the pallet racks. H: from one level to the next, metres.
  const map = { lane, u: width / 1000, reach: PICK.reach, cell: [0.8 * M, PICK.bay * 0.92], H: 0.95, bulk: { reach: STORE.reach, cell: [PALLET_DEEP * M, STORE.bay * 0.97], H: 2 },
    ends: { foot: [(FOOT / 2) * M, lane], drive: [(FOOT + DRIVE / 2) * M, end + (DRIVE / 2) * M], racks: [back * M, end] }, // behind and in front of the racks: the walkway, the forklift aisle
    // The shipping side, from the walkway in front of the racks. front: to the doors. edge: where the packing side stops. road: the walkway and the forklift
    // road behind it. lanes: left, right, top and bottom of the staging lanes. Between them and the doors, 2.4 metres stay clear.
    yard: { front: YARD, edge: 118, road: { foot: 134, drive: 196 }, gates: { foot: [160, 503], drive: [204, 546] }, lanes: [470, 960, 244, 423],
      places: { BREAK: [100, 56], HOLD: [302, 56], BAY: [422, 80], WRAP: [652, 56], PACK: [838, 56], DOCK: [180, 340] } } }
  const spaces = racks({ ...STORE, left, aisles: cfg.storeAisles, bays: cfg.storeBays, levels: cfg.storeLevels, top: end - cfg.storeBays * STORE.bay, cap: PALLET }, 0)
  const picks = racks({ ...PICK, left: left + right * M, aisles: cfg.pickAisles, bays: cfg.pickBays, levels: cfg.pickLevels, top: end - cfg.pickBays * PICK.bay, cap: cfg.shelf }, cfg.storeAisles)

  let days = STOCK_DAYS // a small building holds fewer days of sales
  while (days > 1 && sum(palletsFor(days)) > pallets * FULL) days--
  const stock = palletsFor(days), own = Array(PRODUCTS).fill(1) // pallets, and pick shelves, for each product
  if (!pallets) for (let spare = shelves - PRODUCTS; spare; spare--) own[own.reduce((best, n, i) => (popular[i] / n > popular[best] / own[best] ? i : best), 0)]++
  let first = own.map((_, i) => (pallets ? Math.floor((i * shelves) / PRODUCTS) : sum(own.slice(0, i))))
  // Fast sellers first: the products by sales, on the spaces from the cross aisle inwards. For pallets, the time to lift counts as much as the time to drive in.
  const bySales = own.map((_, i) => i)
  if (cfg.slot) {
    const near = (a, b) => b[3] - a[3] || a[4] - b[4]
    const seconds = ([code, , , y]) => (2 * (end - y)) / M / cfg.drive + (Number(code.split('-')[2]) - 1) * cfg.raise
    picks.sort(near); spaces.sort((a, b) => seconds(a) - seconds(b) || a[4] - b[4]); bySales.sort((a, b) => popular[b] - popular[a])
    let next = 0; first = []
    for (const i of bySales) { first[i] = next; next += own[i] }
  }

  return {
    map, spaces, picks, own, stock, first, bySales, pallet: PALLET, carton: CARTON, stored: pallets > 0,
    demand(_, random) {
      const between = (a, b) => a + Math.floor(random() * (b - a + 1))
      const product = () => { let left = random() * all; const i = popular.findIndex((p) => (left -= p) <= 0); return sku(i < 0 ? 0 : i) }
      return () => {
        const big = random() < PALLET_ORDERS && pallets > 0
        return { kind: 'out', party: CUSTOMERS[between(0, CUSTOMERS.length - 1)], rush: random() < 0.1, lines: [...new Set(Array.from({ length: between(1, big ? 2 : 4) }, product))].map((s) => ({ sku: s, qty: big ? PALLET : between(1, 8) })) }
      }
    },
    // What a truck brings: whole pallets, back up to what the building aims to hold, or cartons when there are only shelves. have: units per product, here or on their way.
    // The half pallet allows for what stands on the pick shelf.
    delivery: (have, { shelf }) => have.flatMap((h) => {
      const i = Number(h.sku.slice(1)) - 100, [size, most] = pallets ? [PALLET, (stock[i] + 0.5) * PALLET] : [CARTON, own[i] * shelf * FULL]
      const qty = Math.floor((most - h.have) / size) * size
      return qty > 0 && (pallets || h.have < most * REORDER) ? [{ sku: h.sku, qty }] : []
    }),
  }
}
export const bulkHouse = houseOf()

export function seedBulk({ db }, cfg = DEFAULTS) {
  const { map, spaces, picks, own, stock, first, bySales, stored } = houseOf(cfg), { shelf, refillAt, slot } = cfg
  const area = (code, type, seq) => { const [x, y] = placesOf(map)[code]; return [code, type, x * map.u, map.lane + (y + 1) * map.u, seq, null] }
  db.exec('BEGIN')
  const add = addPeople(db)
  add('INSERT INTO bins VALUES(?,?,?,?,?,?)', [...spaces, ...picks, area('DOCK', 'dock', 900000), area('HOLD', 'hold', 900001), area('PACK', 'pack', 900002)])
  add('INSERT INTO products VALUES(?,?,?)', first.map((at, i) => [sku(i), `${NAMES[i % NAMES.length]}, ${['standard', 'heavy duty', 'trade'][Math.floor(i / NAMES.length)]}`, picks[at][0]]))
  // As on any other morning, shelves stand anywhere from the refill level to full.
  const units = (i) => { const [low, high] = stored ? [refillAt, shelf] : [0.4, FULL].map((part) => part * own[i] * shelf); return Math.round(low + ((high - low) * ((i * 37) % 61)) / 60) }
  opening(add, first.flatMap((at, i) => Array.from({ length: own[i] }, (_, k) => [sku(i), Math.min(shelf, units(i) - k * shelf), picks[at + k][0]])).filter(([, n]) => n > 0))
  // One product in twelve is a pallet short, so the first truck has something to bring.
  const loads = stored ? bySales.flatMap((i) => Array(stock[i] - (i % 12 ? 0 : 1)).fill(sku(i))) : []
  opening(add, loads.map((s, k) => [s, PALLET, spaces[slot ? k : Math.floor((k * spaces.length) / loads.length)][0]]))
  db.exec('COMMIT')
}
