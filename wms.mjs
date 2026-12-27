// The warehouse rules. Every change goes through act(); stock changes only by inserting into moves.
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { ALL } from './public/settings.js'

const SCHEMA = `
CREATE TABLE users(name TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('operator','supervisor')));
CREATE TABLE bins(code TEXT PRIMARY KEY, type TEXT NOT NULL, x REAL NOT NULL, y REAL NOT NULL, seq INTEGER NOT NULL, cap INTEGER);
CREATE TABLE products(sku TEXT PRIMARY KEY, name TEXT NOT NULL, bin TEXT UNIQUE REFERENCES bins);
CREATE TABLE stock(bin TEXT REFERENCES bins, sku TEXT REFERENCES products, qty INTEGER NOT NULL CHECK(qty >= 0),
  reserved INTEGER NOT NULL DEFAULT 0 CHECK(reserved >= 0), CONSTRAINT promised CHECK(reserved <= qty), PRIMARY KEY(bin, sku));
CREATE TABLE moves(id INTEGER PRIMARY KEY, at TEXT NOT NULL, user TEXT NOT NULL REFERENCES users, sku TEXT NOT NULL REFERENCES products,
  qty INTEGER NOT NULL CHECK(qty > 0), from_bin TEXT REFERENCES bins, to_bin TEXT REFERENCES bins, reason TEXT NOT NULL, order_id INTEGER);
CREATE TABLE orders(id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('in','out')), party TEXT NOT NULL, status TEXT NOT NULL, rush INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL);
CREATE TABLE lines(id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders, sku TEXT NOT NULL REFERENCES products,
  qty INTEGER NOT NULL CHECK(qty > 0), done INTEGER NOT NULL DEFAULT 0, short INTEGER NOT NULL DEFAULT 0, UNIQUE(order_id, sku));
CREATE TABLE tasks(id INTEGER PRIMARY KEY, type TEXT NOT NULL CHECK(type IN ('putaway','pick','count','refill')), status TEXT NOT NULL DEFAULT 'open',
  sku TEXT NOT NULL REFERENCES products, qty INTEGER NOT NULL DEFAULT 0, from_bin TEXT NOT NULL REFERENCES bins, to_bin TEXT REFERENCES bins,
  order_id INTEGER, line_id INTEGER, user TEXT);
CREATE TABLE seen(key TEXT PRIMARY KEY, request TEXT NOT NULL, result TEXT NOT NULL);
CREATE INDEX tasks_status ON tasks(status, type);
CREATE INDEX lines_order ON lines(order_id);
CREATE INDEX moves_sku ON moves(sku);
CREATE TRIGGER moves_apply AFTER INSERT ON moves BEGIN
  SELECT RAISE(ABORT, 'Not enough stock in that bin') WHERE NEW.from_bin IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM stock WHERE bin = NEW.from_bin AND sku = NEW.sku AND qty >= NEW.qty);
  UPDATE stock SET qty = qty - NEW.qty WHERE bin = NEW.from_bin AND sku = NEW.sku;
  INSERT INTO stock(bin, sku, qty) SELECT NEW.to_bin, NEW.sku, NEW.qty WHERE NEW.to_bin IS NOT NULL
    ON CONFLICT(bin, sku) DO UPDATE SET qty = qty + excluded.qty;
END;
CREATE TRIGGER moves_no_update BEFORE UPDATE ON moves BEGIN SELECT RAISE(ABORT, 'The ledger cannot be edited'); END;
CREATE TRIGGER moves_no_delete BEFORE DELETE ON moves BEGIN SELECT RAISE(ABORT, 'The ledger cannot be edited'); END;
`
// Apart from the schema, so databases made earlier get them too.
const INDEXES = `
CREATE TABLE IF NOT EXISTS trucks(id INTEGER PRIMARY KEY, leaves INTEGER NOT NULL, spaces INTEGER NOT NULL, stops TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','loading','gone')));
CREATE TABLE IF NOT EXISTS pallets(id INTEGER PRIMARY KEY, truck INTEGER NOT NULL, party TEXT NOT NULL, order_id INTEGER, qty INTEGER NOT NULL, status TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS loads(order_id INTEGER PRIMARY KEY, truck INTEGER NOT NULL, pallet INTEGER);
CREATE INDEX IF NOT EXISTS pallets_truck ON pallets(truck, status);
CREATE INDEX IF NOT EXISTS pallets_order ON pallets(order_id);
CREATE INDEX IF NOT EXISTS loads_pallet ON loads(pallet);
CREATE INDEX IF NOT EXISTS tasks_order ON tasks(order_id, type);
CREATE INDEX IF NOT EXISTS tasks_bin ON tasks(from_bin, type, status);
CREATE INDEX IF NOT EXISTS tasks_to ON tasks(to_bin, type, status);
CREATE INDEX IF NOT EXISTS stock_sku ON stock(sku);
CREATE INDEX IF NOT EXISTS bins_type ON bins(type, cap);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status, kind);
`

const MAX_CART = ALL.cart[2]
// Outbound pallets. A pallet of cartons is open while orders are added, then built, wrapped, staged in its truck's lane and loaded. A full pallet off the racks starts at wrapped.
const NEXT = { open: 'built', built: 'wrapped', wrapped: 'staged', staged: 'loaded' }
const PLAN_FILL = 0.9 // mixed cartons never fill a pallet completely, so plan with a little air
// When an order's truck leaves. Orders that missed theirs, or have none, come last.
export const DUE = "coalesce((SELECT CASE status WHEN 'gone' THEN NULL ELSE leaves END FROM loads JOIN trucks ON trucks.id = truck WHERE loads.order_id = o.id), 1e9)"
const BULK_STOCK = `FROM stock s JOIN bins b ON b.code = s.bin WHERE b.type = 'bulk' AND s.sku = ?1 AND s.qty > s.reserved
  AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.type = 'count' AND t.status IN ('open','review') AND t.from_bin = s.bin)`
