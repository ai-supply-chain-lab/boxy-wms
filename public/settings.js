// Shift settings: [default, min, max, label]. Used by the simulator, the planner and the forms.
export const SHIFT = {
  crew: [10, 1, 50, 'Workers'],
  have: [10, 1, 50, 'Workers you have today'], // only for the run of today's crew. The floor and the planner's answers change crew, never this
  orders: [300, 10, 1000, 'Orders per shift'],
  cart: [4, 1, 12, 'Orders per cart trip'],
  hours: [8, 1, 12, 'Shift length, hours'],
  lunch: [30, 0, 120, 'Lunch, minutes'],
  breaks: [2, 0, 4, 'Short breaks'],
  breakMin: [15, 0, 60, 'Short break, minutes'],
}
export const SITE = {
  tables: [3, 1, 30, 'Packing tables'],
  trucks: [4, 1, 24, 'Delivery trucks per shift'],
  doors: [2, 1, 10, 'Dock doors for deliveries'],
  cutoff: [30, 0, 360, 'Carrier leaves, minutes before the end'],
  late: [0, 0, 480, 'Deliveries arrive late, minutes'],
}
export const TIMES = {
  walk: [1.2, 0.3, 3, 'Walking speed, metres per second'],
  pick: [20, 0, 600, 'Pick: find and scan a bin, seconds'],
  unit: [3, 0, 120, 'Pick: each unit, seconds'],
  box: [5, 0, 120, 'Cart pick: find the right box, seconds'],
  pack: [45, 0, 1800, 'Pack: each order, seconds'],
  packUnit: [4, 0, 120, 'Pack: each unit, seconds'],
  load: [20, 0, 600, 'Load an order on the truck, seconds'],
  receive: [90, 0, 1800, 'Receive a delivery line, or a pallet, seconds'],
  putaway: [45, 0, 600, 'Put away at the bin, seconds'],
  count: [60, 0, 1800, 'Count a bin, seconds'],
  pallet: [60, 0, 1800, 'Pick up and set down a pallet, seconds'],
  drive: [2.5, 0.5, 5, 'Forklift speed, metres per second'],
  refill: [90, 0, 1800, 'Refill a pick shelf, seconds'],
  wrap: [120, 0, 1800, 'Wrap a pallet, seconds'],
  raise: [5, 0, 60, 'Lift a pallet, seconds for each level above the first'],
}
// Only for a warehouse with bulk aisles, along with the last four times above.
export const STORE = {
  shelf: [120, 12, 240, 'Units a pick shelf holds'],
  refillAt: [40, 1, 239, 'Refill a pick shelf below, units'],
  forklifts: [2, 1, 4, 'Forklifts'],
  carriers: [3, 1, 6, 'Carrier trucks'],
  spaces: [14, 1, 33, 'Pallet spaces in a carrier truck'],
  between: [60, 0, 240, 'Minutes between carrier trucks'],
}
// Clear width of a pallet aisle in metres, how many levels the truck reaches, and its hourly cost against the one entered. Usual figures, not measured.
export const TRUCKS = [{ name: 'Counterbalance', aisle: 3.85, levels: 5, rate: 1 }, { name: 'Reach truck', aisle: 2.9, levels: 7, rate: 1.4 }]
// The shape of the made-up building. Without pallet aisles, everything is kept on the pick shelves.
export const HOUSE = {
  storeAisles: [4, 0, 8, 'Pallet aisles'],
  storeBays: [16, 4, 40, 'Pallet bays on each side of an aisle'],
  storeLevels: [5, 1, 7, 'Pallet levels'],
  pickAisles: [2, 1, 8, 'Pick aisles'],
  pickBays: [10, 2, 24, 'Shelf bays on each side of an aisle'],
  pickLevels: [3, 1, 5, 'Shelf levels'],
  reach: [0, 0, 1, 'Forklift type', TRUCKS.map((t) => `${t.name}: ${t.aisle} m aisles, ${t.levels} levels`)],
  slot: [0, 0, 1, 'Where fast sellers stand', ['Spread over the building', 'Nearest the packing tables']],
}
export const PALLET_BAY = 1.5, SHELF_BAY = 2.4, SHELF_PITCH = 3.9, RACKS_DEEP = 2.75 // metres. The last: two pallets back to back and the gap between them
export const DRIVE = 4, FOOT = 1.2 // metres. At both ends of the racks: an aisle where a forklift can turn, and a walkway beside it
export const YARD = 480 // depth of the packing and shipping side, in thousandths of the building's width
const NARROWEST = 42 // metres the packing and shipping areas need
// Spaces, and the building around them in metres. right: from the first pallet aisle to the first shelf aisle.
export function spacesIn(c) {
  const right = c.storeAisles && c.storeAisles * (TRUCKS[c.reach].aisle + RACKS_DEEP) + 2.6, needs = right + c.pickAisles * SHELF_PITCH + 5.2, width = Math.max(NARROWEST, needs)
  const length = Math.max(c.storeAisles && c.storeBays * PALLET_BAY, c.pickBays * SHELF_BAY)
  return { pallets: c.storeAisles * c.storeBays * 2 * c.storeLevels, shelves: c.pickAisles * c.pickBays * 2 * c.pickLevels, right, needs, width, length, area: width * (FOOT + DRIVE + length + DRIVE + FOOT / 2 + (YARD / 1000) * width) }
}
// What the plan has to reach, and what it costs. Forklifts and pick shelves only count in a warehouse with bulk aisles.
export const GOALS = {
  target: [98, 50, 100, 'Orders out on time, %'],
  wage: [25, 0, 1000, 'Cost of a worker, $ an hour'],
  lift: [8, 0, 1000, 'Cost of a forklift, $ an hour'],
  table: [2, 0, 1000, 'Cost of a packing table, $ an hour'],
  shelving: [5, 0, 1000, 'Cost of pick shelves, $ a shift for each 1,000 units they hold'],
  floor: [110, 0, 5000, 'Cost of floor space, $ a square metre a year'],
  rack: [12, 0, 1000, 'Cost of a pallet space, $ a year'],
  year: [250, 1, 1100, 'Shifts a year that share the building'],
  haul: [100, 0, 10000, 'Cost of a carrier truck, $ a trip'],
}
// How days differ from each other. Only the planner uses these.
export const CHANGES = {
  vary: [10, 0, 40, 'Orders go up and down from day to day, %'],
  away: [5, 0, 30, 'Chance that a worker is away, %'],
}
// What can go wrong on a day. Only the what-if check uses these.
export const TROUBLE = {
  peak: [20, 0, 200, 'Peak day: extra orders, %'],
  absent: [1, 0, 20, 'Workers who do not show up'],
  broken: [1, 0, 4, 'Forklifts out of use'],
  delay: [120, 0, 480, 'Deliveries later than planned, minutes'],
  slow: [25, 0, 100, 'Every job slower than you entered, %'],
}
// How your own building is laid out, for replaying real days.
export const LAYOUT = {
  aisles: [6, 1, 40, 'Aisles'],
  bays: [10, 1, 60, 'Bays on each side of an aisle'],
  levels: [1, 1, 8, 'Levels in a rack'],
  cap: [60, 1, 100000, 'Units that fit in a bin'],
  bay: [2.7, 0.5, 6, 'Bay width, metres'],
  gap: [5, 1.5, 20, 'From one aisle to the next, metres'],
}
export const ALL = { ...GOALS, ...SHIFT, ...SITE, ...STORE, ...HOUSE, ...CHANGES, ...TIMES, ...TROUBLE }
export const DEFAULTS = Object.fromEntries(Object.entries(ALL).map(([k, [v]]) => [k, v]))
// Settings read back from the browser's storage: whatever is unknown, broken or out of range is left out.
export const safe = (saved) => Object.fromEntries(Object.entries(Object(saved)).filter(([k, v]) => Object.hasOwn(ALL, k) && typeof v === 'number' && v >= ALL[k][1] && v <= ALL[k][2]))
// Which of these settings differ between two setups.
export const differ = (a, b, keys = Object.keys(ALL)) => keys.filter((k) => a[k] !== b[k])
// One answer in short, the same for the headline and the list of runs. kind: today, plan, mix or trouble. own: these people are there, enough or not.
// reached: days on target, for a bad-day check on the worst day. limit: what is in the way, when it is known.
export function outcome(kind, r) {
  const about = { days: r.days, good: r.good, target: r.cfg.target, orders: r.real ? r.cfg.orders : null }, none = { crew: null, cart: null, cost: null, reached: null } // orders: how many of a loaded day's orders came in before the carrier left
  if (kind === 'plan') {
    const ready = r.plans.filter((p) => p.need), fewest = Math.min(...ready.map((p) => p.need))
    const p = ready.findLast((x) => x.need === fewest) ?? r.plans.at(-1), row = p.rows.find((x) => x.crew === (p.need ?? p.stuck))
    return { ...about, ok: !!p.need, crew: row.crew, cart: p.cart, cost: row.cost, reached: row.reached, shipped: row.shipped, limit: p.need ? null : p.limit }
  }
  if (kind === 'mix' && r.best) {
    const { crew, cart, cost, reached, shipped, check } = r.best, unproven = !!check && check.reached < r.good // chosen on the test days, but not enough on new ones
    return { ...about, ok: !unproven, unproven, again: check?.reached ?? null, crew, cart, cost, reached, shipped, limit: null }
  }
  if (kind === 'mix') return { ...about, ...none, ok: false, limit: r.limit ?? null }
  if (kind === 'today') return { ...about, ok: r.now.reached >= r.good, crew: r.now.crew, cart: r.now.cart, cost: r.now.cost, reached: r.now.reached, shipped: r.now.shipped, limit: null, own: true }
  if (!r.now) return { ...about, ...none, ok: false, copes: 0, of: 0, limit: r.limit }
  const copes = r.troubles.filter((t) => t.reached >= r.good).length
  return { ...about, ok: copes === r.troubles.length, copes, of: r.troubles.length, crew: r.now.crew, cart: r.now.cart, cost: r.now.cost, reached: Math.min(r.now.reached, ...r.troubles.map((t) => t.reached)), limit: null }
}
// How far a run is from the baseline, both as outcome() gives them. null: not comparable, because the crew was not enough, or the days had another target or were bad ones.
// When the truck leaves at another time, other orders of a loaded day count. A share of other orders says nothing, so shipped compares the orders themselves, and is null otherwise.
export function against(run, base) {
  const enough = [run, base].every((o) => o.crew !== null && (o.ok || o.own || o.copes !== undefined))
  const normal = [run, base].every((o) => o.reached !== null && o.copes === undefined), same = Object.is(run.orders ?? null, base.orders ?? null), alike = normal && same && run.target === base.target
  return { crew: enough ? run.crew - base.crew : null, cost: enough ? Math.round(run.cost) - Math.round(base.cost) : null, reached: alike ? run.reached - base.reached : null, shipped: normal && !same ? run.shipped - base.shipped : null }
}
// What has to be the same in two setups before a lower cost is a saving: the work, the service promised and the prices.
const SAME = ['target', 'orders', 'vary', 'away', 'late', 'wage', 'lift', 'table', 'shelving', 'floor', 'rack', 'year', 'haul']
// Whether a one-time cost pays for itself, against the baseline. run and base: { ...outcome(), setup }. shifts: how many like this in a year.
// why: the reason there is no answer. save: dollars a year, less than 0 when the run costs more. months: null when there is nothing to pay back, or nothing to pay it with.
export function payback(run, base, once, shifts) {
  const other = differ({ ...DEFAULTS, ...safe(run.setup) }, { ...DEFAULTS, ...safe(base.setup) }, SAME), { cost } = against(run, base)
  if (run.copes !== undefined || base.copes !== undefined) return { why: 'bad' }
  if (!run.ok) return { why: 'short' }
  if (other.length) return { why: 'other', other }
  if (cost === null) return { why: 'base' }
  if (run.shipped * 100 < base.shipped * run.target) return { why: 'fewer' } // an earlier truck asks for fewer orders, which is less work and no saving
  const save = -cost * shifts || 0
  return { save, months: once > 0 && save > 0 ? (once / save) * 12 : null }
}
// The list with a new run on top. It replaces the same run with the same settings and keeps its one-time cost, and the oldest one goes when the list is full, but never the baseline.
export function addRun(list, run, most) {
  const same = (r) => r.kind === run.kind && !differ(Object(r.setup), run.setup).length
  const before = list.find(same), next = [{ ...run, ...(before?.base && { base: true }), ...(before?.once && { once: before.once }) }, ...list.filter((r) => !same(r))]
  const oldest = next.findLast((r) => !r.base)
  return next.length > most ? next.filter((r) => r !== oldest) : next
}
