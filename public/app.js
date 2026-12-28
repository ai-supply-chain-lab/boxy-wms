import { createFloor } from './floor3d.js'
import { ALL, CHANGES, DEFAULTS, GOALS, HOUSE, LAYOUT, SHIFT, SITE, STORE, TIMES, TROUBLE, addRun, against, differ, outcome, payback, safe, spacesIn } from './settings.js'
import { laneX, placesOf } from './paths.js'

const $ = (id) => document.getElementById(id)
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const show = (el, html) => { if (el.last !== html) { el.last = html; el.innerHTML = html } } // leave unchanged parts, and focus, alone
let S, selected = null, task = null, step = 0, trip = 1 // orders per trip on the Scan page

// ---- talking to the server
async function call(path, body) {
  const r = await fetch(path, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const data = await r.json()
  if (!r.ok) throw Object.assign(new Error(data.error), { refused: true })
  return data
}
let toastTimer
function toast(message, bad = false) {
  $('toast').textContent = message
  $('toast').className = bad ? 'bad' : ''
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => ($('toast').textContent = ''), 4000)
}
// Returns the result, or null after showing why not. A lost connection retries with the same key, so nothing happens twice.
async function act(name, payload = {}, done) {
  const body = { user: $('user').value, name, payload, key: crypto.randomUUID() }
  for (let tries = 0; ; tries++) {
    try {
      const result = await call('/api/act', body)
      if (done) toast(done)
      refresh()
      return result
    } catch (e) {
      if (e.refused || tries === 2) { toast(e.refused ? e.message : 'No connection. Check that the server is running', true); return null }
      await new Promise((r) => setTimeout(r, 500))
    }
  }
}
const supervisor = () => S.users.find((u) => u.name === $('user').value)?.role === 'supervisor'
const button = (label, name, payload, cls = '') => `<button class="small ${cls}" data-act="${name}" data-payload="${esc(JSON.stringify(payload))}">${label}</button>`

// ---- floor
const JOBS = ['receive', 'putaway', 'pick', 'pack', 'load']
// The goods' route: what is waiting at each step, who is on it, and what is holding it up.
function flow() {
  const { site, cfg, clock, over, workers, result: r } = S.sim, n = (k) => S.counts[k] ?? 0, area = (code) => S.areas.find((a) => a.code === code).qty
  const lacking = S.orders.filter((o) => o.lacking.length).length, picked = n('out picked'), packed = n('out packed')
  const { bulk } = S.sim, refills = r?.refills
  const also = { putaway: 'refill', pack: 'wrap' }, busy = (type) => { const c = workers.filter((w) => w.type === type || w.type === also[type]).length; return some(c, 'worker') }
  // Both lines are always there, even when empty, so the page below never moves.
  const note = (line, flag) => `<p class="line">${line}</p><p class="line">${flag ? `<span class="tag ${flag[0]}">${flag[1]}</span>` : ''}</p>`
  const steps = [
    ['Receive', n('in open'), 'delivery to unload', 'deliveries to unload', site?.queue && !over && ['warn', 'Trucks queueing']],
    [bulk ? 'Put away, refill' : 'Put away', area('DOCK'), 'unit on the dock', 'units on the dock'],
    ['Pick', n('out new') + n('out picking'), 'order to pick', 'orders to pick', lacking ? ['bad', `${num(lacking)} lack stock`] : refills?.waiting > 0 && ['warn', `${num(refills.waiting)} wait for a refill`]],
    [bulk ? 'Pack, wrap' : 'Pack', picked, 'order to pack', 'orders to pack', site && !over && picked > cfg.tables * 2 && ['warn', 'Tables full']],
    ['Load', packed, 'order to load', 'orders to load', bulk ? (r?.trucks.missed > 0 && ['warn', `${num(r.trucks.missed)} missed their truck`]) : site && clock >= site.truckLeaves && packed && ['warn', 'Missed the truck']],
  ].map(([name, count, one, many, flag], i) => `<li><h2><span class="num">${i + 1}</span>${name}</h2><p><b>${num(count)}</b>${count === 1 ? one : many}</p>${note(cfg && !over ? busy(JOBS[i]) : '', flag)}</li>`)
  show($('flow'), steps.join('') + `<li><h2>Shipped</h2><p><b>${num(r ? r.shipped : S.kpi.shipped)}</b>${r ? `of ${num(r.asked)} orders` : 'orders so far'}</p>${note(r?.short ? `${num(r.short)} with items missing` : '', r?.cancelled && ['bad', `${num(r.cancelled)} cancelled`])}</li>`)
}
let places = []
const picture = createFloor($('map'), $('signs'), (code) => { selected = code; floor() }, (on) => { const b = document.querySelector('[data-view=drone]'); b.setAttribute('aria-pressed', on); b.textContent = on ? 'Stop flight' : 'Drone flight'; b.closest('.mapwrap').classList.toggle('flying', on) },
  (pace) => S.sim.on && call('/api/sim', { do: 'run', pace: pace ?? Number($('pace').value) }).catch(() => {})) // the flight slows the shift down and speeds it up, and gives your speed back. A lost connection is told by poll()
