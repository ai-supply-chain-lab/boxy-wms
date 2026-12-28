// Your own data: reads CSV exports, checks every row, and builds one real day in a layout you describe.
import { createHash } from 'node:crypto'
import { PX_PER_METRE, addPeople, opening } from './demo.mjs'
import { WmsError } from './wms.mjs'
import { LAYOUT } from './public/settings.js'

const MAX_ORDERS = 3000, MAX_LINES = 500, MAX_BINS = 6000 // per day, per order, per building: what stays quick enough to watch
const MAX_QTY = 1e6
const SHOWN = 100 // rejected rows listed for each file
const FILES = {
  orders: { name: 'Order lines', id: 'order', needs: ['order', 'date', 'product', 'quantity'] },
  deliveries: { name: 'Deliveries', id: 'delivery', needs: ['delivery', 'date', 'product', 'quantity'] },
  stock: { name: 'Stock', needs: ['product', 'quantity'], also: ['bin'] },
}
const HEADINGS = {
  order: ['order', 'ordernumber', 'orderno', 'orderid', 'salesorder'],
  delivery: ['delivery', 'deliverynumber', 'deliveryno', 'deliveryid', 'purchaseorder', 'receipt'],
  date: ['date', 'datetime', 'orderdate', 'deliverydate', 'created', 'createdat', 'orderedat', 'timestamp'],
  time: ['time', 'ordertime', 'deliverytime'],
  product: ['product', 'productcode', 'productid', 'sku', 'item', 'itemcode', 'itemnumber', 'material', 'article'],
  quantity: ['quantity', 'qty', 'units', 'pieces'],
  bin: ['bin', 'bincode', 'location', 'storagebin'],
}
const fail = (message) => { throw new WmsError(message) }
const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`

// Rows of cells. Each row remembers the line it starts on, because a quoted cell can hold line breaks.
function readCsv(text) {
  const clean = text.replace(/^\uFEFF/, ''), head = clean.slice(0, clean.search(/[\r\n]|$/))
  const mark = [',', ';', '\t'].reduce((a, b) => (head.split(b).length > head.split(a).length ? b : a))
  const rows = []
  let cells = [], cell = '', quoted = false, line = 1, from = 1
  const endRow = () => { cells.push(cell); if (cells.some((c) => c.trim())) rows.push({ line: from, cells: cells.map((c) => c.trim()) }); cells = []; cell = '' }
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i]
    if (c === '\n') line++
    if (quoted) { if (c !== '"') cell += c; else if (clean[i + 1] === '"') { cell += c; i++ } else quoted = false }
    else if (c === '"' && !cell.trim()) { quoted = true; cell = '' }
    else if (c === mark) { cells.push(cell); cell = '' }
    else if (c === '\n') { endRow(); from = line }
    else if (c !== '\r') cell += c
  }
  if (quoted) fail(`A quote mark opened on line ${from} is never closed`)
  endRow()
  return rows
}

const SLASHED = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/
// 03/04/2026 can mean March or April. A date further down the file with a part above 12 settles it.
function dayComesFirst(dates) {
  const parts = dates.map((d) => SLASHED.exec(d)).filter(Boolean)
  if (!parts.length) return true
  const dayFirst = parts.some((p) => p[1] > 12), monthFirst = parts.some((p) => p[2] > 12)
  if (dayFirst === monthFirst) fail(`Dates such as ${parts[0][0]} can be read two ways. Write them as year-month-day, such as 2026-04-03`)
  return dayFirst
}
// { day: '2026-04-03', at: seconds since midnight }, or null. Clock times are used as written.
function readDate(text, dayFirst) {
  const s = SLASHED.exec(text), iso = s ? text.replace(SLASHED, [s[3], dayFirst ? s[2] : s[1], dayFirst ? s[1] : s[2]].map((p) => p.padStart(2, '0')).join('-')) : text
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*([ap]m)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i.exec(iso)
  if (!m) return null
  const [, day, h = '0', min = '0', sec = '0', half] = m, date = new Date(`${day}T00:00:00Z`)
  if (Number.isNaN(+date) || date.toISOString().slice(0, 10) !== day) return null // 30 February
  if (half && (h < 1 || h > 12)) return null
  const hour = half ? (h % 12) + (half.toLowerCase() === 'pm' ? 12 : 0) : +h
  return hour < 24 && min < 60 && sec < 60 ? { day, at: hour * 3600 + min * 60 + +sec } : null
}

// Accepted rows and the reason for each rejected one. rows = accepted + rejected, always.
function readFile(kind, text) {
  const { name, id, needs, also = [] } = FILES[kind]
  if (typeof text !== 'string') fail(`${name}: choose a CSV file`)
  if (text.startsWith('PK')) fail(`${name}: this looks like an Excel workbook. Save it as CSV first`)
  let rows, dayFirst
  try { rows = readCsv(text) } catch (e) { fail(`${name}: ${e.message}`) }
  const [head, ...body] = rows
  if (!body.length) fail(`${name}: the file is empty`)
  const titles = head.cells.map((c) => c.toLowerCase().replace(/[^a-z]/g, ''))
  const column = Object.fromEntries([...needs, 'time', ...also].map((k) => [k, titles.findIndex((t) => HEADINGS[k].includes(t))]))
  if (column.date === -1) { column.date = column.time; column.time = -1 } // one column called Time that holds both
  const lost = needs.filter((k) => column[k] === -1)
  if (lost.length) fail(`${name}: no column for ${lost.join(', ')}. The file has: ${head.cells.join(', ').slice(0, 200)}`)
  const cell = (r, k) => (column[k] === -1 ? '' : r.cells[column[k]] ?? ''), when = (r) => `${cell(r, 'date')} ${cell(r, 'time')}`.trim()
  if (needs.includes('date')) try { dayFirst = dayComesFirst(body.map(when)) } catch (e) { fail(`${name}: ${e.message}`) }

  const accepted = [], problems = [], held = new Map()
  for (const r of body) {
    const row = { product: cell(r, 'product').toUpperCase(), quantity: Number(cell(r, 'quantity')), bin: cell(r, 'bin').toUpperCase(), id: id && cell(r, id) }
    const date = needs.includes('date') ? readDate(when(r), dayFirst) : {}
    const reason = r.cells.length > head.cells.length ? 'More cells than headings. Put quotes around text that contains commas'
      : id && !row.id ? `No ${id} number`
      : !row.product ? 'No product' : row.product.length > 100 || row.id?.length > 100 ? 'Text is longer than 100 characters'
      : cell(r, 'quantity') === '' ? 'No quantity'
      : !(Number.isInteger(row.quantity) && row.quantity >= (id ? 1 : 0) && row.quantity <= MAX_QTY) ? `Quantity "${cell(r, 'quantity').slice(0, 30)}" is not a whole number, ${id ? 1 : 0} or more`
      : !date ? `Date "${when(r).slice(0, 30)}" is not a date this can read`
      : row.bin && (held.get(row.bin) ?? row.product) !== row.product ? `${row.bin} already holds ${held.get(row.bin)}. A bin holds one product` : null
    if (reason) { problems.push({ line: r.line, reason }); continue }
    if (row.bin) held.set(row.bin, row.product)
    accepted.push({ ...row, ...date, line: r.line })
  }
  if (!accepted.length) fail(`${name}: none of the ${count(body.length, 'row')} can be used. Line ${problems[0].line}: ${problems[0].reason}`)
  return { accepted, report: { name, rows: body.length, accepted: accepted.length, rejected: problems.length, units: accepted.reduce((a, r) => a + r.quantity, 0), problems: problems.slice(0, SHOWN) } }
}

// One entry per order, on the day of its first line. The same product twice on one order becomes one line.
function group({ accepted, report }) {
  const groups = new Map()
  const over = [], split = new Set() // numbers found on more than one date
  let merged = 0, lost = 0
  for (const r of accepted) {
    const g = groups.get(r.id) ?? groups.set(r.id, { id: r.id, day: r.day, at: r.at, lines: new Map() }).get(r.id)
    const total = (g.lines.get(r.product) ?? 0) + r.quantity
    if (total > MAX_QTY) { over.push({ line: r.line, reason: `Takes ${r.product.slice(0, 30)} on this ${report.name === FILES.orders.name ? 'order' : 'delivery'} to more than ${MAX_QTY.toLocaleString('en')} units` }); lost += r.quantity; continue }
    if (r.day !== g.day) split.add(r.id)
    if (r.day < g.day || (r.day === g.day && r.at < g.at)) Object.assign(g, { day: r.day, at: r.at })
    if (g.lines.has(r.product)) merged++
    g.lines.set(r.product, total)
  }
  const problems = [...report.problems, ...over].sort((a, b) => a.line - b.line).slice(0, SHOWN)
  return { report: { ...report, accepted: report.accepted - over.length, rejected: report.rejected + over.length, units: report.units - lost, problems, merged, split: split.size }, days: Map.groupBy([...groups.values()].map((g) => ({ ...g, lines: [...g.lines] })), (g) => g.day) }
}

export function checkFiles(texts) {
  const orders = group(readFile('orders', texts.orders)), deliveries = texts.deliveries ? group(readFile('deliveries', texts.deliveries)) : null
  const stock = texts.stock ? readFile('stock', texts.stock) : null
  const days = [...orders.days].map(([day, list]) => ({ day, orders: list, deliveries: deliveries?.days.get(day) ?? [] })).sort((a, b) => (a.day < b.day ? -1 : 1))
  return {
    days, hasDeliveries: !!deliveries, stock: stock && stock.accepted.map(({ product, quantity, bin }) => ({ product, quantity, bin })),
    reports: [orders.report, deliveries?.report, stock?.report].filter(Boolean),
    quiet: deliveries ? [...deliveries.days.keys()].filter((d) => !orders.days.has(d)).length : 0, // days with deliveries and no orders
  }
}

export const summary = (data) => data && {
  reports: data.reports, quiet: data.quiet, hasStock: !!data.stock, hasDeliveries: data.hasDeliveries, setup: data.setup, actual: data.actual ?? {},
  days: data.days.map((d) => ({ day: d.day, orders: d.orders.length, lines: d.orders.reduce((a, o) => a + o.lines.length, 0), units: units(d.orders), deliveries: d.deliveries.length })),
}
const units = (list) => list.reduce((a, o) => a + o.lines.reduce((b, l) => b + l[1], 0), 0)

function checkLayout(input) {
  const layout = {}
  for (const [k, [, min, max, label]] of Object.entries(LAYOUT)) {
    const v = input?.[k]
    if (typeof v !== 'number' || !(v >= min && v <= max) || (k !== 'bay' && k !== 'gap' && !Number.isInteger(v))) fail(`${label}: enter ${min} to ${max}`)
    layout[k] = v
  }
  const open = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(input.opens) ?? fail('Enter the time the shift starts, such as 07:00')
  const bins = layout.aisles * layout.bays * 2 * layout.levels
  if (bins > MAX_BINS) fail(`That is ${count(bins, 'bin')}. This can handle ${MAX_BINS.toLocaleString('en')}`)
  return { ...layout, opens: input.opens, opensAt: open[1] * 3600 + open[2] * 60 }
}

const letters = (i) => (i > 25 ? letters(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26))
// Racks on both sides of each aisle, a cross aisle in front, then the docks and tables. Distances are true; the page stretches the drawing to fit.
function build({ aisles, bays, levels, bay, gap, cap }) {
  const pitch = gap * PX_PER_METRE, depth = bay * PX_PER_METRE, w = Math.max(aisles * pitch, 20 * PX_PER_METRE), u = w / 1000, left = (w - aisles * pitch) / 2
  const top = depth / 2, lane = top + (bays - 0.5) * depth + 2 * PX_PER_METRE
  const racks = []
  for (let a = 0; a < aisles; a++) for (let i = 0; i < bays * 2; i++) for (let l = 0; l < levels; l++) {
    const row = i >> 1, side = i % 2
    racks.push([`${letters(a)}-${String(i + 1).padStart(2, '0')}${levels > 1 ? `-${l + 1}` : ''}`, 'rack', left + (a + 0.5) * pitch + (side ? 0.3 : -0.3) * pitch, top + row * depth,
      a * 10000 + (a % 2 ? bays - row : row) * 20 + side * 10 + l, cap])
  }
  return { racks, map: { lane, u, reach: 0.3 * pitch, cell: [0.32 * pitch, 0.8 * depth] } }
}

// Everything the simulator needs to live through one day of yours. Plain data, so it can be sent to another thread.
export function openDay(data, input) {
  const layout = checkLayout(input), { cap } = layout, { racks, map } = build(layout)
  const { orders, deliveries } = data.days.find((d) => d.day === input.day) ?? fail('Choose a day from your files')
  if (orders.length > MAX_ORDERS) fail(`That day has ${count(orders.length, 'order')}. This can replay up to ${MAX_ORDERS.toLocaleString('en')}`)
  const long = [...orders, ...deliveries].find((o) => o.lines.length > MAX_LINES)
  if (long) fail(`${long.id} has ${long.lines.length} products. An order can have up to ${MAX_LINES}`)

  const need = new Map() // without a stock file, the shelves start with exactly what the day's orders ask for
  if (data.stock) for (const s of data.stock) if (!s.bin) need.set(s.product, (need.get(s.product) ?? 0) + s.quantity)
  if (!data.stock) for (const o of orders) for (const [sku, qty] of o.lines) need.set(sku, (need.get(sku) ?? 0) + qty)
  const known = new Set(racks.map((r) => r[0])), full = new Map(), placed = []
  for (const s of data.stock ?? []) if (s.bin) full.set(s.bin, { sku: s.product, qty: (full.get(s.bin)?.qty ?? 0) + s.quantity })
  const wrong = [...full].filter(([bin, s]) => !known.has(bin) || s.qty > cap)
  if (wrong.length) {
    const [bin, s] = wrong[0]
    fail(`${count(wrong.length, 'bin')} in the stock file ${wrong.length === 1 ? 'does' : 'do'} not fit this layout. ${known.has(bin) ? `${bin} holds ${s.qty} units and a bin takes ${cap}` : `${bin} is not in it. Bins run from ${racks[0][0]} to ${racks.at(-1)[0]}`}`)
  }
  for (const [bin, s] of full) if (s.qty) placed.push([s.sku, s.qty, bin])

  const coming = new Map()
  for (const d of deliveries) for (const [sku, qty] of d.lines) coming.set(sku, (coming.get(sku) ?? 0) + qty)
  const space = placed.length + [...need.values(), ...coming.values()].reduce((a, qty) => a + Math.ceil(qty / cap), 0)
  if (space > racks.length) fail(`This layout is too small: the day needs about ${count(space, 'bin')} and it has ${racks.length.toLocaleString('en')}. Add aisles, bays or levels, or allow more units in a bin`)
  const parts = [...need].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([sku, qty]) => Array.from({ length: Math.ceil(qty / cap) }, (_, i) => [sku, Math.min(cap, qty - i * cap)]))
  const empty = racks.map((r) => r[0]).filter((bin) => !full.get(bin)?.qty) // a bin listed with nothing in it is empty
  parts.forEach(([sku, qty], i) => placed.push([sku, qty, empty[Math.floor((i * empty.length) / parts.length)]])) // spread over the building, in product order

  const home = new Map(placed.map(([sku, , bin]) => [sku, bin]).reverse())
  const skus = new Set([...placed.map((p) => p[0]), ...(data.stock ?? []).map((s) => s.product), ...[...orders, ...deliveries].flatMap((o) => o.lines.map((l) => l[0]))])
  const due = (list, kind) => list.map((o) => ({ at: Math.max(0, o.at - layout.opensAt), kind, party: o.id, rush: false, lines: o.lines.map(([sku, qty]) => ({ sku, qty })) }))
  const real = {
    day: input.day, opens: layout.opens, map, racks, placed, products: [...skus].sort().map((sku) => [sku, sku, home.get(sku) ?? null]),
    due: [...due(deliveries, 'in'), ...due(orders, 'out')].sort((a, b) => a.at - b.at), hasStock: !!data.stock, hasDeliveries: data.hasDeliveries,
  }
  return { ...real, id: createHash('sha256').update(JSON.stringify(real)).digest('hex').slice(0, 12) } // other files or another layout for the same day make another id
}

export function seedDay({ db }, { map, racks, products, placed }) {
  db.exec('BEGIN')
  const add = addPeople(db)
  add('INSERT INTO bins VALUES(?,?,?,?,?,?)', [...racks, ...[['DOCK', 'dock', 180, 900000], ['HOLD', 'hold', 500, 900001], ['PACK', 'pack', 820, 900002]].map(([code, type, x, seq]) => [code, type, x * map.u, map.lane + 57 * map.u, seq, null])])
  add('INSERT INTO products VALUES(?,?,?)', products)
  opening(add, placed)
  db.exec('COMMIT')
}