export class WmsError extends Error {}
const fail = (message) => { throw new WmsError(message) }
const whole = (v, label, min = 0) => (Number.isSafeInteger(v) && v >= min && v <= 1e6 ? v : fail(`${label} must be a whole number, ${min} or more`))
const text = (v, label) => (typeof v === 'string' && v.trim() && v.length <= 100 ? v.trim() : fail(`${label} is required`))
const code = (v, label) => text(v, label).toUpperCase()

export function openWms(file = ':memory:') {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON')
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'moves'").get()) db.exec(SCHEMA)
  db.exec(INDEXES)

  let cache = new Map()
  const q = (sql) => cache.get(sql) ?? cache.set(sql, db.prepare(sql)).get(sql)
  const get = (sql, ...a) => q(sql).get(...a)
  const all = (sql, ...a) => q(sql).all(...a)
  const run = (sql, ...a) => q(sql).run(...a)
  const now = () => new Date().toISOString()

  const move = (user, sku, qty, from, to, reason, order = null) =>
    run('INSERT INTO moves(at,user,sku,qty,from_bin,to_bin,reason,order_id) VALUES(?,?,?,?,?,?,?,?)', now(), user, sku, qty, from, to, reason, order)
  const product = (sku) => get('SELECT * FROM products WHERE sku = ?', sku) ?? fail(`Unknown product ${sku}`)
  const bin = (c) => get('SELECT * FROM bins WHERE code = ?', c) ?? fail(`Unknown bin ${c}`)
  const order = (id, kind, ...statuses) => {
    const o = get('SELECT * FROM orders WHERE id = ? AND kind = ?', whole(id, 'Order', 1), kind) ?? fail('Order not found')
    return statuses.includes(o.status) ? o : fail(`Order ${o.id} is ${o.status}`)
  }
  const linesOf = (id) => all('SELECT * FROM lines WHERE order_id = ?', id)
  const setStatus = (id, status) => run('UPDATE orders SET status = ? WHERE id = ?', status, id)
  const reserve = (b, sku, delta) => run('UPDATE stock SET reserved = reserved + ? WHERE bin = ? AND sku = ?', delta, b, sku)
  const counting = (b) => get("SELECT 1 FROM tasks WHERE type = 'count' AND status IN ('open','review') AND from_bin = ?", b)

  // Units on a pallet, in a warehouse with bulk spaces. Each space holds one pallet, and pick shelves are filled from them.
  const pallet = () => get("SELECT max(cap) n FROM bins WHERE type = 'bulk'").n
  const outPallet = () => pallet() ?? 480 // units on a pallet for a carrier truck. Goes by the bulk spaces, if there are any
  const stores = (b) => b.type === 'rack' || b.type === 'bulk'

  // How many units of sku still fit. A bin holds one product, and stock on its way there takes space.
  function room(b, sku) {
    if (!stores(b) || counting(b.code)) return 0
    if (get('SELECT 1 FROM stock WHERE bin = ? AND qty > 0 AND sku <> ?', b.code, sku)) return 0
    if (get("SELECT 1 FROM tasks WHERE type IN ('putaway','refill') AND status = 'open' AND to_bin = ? AND sku <> ?", b.code, sku)) return 0
    const held = get('SELECT coalesce(sum(qty),0) n FROM stock WHERE bin = ?', b.code).n
    const coming = get("SELECT coalesce(sum(qty),0) n FROM tasks WHERE type IN ('putaway','refill') AND status = 'open' AND to_bin = ?", b.code).n
    if (b.type === 'bulk') return held || coming ? 0 : b.cap
    return b.cap - held - coming
  }

  // Home bin first, then bins already holding the product, then the first empty bin that is nobody's home.
  function planPutaway(sku, qty, from, orderId) {
    if (pallet()) return storePallets(sku, qty, from, orderId)
    const bins = all(`SELECT b.* FROM bins b LEFT JOIN products p ON p.bin = b.code LEFT JOIN stock s ON s.bin = b.code AND s.sku = ?1 AND s.qty > 0
      WHERE b.type = 'rack' AND (p.sku IS NULL OR p.sku = ?1) ORDER BY p.sku IS NULL, s.sku IS NULL, b.seq`, sku)
    for (const b of bins) {
      const n = Math.min(qty, room(b, sku))
      if (n <= 0) continue
      run("INSERT INTO tasks(type,sku,qty,from_bin,to_bin,order_id) VALUES('putaway',?,?,?,?,?)", sku, n, from, b.code, orderId)
      if (!(qty -= n)) return
    }
    fail(`No space in the racks for ${sku}`)
  }

  // Every pallet gets its own empty space. A few units from a cancelled order go back to their pick shelf if they fit.
  function storePallets(sku, qty, from, orderId) {
    const store = (n, to) => run("INSERT INTO tasks(type,sku,qty,from_bin,to_bin,order_id) VALUES('putaway',?,?,?,?,?)", sku, n, from, to, orderId)
    const home = product(sku).bin
    if (from === 'PACK' && home && qty <= room(bin(home), sku)) return void store(qty, home)
    for (let n; qty; qty -= n) {
      const free = get(`SELECT code FROM bins b WHERE type = 'bulk' AND NOT EXISTS (SELECT 1 FROM stock WHERE bin = b.code AND qty > 0)
        AND NOT EXISTS (SELECT 1 FROM tasks WHERE to_bin = b.code AND type = 'putaway' AND status = 'open')
        AND NOT EXISTS (SELECT 1 FROM tasks WHERE from_bin = b.code AND type = 'count' AND status IN ('open','review')) ORDER BY seq LIMIT 1`) ?? fail(`No pallet space for ${sku}`)
      store(n = Math.min(qty, pallet()), free.code)
    }
  }

  // Promise stock to a line in walking order. Returns what could not be found.
  // With bulk spaces, more than a pick shelf holds comes off pallets. anywhere: so may the rest, when a picker finds the shelf short.
  function allocate(line, qty, anywhere = false) {
    const promise = (from, n) => {
      reserve(from, line.sku, n)
      run("INSERT INTO tasks(type,sku,qty,from_bin,to_bin,order_id,line_id) VALUES('pick',?,?,?,'PACK',?,?)", line.sku, n, from, line.order_id, line.id)
      qty -= n
    }
    const offPallets = (enough) => {
      while (qty > enough) { // the smallest pallet that covers it, or else the largest there is
        const want = Math.min(qty, pallet()), b = get(`SELECT s.bin, s.qty - s.reserved free ${BULK_STOCK} ORDER BY free < ?2, CASE WHEN free < ?2 THEN -free ELSE free END, b.seq LIMIT 1`, line.sku, want)
        if (!b) return
        promise(b.bin, Math.min(qty, b.free))
      }
    }
    if (pallet()) offPallets(get('SELECT b.cap FROM bins b JOIN products p ON p.bin = b.code WHERE p.sku = ?', line.sku)?.cap ?? 0)
    const rows = all(`SELECT s.bin, s.qty - s.reserved free FROM stock s JOIN bins b ON b.code = s.bin
      WHERE b.type = 'rack' AND s.sku = ? AND s.qty > s.reserved
      AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.type = 'count' AND t.status IN ('open','review') AND t.from_bin = s.bin) ORDER BY b.seq`, line.sku)
    for (const r of rows) {
      if (!qty) break
      promise(r.bin, Math.min(qty, r.free))
    }
    if (anywhere && pallet()) offPallets(0)
    return qty
  }

  function startCount(b) {
    const held = get('SELECT sku FROM stock WHERE bin = ? AND qty > 0', b.code) ?? fail(`${b.code} is empty`)
    run("INSERT INTO tasks(type,sku,from_bin) VALUES('count',?,?)", held.sku, b.code)
  }

  function openTask(id, type, user) {
    const t = get("SELECT * FROM tasks WHERE id = ? AND type = ? AND status = 'open'", whole(id, 'Task', 1), type) ?? fail('That task is no longer open')
    return !t.user || t.user === user ? t : fail(`${t.user} is working on that task`)
  }
  const finish = (t, user, status = 'done') => run('UPDATE tasks SET status = ?, user = ? WHERE id = ?', status, user, t.id)

  // Nothing on the order came off a shelf, so there is nothing to pack.
  const onlyPallets = (id) => !!pallet() && !get("SELECT 1 FROM tasks t JOIN bins b ON b.code = t.from_bin WHERE t.order_id = ? AND t.type = 'pick' AND t.status = 'done' AND b.type = 'rack'", id)

  const shelfCap = (sku) => get('SELECT b.cap FROM bins b JOIN products p ON p.bin = b.code WHERE p.sku = ?', sku)?.cap ?? 0
  const palletPicks = (id) => (pallet() ? all("SELECT t.sku, t.qty FROM tasks t JOIN bins b ON b.code = t.from_bin WHERE t.order_id = ? AND t.type = 'pick' AND t.status = 'done' AND b.type = 'bulk'", id).filter((t) => t.qty > shelfCap(t.sku)) : [])
  const truckOf = (id) => get('SELECT * FROM loads WHERE order_id = ?', id)
  const addPallet = (truck, party, orderId, qty, status) => Number(run('INSERT INTO pallets(truck,party,order_id,qty,status) VALUES(?,?,?,?,?)', truck, party, orderId, qty, status).lastInsertRowid)

  // A packed order's cartons join the pallet for its customer. A full one is closed and the next one started.
  function stack(id) {
    const load = truckOf(id)
    if (!load) return
    const { party } = get('SELECT party FROM orders WHERE id = ?', id), full = palletPicks(id)
    if (!get('SELECT 1 FROM pallets WHERE order_id = ?', id)) for (const t of full) addPallet(load.truck, party, id, t.qty, 'wrapped')
    const units = linesOf(id).reduce((a, l) => a + l.done, 0) - full.reduce((a, t) => a + t.qty, 0)
    if (load.pallet || units <= 0) return
    let p = get("SELECT * FROM pallets WHERE truck = ? AND party = ? AND order_id IS NULL AND status = 'open'", load.truck, party)
    if (p && p.qty + units > outPallet()) { run("UPDATE pallets SET status = 'built' WHERE id = ?", p.id); p = null }
    if (p) run('UPDATE pallets SET qty = qty + ? WHERE id = ?', units, p.id)
    run('UPDATE loads SET pallet = ? WHERE order_id = ?', p?.id ?? addPallet(load.truck, party, null, units, 'open'), id)
  }
  // What the orders planned on each truck need: full pallets, and loose units per customer.
  const split = (cap, qty) => { let full = 0; while (pallet() && qty > cap) { qty -= Math.min(qty, pallet()); full++ } return { full, units: qty } }
  const need = (id) => linesOf(id).map((l) => split(shelfCap(l.sku), l.qty)).reduce((a, l) => ({ full: a.full + l.full, units: a.units + l.units }), { full: 0, units: 0 })
  const put = (u, party, n) => { u.full += n.full; if (n.units) u.units.set(party, (u.units.get(party) ?? 0) + n.units); return u }
  const spacesOf = (u) => u.full + [...u.units.values()].reduce((a, n) => a + Math.ceil(n / (outPallet() * PLAN_FILL)), 0)
  const planned = (truck) => all(`SELECT o.party, l.qty, coalesce(b.cap, 0) cap FROM loads d JOIN orders o ON o.id = d.order_id JOIN lines l ON l.order_id = o.id JOIN products p ON p.sku = l.sku LEFT JOIN bins b ON b.code = p.bin
    WHERE d.truck = ? AND o.status <> 'cancelled'`, truck).reduce((u, l) => put(u, l.party, split(l.cap, l.qty)), { full: 0, units: new Map() })
  const fits = (truck, u, party, n) => spacesOf(put({ full: u.full, units: new Map(u.units) }, party, n)) <= truck.spaces
  function shipOut(user, id) {
    for (const l of linesOf(id)) if (l.done) move(user, l.sku, l.done, 'PACK', null, 'ship', id)
    setStatus(id, 'shipped')
  }

  const SUPERVISOR = new Set(['openTrucks', 'planLoads', 'moveOrder', 'truck', 'approveCount', 'adjust', 'cancelOrder', 'closeInbound', 'planRefills'])
  const actions = {
    createOrder(user, p) {
      if (p.kind !== 'in' && p.kind !== 'out') fail('Choose inbound or outbound')
      if (!Array.isArray(p.lines) || !p.lines.length || p.lines.length > 500) fail('Add 1 to 500 lines')
      const id = Number(run('INSERT INTO orders(kind,party,status,rush,at) VALUES(?,?,?,?,?)', p.kind, text(p.party, 'Name'), p.kind === 'in' ? 'open' : 'new', p.rush ? 1 : 0, now()).lastInsertRowid)
      const skus = new Set()
      for (const l of p.lines) {
        const { sku } = product(code(l?.sku, 'Product'))
        if (skus.has(sku)) fail(`${sku} is listed twice`)
        skus.add(sku)
        run('INSERT INTO lines(order_id,sku,qty) VALUES(?,?,?)', id, sku, whole(l.qty, 'Quantity', 1))
      }
      return { order: id }
    },
    receive(user, p, role) {
      const o = order(p.order, 'in', 'open')
      const sku = code(p.sku, 'Product')
      const l = get('SELECT * FROM lines WHERE order_id = ? AND sku = ?', o.id, sku) ?? fail(`${sku} is not on this delivery`)
      const good = whole(p.qty, 'Good quantity'), damaged = whole(p.damaged ?? 0, 'Damaged quantity')
      if (!good && !damaged) fail('Enter a quantity')
      if (l.done + good + damaged > l.qty && role !== 'supervisor') fail(`Only ${l.qty - l.done} more expected. A supervisor can accept extra`)
      if (good) { move(user, sku, good, null, 'DOCK', 'receive', o.id); planPutaway(sku, good, 'DOCK', o.id) }
      if (damaged) move(user, sku, damaged, null, 'HOLD', 'damaged', o.id)
      run('UPDATE lines SET done = done + ? WHERE id = ?', good + damaged, l.id)
      if (linesOf(o.id).every((x) => x.done >= x.qty)) setStatus(o.id, 'received')
    },
    closeInbound(user, p) {
      const o = order(p.order, 'in', 'open')
      run('UPDATE lines SET short = max(qty - done, 0) WHERE order_id = ?', o.id)
      setStatus(o.id, 'received')
    },
    release(user, p) {
      const o = order(p.order, 'out', 'new')
      for (const l of linesOf(o.id)) {
        const missing = allocate(l, l.qty)
        if (missing) fail(`Not enough ${l.sku}: ${missing} short`)
      }
      setStatus(o.id, 'picking')
    },
    // Hands out one task, or a trip: every pick for up to `cart` orders. A trip is walked in bin order.
    claim(user, p) {
      const cart = whole(p.cart ?? 1, 'Orders per trip', 1)
      if (cart > MAX_CART) fail(`A cart holds up to ${MAX_CART} orders`)
      // forklift: true for pallet work only, false for everything else, left out for both.
      const only = typeof p.forklift === 'boolean' ? `AND ${p.forklift ? '' : 'NOT'} (t.type <> 'count' AND EXISTS (SELECT 1 FROM bins WHERE type = 'bulk' AND code IN (t.from_bin, t.to_bin)))` : ''
      const mine = () => get(`SELECT t.*, p.name FROM tasks t JOIN products p USING(sku) JOIN bins b ON b.code = t.from_bin
        WHERE t.status = 'open' AND t.user = ? ORDER BY b.seq LIMIT 1`, user)
      if (!mine()) {
        const next = get(`SELECT t.id, t.type, (SELECT type FROM bins WHERE code = t.from_bin) place FROM tasks t LEFT JOIN orders o ON o.id = t.order_id LEFT JOIN bins b ON b.code = t.to_bin WHERE t.status = 'open' AND t.user IS NULL ${only}
          ORDER BY coalesce(o.rush,0) DESC, CASE t.type WHEN 'count' THEN 0 WHEN 'refill' THEN 1 WHEN 'putaway' THEN 2 ELSE 3 END, ${DUE}, t.order_id, b.seq LIMIT 1`)
        if (!next) return { task: null, orders: [] }
        // A pallet is a trip of its own.
        if (next.type === 'pick' && next.place !== 'bulk') run(`UPDATE tasks SET user = ?1 WHERE type = 'pick' AND status = 'open' AND user IS NULL AND from_bin NOT IN (SELECT code FROM bins WHERE type = 'bulk') AND order_id IN
          (SELECT o.id FROM orders o WHERE o.status = 'picking' AND EXISTS (SELECT 1 FROM tasks t WHERE t.order_id = o.id AND t.type = 'pick' AND t.status = 'open' AND t.user IS NULL AND t.from_bin NOT IN (SELECT code FROM bins WHERE type = 'bulk'))
           ORDER BY o.rush DESC, ${DUE}, o.id LIMIT ?2)`, user, cart)
        else run('UPDATE tasks SET user = ? WHERE id = ?', user, next.id)
      }
      const t = mine()
      return {
        task: { ...t, qty: t.type === 'count' ? null : t.qty }, // counts are blind
        orders: all("SELECT DISTINCT order_id id FROM tasks WHERE status = 'open' AND type = 'pick' AND user = ? ORDER BY order_id", user).map((o) => o.id),
      }
    },
    unclaim(user) { run("UPDATE tasks SET user = NULL WHERE status = 'open' AND user = ?", user) },
    putaway(user, p) {
      const t = openTask(p.task, 'putaway', user), b = bin(code(p.bin, 'Bin'))
      if (code(p.sku, 'Product') !== t.sku) fail(`Wrong product. This task is for ${t.sku}`)
      finish(t, user)
      if (room(b, t.sku) < t.qty) fail(`${t.qty} of ${t.sku} will not fit in ${b.code}`)
      move(user, t.sku, t.qty, t.from_bin, b.code, 'putaway', t.order_id)
      if (b.code !== t.to_bin) run('UPDATE tasks SET to_bin = ? WHERE id = ?', b.code, t.id)
    },
    pick(user, p) {
      const t = openTask(p.task, 'pick', user), qty = whole(p.qty, 'Quantity')
      if (code(p.bin, 'Bin') !== t.from_bin) fail(`Wrong bin. Go to ${t.from_bin}`)
      if (code(p.sku, 'Product') !== t.sku) fail(`Wrong product. Pick ${t.sku}`)
      if (qty > t.qty) fail(`Pick only ${t.qty}`)
      if (p.order !== undefined && p.order !== t.order_id) fail(`Wrong box. These are for order ${t.order_id}`)
      reserve(t.from_bin, t.sku, -t.qty)
      if (qty) move(user, t.sku, qty, t.from_bin, 'PACK', 'pick', t.order_id)
      finish(t, user)
      run('UPDATE lines SET done = done + ? WHERE id = ?', qty, t.line_id)
      const missing = t.qty - qty
      let short = 0
      if (missing) { // someone checks the bin while we look for the rest elsewhere
        if (!counting(t.from_bin)) startCount({ code: t.from_bin })
        short = allocate(get('SELECT * FROM lines WHERE id = ?', t.line_id), missing, true)
        run('UPDATE lines SET short = short + ? WHERE id = ?', short, t.line_id)
        run("UPDATE tasks SET user = ? WHERE line_id = ? AND type = 'pick' AND status = 'open' AND user IS NULL AND from_bin NOT IN (SELECT code FROM bins WHERE type = 'bulk')", user, t.line_id) // same person, same trip, unless it takes a forklift
      }
      if (!get("SELECT 1 FROM tasks WHERE type = 'pick' AND status = 'open' AND order_id = ?", t.order_id))
        setStatus(t.order_id, !linesOf(t.order_id).some((l) => l.done) ? 'cancelled' : onlyPallets(t.order_id) ? 'packed' : 'picked')
      const load = qty > shelfCap(t.sku) && bin(t.from_bin).type === 'bulk' && truckOf(t.order_id)
      const lifted = load ? addPallet(load.truck, get('SELECT party FROM orders WHERE id = ?', t.order_id).party, t.order_id, qty, 'wrapped') : null
      if (get('SELECT status FROM orders WHERE id = ?', t.order_id).status === 'packed') stack(t.order_id)
      return { short, ...(lifted && { pallet: lifted }) }
    },
    pack(user, p) { const { id } = order(p.order, 'out', 'picked'); setStatus(id, 'packed'); stack(id) },
    ship(user, p) {
      const o = order(p.order, 'out', 'packed')
      if (get('SELECT 1 FROM pallets WHERE order_id = ?1 OR id = (SELECT pallet FROM loads WHERE order_id = ?1)', o.id)) fail(`Order ${o.id} is on a pallet and leaves with its truck`)
      shipOut(user, o.id)
    },
    // A new shift's carrier trucks: [{ leaves, stops }]. Pallets still here go with today's truck to the same customer.
    openTrucks(user, p) {
      if (!Array.isArray(p.trucks) || !p.trucks.length || p.trucks.length > ALL.carriers[2]) fail('Add 1 to 6 trucks')
      if (!p.trucks.every((t) => Array.isArray(t?.stops))) fail('Each truck needs a list of stops')
      run("DELETE FROM pallets WHERE status = 'loaded'")
      run("DELETE FROM loads WHERE order_id IN (SELECT id FROM orders WHERE status IN ('shipped','cancelled')) OR (pallet IS NULL AND order_id NOT IN (SELECT order_id FROM pallets WHERE order_id IS NOT NULL))")
      run('DELETE FROM trucks')
      p.trucks.forEach((t, i) => run('INSERT INTO trucks(id,leaves,spaces,stops) VALUES(?,?,?,?)', i + 1, whole(t.leaves, 'Leaves'), whole(p.spaces, 'Pallet spaces', 1), JSON.stringify(t.stops.map((s) => text(s, 'Stop')))))
      for (const { party } of all('SELECT DISTINCT party FROM pallets')) {
        const i = p.trucks.findIndex((t) => t.stops.includes(party)), truck = i < 0 ? p.trucks.length : i + 1
        run('UPDATE pallets SET truck = ? WHERE party = ?', truck, party)
        run('UPDATE loads SET truck = ? WHERE order_id IN (SELECT id FROM orders WHERE party = ?)', truck, party)
      }
    },
    // Gives every order without a truck a space: on the truck that visits its customer, or else on the last one with room.
    planLoads() {
      const open = all("SELECT o.* FROM orders o WHERE kind = 'out' AND status IN ('new','picking','picked','packed') AND NOT EXISTS (SELECT 1 FROM loads WHERE order_id = o.id) ORDER BY rush DESC, id")
      if (!open.length) return { planned: 0 }
      const trucks = all("SELECT * FROM trucks WHERE status = 'waiting' ORDER BY leaves DESC").map((t) => ({ ...t, stops: JSON.parse(t.stops), used: planned(t.id) }))
      let count = 0
      for (const o of open) {
        const n = need(o.id), t = trucks.toSorted((a, b) => b.stops.includes(o.party) - a.stops.includes(o.party)).find((x) => fits(x, x.used, o.party, n))
        if (!t) continue
        put(t.used, o.party, n); count++
        run('INSERT INTO loads(order_id,truck) VALUES(?,?)', o.id, t.id)
        if (o.status === 'packed') stack(o.id)
      }
      return { planned: count }
    },
    moveOrder(user, p) {
      const o = order(p.order, 'out', 'new', 'picking', 'picked', 'packed'), t = get('SELECT * FROM trucks WHERE id = ?', whole(p.truck, 'Truck', 1)) ?? fail('Truck not found')
      if (t.status === 'gone') fail(`Truck ${t.id} has left`)
      if (truckOf(o.id)?.truck === t.id) fail(`Order ${o.id} is already on truck ${t.id}`)
      if (truckOf(o.id)?.pallet || get('SELECT 1 FROM pallets WHERE order_id = ?', o.id)) fail(`Order ${o.id} is already on a pallet`)
      if (!fits(t, planned(t.id), o.party, need(o.id))) fail(`Truck ${t.id} has no space left for order ${o.id}`)
      run('INSERT INTO loads(order_id,truck) VALUES(?1,?2) ON CONFLICT(order_id) DO UPDATE SET truck = ?2', o.id, t.id)
      if (o.status === 'packed') stack(o.id)
    },
    // One step on for a pallet. Loading the last pallet of an order ships it.
    pallet(user, p) {
      const at = get('SELECT * FROM pallets WHERE id = ?', whole(p.pallet, 'Pallet', 1)) ?? fail('Pallet not found'), t = get('SELECT * FROM trucks WHERE id = ?', at.truck)
      if (NEXT[at.status] !== p.to) fail(`Pallet ${at.id} is ${at.status}`)
      if (p.to === 'loaded') {
        if (t.status !== 'loading') fail(`Truck ${t.id} is not loading`)
        if (get("SELECT count(*) n FROM pallets WHERE truck = ? AND status = 'loaded'", t.id).n >= t.spaces) fail(`Truck ${t.id} is full`)
      }
      run('UPDATE pallets SET status = ? WHERE id = ?', p.to, at.id)
      if (p.to !== 'loaded') return
      const ready = all(`SELECT o.id FROM orders o JOIN loads l ON l.order_id = o.id WHERE o.status = 'packed' AND (l.pallet = ?1 OR o.id = ?2)
        AND NOT EXISTS (SELECT 1 FROM pallets x WHERE (x.order_id = o.id OR x.id = l.pallet) AND x.status <> 'loaded')`, at.id, at.order_id)
      ready.forEach((o) => shipOut(user, o.id))
      return { shipped: ready.length }
    },
    truck(user, p) {
      const t = get('SELECT * FROM trucks WHERE id = ?', whole(p.truck, 'Truck', 1)) ?? fail('Truck not found')
      if ((p.to !== 'loading' || t.status !== 'waiting') && (p.to !== 'gone' || t.status === 'gone')) fail(`Truck ${t.id} is ${t.status}`)
      run('UPDATE trucks SET status = ? WHERE id = ?', p.to, t.id)
      if (p.to !== 'gone') return
      // An order never leaves in part. What is on board of an unfinished one comes off again.
      run("UPDATE pallets SET status = 'staged' WHERE truck = ? AND status = 'loaded' AND order_id IN (SELECT id FROM orders WHERE status <> 'shipped')", t.id)
      for (const o of all("SELECT o.id, o.party, l.pallet, p.qty FROM loads l JOIN orders o ON o.id = l.order_id JOIN pallets p ON p.id = l.pallet WHERE l.truck = ? AND p.status = 'loaded' AND o.status <> 'shipped'", t.id)) {
        run('UPDATE loads SET pallet = NULL WHERE order_id = ?', o.id); stack(o.id)
        run('UPDATE pallets SET qty = qty - (SELECT qty FROM pallets WHERE id = (SELECT pallet FROM loads WHERE order_id = ?1)) WHERE id = ?2', o.id, o.pallet)
      }
    },
    cancelOrder(user, p) {
      const o = order(p.order, 'out', 'new', 'picking', 'picked', 'packed')
      for (const t of all("SELECT * FROM tasks WHERE type = 'pick' AND status = 'open' AND order_id = ?", o.id)) {
        reserve(t.from_bin, t.sku, -t.qty)
        finish(t, user, 'cancelled')
      }
      for (const l of linesOf(o.id)) if (l.done) planPutaway(l.sku, l.done, 'PACK', o.id)
      const load = truckOf(o.id), full = get('SELECT coalesce(sum(qty),0) n FROM pallets WHERE order_id = ?', o.id).n
      if (load?.pallet) run('UPDATE pallets SET qty = qty - ? WHERE id = ?', linesOf(o.id).reduce((a, l) => a + l.done, 0) - full, load.pallet)
      run('DELETE FROM pallets WHERE order_id = ? OR (id = ? AND qty <= 0)', o.id, load?.pallet ?? null)
      run('DELETE FROM loads WHERE order_id = ?', o.id)
      setStatus(o.id, 'cancelled')
    },
    // Fills pick shelves from bulk, in full cartons, once they hold fewer free units than `below` or than a waiting order needs.
    planRefills(user, p) {
      const below = whole(p.below, 'Refill level', 1), carton = whole(p.carton, 'Units in a carton', 1)
      const low = all(`WITH wanted AS (SELECT l.sku, max(min(b.cap, CASE WHEN l.qty > b.cap THEN l.qty % ?2 ELSE l.qty END)) n FROM orders o JOIN lines l ON l.order_id = o.id JOIN products p ON p.sku = l.sku JOIN bins b ON b.code = p.bin
          WHERE o.kind = 'out' AND o.status = 'new' GROUP BY l.sku)
        SELECT * FROM (SELECT b.*, p.sku, coalesce(w.n,0) wanted, coalesce(s.qty - s.reserved,0) + coalesce((SELECT sum(qty) FROM tasks WHERE to_bin = b.code AND type = 'refill' AND status = 'open'),0) have
          FROM products p JOIN bins b ON b.code = p.bin LEFT JOIN stock s ON s.bin = b.code AND s.sku = p.sku LEFT JOIN wanted w ON w.sku = p.sku) WHERE have < max(?1, wanted)`, below, pallet() ?? fail('This warehouse has no bulk spaces'))
      let planned = 0
      for (const b of low) {
        const from = get(`SELECT s.bin, s.qty - s.reserved free ${BULK_STOCK} ORDER BY s.qty, b.seq LIMIT 1`, b.sku), most = Math.min(room(b, b.sku), from?.free ?? 0) // open pallets are used up first
        if (most <= 0) continue
        const qty = most - (most % carton) || (from.free < carton || b.have < b.wanted ? most : 0)
        if (!qty) continue
        reserve(from.bin, b.sku, qty)
        run("INSERT INTO tasks(type,sku,qty,from_bin,to_bin) VALUES('refill',?,?,?,?)", b.sku, qty, from.bin, b.code)
        planned++
      }
      return { planned }
    },
    // Puts down what still fits. The rest stays on its pallet.
    refill(user, p) {
      const t = openTask(p.task, 'refill', user)
      if (code(p.bin, 'Bin') !== t.to_bin) fail(`Wrong bin. Go to ${t.to_bin}`)
      if (code(p.sku, 'Product') !== t.sku) fail(`Wrong product. This task is for ${t.sku}`)
      reserve(t.from_bin, t.sku, -t.qty)
      finish(t, user)
      const qty = Math.min(t.qty, Math.max(0, room(bin(t.to_bin), t.sku)))
      if (qty) move(user, t.sku, qty, t.from_bin, t.to_bin, 'refill')
      return { qty }
    },
    requestCount(user, p) {
      const b = bin(code(p.bin, 'Bin'))
      if (!stores(b)) fail('Only rack bins are counted')
      if (counting(b.code)) fail(`${b.code} is already being counted`)
      startCount(b)
    },
    count(user, p) {
      const t = openTask(p.task, 'count', user), qty = whole(p.qty, 'Quantity')
      if (code(p.bin, 'Bin') !== t.from_bin) fail(`Wrong bin. Go to ${t.from_bin}`)
      const diff = qty - (get('SELECT qty FROM stock WHERE bin = ? AND sku = ?', t.from_bin, t.sku)?.qty ?? 0)
      run('UPDATE tasks SET qty = ? WHERE id = ?', diff, t.id)
      finish(t, user, diff ? 'review' : 'done')
      return { review: diff !== 0 }
    },
    approveCount(user, p) {
      const t = get("SELECT * FROM tasks WHERE id = ? AND type = 'count' AND status = 'review'", whole(p.task, 'Task', 1)) ?? fail('That count is no longer waiting')
      if (p.recount) return void run("UPDATE tasks SET status = 'open', user = NULL, qty = 0 WHERE id = ?", t.id)
      move(user, t.sku, Math.abs(t.qty), t.qty < 0 ? t.from_bin : null, t.qty < 0 ? null : t.from_bin, 'count')
      run("UPDATE tasks SET status = 'done' WHERE id = ?", t.id)
    },
    adjust(user, p) {
      const b = bin(code(p.bin, 'Bin')), { sku } = product(code(p.sku, 'Product')), why = text(p.reason, 'Reason')
      if (!stores(b) && b.type !== 'hold') fail('Adjust rack or hold bins only')
      if (!Number.isSafeInteger(p.change) || !p.change || Math.abs(p.change) > 1e6) fail('Change must be a whole number, such as 5 or -5')
      if (p.change > 0 && stores(b) && room(b, sku) < p.change) fail(`That will not fit in ${b.code}`)
      move(user, sku, Math.abs(p.change), p.change < 0 ? b.code : null, p.change < 0 ? null : b.code, `adjust: ${why}`)
    },
    moveStock(user, p, role) {
      const from = bin(code(p.from, 'From bin')), to = bin(code(p.to, 'To bin')), { sku } = product(code(p.sku, 'Product')), qty = whole(p.qty, 'Quantity', 1)
      if (from.code === to.code) fail('Choose two different bins')
      if (![from, to].every((b) => stores(b) || b.type === 'hold')) fail('Move between rack and hold bins only')
      if (from.type === 'hold' && role !== 'supervisor') fail('Only a supervisor can take stock off hold')
      if (stores(to) && room(to, sku) < qty) fail(`${qty} of ${sku} will not fit in ${to.code}`)
      move(user, sku, qty, from.code, to.code, 'move')
    },
  }

  // Runs one action as one transaction. The same key always gives the first answer again and changes nothing.
  function act(user, name, payload = {}, key = randomUUID()) {
    if (!Object.hasOwn(actions, name)) fail('Unknown action')
    if (!payload || typeof payload !== 'object') fail('Bad request')
    text(key, 'Request key')
    const role = get('SELECT role FROM users WHERE name = ?', text(user, 'User'))?.role ?? fail('Unknown user')
    if (SUPERVISOR.has(name) && role !== 'supervisor') fail('Only a supervisor can do that')
    const request = JSON.stringify([user, name, payload])
    db.exec('BEGIN IMMEDIATE')
    try {
      const before = get('SELECT * FROM seen WHERE key = ?', key)
      if (before && before.request !== request) fail('That request key was already used')
      const result = before ? JSON.parse(before.result) : actions[name](user, payload, role) ?? {}
      if (!before) run('INSERT INTO seen VALUES(?,?,?)', key, request, JSON.stringify(result))
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      if (/constraint failed: promised/.test(e.message)) fail('That stock is promised to an order')
      if (/^Not enough stock/.test(e.message)) fail(e.message)
      throw e
    }
  }

  // Proves the books: balances match the ledger, promises match pick tasks, dock and packing match open work.
  function audit() {
    const off = (label, sql) => all(sql).map((r) => `${label}: ${r.bin} ${r.sku}, ${r.a} against ${r.b}`)
    const compare = (a, b) => `SELECT bin, sku, sum(a) a, sum(b) b FROM (SELECT bin, sku, n a, 0 b FROM (${a}) UNION ALL SELECT bin, sku, 0, n FROM (${b})) GROUP BY bin, sku HAVING sum(a) <> sum(b)`
    return [
      ...off('Balance and ledger', compare('SELECT bin, sku, qty n FROM stock',
        'SELECT to_bin bin, sku, qty n FROM moves WHERE to_bin IS NOT NULL UNION ALL SELECT from_bin, sku, -qty FROM moves WHERE from_bin IS NOT NULL')),
      ...off('Promised and pick tasks', compare('SELECT bin, sku, reserved n FROM stock', "SELECT from_bin bin, sku, qty n FROM tasks WHERE type IN ('pick','refill') AND status = 'open'")),
      ...off('Dock and packing', compare("SELECT bin, sku, qty n FROM stock WHERE bin IN ('DOCK','PACK')",
        `SELECT from_bin bin, sku, qty n FROM tasks WHERE type = 'putaway' AND status = 'open'
         UNION ALL SELECT 'PACK', l.sku, l.done FROM lines l JOIN orders o ON o.id = l.order_id WHERE o.kind = 'out' AND o.status IN ('picking','picked','packed')`)),
      ...all(`SELECT p.id, p.qty, sum(l.done) n FROM pallets p JOIN loads d ON d.pallet = p.id JOIN orders o ON o.id = d.order_id JOIN lines l ON l.order_id = o.id GROUP BY p.id
        HAVING p.qty <> n - coalesce((SELECT sum(x.qty) FROM pallets x WHERE x.order_id IN (SELECT order_id FROM loads WHERE pallet = p.id)),0)`).map((r) => `Pallet ${r.id}: ${r.qty} units against ${r.n}`),
      ...all("SELECT t.id FROM trucks t WHERE t.spaces < (SELECT count(*) FROM pallets WHERE truck = t.id AND status = 'loaded')").map((t) => `Truck ${t.id} is overloaded`),
      ...all("SELECT o.id FROM orders o JOIN loads l ON l.order_id = o.id WHERE o.status = 'packed' AND l.pallet IS NULL AND NOT EXISTS (SELECT 1 FROM pallets WHERE order_id = o.id)").map((o) => `Order ${o.id} is packed but on no pallet`),
    ]
  }

  function state() {
    const orders = all(`SELECT * FROM (SELECT * FROM orders WHERE status IN ('open','new','picking','picked','packed') ORDER BY rush DESC, id LIMIT 200)
      UNION ALL SELECT * FROM (SELECT * FROM orders WHERE status NOT IN ('open','new','picking','picked','packed') ORDER BY id DESC LIMIT 20)`)
    const products = all(`SELECT p.*, coalesce(sum(s.qty),0) qty, coalesce(sum(s.reserved),0) reserved,
      coalesce(sum(CASE WHEN b.type IN ('rack','bulk') AND c.id IS NULL THEN s.qty - s.reserved END),0) free
      FROM products p LEFT JOIN stock s ON s.sku = p.sku LEFT JOIN bins b ON b.code = s.bin
      LEFT JOIN tasks c ON c.type = 'count' AND c.status IN ('open','review') AND c.from_bin = s.bin GROUP BY p.sku ORDER BY p.sku`)
    const free = new Map(products.map((p) => [p.sku, p.free]))
    const n = (sql) => get(sql).n
    return {
      users: all("SELECT * FROM users WHERE name NOT LIKE 'Bot%'"),
      bins: all(`SELECT b.*, s.sku, coalesce(s.qty,0) qty, coalesce(s.reserved,0) reserved,
        EXISTS(SELECT 1 FROM tasks t WHERE t.type = 'count' AND t.status IN ('open','review') AND t.from_bin = b.code) counting
        FROM bins b LEFT JOIN stock s ON s.bin = b.code AND s.qty > 0 WHERE b.type IN ('rack','bulk') ORDER BY b.seq`),
      areas: all("SELECT b.*, coalesce(sum(s.qty),0) qty FROM bins b LEFT JOIN stock s ON s.bin = b.code WHERE b.type NOT IN ('rack','bulk') GROUP BY b.code"),
      hold: all("SELECT sku, qty FROM stock WHERE bin = 'HOLD' AND qty > 0"),
      products,
      orders: orders.map((o) => {
        const lines = linesOf(o.id)
        return { ...o, lines, lacking: o.status === 'new' ? lines.filter((l) => l.qty > free.get(l.sku)).map((l) => l.sku) : [] }
      }),
      loading: all('SELECT * FROM trucks ORDER BY id').map((t) => ({
        ...t, stops: JSON.parse(t.stops), used: spacesOf(planned(t.id)), pallets: all('SELECT id, party, order_id, qty, status FROM pallets WHERE truck = ? ORDER BY id', t.id),
        orders: all("SELECT o.id, o.party, o.status, l.pallet FROM loads l JOIN orders o ON o.id = l.order_id WHERE l.truck = ? ORDER BY o.id", t.id),
      })),
      noTruck: get('SELECT 1 FROM trucks') ? all("SELECT id, party, status FROM orders o WHERE kind = 'out' AND status IN ('new','picking','picked','packed') AND NOT EXISTS (SELECT 1 FROM loads WHERE order_id = o.id) ORDER BY id") : [],
      reviews: all("SELECT id, sku, qty diff, from_bin bin, user FROM tasks WHERE type = 'count' AND status = 'review'"),
      counts: Object.fromEntries(all("SELECT kind || ' ' || status k, count(*) n FROM orders GROUP BY kind, status").map((r) => [r.k, r.n])),
      kpi: {
        shipped: n("SELECT count(*) n FROM orders WHERE status = 'shipped'"),
        tasks: n("SELECT count(*) n FROM tasks WHERE status = 'open'"),
        onHand: n('SELECT coalesce(sum(qty),0) n FROM stock'),
      },
    }
  }

  return {
    db, act, audit, state,
    ledger: (sku) => all('SELECT * FROM moves WHERE sku = ? ORDER BY id DESC LIMIT 100', sku),
    wipe() {
      cache = new Map()
      db.exec('PRAGMA foreign_keys = OFF')
      for (const t of ['moves', 'tasks', 'lines', 'orders', 'stock', 'products', 'bins', 'users', 'seen', 'trucks', 'pallets', 'loads']) db.exec(`DROP TABLE ${t}`)
      db.exec(SCHEMA + INDEXES + 'PRAGMA foreign_keys = ON')
    },
  }
}