function drawMap() {
  places = [...Map.groupBy(S.bins.map((b, i) => ({ code: b.code, x: b.x, y: b.y, i })), (b) => `${b.x} ${b.y}`).values()] // the levels of one rack bay share a place
  picture.build(S).catch((e) => toast(`The 3D floor could not be drawn. ${e.message}. Reload the page to try again.`, true))
}
// What the signs on the floor say. x and y are measured from the cross aisle, or from the doors.
function signs() {
  const { site, cfg: c, clock, real, map } = S.sim, at = placesOf(map), units = (code) => `${num(S.areas.find((a) => a.code === code).qty)} units`
  return [
    { x: at.DOCK[0], y: at.DOCK[1] + 42, title: 'Receiving dock', text: units('DOCK') },
    { x: at.BREAK[0], y: S.sim.bulk ? 165 : 138, title: 'Break room', text: 'Scanners charge here' },
    { x: at.HOLD[0], y: S.sim.bulk ? 100 : 98, title: 'Quarantine and returns', text: `${units('HOLD')} on hold` },
    ...(S.sim.bulk ? [{ x: at.BAY[0] - 20, y: 135, title: 'Forklift charging', text: c ? `${S.sim.workers.filter((w) => w.lift !== null).length} of ${c.forklifts} in use, the rest plugged in` : '' }, { x: at.WRAP[0] + 25, y: 85, title: 'Wrapping', text: wrapping() }, { x: 990, y: 333, title: 'Staging lanes', text: S.loading.length ? some(S.loading.flatMap((t) => t.pallets).filter((p) => p.status === 'staged').length, 'pallet') : '' }] : []),
    { x: S.sim.bulk ? 850 : 630, y: S.sim.bulk ? 125 : 110, title: 'Packing', text: site ? `${S.sim.bulk ? '' : `${units('PACK')}, `}${site.tables} of ${c.tables} tables busy` : S.sim.bulk ? '' : units('PACK') },
    { x: 254, y: 153, outside: true, title: 'Delivery trucks', text: site ? `${site.doors} of ${c.doors} doors in use${site.queue ? `, ${site.queue} waiting` : ''}` : '' },
    ...(S.sim.bulk ? S.loading.map((t, i, all) => ({ x: laneX(map, all.length, i), y: 235 + (all.length > 3 ? (i % 2) * 75 : 0), outside: true, title: `Truck ${t.id}, ${t.status === 'gone' ? 'gone' : hm(t.leaves)}` })) : [{ x: 765, y: 140, outside: true, title: 'Carrier truck', text: !site ? '' : clock < site.truckLeaves ? `Leaves at ${real ? clockAt(real.opens, site.truckLeaves) : hm(site.truckLeaves)}` : 'Gone for today' }]),
  ]
}
const wrapping = () => { const n = (s) => S.loading.flatMap((t) => (t.status === 'gone' ? [] : t.pallets)).filter((p) => p.status === s).length; return S.loading.length ? `${num(n('open'))} filling, ${num(n('built'))} to wrap` : '' }
let wasOn = false
function floor() {
  const boards = signs()
  picture.update(S, selected, boards)
  show($('mapText'), boards.filter((b) => b.text).map((b) => `${b.title}: ${b.text}`).join('. ')) // for screen readers

  const { on, over, cfg, clock, result: r } = S.sim
  $('toggle').textContent = on ? 'Pause' : cfg && !over ? 'Resume' : 'Start shift'
  $('fresh').hidden = on || !cfg || over
  $('crew').disabled = $('cart').disabled = on
  $('orderCount').disabled = on || !!S.sim.real
  // A running shift shows its own numbers, whatever is being tried on the Plan page meanwhile.
  if (on) { $('crew').value = cfg.crew; $('cart').value = cfg.cart; $('orderCount').value = S.sim.real?.orders ?? cfg.orders } else if (wasOn) syncSetup()
  wasOn = on
  flow()
  show($('kpi'), [
    [over ? 'Shift over' : 'Shift clock', cfg ? `${hm(clock)} of ${hm(cfg.hours * 3600)}` : 'Not started'],
    [`Orders per worker hour${r && r.perHour < 0.05 ? '<br>Counts once orders are on the truck' : ''}`, r?.perHour >= 0.05 ? r.perHour.toFixed(1) : '–'], ['Units in the building', num(S.kpi.onHand)],
    ...(S.sim.bulk ? [['Pick shelf refills', r ? num(r.refills.done) : '–'], ['Hours spent refilling', r ? r.refills.hours.toFixed(1) : '–'], ['Orders that waited for a refill', r ? num(r.refills.waited) : '–'], ['Forklifts in use', r ? pct(r.refills.lifts) : '–'], ['Orders that missed their truck', r ? num(r.trucks.missed) : '–'], ['Space used on trucks that left', r?.trucks.gone ? pct(r.trucks.fill) : '–']] : []),
  ].map(([t, v]) => `<dl><dd>${v}</dd><dt>${t}</dt></dl>`).join('') + `<div class="time"><p>How the crew spent the shift</p><div class="timebar">${r ? timebar(r.share) : ''}</div>${timeKey((k) => (r ? ` ${pct(r.share[k])}` : ''))}</div>`)
  binPanel()

  const items = [
    ...S.reviews.map((r) => `<div><span class="tag warn">Count differs</span><p><b>${r.bin}</b>: ${esc(r.user)} counted ${num(Math.abs(r.diff))} ${r.diff < 0 ? 'fewer' : 'more'} ${esc(r.sku)} than the books</p>
      ${supervisor() ? `<div class="actions">${button('Accept count', 'approveCount', { task: r.id })}${button('Count again', 'approveCount', { task: r.id, recount: true })}</div>` : '<p class="muted">Waiting for a supervisor</p>'}</div>`),
    ...S.orders.filter((o) => o.lacking.length).map((o) => `<div><span class="tag bad">Short of stock</span><p><b>Order ${o.id}</b> is waiting for ${o.lacking.map(esc).join(', ')}</p></div>`),
  ]
  if (S.noTruck.length && r) items.unshift(`<div><span class="tag bad">No truck space</span><p><b>${some(S.noTruck.length, 'order')}</b> ${S.noTruck.length === 1 ? 'does' : 'do'} not fit on any truck. <a href="#loading">See the loading plan</a></p></div>`)
  if (r?.late || r?.lateTrucks) items.unshift(`<div><span class="tag">Not in this shift</span><p>${lateText(r)}</p></div>`)
  const held = S.hold.reduce((a, h) => a + h.qty, 0)
  if (held) items.unshift(`<div><span class="tag warn">Damaged</span><p><b>${num(held)} damaged ${held === 1 ? 'unit' : 'units'}</b> on hold</p>${supervisor() ? '<button class="small" data-hold>Review</button>' : ''}</div>`)
  show($('attention'), items.slice(0, 12).join('') + (items.length > 12 ? `<div class="muted">And ${num(items.length - 12)} more</div>` : '') || '<p class="muted">Nothing right now</p>')
}
const hm = (s) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}`
const pct = (v) => `${Math.round(v * 100)}%`
const TIME = { work: 'Handling goods', walk: 'Walking', wait: 'Held up by traffic', break: 'On break', idle: 'Waiting for work' }
const timebar = (share) => Object.keys(TIME).filter((k) => share[k] > 0.001).map((k) => `<i class="t-${k}" style="flex-grow:${share[k]}" title="${TIME[k]}: ${pct(share[k])}"></i>`).join('')
const timeKey = (extra = () => '') => `<p class="legend">${Object.entries(TIME).map(([k, label]) => `<span><i class="k t-${k}"></i>${label}${extra(k)}</span>`).join('')}</p>`
function binPanel() {
  show($('bin'), (places.find((p) => p[0].code === selected) ?? []).map((p) => binCard(S.bins[p.i])).join(''))
}
function binCard(b) {
  const p = S.products.find((x) => x.sku === b.sku), home = S.products.find((x) => x.bin === b.code)
  return `<h2>${b.code}</h2><p>${p ? `${num(b.qty)} of ${num(b.cap)}: ${esc(p.name)}${p.name === p.sku ? '' : ` (${esc(p.sku)})`}<br>${num(b.reserved)} promised to orders${b.type === 'bulk' ? ' and refills' : ''}` : 'Empty'}</p>
    ${home ? `<p class="muted">${S.sim.bulk ? 'Pick shelf' : 'Home bin'} for ${esc(home.name)}</p>` : b.type === 'bulk' ? '<p class="muted">Space for one pallet</p>' : ''}${b.counting ? '<p class="warn">Being counted. No new picks or putaways until it is settled</p>' : ''}
    <div class="actions">${p && !b.counting ? button('Count', 'requestCount', { bin: b.code }) : ''}${p ? `<button class="small" data-move="${b.code}">Move</button>` : ''}${p && supervisor() ? `<button class="small" data-adjust="${b.code}">Adjust</button>` : ''}</div>`
}

// ---- loading plan
const PALLET = { loaded: 'On the truck', staged: 'In its lane', wrapped: 'Wrapped', built: 'Waiting to be wrapped', open: 'Being filled', planned: 'Planned', free: 'Free space' }
function loading() {
  const { cfg, clock, over } = S.sim, left = (t) => t.orders.filter((o) => !['shipped', 'cancelled'].includes(o.status))
  $('moveForm').hidden = !S.loading.length
  if ($('moveTruck').length !== S.loading.length) $('moveTruck').innerHTML = S.loading.map((t) => `<option value="${t.id}">Truck ${t.id}</option>`).join('')
  show($('noTruck'), S.noTruck.length && cfg ? `<div class="card"><h2>No truck space <span class="tag bad">${some(S.noTruck.length, 'order')}</span></h2><p>No truck has room for ${S.noTruck.slice(0, 12).map((o) => `order ${o.id} (${esc(o.party)})`).join(', ')}${S.noTruck.length > 12 ? ` and ${num(S.noTruck.length - 12)} more` : ''}. Add a truck or more pallet spaces on the <a href="#plan">Plan page</a>, then start a new shift.</p></div>` : '')
  show($('loadPlans'), S.loading.map((t) => {
    const waiting = left(t), stops = [...new Set([...t.stops, ...t.orders.map((o) => o.party)])], number = (party) => stops.indexOf(party) + 1, full = Object.groupBy(t.pallets.filter((p) => p.order_id), (p) => p.order_id)
    const ready = (o) => [...(full[o.id] ?? []), ...t.pallets.filter((p) => p.id === o.pallet)], safe = (o) => o.status === 'packed' && ready(o).every((p) => ['staged', 'loaded'].includes(p.status))
    const late = waiting.filter((o) => !safe(o)), soon = t.leaves - clock < 2700 && !over
    const tag = t.status === 'gone' ? (waiting.length ? ['bad', `${some(waiting.length, 'order')} missed it`] : ['ok', 'Left complete']) : soon && late.length ? ['warn', `${some(late.length, 'order')} not in the lane yet`] : t.status === 'loading' ? ['ok', 'Loading'] : ['', 'Filling up']
    // Last stop first, the order they go on.
    const pallets = t.pallets.toSorted((a, b) => number(b.party) - number(a.party) || a.id - b.id), planned = t.status === 'gone' ? 0 : Math.max(0, t.used - pallets.length), free = Math.max(0, t.spaces - pallets.length - planned)
    const cell = (status, label = '') => `<i class="p-${status}" title="${label ? `Stop ${label}: ` : ''}${PALLET[status]}">${label}</i>`
    return `<article class="card"><h2>Truck ${t.id} <span class="tag ${tag[0]}">${tag[1]}</span></h2><p class="muted">Door ${t.id}. ${t.status === 'gone' ? 'Left' : 'Leaves'} at ${hm(t.leaves)}</p>
      <p class="big">${Math.min(t.used, 999)} <small>of ${t.spaces} pallet spaces planned</small></p>
      <div class="spaces" role="img" aria-label="${Object.entries(Object.groupBy(pallets, (p) => p.status)).map(([s, l]) => `${l.length} ${PALLET[s].toLowerCase()}`).join(', ') || 'No pallets yet'}, ${planned} planned, ${free} free">${pallets.map((p) => cell(p.status, number(p.party))).join('')}${cell('planned').repeat(planned)}${cell('free').repeat(free)}</div>
      <table><thead><tr><th>Stop</th><th class="n">Orders ready</th><th class="n">Pallets</th></tr></thead><tbody>${stops.map((s, i) => { const mine = t.orders.filter((o) => o.party === s && o.status !== 'cancelled'); return `<tr><td>${i + 1}. ${esc(s)}</td><td class="n">${num(mine.filter((o) => o.status === 'shipped' || safe(o)).length)} of ${num(mine.length)}</td><td class="n">${t.pallets.filter((p) => p.party === s).length}</td></tr>` }).join('')}</tbody></table>
      <p class="muted">${late.length ? `Still to come: ${late.slice(0, 8).map((o) => o.id).join(', ')}${late.length > 8 ? ` and ${num(late.length - 8)} more` : ''}` : t.orders.length ? 'Every order is in the lane or on the truck' : 'No orders yet'}</p></article>`
  }).join('') || '<div class="card empty">No loading plan yet. Start a shift on the <a href="#floor">Floor page</a> and every order gets a place on a truck.</div>')
}
$('moveForm').onsubmit = (e) => { e.preventDefault(); const n = Number($('moveOrder').value), t = Number($('moveTruck').value); act('moveOrder', { order: n, truck: t }, `Order ${n} now goes on truck ${t}`) }

// ---- orders and stock
const STATUS = { open: 'Expected', received: 'Received', new: 'New', picking: 'Picking', picked: 'Ready to pack', packed: 'Ready to ship', shipped: 'Shipped', cancelled: 'Cancelled' }
$('orderStatus').insertAdjacentHTML('beforeend', Object.entries(STATUS).map(([k, label]) => `<option value="${k}">${label}</option>`).join(''))
const finds = (id) => { const text = $(id).value.trim().toLowerCase(); return (...values) => values.some((v) => String(v ?? '').toLowerCase().includes(text)) }
const NOTHING = '<div class="empty"><p>Nothing in this list matches your choice.</p><button data-clear>Clear and show all</button></div>'
function orders() {
  const found = finds('orderFind'), status = $('orderStatus').value, all = Object.groupBy(S.orders, (o) => o.kind)
  const match = (kind) => (all[kind] ?? []).filter((o) => (!status || o.status === status) && found(o.id, o.party, ...o.lines.map((l) => l.sku))), hits = { out: match('out'), in: match('in') }
  const table = (kind) => {
    const rows = hits[kind].map((o) => {
      const next = { new: ['Release', 'release'], picked: ['Pack', 'pack'], ...(!S.loading.length && { packed: ['Ship', 'ship'] }) }[o.status] // with carrier trucks booked, orders leave on their pallet
      return `<tr><td>${o.id}${o.rush ? ' <span class="tag warn">Rush</span>' : ''}</td><td>${esc(o.party)}</td>
        <td>${o.lines.map((l) => `${esc(l.sku)}: ${num(l.done)} of ${num(l.qty)}${l.short ? ` <span class="bad">${num(l.short)} short</span>` : ''}`).join('<br>')}</td>
        <td>${STATUS[o.status]}${o.lacking.length ? '<br><span class="tag bad">Short of stock</span>' : ''}</td>
        <td><div class="actions">${next ? button(next[0], next[1], { order: o.id }) : ''}${o.status === 'open' ? `<button class="small" data-receive="${o.id}">Receive</button>${supervisor() ? button('Close short', 'closeInbound', { order: o.id }, 'quiet') : ''}` : ''}
        ${supervisor() && ['new', 'picking', 'picked', 'packed'].includes(o.status) ? button('Cancel order', 'cancelOrder', { order: o.id }, 'quiet') : ''}</div></td></tr>`
    })
    return rows.length ? `<table><thead><tr><th>Order</th><th>${S.sim.real ? 'Your number' : kind === 'in' ? 'Supplier' : 'Customer'}</th><th>Lines</th><th>Status</th><th>Next step</th></tr></thead><tbody>${rows.join('')}</tbody></table>` : all[kind] ? NOTHING : '<p class="empty">None yet. Add one above, or start a shift on the Floor page.</p>'
  }
  // The server lists only some of the orders, so the totals come from its counts.
  const total = (kind) => Object.entries(S.counts).reduce((a, [k, n]) => (k.startsWith(`${kind} `) ? a + n : a), 0)
  const shown = (kind, one, many) => `${num(hits[kind].length)} of ${some(total(kind), one, many)}`
  show($('orderCountLine'), `Showing ${shown('out', 'customer order')} and ${shown('in', 'delivery', 'deliveries')}.${total('out') + total('in') > S.orders.length ? ' The lists and the search cover up to 200 open ones and the 20 finished last.' : ''}`)
  show($('out'), table('out')); show($('in'), table('in'))
}
function stock() {
  const found = finds('stockFind'), sort = $('stockSort').value, rows = S.products.filter((p) => found(p.sku, p.name, p.bin))
  if (sort) rows.sort((a, b) => (sort === 'free' ? a.free - b.free : b.qty - a.qty))
  show($('stockCountLine'), `Showing ${num(rows.length)} of ${some(S.products.length, 'product')}`)
  show($('products'), !rows.length && S.products.length ? NOTHING : `<table><thead><tr><th>Product</th><th>Name</th><th>Home bin</th><th class="n">In the building</th><th class="n">Promised</th><th class="n">Free to sell</th><th></th></tr></thead><tbody>${rows.map((p) =>
    `<tr><td>${esc(p.sku)}</td><td>${esc(p.name)}</td><td>${p.bin ?? 'None'}</td><td class="n">${num(p.qty)}</td><td class="n">${num(p.reserved)}</td><td class="n">${num(p.free)}</td><td><button class="small" data-ledger="${esc(p.sku)}">History</button></td></tr>`).join('')}</tbody></table>`)
}
for (const [page, redraw] of [['orders', orders], ['stock', stock]]) {
  $(page).querySelector('.find').oninput = redraw
  $(page).addEventListener('click', (e) => {
    if (!e.target.closest('[data-clear]')) return
    const find = $(page).querySelector('[type=search]')
    find.value = ''; if (page === 'orders') $('orderStatus').value = ''
    redraw(); find.focus() // the button that had the focus is gone
  })
}

// ---- scanner: one instruction at a time
const STEPS = {
  putaway: (t) => [['Put away', t.to_bin, `${t.qty} × ${t.name}, from ${t.from_bin === 'DOCK' ? 'the dock' : 'packing'}`, 'Scan product', 'sku', t.sku], ['Put away', t.to_bin, 'Scan another bin if this one is blocked', 'Scan bin', 'bin', t.to_bin]],
  refill: (t) => [['Refill', t.to_bin, `${t.qty} × ${t.name}, from the pallet in ${t.from_bin}`, 'Scan product', 'sku', t.sku], ['Refill', t.to_bin, 'Put them on this pick shelf', 'Scan bin', 'bin', t.to_bin]],
  pick: (t) => [['Go to', t.from_bin, `Order ${t.order_id}`, 'Scan bin', 'bin', t.from_bin], ['Pick', t.sku, t.name, 'Scan product', 'sku', t.sku], ['Pick', `${t.qty}`, `${t.name}. Enter fewer if some are missing`, 'Quantity picked', 'qty', t.qty],
    ...(trip > 1 ? [['Put in the box for', `Order ${t.order_id}`, t.name, 'Scan box', 'order', `${t.order_id}`]] : [])],
  count: (t) => [['Go to', t.from_bin, 'Bin count', 'Scan bin', 'bin', t.from_bin], ['Count', t.name, `Everything in ${t.from_bin}`, 'Quantity found', 'qty', '']],
}
function gun() {
  if (!task) return ($('gun').innerHTML = `<h1>Scanner</h1><p>Take the next job. You can work alongside the simulated workers.</p><form id="tripForm"><label>Orders per trip<input name="trip" type="number" min="1" max="${SHIFT.cart[2]}" value="${trip}" required></label></form><button class="primary" data-claim>Get next task</button>`)
  const steps = STEPS[task.type](task), [verb, big, note, label, field, expect] = steps[step]
  $('gun').innerHTML = `<p class="step">Step ${step + 1} of ${steps.length} · ${verb}</p><p class="go">${esc(big)}</p><p>${esc(note)}</p>${task.type === 'pick' && trip > 1 ? `<p class="muted">Still to pick on this trip: ${task.orders.map((o) => `order ${o}`).join(', ')}</p>` : ''}
    <form><label>${label}<input name="${field}" autocomplete="off" required ${field === 'qty' ? `type="number" min="0" inputmode="numeric" value="${expect}"` : 'autocapitalize="characters"'}></label>
    <button class="primary">Confirm</button></form>
    ${field === 'qty' ? '' : `<button data-fake="${esc(expect)}">No scanner? Scan ${esc(expect)} for me</button>`}<button class="quiet" data-putback>Give this work back</button>`
  $('gun').querySelector('input').focus()
}
async function claim() {
  const input = $('gun').querySelector('[name=trip]')
  if (input) { if (!input.reportValidity()) return; trip = Number(input.value) }
  const r = await act('claim', { cart: trip })
  if (!r) return
  task = r.task && { ...r.task, orders: r.orders }; step = 0
  if (!task) toast('No tasks waiting')
  gun()
}
async function scanned(field, value) {
  const t = task, steps = STEPS[t.type](t)
  // Check early for a quick answer. The server checks again.
  const expect = field === 'sku' ? t.sku : field === 'bin' && t.type !== 'putaway' ? (t.type === 'refill' ? t.to_bin : t.from_bin) : field === 'order' ? `${t.order_id}` : null
  if (expect && value !== expect) return toast(`That is ${value}. Scan ${expect}`, true)
  t[`scan_${field}`] = value
  if (step < steps.length - 1 && !(field === 'qty' && value === 0 && t.type === 'pick')) { step++; return gun() }
  const r = await act(t.type, { task: t.id, bin: t.scan_bin, ...(t.type !== 'count' && { sku: t.sku }), ...(t.type !== 'putaway' && { qty: t.scan_qty }), ...(t.scan_order && { order: Number(t.scan_order) }) }, 'Done')
  if (!r) return
  task = null
  claim()
}

// ---- dialogs
function ask(title, fields, submit, label = 'Save') {
  const f = $('dialog').firstElementChild
  f.innerHTML = `<h2>${title}</h2>${fields}<div class="actions">${submit ? `<button class="primary">${label}</button>` : ''}<button type="button" data-close>${submit ? 'Cancel' : 'Close'}</button></div>`
  f.onsubmit = async (e) => { e.preventDefault(); if (submit && await submit(new FormData(f))) $('dialog').close() }
  $('dialog').showModal()
}
const productList = () => S.products.map((p) => `<option value="${esc(p.sku)}">${esc(p.sku)} ${esc(p.name)}</option>`).join('')
function newOrder(kind) {
  const row = () => `<div class="row two"><label>Product<select name="sku"><option value="">None</option>${productList()}</select></label><label>Quantity<input name="qty" type="number" min="1" value="1"></label></div>`
  ask(kind === 'in' ? 'New delivery' : 'New customer order', `<label>${kind === 'in' ? 'Supplier' : 'Customer'}<input name="party" required maxlength="100"></label>${row().repeat(4)}${kind === 'out' ? '<label class="check"><input type="checkbox" name="rush">Rush</label>' : ''}`, (d) => {
    const qty = d.getAll('qty')
    return act('createOrder', { kind, party: d.get('party'), rush: !!d.get('rush'), lines: d.getAll('sku').map((sku, i) => ({ sku, qty: Number(qty[i]) })).filter((l) => l.sku) }, 'Order added')
  })
}
function receive(id) {
  const o = S.orders.find((x) => x.id === id), lines = o.lines.filter((l) => l.done < l.qty)
  ask(`Receive from ${esc(o.party)}`, lines.map((l) => `<div class="row"><p>${esc(l.sku)}<br><span class="muted">${l.qty - l.done} expected</span></p><label>Good<input name="good-${esc(l.sku)}" type="number" min="0" value="${l.qty - l.done}"></label><label>Damaged<input name="bad-${esc(l.sku)}" type="number" min="0" value="0"></label></div>`).join(''), async (d) => {
    for (const l of lines) {
      const good = d.get(`good-${l.sku}`), bad = d.get(`bad-${l.sku}`), qty = Number(good), damaged = Number(bad)
      if (!qty && !damaged) continue
      if (!await act('receive', { order: id, sku: l.sku, qty, damaged }, 'Received')) { receiveAgain(id); return false }
    }
    return true
  }, 'Receive')
}
// Some lines may have gone through before a refusal, so reopen with what is still due.
async function receiveAgain(id) { await refresh(); $('dialog').close(); if (S.orders.find((o) => o.id === id)?.status === 'open') receive(id) }

// ---- wiring
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button')
  if (!t) return
  const d = t.dataset
  if (d.act && (d.act !== 'cancelOrder' || confirm('Cancel this order? Picked items go back to the racks.'))) { t.disabled = true; await act(d.act, JSON.parse(d.payload), 'Done'); t.disabled = false }
  if (d.new) newOrder(d.new)
  if (d.receive) receive(Number(d.receive))
  if ('close' in d) $('dialog').close()
  if ('claim' in d) claim()
  if ('fake' in d) scanned($('gun').querySelector('input').name, d.fake)
  if ('putback' in d && await act('unclaim')) { task = null; gun() }
  const b = S.bins.find((x) => x.code === (d.move ?? d.adjust))
  if ('move' in d) ask(`Move ${esc(b.sku)} from ${b.code}`, `<label>To bin<input name="to" required placeholder="Bin code or HOLD"></label><label>Quantity<input name="qty" type="number" min="1" max="${b.qty - b.reserved}" required></label>`, (f) => act('moveStock', { from: b.code, to: f.get('to'), sku: b.sku, qty: Number(f.get('qty')) }, 'Moved'), 'Move')
  if ('adjust' in d) ask(`Adjust ${esc(b.sku)} in ${b.code}`, '<label>Change, such as 5 or -5<input name="change" type="number" required></label><label>Reason<input name="reason" required maxlength="80"></label>', (f) => act('adjust', { bin: b.code, sku: b.sku, change: Number(f.get('change')), reason: f.get('reason') }, 'Adjusted'))
  if ('hold' in d) ask('Damaged goods', S.hold.map((h) => `<p>${num(h.qty)} of ${esc(h.sku)} ${button('Scrap', 'adjust', { bin: 'HOLD', sku: h.sku, change: -h.qty, reason: 'scrap' })}</p>`).join(''))
  if (d.ledger) {
    const rows = await call(`/api/ledger?sku=${encodeURIComponent(d.ledger)}`).catch((err) => toast(err.message, true))
    if (rows) ask(`${esc(d.ledger)} history`, `<div class="scroll" style="max-height:50vh;margin-bottom:12px"><table><thead><tr><th>Time</th><th>Who</th><th>What</th><th class="n">Units</th><th>From and to</th></tr></thead><tbody>${rows.map((m) => `<tr><td>${new Date(m.at).toLocaleTimeString()}</td><td>${esc(m.user)}</td><td>${esc(m.reason)}</td><td class="n">${num(m.qty)}</td><td>${m.from_bin ?? 'Outside'} to ${m.to_bin ?? 'outside'}</td></tr>`).join('')}</tbody></table></div>`)
  }
})
$('gun').addEventListener('submit', (e) => { e.preventDefault(); if (e.target.id === 'tripForm') return claim(); const i = e.target.querySelector('input'); scanned(i.name, i.name === 'qty' ? Number(i.value) : i.value.trim().toUpperCase()) })

// ---- shift controls
const setup = { ...DEFAULTS } // shared by the Floor and Plan pages
const syncSetup = () => { $('crew').value = setup.crew; $('orderCount').value = S.sim.real?.orders ?? setup.orders; $('cart').value = setup.cart; for (const i of $('planForm').querySelectorAll('[name]')) i.value = setup[i.name]; houseInfo(); look() }
async function sim(command) { try { await call('/api/sim', { pace: Number($('pace').value), ...command }); await refresh(); return true } catch (e) { toast(e.message, true) } }
const startShift = (fresh = false) => {
  if (!fresh && S.sim.bulk && S.house && differ(setup, S.house, Object.keys(HOUSE)).length && !confirm('The building on the Plan page is not the one on the floor. Starting builds it with fresh stock, and erases current orders and stock history. Go on?')) return false
  setup.crew = Number($('crew').value); if (!S.sim.real) setup.orders = Number($('orderCount').value); setup.cart = Number($('cart').value); syncSetup(); remember()
  return sim({ do: 'start', cfg: setup, fresh })
}
$('toggle').onclick = () => (S.sim.on ? sim({ do: 'pause' }) : S.sim.cfg && !S.sim.over ? sim({ do: 'run' }) : startShift())
$('fresh').onclick = () => startShift()
$('pace').onchange = () => S.sim.on && sim({ do: 'run' })

// ---- planner
const field = ([key, [, min, max, label, choices]]) => choices ? `<label>${label}<select name="${key}">${choices.map((c, i) => `<option value="${i}">${c}</option>`).join('')}</select></label>` : `<label>${label}<input name="${key}" type="number" min="${min}" max="${max}" step="${['walk', 'hours', 'drive', 'wage', 'lift', 'table', 'shelving', 'floor', 'rack', 'haul'].includes(key) ? 'any' : 1}" required></label>`
$('goalFields').innerHTML = Object.entries(GOALS).map(field).join('')
$('shiftFields').innerHTML = Object.entries({ ...SHIFT, ...CHANGES }).filter(([k]) => k !== 'crew').map(field).join('')
$('siteFields').innerHTML = Object.entries({ ...SITE, ...STORE }).map(field).join('')
$('houseFields').innerHTML = Object.entries(HOUSE).map(field).join('')
$('troubleFields').innerHTML = Object.entries(TROUBLE).map(field).join('')
$('timeFields').innerHTML = Object.entries(TIMES).map(field).join('')
// Settings count as soon as they are changed, because the comparison uses them too.
$('planForm').onchange = ({ target: i }) => { if (!i.validity.valid) return; setup[i.name] = Number(i.value); $('cart').value = setup.cart; if (!S.sim.real) $('orderCount').value = setup.orders; remember(); look() }
$('planForm').addEventListener('input', () => look())
// A closed group would hide the field the browser complains about. This event does not bubble.
$('planForm').addEventListener('invalid', ({ target: i }) => { const group = i.closest('details'); if (group) group.open = true }, true)
// The two usual shapes to start from.
const SHAPES = { pallets: Object.fromEntries(Object.entries(HOUSE).map(([k, [usual]]) => [k, usual])) }
SHAPES.shelves = { ...SHAPES.pallets, storeAisles: 0, pickAisles: 4 }
function houseInfo() {
  const { pallets, shelves, width, length, area } = spacesIn(Object.fromEntries(Object.keys(HOUSE).map((k) => [k, Number($('planForm').elements[k].value)])))
  $('planForm').elements.putaway.closest('label').hidden = !$('house').hidden && pallets > 0 // everything arrives on pallets
  $('houseInfo').textContent = `${pallets ? `${some(pallets, 'pallet space')} and ` : ''}${some(shelves, 'pick shelf', 'pick shelves')} for 120 products. ${pallets ? '' : 'Without pallet aisles, no order asks for a full pallet. '}About ${Math.round(area).toLocaleString('en')} m² of floor, ${Math.round(width)} m wide, with packing and shipping. A new shape starts with fresh stock.`
}
$('house').addEventListener('input', houseInfo)
$('house').addEventListener('click', ({ target: t }) => { if (t.dataset.shape) { Object.assign(setup, SHAPES[t.dataset.shape]); syncSetup(); remember() } })
$('build').onclick = ({ target: t }) => {
  if (!$('planForm').reportValidity() || (S.sim.cfg && !S.sim.over && !confirm('This ends the shift on the floor and starts with fresh stock. Go on?'))) return
  working(t, 'Building…', async () => { await call('/api/demo', { bulk: true, cfg: setup }); await refresh(); location.hash = '#floor' })
}
// ---- settings and runs kept in this browser, apart for each warehouse
const siteKey = () => (S.sim.real ? `real:${S.sim.real.day}` : siteName())
const unsaved = {} // what the browser refused to store: kept until the page closes
const stored = (name) => { try { return localStorage.getItem(name) } catch { return null } }
const read = (name) => { if (Object.hasOwn(unsaved, name)) return unsaved[name]; try { return JSON.parse(stored(name)) } catch { return null } }
function keep(name, value) {
  try { localStorage.setItem(name, JSON.stringify(value)); delete unsaved[name] } catch {
    if (!Object.keys(unsaved).length) toast('This browser cannot save your settings and runs. They stay until you close or reload this page', true)
    unsaved[name] = value
  }
}
function forgetDays() {
  const ofDays = (name) => /^(setup|runs|shifts):real:/.test(name)
  for (const name of Object.keys(unsaved).filter(ofDays)) delete unsaved[name]
  try { Object.keys(localStorage).filter(ofDays).forEach((name) => localStorage.removeItem(name)) } catch { /* blocked storage holds nothing */ }
}
const runsKey = () => (S.sim.real ? `${siteKey()}:${S.sim.real.id}` : siteKey()) // other files or another layout: other answers
const remember = () => keep(`setup:${siteKey()}`, setup)
const KINDS = {
  today: { name: "Today's crew", doing: "Testing today's crew", show: (r) => showToday(r) },
  plan: { name: 'Crew', doing: 'Finding the right crew', show: (r) => showPlan(r) },
  mix: { name: 'Cheapest mix', doing: 'Finding the cheapest mix', show: (r) => showMix(r) },
  trouble: { name: 'Bad day', doing: 'Seeing what a bad day does', show: (r) => showTrouble(r) },
}
const MOST_RUNS = 12
const runsOf = (key) => { const list = read(`runs:${key}`); return Array.isArray(list) ? list.filter((r) => r?.v === 1 && Number.isFinite(r.at) && Object.hasOwn(KINDS, r.kind)) : [] }
let shown = null, running = null // the run whose answer is on the page, and the one being worked on

const visible = () => [...$('planForm').querySelectorAll('[name]')].filter((i) => !i.closest('[hidden]')).map((i) => i.name)
const lasted = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s` }
// "Shift length, hours" becomes "Shift length 8 hours", or "Shift length 8 to 10 hours".
function told(key, ...values) {
  const [, , , label, choices] = ALL[key], cut = label.lastIndexOf(', '), name = cut < 0 ? label : label.slice(0, cut), unit = cut < 0 ? '' : label.slice(cut + 2)
  const v = values.map((x) => (choices ? choices[x].split(':')[0] : x.toLocaleString('en'))).join(' to ')
  return `${name} ${unit === '%' ? `${v}%` : unit[0] === '$' ? `$${v}${unit.slice(1)}` : `${v} ${unit}`}`.trim()
}
// What differs from the usual settings, and whether the answer still belongs to the settings in the form.
function look() {
  const now = Object.fromEntries(visible().map((k) => [k, Number($('planForm').elements[k].value)]))
  for (const group of $('planForm').querySelectorAll('details')) {
    const n = differ(now, DEFAULTS, [...group.querySelectorAll('[name]')].map((i) => i.name).filter((k) => k in now)).length
    group.querySelector('.tag').textContent = n ? `${n} changed` : ''
  }
  const other = shown ? differ(now, shown.setup, Object.keys(now).filter((k) => k in shown.setup)) : []
  const why = other.length ? `Settings changed since this answer: ${other.slice(0, 3).map((k) => told(k, shown.setup[k], now[k])).join('; ')}${other.length > 3 ? `; +${other.length - 3} more` : ''}` : shown && running?.key === runsKey() ? 'This answer is from an earlier run. The new one is on its way.' : ''
  show($('stale'), why && `<span class="tag warn">Old answer</span> ${esc(why)}`)
  $('stale').hidden = !why; $('planResult').classList.toggle('old', !!why)
}
function showRuns() {
  const all = runsOf(runsKey()), base = all.find((r) => r.base), list = base ? [base, ...all.filter((r) => r !== base)] : all
  let goal = null
  try { goal = base && outcome(base.kind, base.answer) } catch { /* its own row says that it cannot be read */ }
  const gap = (n, less, more) => (goal && n !== null ? `<br><small class="muted">${n ? (n < 0 ? less : more) : 'same'}</small>` : '')
  $('runs').hidden = !list.length
  show($('runs'), `<h2>Your runs</h2><p class="muted">${goal ? 'Each run is compared with your baseline.' : 'Set one run as your baseline to compare the others with it.'}</p><div class="scroll" tabindex="0" role="region" aria-label="Your runs"><table><thead><tr><th>Run</th><th>${goal ? 'Changed from baseline' : 'What changed'}</th><th>Feasible</th><th>Workers</th><th class="n">Cost a shift</th><th>On target</th><th></th></tr></thead><tbody>${list.map((r) => {
    const isShown = r.at === shown?.at, { name } = KINDS[r.kind], time = new Date(r.at).toLocaleString('en', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    let cells, canOpen = true
    try {
      const o = outcome(r.kind, r.answer), used = { ...DEFAULTS, ...safe(r.setup) }, other = goal && r !== base ? { ...DEFAULTS, ...safe(base.setup) } : null
      const changed = other ? differ(used, other, Object.keys(safe(r.setup)).filter((k) => k !== 'have')).map((k) => told(k, other[k], used[k])) : r.changed.filter((k) => k !== 'target' && k !== 'have' && Object.hasOwn(ALL, k)).map((k) => told(k, used[k])), more = changed.slice(3)
      const from = other ? against(o, goal) : { crew: null, cost: null, reached: null, shipped: null }, by = (n) => num(Math.abs(n)), days = `${by(from.reached)} ${r.answer.real ? 'run' : 'day'}${Math.abs(from.reached) === 1 ? '' : 's'}`
      const none = `None<br><small class="muted">${LIMIT[o.limit]?.[0] ?? 'No crew size is enough'}</small>`, bad = r.kind === 'trouble', has = o.ok || o.own || o.unproven || bad
      cells = `<td>${esc([...(other ? [] : [`Target ${used.target}%`]), ...(changed.length ? changed.slice(0, 3) : [other ? 'Same settings' : 'Usual settings'])].join(', '))}${more.length ? `<details><summary>+${more.length} more</summary>${esc(more.join(', '))}</details>` : ''}</td>
        <td><span class="tag ${o.ok ? 'ok' : o.unproven || (bad && o.copes) ? 'warn' : 'bad'}">${bad ? `Copes with ${esc(o.copes)} of ${esc(o.of)}` : o.unproven ? 'Failed recheck' : o.ok ? 'Yes' : 'No'}</span></td>
        <td>${has ? esc(`${o.crew}, ${o.cart > 1 ? 'carts' : 'one order a trip'}`) : none}${gap(from.crew, `${by(from.crew)} fewer`, `${by(from.crew)} more`)}</td><td class="n">${has ? esc(money(o.cost)) : 'None'}${gap(from.cost, `$${by(from.cost)} less`, `$${by(from.cost)} more`)}</td>
        <td>${o.reached === null ? 'None' : esc(`${o.reached} of ${o.days}`)}${bad ? '<br><small class="muted">with the worst problem</small>' : has || o.reached === null ? '' : `<br><small class="muted">with ${esc(people(o.crew))}</small>`}${gap(from.reached, `${days} fewer`, `${days} more`)}${o.unproven ? `<br><small class="muted">${esc(o.again)} of ${esc(o.days)} on new ones</small>` : ''}${from.shipped === null ? '' : `<br><small class="muted">of ${num(o.orders)} orders, not the baseline's ${num(goal.orders)}. Ships ${from.shipped ? `${by(from.shipped)} ${from.shipped < 0 ? 'fewer' : 'more'} on average` : 'as many'}</small>`}</td>`
    } catch { canOpen = false; cells = '<td colspan="5">This run cannot be read. You can remove it.</td>' }
    return `<tr${isShown ? ' aria-current="true"' : ''}><td><b>${name}</b><br><small class="muted">${time}</small>${r === base ? '<br><span class="tag">Baseline</span>' : ''}${isShown ? '<br><span class="tag ok">Shown now</span>' : ''}</td>${cells}<td class="does">${canOpen ? `<button class="small" data-open="${r.at}" aria-label="Open ${name}, ${time}">Open</button> ` : ''}<button class="small quiet" data-remove="${r.at}" aria-label="Remove ${name}, ${time}">Remove</button>${canOpen ? `<br><button class="small quiet" data-base="${r.at}" aria-label="${r === base ? 'Clear baseline' : 'Set as baseline'}: ${name}, ${time}">${r === base ? 'Clear baseline' : 'Set as baseline'}</button>` : ''}</td></tr>`
  }).join('')}</tbody></table></div>`)
  showPayback()
  guide()
}
// ---- whether a one-time cost pays for itself, and the five steps that lead there
const whole = (run) => { try { return { ...outcome(run.kind, run.answer), setup: run.setup } } catch { return null } } // null: a run that cannot be read
// A bad-day check is no normal shift, so it cannot be paid back.
const payable = () => { const list = runsOf(runsKey()).filter(whole), base = list.find((r) => r.base); return { base, others: base ? list.filter((r) => r !== base && r.kind !== 'trouble') : [] } }
const SHIFTS = GOALS.year[0], onceOf = (r) => (Number.isFinite(r.once) && r.once > 0 ? r.once : 0)
const shiftsAYear = () => { const n = read(`shifts:${runsKey()}`); return Number.isInteger(n) && n > 0 && n <= 1100 ? n : SHIFTS }
const howLong = (months) => (months <= 1 ? 'a month or less' : months <= 24 ? `about ${Math.ceil(months)} months` : months <= 240 ? `about ${(months / 12).toFixed(1)} years` : 'more than 20 years')
// What sets a run apart from the baseline, so that two runs of as many people can be told apart.
function changesOf(run, base) {
  const [now, before] = [run, base].map((r) => ({ ...DEFAULTS, ...safe(r.setup) })), keys = differ(now, before, Object.keys(safe(run.setup)).filter((k) => k !== 'have'))
  return keys.length ? `${told(keys[0], before[keys[0]], now[keys[0]])}${keys.length > 1 ? ` and ${keys.length - 1} more` : ''}` : 'same settings'
}
let paying = null // the run in the payback form
function showPayback() {
  const { base, others } = payable(), form = $('payback').elements, run = others.find((r) => r.at === paying) ?? others.find(onceOf) ?? others[0]
  $('payback').hidden = !run
  if (!run) return
  if (paying !== run.at || document.activeElement !== form.once) form.once.value = onceOf(run) || ''
  if (document.activeElement !== form.shifts) form.shifts.value = shiftsAYear()
  paying = run.at
  show(form.run, others.map((r) => { const o = whole(r); return `<option value="${r.at}">${KINDS[r.kind].name}${o.crew === null ? '' : `, ${esc(people(o.crew))}`}, ${esc(changesOf(r, base))}, ${new Date(r.at).toLocaleString('en', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}</option>` }).join(''))
  form.run.value = run.at
  const once = onceOf(run), { why, other, save, months } = payback(whole(run), whole(base), once, shiftsAYear())
  const WHY = {
    bad: 'Your baseline is a bad-day check, not a normal shift. Set another run as the baseline.',
    short: 'This setup does not reach the target, so its cost says nothing about a saving.',
    base: 'The baseline has no crew that is enough, so there is no cost to compare with. Press Test today\'s crew and set that run as the baseline.',
    fewer: 'This setup ships clearly fewer orders than the baseline. That is less work, so the costs cannot be compared.',
    other: other && `The two runs do not describe the same work at the same prices. Different: ${other.map((k) => told(k, whole(base).setup[k] ?? DEFAULTS[k], whole(run).setup[k] ?? DEFAULTS[k])).join('; ')}.`,
  }
  const head = why ? 'No answer for this pair' : save > 0 ? (months ? `Pays back in ${howLong(months)}` : `Saves ${money(save)} a year`) : save < 0 ? `Costs ${money(-save)} more a year` : 'Costs the same to run'
  const gain = save > 0 && `It saves ${money(save / shiftsAYear())} a shift against your baseline of ${people(whole(base).crew)}, or ${money(save)} a year`
  const text = why ? WHY[why] : save > 0 ? (months ? `${gain}, for ${money(once)} once.` : `${gain}. Enter the one-time cost to see how long it takes to pay back.`) : 'There is no saving to pay back a one-time cost. It would need another reason, such as more days on target.'
  show($('paid'), `<h3>${esc(head)}</h3><p>${esc(text)}</p><p class="muted">Cost a shift already has workers and packing tables in it${S.sim.bulk ? ', and forklifts, shelves, racks, floor space and carrier trucks' : ''}. Enter only what comes on top, such as installation, software or training. The rates are guesses until you enter your own.</p>`)
}
$('payback').onsubmit = (e) => e.preventDefault()
$('payback').oninput = ({ target: i }) => {
  if (!i.validity.valid) { show($('paid'), `<h3>No answer yet</h3><p>${i.name === 'once' ? 'Enter a one-time cost from $0 to $1,000,000,000, or leave it empty.' : 'Enter a whole number of shifts from 1 to 1,100.'}</p>`); return } // an old answer must not stand beside a new number
  const key = runsKey()
  if (i.name === 'run') paying = Number(i.value)
  if (i.name === 'shifts') keep(`shifts:${key}`, Number(i.value))
  if (i.name === 'once') keep(`runs:${key}`, runsOf(key).map((r) => (r.at === paying ? { ...r, once: Number(i.value) } : r)))
  showPayback(); guide()
}
// Each step: name, page, where on it, whether it is done, and what to do. They follow from what is there, so nothing has to be ticked.
function guide() {
  const { real } = S.sim, filed = !$('dayForm').hidden, runs = runsOf(runsKey()), { base, others } = payable()
  const steps = [
    ['Recreate your warehouse', 'data', filed ? 'dayForm' : 'fileForm', !!real, filed ? 'Your files are in. Describe the building on the Data page and press Open this day.' : runs.length ? 'These answers use made-up orders. Load your own order lines and describe your building.' : 'Load your order lines and describe the building, or try the made-up files. To look around first, go straight to step 3.'],
    ['Check it against a real day', 'data', 'compareForm', !!real && !!actual[real.day], real ? 'Enter what really happened that day and press Compare.' : 'This needs a day from your files, so do step 1 first.'],
    ['Try changes', 'plan', 'planForm', runs.length > 1, runs.length ? 'Change people, equipment or hours, and run it again.' : 'Enter the workers you have today and press Test today\'s crew. Then change something and run it again.'],
    ['Compare with your baseline', 'plan', 'runs', others.length > 0, base ? 'Run another setup to compare with your baseline.' : runs.length ? 'Press Set as baseline on the run that is closest to today.' : 'This needs a run or two from step 3.'],
    ['Decide if it pays back', 'plan', 'payback', others.some((r) => onceOf(r) && !payback(whole(r), whole(base), onceOf(r), shiftsAYear()).why), others.some(onceOf) ? 'Pick a setup that reaches the target, with the same work and prices as your baseline.' : others.length ? 'Enter the one-time cost of a setup under Does it pay back?' : 'This needs a baseline and another run.'],
  ]
  const last = steps.findLastIndex(([, , , done]) => done), after = steps.findIndex(([, , , done], i) => i > last && !done), now = runs.length === 1 ? 2 : after < 0 ? steps.findIndex(([, , , done]) => !done) : after
  $('guide').hidden = !['floor', 'plan', 'data'].includes(document.querySelector('section.on')?.id)
  show($('guide'), `<ol>${steps.map(([name, page, to, done], i) => `<li${done ? ' class="done"' : ''}><a href="#${page}" data-to="${to}"${i === now ? ' aria-current="step"' : ''}><b aria-hidden="true">${done ? '✓' : i + 1}</b><span>${name}${done ? '<span class="sr">, done</span>' : ''}</span></a></li>`).join('')}</ol><p class="muted">${now < 0 ? 'All five steps are done. Change something and compare again.' : `<b>Next, step ${now + 1}:</b> ${steps[now][4]}`}</p>`)
}
$('guide').onclick = (e) => {
  const link = e.target.closest('a')
  if (!link) return
  e.preventDefault()
  if (location.hash !== link.hash) { history.pushState(null, '', link.hash); draw() }
  const to = $(link.dataset.to), place = to.hidden ? link.closest('main').querySelector('section.on') : to
  place.scrollIntoView({ block: 'start' })
  place.querySelector('input:not([type=file]), button, select')?.focus({ preventScroll: true })
}
// Puts a run's answer on the page. When that fails, what was there stays.
function present(run) {
  const before = [...$('planResult').childNodes]
  try { KINDS[run.kind].show(run.answer) } catch (err) { console.warn('A run could not be shown', err); $('planResult').replaceChildren(...before); return false }
  shown = { ...run, setup: safe(run.setup) }
  return true
}
$('runs').onclick = ({ target: { dataset: d } }) => {
  if (!d.open && !d.remove && !d.base) return
  const key = runsKey(), at = Number(d.open ?? d.remove ?? d.base), list = runsOf(key), run = list.find((r) => r.at === at)
  if (d.remove) keep(`runs:${key}`, list.filter((r) => r.at !== at))
  else if (d.base) keep(`runs:${key}`, list.map((r) => ({ ...r, base: r.at === at && !r.base })))
  else if (!run || !present(run)) toast('This run cannot be opened. You can remove it', true)
  else { Object.assign(setup, shown.setup); syncSetup(); remember(); toast(`${KINDS[run.kind].name} run opened, with its settings`) }
  showRuns()
  const next = $('runs').querySelector(`[data-${d.base ? 'base' : 'open'}="${at}"]`) ?? $('runs').querySelector('button') ?? $('findCrew') // the button that had focus was drawn again
  next.focus({ preventScroll: true })
}
$('usual').onclick = () => {
  Object.assign(setup, DEFAULTS, S.house)
  syncSetup(); keep(`setup:${siteKey()}`, null); toast('Back to the usual settings')
}
addEventListener('beforeunload', (e) => { if (running) e.preventDefault() }) // the answer would be lost

async function plan(go, busy, kind) {
  for (const i of $('planForm').querySelectorAll('[name]')) setup[i.name] = Number(i.value)
  const both = $('planForm').querySelectorAll('button'), label = go.textContent, key = runsKey(), keys = visible().filter((k) => k !== 'have' || kind === 'today'), { name, doing } = KINDS[kind], start = Date.now()
  const run = { v: 1, kind, setup: Object.fromEntries(keys.map((k) => [k, setup[k]])), changed: differ(setup, DEFAULTS, keys) }, last = runsOf(key).find((r) => r.kind === kind)?.took
  both.forEach((b) => { b.disabled = true }); go.textContent = busy
  running = { key }; look()
  $('running').innerHTML = `<b>${doing}</b>: ${esc($('site').selectedOptions[0].textContent)} <b id="elapsed" role="timer" aria-live="off">0 s</b><p class="muted">${last > 0 ? `Last time this took ${lasted(last)}. ` : ''}It keeps going if you visit other pages here. It cannot be stopped.</p>`
  $('running').hidden = false; $('running').scrollIntoView({ block: 'nearest' }); toast(`${doing}. This can take a few minutes`)
  const tick = setInterval(() => { $('elapsed').textContent = lasted(Date.now() - start) }, 1000)
  try {
    run.answer = await call(`/api/${kind}`, setup)
    running = null; run.at = Date.now(); run.took = run.at - start
    const here = key === runsKey(), isShown = here && present(run)
    toast(!here ? `${name} run finished. It is saved with the warehouse it ran in` : isShown ? `${name} run finished. ${$('planResult').querySelector('h2')?.textContent ?? ''}` : 'The run finished, but its answer cannot be shown', here && !isShown)
    if (kind !== 'trouble' || run.answer.troubles?.length) keep(`runs:${key}`, addRun(runsOf(key), run, MOST_RUNS))
  } catch (err) { toast(err.refused ? err.message : 'No connection. Check that the server is running', true) } finally {
    clearInterval(tick); running = null; $('running').hidden = true; $('running').innerHTML = ''
    both.forEach((b) => { b.disabled = false }); go.textContent = label
    showRuns(); look()
  }
}
$('planForm').onsubmit = (e) => { e.preventDefault(); plan($('findCrew'), 'Running shifts…', 'plan') }
$('today').onclick = () => $('planForm').reportValidity() && plan($('today'), 'Running your crew…', 'today')
$('mix').onclick = () => $('planForm').reportValidity() && plan($('mix'), 'Trying setups…', 'mix')
$('trouble').onclick = () => $('planForm').reportValidity() && plan($('trouble'), 'Running bad days…', 'trouble')
const method = (cart) => (cart > 1 ? `Carts, ${cart} orders a trip` : 'One order a trip')
const people = (n) => (n ? `${n} ${n === 1 ? 'worker' : 'workers'}` : 'no crew size is enough')
const row = (p, n = p.need ?? p.stuck) => p.rows.find((x) => x.crew === n)
const LIMIT = {
  new: ['Stock is the limit, not people', 'Orders wait for stock. It has to arrive earlier, or there has to be more of it.'],
  picked: ['Packing tables are the limit, not people', 'Picked orders pile up in front of the tables. Add a table, or cut packing time.'],
  packed: ['The carrier truck is the limit, not people', 'Packed orders miss the truck. Try a later departure or faster loading.'],
  traffic: ['Traffic is the limit, not people', 'Forklifts and pickers queue for the same aisles. Spread fast-moving products over more aisles, or let pick shelves hold more so they need fewer refills.'],
  refill: ['Refilling the pick shelves is the limit, not people', 'The stock is in the building, but not on the pick shelves when orders need it. Use bigger or more pick shelves.'],
  space: ['Truck space is the limit, not people', 'Some orders fit on no carrier truck. Add a truck, or trucks with more pallet spaces.'],
}
// Where the cost of a shift goes.
const spend = (c) => `${[['people', c.people], ['forklifts, tables and shelves', c.equipment], ['the building', c.building], ['carrier trucks', c.trucks]].filter(([, v]) => v).map(([k, v]) => `${money(v)} for ${k}`).join(', ')}.`
const another = (x) => (x ? ` With ${some(x.carriers, 'carrier truck')}, ${people(x.crew)} (${method(x.cart).toLowerCase()}) get there for ${money(x.cost)} a shift, trucks included.` : ' One or two more trucks alone do not fix it.')
function answer({ cfg, plans, real, extra }) {
  const [one, cart] = plans, job = `${cfg.target}% of ${real ? `the ${num(cfg.orders)} orders of ${dayName(real.day)}` : `${num(cfg.orders)} orders`} in ${cfg.hours} hours`
  const full = plans.every((p) => row(p).tables > 0.9)
  if (plans.every((p) => !p.need)) {
    const p = plans.at(-1), [head, text] = ((full || p.stuck < SHIFT.crew[2]) && LIMIT[p.limit]) || [`Even ${p.stuck} workers cannot ship ${job}`, 'There is too much work for the shift.']
    return [head, `With ${people(p.stuck)}, about ${num(row(p).shipped)} of ${num(cfg.orders)} orders go out in ${cfg.hours} hours. ${text}${p.limit === 'space' ? another(extra) : ''}`]
  }
  const used = ` Packing tables are busy ${pct(row(plans.findLast((p) => p.need)).tables)} of the shift.${full ? ' Add a table before you add people.' : ''}`
  if (!cart) return [full ? LIMIT.picked[0] : `${people(one.need)} for ${job}`, `${full ? `It takes ${people(one.need)} to ship ${job}.` : ''}${used}`]
  const saved = (one.need ?? 51) - (cart.need ?? 51)
  const head = full ? LIMIT.picked[0] : saved > 0 ? `Carts do it with ${people(cart.need)}` : saved < 0 ? `Skip the carts: ${people(one.need)} will do` : `${people(one.need)} either way`
  if (!one.need || !cart.need) return [head, `For ${job}, no crew size is enough ${one.need ? 'with carts' : 'one order a trip'}. ${one.need ? 'One order a trip' : 'With carts it'} takes ${people(one.need ?? cart.need)}.${used}`]
  const walk = (p) => (row(p).share.walk * cfg.hours * 60 * p.need) / row(p).shipped, less = 1 - walk(cart) / walk(one)
  return [head, `For ${job}, picking one order a trip takes ${people(one.need)}. With carts, walking per order ${less >= 0 ? 'falls' : 'rises'} ${pct(Math.abs(less))}, from ${walk(one).toFixed(1)} to ${walk(cart).toFixed(1)} minutes.${saved === 0 ? ' That is not enough to run the shift with one person fewer.' : ''}${used}`]
}
// Rounded down, so 99.96% never reads as all of them.
const service = (v) => `${Math.floor(v * 1000 + 1e-6) / 10}%`
const money = (v) => `$${v.toLocaleString('en', v < 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 })}`
const num = (v) => v.toLocaleString('en')
// The yes or no of an answer, then the three figures behind it. When none is enough, they are for the crew that came closest, labelled so.
function verdict(kind, r, head) {
  const o = outcome(kind, r), runs = r.real ? 'Runs' : 'Days'
  if (kind === 'trouble' && r.now && !o.of) return ''
  const tag = kind === 'trouble' && r.now ? (o.copes === o.of ? ['ok', 'Copes with every problem'] : o.copes ? ['warn', `Copes with ${o.copes} of ${o.of}`] : ['bad', 'Does not cope']) : o.unproven ? ['warn', 'Failed recheck'] : o.ok ? ['ok', 'Feasible'] : ['bad', 'Not feasible']
  const fig = (label, value, small) => `<div><dt>${label}</dt><dd>${value}${small ? ` <small>${small}</small>` : ''}</dd></div>`
  const got = o.ok || o.own || o.unproven || (kind === 'trouble' && r.now), short = o.crew !== null && !got
  return `<div class="verdict"><p><span class="tag ${tag[0]}">${tag[1]}</span>${!o.ok && o.limit && LIMIT[o.limit] && LIMIT[o.limit][0] !== head ? ` <span class="why">${LIMIT[o.limit][0]}</span>` : ''}</p>${o.crew === null ? '' : `<dl>${fig(short ? 'Crew that came closest' : 'Workers', o.crew, short ? 'not enough' : method(o.cart).toLowerCase())}${fig(short ? 'Cost of that crew' : 'Cost a shift', money(o.cost), short && 'a shift')}${fig(`${runs} on target${kind === 'trouble' ? ', worst problem' : ''}`, `${o.reached} of ${o.days}`, `needs ${o.good}`)}${o.unproven ? fig(`New ${runs.toLowerCase()} on target`, `${o.again} of ${o.days}`, `needs ${o.good}`) : ''}</dl>`}${r.real?.late ? `<p class="muted">${num(o.orders)} of the day's ${num(o.orders + r.real.late)} orders count here. The other ${num(r.real.late)} came in after the carrier left.</p>` : ''}</div>`
}
// The cheapest method for each level of service, and what the step up from the level before it costs.
function serviceTable({ cfg, plans, days, good, real, costs }) {
  let before = null
  const rows = plans[0].levels.map(({ level }, i) => {
    const p = plans.filter((x) => x.levels[i].need).reduce((a, b) => (a && a.levels[i].need < b.levels[i].need ? a : b), null), now = p?.levels[i]
    const step = !now || before === null ? '' : now.cost === before ? 'Nothing' : `+${money(now.cost - before)}`
    if (now) before = now.cost
    return `<tr${level === cfg.target ? ' class="target"' : ''}><td>${level}%${level === cfg.target ? ' <span class="tag">Your target</span>' : ''}</td>${now ? `<td>${people(now.need)}${plans[1] ? `, ${p.cart > 1 ? 'carts' : 'one order a trip'}` : ''}</td><td class="n">${money(now.cost)}</td><td class="n">${step}</td>` : '<td colspan="3">No crew size tried gets there</td>'}</tr>`
  }).join('')
  return `<figure class="card service"><figcaption>What each level of service costs</figcaption><p class="muted">Orders that leave on the carrier's truck, on at least ${good} of ${days} ${real ? 'runs' : 'simulated days'}.</p>
    <div class="scroll"><table><thead><tr><th>On time</th><th>Smallest crew</th><th class="n">Cost a shift</th><th class="n">Extra cost</th></tr></thead><tbody>${rows}</tbody></table></div>${costs && plans.some((p) => p.need) ? `<p class="muted">At your target: ${spend(costs)}</p>` : ''}</figure>`
}
// The cheapest mix next to the user's own setup, and what breaks first with one step less of anything.
function showMix(result) {
  const { cfg, bulk, real, days, good, now, best, limit, less, tried } = result
  const job = `${cfg.target}% of ${real ? `the ${num(cfg.orders)} orders of ${dayName(real.day)}` : `${num(cfg.orders)} orders`}`, saved = now && best ? now.cost - best.cost : 0, { unproven } = outcome('mix', result)
  const runs = real ? 'runs' : 'days'
  if (!best && limit === 'space') { $('planResult').innerHTML = `<h2 class="answer">${LIMIT.space[0]}</h2>${verdict('mix', result, LIMIT.space[0])}<p class="lead">On too many ${runs} some orders fit on no carrier truck, so no mix of people, forklifts, tables and shelves gets ${job} out on time. One or two more trucks alone do not fix it. Try trucks with more pallet spaces, and search again.</p>`; return }
  if (!best) { $('planResult').innerHTML = `<h2 class="answer">No mix gets there</h2>${verdict('mix', result)}<p class="lead">Even with 50 workers${bulk ? ', 30 packing tables, up to 4 forklifts and the biggest pick shelves' : ' and 30 packing tables'}, fewer than ${job} leave on time. Look at stock, truck space, departure times or the length of the shift.</p>`; return }
  const parts = [people(best.crew), ...(bulk ? [some(best.forklifts, 'forklift')] : []), some(best.tables, 'packing table'), ...(bulk ? [`pick shelves for ${num(best.shelf)} units`, some(best.carriers, 'carrier truck')] : [])]
  const lines = [['Workers', (s) => s.crew], ['Picking', (s) => method(s.cart)], ...(bulk ? [['Forklifts', (s) => s.forklifts]] : []), ['Packing tables', (s) => s.tables], ...(bulk ? [['Units a pick shelf holds', (s) => num(s.shelf)], ['Carrier trucks', (s) => s.carriers]] : []),
    ['Cost a shift', (s) => money(s.cost)], ['Cost an order', (s) => money(s.cost / s.shipped)], [`Reached ${cfg.target}% on the ${days} test ${runs}`, (s) => `${s.reached} of ${days}`], ['On time and complete, average', (s) => service(s.complete)],
    [`Reached ${cfg.target}% on ${days} new ${runs}`, (s) => `${s.check.reached} of ${days}`], [`On time, average of the new ${runs}`, (s) => service(s.check.average)]]
  const what = { crew: (n) => people(n), tables: (n) => some(n, 'packing table'), forklifts: (n) => some(n, 'forklift'), shelf: (n) => `Pick shelves for ${num(n)} units`, carriers: (n) => some(n, 'carrier truck') }
  $('planResult').innerHTML = `<h2 class="answer">${unproven ? 'This mix needs some spare' : !now ? 'This mix gets there' : saved > 0.5 ? `Save ${money(saved)} a shift` : 'Your setup is already the cheapest'}</h2>${verdict('mix', result)}
    <p class="lead">${parts.slice(0, -1).join(', ')} and ${parts.at(-1)} get ${job} out on time${unproven ? ` on the test ${runs}, but not often enough on new ones` : ''}.${now ? '' : ' With the building and trucks as you entered them, no crew size does.'}</p>
    <p>${unproven ? `<b>Plan some spare.</b> This mix reached ${cfg.target}% on ${best.reached} of the ${days} test ${runs}, but on only ${best.check.reached} of ${days} new ones.` : `It reached ${cfg.target}% on ${best.reached} of ${days} test ${runs}, and on ${best.check.reached} of ${days} new ones it was not chosen on.`}</p>
    <figure class="card service"><figcaption>Your setup and the cheapest one</figcaption><div class="scroll"><table><thead><tr><th></th><th class="n">Yours, smallest crew</th><th class="n">Cheapest</th></tr></thead><tbody>${lines.map(([name, read]) => `<tr><td>${name}</td><td class="n">${now ? read(now) : 'Falls short'}</td><td class="n">${read(best)}</td></tr>`).join('')}</tbody></table></div>
      <p class="muted">The cheapest: ${spend(best.costs)}</p>
      <p><button class="primary" id="useMix">Use this setup</button></p></figure>
    ${less.length ? `<figure class="card service"><figcaption>What breaks first</figcaption><p class="muted">The cheapest mix with one step less of one thing. It has to reach ${cfg.target}% on at least ${good} of ${days} ${runs}.</p><div class="scroll"><table><thead><tr><th>With only</th><th class="n">${real ? 'Runs' : 'Days'} on target</th><th class="n">On time, average</th></tr></thead><tbody>${less.toSorted((a, b) => a.reached - b.reached || a.shipped - b.shipped).map((l) => `<tr><td>${what[l.what](l.n)}</td><td class="n">${l.reached} of ${days}</td><td class="n">${service(l.shipped)}</td></tr>`).join('')}</tbody></table></div></figure>` : ''}
    <p class="muted">Tried ${some(tried, 'setup')}. ${bulk ? `Pick shelves go in steps of 60 units, and refills start below ${cfg.refillAt} as you set it. ` : ''}The building, truck sizes, dock doors, the shift and job times stay as you entered them. The costs and job times are yours to correct: the answer is only as good as they are.</p>`
  $('useMix').onclick = () => { Object.assign(setup, { crew: best.crew, cart: best.cart, tables: best.tables, ...(bulk && { forklifts: best.forklifts, shelf: best.shelf, carriers: best.carriers }) }); syncSetup(); remember(); toast('Filled in on the Plan and Floor pages. No shift was started') }
}
// How the crew someone has today does, as a start to compare from.
function showToday(result) {
  const { cfg, real, now, good, costs } = result, enough = now.reached >= good
  $('planResult').innerHTML = `<h2 class="answer">${enough ? "Today's crew is enough" : "Today's crew falls short"}</h2>${verdict('today', result)}
    <p class="lead">With ${people(now.crew)} (${method(now.cart).toLowerCase()}), about ${num(now.shipped)} of ${num(cfg.orders)} orders${real ? ` of ${dayName(real.day)}` : ''} go out in ${cfg.hours} hours. On average ${service(now.average)} on time, ${service(now.complete)} on time and complete.</p>
    <p>${enough ? 'Press Find the right crew to see whether fewer people would do.' : 'Press Find the right crew to see what it takes.'} Set this run as your baseline to compare the others with it.</p>
    <p class="muted">A shift costs ${spend(costs)} These are simulated ${real ? 'runs' : 'days'} with the settings on the left, not a record of what your crew did.</p>`
}
// What the crew for a normal day does when one thing goes wrong, and what it would take.
function showTrouble(result) {
  const { cfg, bulk, real, days, good, now, limit, troubles } = result
  const runs = real ? 'runs' : 'days', job = `${cfg.target}% of ${real ? `the ${num(cfg.orders)} orders of ${dayName(real.day)}` : `${num(cfg.orders)} orders`}`
  if (!now) { $('planResult').innerHTML = `<h2 class="answer">A normal day already falls short</h2>${verdict('trouble', result)}<p class="lead">No crew size gets ${job} out on time, so fix that before planning for bad days. ${LIMIT[limit][1]}</p>`; return }
  if (!troubles.length) { $('planResult').innerHTML = '<h2 class="answer">Nothing goes wrong</h2><p class="lead">Enter at least one problem under If a day goes wrong.</p>'; return }
  const name = { peak: (n) => `${n}% more orders`, absent: (n) => `${people(n)} missing`, broken: (n) => `${some(n, 'forklift')} out of use`, delay: (n) => `Deliveries ${n} minutes later`, slow: (n) => `Every job ${n}% slower than you entered` }
  const why = { ...LIMIT, lifts: ['No forklift is left, and nothing leaves bulk storage without one'], people: ['More than 50 workers'] }
  const fine = troubles.filter((t) => t.reached >= good).length, worst = troubles.reduce((a, b) => (b.reached < a.reached || (b.reached === a.reached && b.shipped < a.shipped) ? b : a))
  const line = (label, t, takes, cost) => `<tr><td>${label}</td><td class="n">${t.reached} of ${days}</td><td class="n">${service(t.shipped)}</td><td>${takes}</td><td class="n">${cost}</td></tr>`
  $('planResult').innerHTML = `<h2 class="answer">${fine === troubles.length ? 'This crew copes with every problem here' : fine ? `This crew copes with ${fine} of ${troubles.length} problems` : 'This crew has no spare for a bad day'}</h2>${verdict('trouble', result)}
    <p class="lead">Normally this crew gets ${job} out on time.${fine < troubles.length ? ` The worst problem here is ${name[worst.what](worst.n).toLowerCase()}.` : ''}</p>
    <figure class="card service"><figcaption>One problem at a time</figcaption><p class="muted">Each problem lasts the whole shift. A crew copes if it reaches ${cfg.target}% on at least ${good} of ${days} ${runs}.</p><div class="scroll"><table><thead><tr><th>What happens</th><th class="n">${real ? 'Runs' : 'Days'} on target</th><th class="n">On time, average</th><th>What it takes</th><th class="n">Extra cost a shift</th></tr></thead><tbody>
      ${line('Nothing goes wrong', now, people(now.crew), '')}${troubles.map((t) => line(name[t.what](t.n), t, t.more ? `${some(t.more.carriers, 'carrier truck')} instead of ${cfg.carriers}, and ${t.more.crew === now.crew ? 'the same crew' : people(t.more.crew)}. More people alone do not fix it` : !t.need ? `More people do not fix it. ${why[t.limit][0]}${t.limit === 'space' ? ', and one or two more trucks do not fix it either' : ''}` : t.need === now.crew ? 'The same crew' : t.what === 'absent' ? `Book ${people(t.need)}` : people(t.need), t.more || t.need > now.crew ? `+${money(t.extra)}` : t.need ? 'Nothing' : '')).join('')}</tbody></table></div></figure>
    <p class="muted">${real ? 'More orders cannot be tried on a day you loaded. ' : ''}${people(now.crew)} is the crew for days that go up and down with some people away, as you set them on the left. The days in this table are plain ones: ${real ? 'your orders' : `exactly ${num(cfg.orders)} orders`}, everyone in, and only the problem named. Two rows within 2 days of each other are as good as equal: that is chance. Problems are not combined, and nobody reacts during the shift by working longer or calling in help. The extra cost pays for the added people and trucks for a whole shift. Job times are your estimates, so the last row shows the crew to plan for if they turn out too short.</p>`
}
function showPlan(result) {
  const { cfg, plans, real, days, good } = result, runs = real ? 'runs' : 'simulated days', [head, text] = answer(result), sizes = plans[0].rows.map((x) => x.crew), lo = sizes[0], hi = sizes.at(-1)
  const top = Math.max(cfg.orders, ...plans.flatMap((p) => p.rows.map((x) => x.shipped))) * 1.08
  const X = (n) => (hi === lo ? 50 : ((n - lo) / (hi - lo)) * 100), Y = (n) => (n / top) * 100, D = (n) => (n / days) * 100, name = (p) => (p.cart > 1 ? 'cart' : 'one')
  const store = row(plans.findLast((p) => p.need) ?? plans.at(-1)).refills, yard = row(plans.findLast((p) => p.need) ?? plans.at(-1)).trucks
  const ticks = [...plans.flatMap((p) => p.need ?? []), ...sizes].reduce((kept, n) => (kept.some((k) => Math.abs(X(k) - X(n)) < 6) ? kept : [...kept, n]), []) // the needed crews first, then whatever fits
  const ready = plans.filter((p) => p.need), drawn = ready.length ? ready : plans
  const fewest = Math.min(...ready.map((p) => p.need)), best = ready.findLast((p) => p.need === fewest) ?? plans.at(-1)
  // What each extra worker adds, for the best method. Only shown between crews one worker apart.
  const last = best.need ?? best.stuck, added = (n) => { const [a, b] = [row(best, n - 1), row(best, n)]; return a && b ? b.shipped - a.shipped : null }
  const steps = best.rows.map((x) => `<li class="${x.crew > last ? 'extra' : ''}${x.crew === best.need ? ' need' : ''}"><div style="height:calc((100% - 28px) * ${D(x.reached) / 100})"><b>${x.reached}<small>${num(x.shipped)}</small></b></div><em>${x.crew}${x.crew === best.need ? '<small>needed</small>' : ''}</em></li>`).join('')
  const story = best.need && added(best.need) !== null && added(best.need + 1) !== null ? ` Worker ${best.need} adds ${some(added(best.need), 'order')}. Worker ${best.need + 1} adds ${num(added(best.need + 1))}.` : ''
  const card = (p) => {
    const x = row(p), tag = x.tables > 0.9 ? ['warn', 'Tables full'] : !p.need ? ['bad', 'Falls short'] : plans[1] && p === best && ready.some((o) => o.need > fewest) ? ['ok', 'Fewest workers'] : ['', '']
    return `<article class="card"><h3><i class="k line-${name(p)}"></i>${method(p.cart)}<span class="tag ${tag[0]}">${tag[1]}</span></h3>
      <p class="big">${p.need ?? 'No crew'} <small>${p.need ? (p.need === 1 ? 'worker' : 'workers') : 'is big enough'}</small></p>
      <p class="muted">${p.need ? `${money(x.cost)} a shift, ${money(x.cost / x.shipped)} an order` : `${people(p.stuck)} ship about ${num(x.shipped)} of ${num(cfg.orders)} for ${money(x.cost)}`}</p>
      <p class="muted">Reaches ${cfg.target}% on ${x.reached} of ${days} ${runs}. On average ${service(x.average ?? x.shipped / cfg.orders)} on time, ${service(x.complete)} on time and complete</p>
      <button data-watch="${p.cart}" data-crew="${p.need ?? p.stuck}"${p === best ? ' class="primary"' : ''}>Watch ${p.cart > 1 ? 'with carts' : plans[1] ? 'without carts' : 'this shift'}</button></article>`
  }
  $('planResult').innerHTML = `<h2 class="answer">${head}</h2>${verdict('plan', result, head)}<p class="lead">${text}</p>${store ? `<p>Pick shelves take about ${num(Math.round(store.done))} refills a shift, ${store.hours.toFixed(1)} hours with the waiting. About ${some(Math.round(store.waited), 'order')} wait for one. Forklifts are in use ${pct(store.lifts)} of the shift.${store.lifts > 0.9 && !plans.some((p) => p.limit === 'traffic') ? ' Add a forklift before you add people.' : ''} Carrier trucks leave ${pct(yard.fill)} full.${yard.missed + yard.noSpace >= 1 ? ` About ${some(Math.round(yard.missed + yard.noSpace), 'order')} a shift ${Math.round(yard.missed + yard.noSpace) === 1 ? 'misses' : 'miss'} a truck.` : ''}</p>` : ''}${real && (real.late || real.lateTrucks) ? `<p class="muted">Left out: ${lateText(real)}</p>` : ''}<figure class="card"><figcaption>${real ? 'Runs' : 'Days'} on target by crew size, with ${best.cart > 1 ? `carts of ${best.cart}` : 'one order a trip'}</figcaption><p class="muted">A crew needs ${good} of ${days} ${real ? 'runs' : 'days'}, and two crews within 2 of each other are as good as equal. Full height is ${days}. The small number is the average orders shipped.${story}</p>
      <p class="legend"><span><i class="k dash"></i>Needed: ${good} of ${days}</span></p>
      <ol class="steps"><li class="goal" style="bottom:calc((100% - 68px) * ${D(good) / 100} + 28px)"></li>${steps}</ol><p class="muted axis">Workers on the shift</p></figure>
    <div class="methods">${plans.map(card).join('')}</div>
    ${serviceTable(result)}
    <div class="charts">${plans[1] ? `<figure class="card"><figcaption>With carts and without</figcaption>
      <p class="legend">${plans.map((p) => `<span><i class="k line-${name(p)}"></i>${method(p.cart)}</span>`).join('')}<span><i class="k dash"></i>Ordered: ${num(cfg.orders)}</span></p>
      <div class="plot"><div class="goal" style="bottom:${Y(cfg.orders)}%"></div>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${plans.map((p) => `<polyline class="line-${name(p)}" points="${p.rows.map((x) => `${X(x.crew)},${100 - Y(x.shipped)}`).join(' ')}"/>`).join('')}</svg>
        ${plans.flatMap((p) => p.rows.map((x) => { const tip = `${method(p.cart)}, ${people(x.crew)}: ${x.shipped} orders shipped`; return `<i class="dot line-${name(p)}${x.crew === p.need ? ' need' : ''}" style="left:${X(x.crew)}%;bottom:${Y(x.shipped)}%" tabindex="0" role="img" aria-label="${tip}" data-tip="${tip}"></i>` })).join('')}</div>
      <div class="xticks">${ticks.map((n) => `<span${plans.some((p) => p.need === n) ? ' class="best"' : ''} style="left:${X(n)}%">${n}</span>`).join('')}</div><p class="muted axis">Workers</p></figure>` : ''}
    <figure class="card"><figcaption>A typical worker's shift${ready.length ? ', at the crew size each method needs' : ''}</figcaption>${timeKey()}
      ${drawn.map((p) => `<p class="barname">${method(p.cart)}, ${people(p.need ?? p.stuck)}</p><div class="timebar">${timebar(row(p).share)}</div><p class="muted">${Object.keys(TIME).map((k) => `${(row(p).share[k] * cfg.hours).toFixed(1)} h ${TIME[k].toLowerCase()}`).join(', ')}</p>`).join('')}</figure></div>
    <details><summary>Show the numbers</summary><div class="scroll"><table><thead><tr><th>Method</th><th class="n">Workers</th><th class="n">Shipped, average</th><th class="n">On time on ${good} of ${days} ${real ? 'runs' : 'days'}, at least</th><th class="n">${real ? 'Runs' : 'Days'} on target</th><th class="n">On time and complete</th><th class="n">Cost a shift</th><th class="n">Cost an order</th><th class="n">Per worker hour</th>${Object.values(TIME).map((t) => `<th class="n">${t}</th>`).join('')}<th class="n">Tables busy</th><th>Copes</th></tr></thead>
      <tbody>${plans.flatMap((p) => p.rows.map((x) => `<tr><td>${method(p.cart)}</td><td class="n">${x.crew}</td><td class="n">${num(x.shipped)}</td><td class="n">${service(x.sure)}</td><td class="n">${x.reached}</td><td class="n">${service(x.complete)}</td><td class="n">${money(x.cost)}</td><td class="n">${x.shipped ? money(x.cost / x.shipped) : ''}</td><td class="n">${x.shipped ? x.perHour.toFixed(1) : '–'}</td>${Object.keys(TIME).map((k) => `<td class="n">${pct(x.share[k])}</td>`).join('')}<td class="n">${pct(x.tables)}</td><td>${x.ok ? 'Yes' : 'No'}</td></tr>`)).join('')}</tbody></table></div></details>
    <p class="muted">${real ? `Every crew size worked ${dayName(real.day)} ${days} times with each method. The orders${real.hasDeliveries ? ', deliveries' : ''}${real.hasStock ? ' and stock' : ''} are yours. Job times${real.hasStock ? ', 2% missing items' : ''}${real.hasDeliveries ? ', 5% damaged delivery lines' : ''} and walking speed are assumptions.` : `Every crew size worked the same ${days} simulated days with each method.`} A crew copes if at least ${cfg.target}% of orders leave on the carrier's truck on ${good} or more of them, so about 1 day in 8 may still fall short. ${real ? '' : `Orders go up and down by about ${cfg.vary}% from day to day. `}Each worker has a ${cfg.away}% chance of being away, and is paid anyway. Orders that leave with items missing count as on time, but not as complete. Cost is ${money(cfg.wage)} an hour for each worker${store ? ` and ${money(cfg.lift)} for each forklift` : ''}, for the whole shift with breaks, plus ${money(cfg.table)} an hour for each packing table${store ? ` and ${money(cfg.shelving)} a shift for each 1,000 units the pick shelves hold. The building and the carrier trucks are in it too` : '. Rent and trucks are not in it'}. ${real ? '' : `A third of the orders wait at opening and the rest arrive until an hour before the truck leaves. Shifts start with normal stock, and delivery trucks arrive evenly through the day to top it up. `}Two people can work at a truck. Breaks are staggered in four groups. ${real ? '' : `Orders have 1 to 4 products, 1 to 8 units each. ${store ? 'One order in twenty asks for full pallets instead. ' : ''}`}Carts take the next orders in line, and leave part full if fewer are waiting.</p>`
}
$('planResult').onclick = async ({ target: { dataset: d } }) => {
  if (!d.watch || !(S.sim.real || confirm('Watch it on a fresh warehouse? Current orders and stock history will be erased.'))) return
  Object.assign(setup, { crew: Number(d.crew), cart: Number(d.watch) })
  syncSetup()
  if (await startShift(true)) { task = null; gun(); location.hash = '#floor' }
}
$('views').onclick = ({ target: { dataset: d } }) => d.view && picture.view(d.view)
// The picture fills the window by itself. True full screen comes on top where the browser allows it: some never answer, and phones may not have it.
function fill(on) {
  document.documentElement.classList.toggle('filled', on); $('full').textContent = on ? 'Exit full screen' : 'Full screen'
  if (on) document.documentElement.requestFullscreen?.()?.catch(() => {}); else if (document.fullscreenElement) document.exitFullscreen()
}
const isFilled = () => document.documentElement.classList.contains('filled')
$('full').onclick = () => fill(!isFilled())
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && isFilled()) fill(false) })
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isFilled()) fill(false) })
$('reset').onclick = async () => {
  if (!S.sim.real && !confirm('Erase all orders and stock history, and start this warehouse again?')) return
  try { await call('/api/reset', {}); task = null; selected = null; gun(); toast(S.sim.real ? 'Back to opening time' : 'Warehouse reset'); refresh() } catch (e) { toast(e.message, true) }
}
$('user').onchange = () => { try { localStorage.user = $('user').value } catch { /* blocked storage: the choice lasts until the page closes */ } task = null; gun(); draw() }

// ---- your own data
const dayName = (day) => new Date(`${day}T00:00`).toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
const some = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`
const lateText = (r) => [r.late && `${some(r.late, 'order')} that came in after the carrier left`, r.lateTrucks && `${some(r.lateTrucks, 'delivery', 'deliveries')} that came after the shift ended`].filter(Boolean).join(', and ') + '.'
$('layoutFields').innerHTML = Object.entries(LAYOUT).map(([key, [value, min, max, label]]) => `<label>${label}<input name="${key}" type="number" min="${min}" max="${max}" step="${['bay', 'gap'].includes(key) ? 'any' : 1}" value="${value}" required></label>`).join('')
const layoutInput = () => ({ ...Object.fromEntries(Object.keys(LAYOUT).map((k) => [k, Number($('dayForm').elements[k].value)])), day: $('dayForm').elements.day.value, opens: $('dayForm').elements.opens.value })
$('dayForm').oninput = () => { const l = layoutInput(); $('binCount').textContent = `${some(l.aisles * l.bays * 2 * l.levels, 'bin')}, named ${l.levels > 1 ? 'A-01-1: aisle, place, level' : 'A-01: aisle, place'}. Odd places are on the left of the aisle.` }
// Step 3 belongs to the day that is open.
let actual = {}
function compareStep() {
  const { real } = S.sim, form = $('compareForm').elements
  $('compareForm').hidden = !real; $('compareResult').innerHTML = ''
  if (!real) return
  for (const k of ['crew', 'shipped', 'hours', 'finish']) form[k].value = actual[real.day]?.[k] ?? ''
}
const clockAt = (opens, seconds) => { const [h, m] = opens.split(':'), t = Math.round((h * 3600 + m * 60 + seconds) / 60); return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}` }
const CLOSE = 0.05, FAIR = 0.1 // also: a day that changes less than CLOSE when jobs take 25% longer cannot tell good job times from bad
function showCompare(c) {
  const whole = (n) => Math.round(n).toLocaleString('en'), hour = (n) => `${n.toLocaleString('en', { maximumFractionDigits: 1 })} h`, at = (n) => clockAt(c.opens, n)
  const size = (d) => pct(Math.abs(d)), off = Math.max(...['shipped', 'hours', 'finish'].map((k) => Math.abs(c[k].diff)))
  const minutes = Math.round((c.finish.replay - c.finish.actual) / 60)
  const measure = (label, { actual: a, replay, low, high, diff }, show, words) => `<tr><td>${label}</td><td class="n">${show(a)}</td><td class="n">${show(replay)}<br><small class="muted">${show(low) === show(high) ? 'same in all 3 runs' : `${show(low)} to ${show(high)}`}</small></td>
    <td><span class="tag ${Math.abs(diff) <= CLOSE ? 'ok' : Math.abs(diff) <= FAIR ? 'warn' : 'bad'}">${words ?? (size(diff) === '0%' ? 'Same' : `${size(diff)} ${diff > 0 ? 'more' : 'fewer'}`)}</span></td></tr>`
  const less = c.hours.diff < -CLOSE || c.finish.diff < -CLOSE || c.shipped.diff > CLOSE, more = c.hours.diff > CLOSE || c.finish.diff > CLOSE || c.shipped.diff < -CLOSE
  const seesLong = c.slower > CLOSE, seesShort = c.faster > CLOSE, weak = !seesLong && !seesShort, short = c.noStock > CLOSE * c.asked
  const notes = [
    weak && `<b>This day cannot check your job times.</b> With every job 25% slower or faster, the replay changes by only ${pct(Math.max(c.slower, c.faster))}. The finish depends on when orders came in and when the carrier left. Try a day when the crew could barely keep up.`,
    seesLong !== seesShort && `<b>This day checks one side only.</b> The replay changes by ${pct(c.slower)} with every job 25% slower, and by ${pct(c.faster)} with every job 25% faster. Real jobs could be ${seesLong ? 'quicker' : 'slower'} than the Plan page says without showing up here.`,
    c.noStock >= 0.5 && `${short ? '<b>Stock held the replay back.</b> ' : ''}${some(Math.round(c.noStock), 'order')} never got enough stock. Check that the stock and delivery files are complete${short ? ' before you change any job times' : ''}.`,
    !short && !weak && less && !more && 'The replay was quicker than your crew. Your job times are probably longer than the ones on the Plan page, or people also did work these files do not show.',
    !short && !weak && more && !less && 'The replay was slower than your crew. Your job times are probably shorter than the ones on the Plan page.',
    c.shipped.actual > c.asked && `You shipped more than the ${whole(c.asked)} orders the replay had. Some may be from another day.`,
    (c.late || c.lateTrucks) && `Left out of the replay: ${lateText(c)}`,
    c.hours.actual > c.most * 1.01 && `Check the hours: ${people(c.crew)} can work at most ${hour(c.most)} by ${at(c.finish.actual)}.`,
  ].filter(Boolean)
  $('compareResult').innerHTML = `<div class="card"><h2 class="answer">${off <= FAIR ? `The replay is within ${Math.max(1, Math.ceil(off * 100))}% of what happened` : `The replay is off by up to ${pct(off)}`}</h2>
    <p>${dayName(c.day)}, ${people(c.crew)}. ${off > FAIR ? 'Do not size a crew with it yet.' : weak ? 'But this day proves little about job times.' : off <= CLOSE ? 'That is close. Check a few more days before you rely on it.' : 'That is fair. Check a few more days before you rely on it.'}</p>
    <div class="scroll"><table><thead><tr><th></th><th class="n">What happened</th><th class="n">Replay</th><th>Difference</th></tr></thead><tbody>
      ${measure('Orders shipped', c.shipped, whole)}${measure('Hours worked, without breaks', c.hours, hour)}
      ${measure('Last order loaded', c.finish, at, minutes ? `${Math.abs(minutes)} min ${minutes > 0 ? 'later' : 'earlier'}` : 'Same')}</tbody></table></div>
    ${notes.length ? `<ul class="muted">${notes.map((n) => `<li>${n}</li>`).join('')}</ul>` : ''}
    <p class="muted">The replay is the average of three runs. The finish is judged against the time since the shift started.</p></div>`
  $('compareResult').scrollIntoView({ block: 'nearest' })
}
$('compareForm').onsubmit = (e) => {
  e.preventDefault()
  const f = e.target.elements, seen = { shipped: Number(f.shipped.value), hours: Number(f.hours.value), finish: f.finish.value }, crew = Number(f.crew.value), { day } = S.sim.real
  working(e.submitter, 'Replaying…', async () => { const c = await call('/api/compare', { cfg: { ...setup, crew }, actual: seen }); actual[day] = { ...seen, crew }; if (S.sim.real?.day === day) showCompare(c) })
}
const compareSettings = () => S.sim.real && show($('compareDay'), `Replays ${dayName(S.sim.real.day)} with the settings on the <a href="#plan">Plan page</a>: ${setup.hours} hours, ${some(setup.tables, 'packing table')}, ${some(setup.cart, 'order')} a trip, and its job times.`)
function showData(d) {
  actual = d?.actual ?? {}; compareStep()
  $('dayForm').hidden = !d
  if (!d) return ($('dataResult').innerHTML = '<div class="card empty">No files yet. Choose your order lines and press Check files, or try the made-up files to see how it works.</div>')
  const form = $('dayForm').elements, busiest = d.days.reduce((a, b) => (b.orders > a.orders ? b : a)).day
  form.day.innerHTML = d.days.map((x) => `<option value="${x.day}">${dayName(x.day)}: ${some(x.orders, 'order')}</option>`).join('')
  for (const [k, v] of Object.entries(d.setup ?? {})) if (form[k]) form[k].value = v
  if (!d.days.some((x) => x.day === d.setup?.day)) form.day.value = busiest
  $('dayForm').oninput()
  const notes = [
    d.reports.some((r) => r.merged) && 'Some orders list a product twice. Those quantities were added together.',
    ...d.reports.filter((r) => r.split).map((r) => `${r.name}: ${some(r.split, 'number')} on more than one date. Each counts as one, on its first date. If your numbers start again, make them different in the file, for example by adding the date.`),
    !d.hasStock && 'No stock file: the shelves start with exactly what the day\'s orders need, and nothing goes missing.',
    !d.hasDeliveries && 'No deliveries file: receiving and putting away are not simulated, so a real crew needs more people than this shows.',
    d.quiet && `${some(d.quiet, 'day')} with deliveries but no orders cannot be replayed.`,
    'Products without a bin code are spread evenly over the racks, in product order.',
  ].filter(Boolean)
  $('dataResult').innerHTML = `<div class="card"><h2>What was read</h2><div class="scroll"><table><thead><tr><th>File</th><th class="n">Rows</th><th class="n">Accepted</th><th class="n">Rejected</th><th class="n">Units</th></tr></thead>
      <tbody>${d.reports.map((r) => `<tr><td>${r.name}</td><td class="n">${r.rows.toLocaleString('en')}</td><td class="n">${r.accepted.toLocaleString('en')}</td><td class="n">${r.rejected ? `<span class="tag bad">${r.rejected.toLocaleString('en')}</span>` : 0}</td><td class="n">${r.units.toLocaleString('en')}</td></tr>`).join('')}</tbody></table></div>
      ${d.reports.filter((r) => r.rejected).map((r) => `<details open><summary>${r.name}: ${some(r.rejected, 'row')} left out</summary><div class="scroll problems"><table><tbody>${r.problems.map((p) => `<tr><td class="n">Line ${p.line}</td><td>${esc(p.reason)}</td></tr>`).join('')}</tbody></table></div>${r.rejected > r.problems.length ? `<p class="muted">Only the first ${r.problems.length} are listed.</p>` : ''}</details>`).join('')}
      <ul class="muted">${notes.map((n) => `<li>${n}</li>`).join('')}</ul></div>
    <div class="card"><h2>Days in your files</h2><div class="scroll problems"><table><thead><tr><th>Day</th><th class="n">Orders</th><th class="n">Lines</th><th class="n">Units</th><th class="n">Deliveries</th></tr></thead>
      <tbody>${d.days.map((x) => `<tr><td>${dayName(x.day)}${x.day === busiest && d.days.length > 1 ? ' <span class="tag">Busiest</span>' : ''}</td>${['orders', 'lines', 'units', 'deliveries'].map((k) => `<td class="n">${x[k].toLocaleString('en')}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>
    <div class="actions">${S.sim.real ? '<button id="toDemo">Back to your building</button>' : ''}<button id="forget" class="quiet">Delete my data</button></div>`
}
// Shows that something is happening, then the result or the reason it was refused.
async function working(button, label, work) {
  const before = button.textContent
  button.disabled = true; button.textContent = label
  try { return await work() } catch (e) { toast(e.refused ? e.message : 'No connection. Check that the server is running', true) } finally { button.disabled = false; button.textContent = before }
}
const readText = async (file) => { const bytes = await file.arrayBuffer(); try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return new TextDecoder('windows-1252').decode(bytes) } }
const sendFiles = (button, files) => working(button, 'Checking…', async () => {
  const texts = {}
  for (const [name, file] of files) texts[name] = await readText(file)
  const d = await call('/api/files', texts)
  await refresh(); showData(d); toast('Files checked. Now describe the day')
  return true
})
$('fileForm').onsubmit = (e) => { e.preventDefault(); sendFiles(e.submitter, [...new FormData(e.target)].filter(([, f]) => f.size)) }
$('useSample').onclick = async (e) => {
  if (!await sendFiles(e.target, ['orders', 'deliveries', 'stock'].map((n) => [n, { arrayBuffer: async () => (await fetch(`/sample/${n}.csv`)).arrayBuffer() }]))) return
  $('dayForm').elements.bays.value = 12; $('dayForm').elements.levels.value = 2; $('dayForm').oninput() // the made-up warehouse: the usual layout is too small for it
}
$('dayForm').onsubmit = (e) => { e.preventDefault(); working(e.submitter, 'Opening…', async () => { await call('/api/day', layoutInput()); await refresh(); location.hash = '#floor' }) }
$('dataResult').onclick = ({ target: t }) => {
  if (t.id === 'toDemo') working(t, 'Opening…', async () => { await call('/api/demo', { bulk: true }); await refresh(); location.hash = '#floor' })
  if (t.id === 'forget' && running) toast('Wait until the run on the Plan page has finished', true)
  else if (t.id === 'forget' && confirm('Delete the loaded files, and the settings and runs of their days, from this app? Your original files are not touched.')) working(t, 'Deleting…', async () => { await call('/api/forget', {}); await refresh(); forgetDays(); showData(null); toast('Your data is deleted') })
}

// The demo and each real day are different buildings, so start their pages afresh.
let site, warehouse
const siteName = () => (S.sim.real ? 'real' : S.sim.bulk ? 'bulk' : 'demo')
$('site').onchange = async ({ target: t }) => {
  if (t.value === 'real') { t.value = siteName(); location.hash = '#data'; return } // a day is opened on the Data page
  try { await call('/api/demo', { bulk: t.value === 'bulk' }); await refresh() } catch (e) { t.value = siteName(); toast(e.message, true) }
}
function changeSite() {
  const { real, bulk } = S.sim, now = JSON.stringify([real?.day, real?.id, S.sim.map, S.bins.length, S.house]), key = siteKey(), moved = key !== warehouse
  if (site === now) return
  site = now; warehouse = key; selected = null; task = null
  Object.assign(setup, moved && DEFAULTS, S.house, moved && safe(read(`setup:${key}`)))
  drawMap(); gun()
  $('house').hidden = !bulk
  for (const k of ['orders', 'trucks', 'peak', 'vary']) $('planForm').elements[k].closest('label').hidden = !!real
  for (const [k, [usual]] of Object.entries({ ...STORE, ...HOUSE, broken: TROUBLE.broken, lift: GOALS.lift, shelving: GOALS.shelving, floor: GOALS.floor, rack: GOALS.rack, year: GOALS.year, haul: GOALS.haul, raise: TIMES.raise, pallet: TIMES.pallet, drive: TIMES.drive, refill: TIMES.refill, wrap: TIMES.wrap })) { $('planForm').elements[k].closest('label').hidden = !bulk; if (!bulk) setup[k] = usual }
  $('planForm').elements.load.closest('label').hidden = bulk // pallets are loaded by forklift
  syncSetup()
  document.querySelector('nav [href="#loading"]').hidden = document.querySelector('[data-view=staging]').hidden = !bulk
  $('mixNote').textContent = `Tries different numbers of people${bulk ? ', forklifts, tables, shelf sizes and carrier trucks' : ' and tables'}. ${bulk ? 'Takes a few minutes, and the other two a minute or two.' : 'Takes less than a minute.'}`
  compareStep()
  $('site').value = siteName()
  $('site').lastElementChild.textContent = real ? `Your data: ${dayName(real.day)}` : 'Your own data'
  $('reset').textContent = real ? 'Start day again' : bulk ? 'Reset warehouse' : 'Reset demo'
  // The answer stays when only the shape changed: the banner tells what differs. A loaded day's layout is not in the form.
  if (moved || real) { shown = null; $('planResult').innerHTML = `<div class="card empty">No plan yet. Press Find the right crew to run ${real ? dayName(real.day) : 'the same 40 simulated days'} with different crew sizes and compare them.</div>` }
  if (moved || real) runsOf(runsKey()).some(present)
  showRuns(); look()
}

const PAGES = { floor, plan() {}, loading, orders, stock, scan() {}, data: compareSettings }
function draw() {
  changeSite()
  const asked = location.hash.slice(1), page = Object.hasOwn(PAGES, asked) && (asked !== 'loading' || S.sim.bulk) ? asked : 'floor'
  for (const s of document.querySelectorAll('section')) s.classList.toggle('on', s.id === page)
  for (const a of document.querySelectorAll('nav a')) a.hash === `#${page}` ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')
  PAGES[page]()
  guide()
}
window.onhashchange = () => { if (!S) return; draw(); scrollTo(0, 0) } // nothing to draw until the first data arrives
async function refresh() { S = await call('/api/state'); draw() }
async function checkBooks() {
  const wrong = await call('/api/audit')
  $('books').className = `tag ${wrong.length ? 'bad' : 'ok'}`
  $('books').textContent = wrong.length ? `Books are off: ${wrong[0]}` : 'Every unit matches the ledger'
}
async function poll() {
  let ok = true
  try { await refresh() } catch { ok = false; toast('No connection. Check that the server is running', true) }
  setTimeout(poll, ok && S.sim.on ? 150 : 2000)
}
S = await call('/api/state')
$('user').innerHTML = S.users.map((u) => `<option value="${esc(u.name)}">${esc(u.name)}, ${u.role}</option>`).join('')
$('user').value = S.users.some((u) => u.name === stored('user')) ? stored('user') : 'Robin'
$('pace').value = S.sim.pace
if (!$('pace').value) { $('pace').value = 60; if (S.sim.on) sim({ do: 'run' }) } // the page was closed during the flight's time-lapse
draw(); poll(); checkBooks(); showData(await call('/api/data'))
setInterval(() => checkBooks().catch(() => {}), 5000) // poll() already reports a lost connection
