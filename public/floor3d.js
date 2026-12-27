// The live floor: the 3D warehouse, moved by what the simulator reports. It decides nothing itself.
import * as THREE from 'three'
import { createFlight } from './drone.js'
import { loadArt } from './figures3d.js'
import { along, apart, freeSpot, outOfCage, placesOf, roundTables, span, walkway, waysOf } from './paths.js'
import { EffectComposer } from './vendor/EffectComposer.js'
import { OrbitControls } from './vendor/OrbitControls.js'
import { OutputPass } from './vendor/OutputPass.js'
import { RenderPass } from './vendor/RenderPass.js'
import { UnrealBloomPass } from './vendor/UnrealBloomPass.js'
import { createWarehouse } from './warehouse3d.js'

const GLIDE = 250 // ms. Longer than the time between updates, so people never stop and start
const DRIVE = 1400 // ms for a truck to pull in or away
const FLY = 1500 // ms for the camera to reach a new view
const ARRIVE = 3200 // ms for the first flight in
const LENS = 28 // degrees, for every view but the drone's
const GLOW = 2.6 // how much brighter lights are than their paint, so that only lights glow
const STEPS = { receive: '1', putaway: '2', refill: '2', pick: '3', pack: '4', wrap: '4', load: '5', count: '?' }
const ease = (t) => t * t * (3 - 2 * t)

export function createFloor(canvas, board, onPick, onFly = () => {}, onPace = () => {}) {
  let renderer
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true }) } catch { board.append(Object.assign(document.createElement('p'), { textContent: 'This browser cannot show the 3D floor. Everything else still works.', style: 'padding: 64px 16px' })); return { async build() {}, update() {}, view() {} } }
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.15
  const dark = matchMedia('(prefers-color-scheme: dark)'), still = matchMedia('(prefers-reduced-motion: reduce)')
  const camera = new THREE.PerspectiveCamera(LENS, 1, 0.5, 2000), controls = new OrbitControls(camera, canvas), logo = new Image(), ready = new Promise((done) => { logo.onload = logo.onerror = done })
  logo.src = '/logo.svg'
  Object.assign(controls, { enableDamping: !still.matches, dampingFactor: 0.08, maxPolarAngle: 1.45, minDistance: 4, enableZoom: false, touches: { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE } })
  canvas.style.touchAction = 'pan-y' // one finger scrolls the page, two move the camera
  let S, art, hall, view = 'all', flight = null, drone = null, lean = 0, arrived = still.matches, crew = new Map(), trucks = [], selected = null, hover = null, waiting = 0, before = 0, size = [0, 0], tags = []

  // ---- lights glow, but only in the dark
  const film = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 })), scene = new RenderPass(null, camera)
  film.addPass(scene); film.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.3, 0.45, 1)); film.addPass(new OutputPass())

  // ---- the building
  const carrierHere = (i) => (S.sim.bulk ? (S.loading[i]?.status === 'gone' ? 0 : 1) : !S.sim.site || S.sim.clock < S.sim.site.truckLeaves ? 1 : 0)
  function raise() {
    hall?.dispose()
    hall = createWarehouse(renderer, { map: S.sim.map, bins: S.bins.map((b) => ({ ...b, level: Number(b.code.split('-')[2] ?? 1) - 1 })), doors: S.sim.cfg?.doors ?? 2, tables: S.sim.cfg?.tables ?? 3, forklifts: S.sim.bulk ? S.sim.cfg?.forklifts ?? 2 : 0, carriers: S.sim.cfg?.carriers ?? 3, dark: dark.matches, art, logo: logo.naturalWidth ? logo : null, names: false })
    crew = new Map([...crew].map(([name, c]) => [name, { ...c, body: hall.addPerson() }]))
    scene.scene = hall.scene
    if (dark.matches) { const lit = new Set(); hall.scene.traverse((o) => { const m = o.material; if (m?.emissiveIntensity >= 0.4 && !m.emissiveMap && m.emissive.getHex() && !lit.has(m)) { lit.add(m); m.emissiveIntensity = Math.min(3, m.emissiveIntensity * GLOW) } })
      const white = new Set(); for (const t of [...hall.trucks, ...hall.carriers]) t.root.traverse((o) => { const m = o.material; if (m?.color && !m.emissive?.getHex() && !white.has(m)) { white.add(m); m.color.multiplyScalar(0.55) } }) } // white paint in the sun is not a lamp
    if (drone) drone.flight = createFlight(hall, S.sim.map, pose())
    const was = trucks
    trucks = [...hall.trucks, ...hall.carriers].map((body, i, all) => { const v = was.length === all.length ? was[i].v : i < hall.trucks.length ? 0 : carrierHere(i - hall.trucks.length); return { body, v, to: v } })
    look(view, true)
  }

  // ---- the camera
  const corners = (x0, x1, y0, y1, z0, z1) => [x0, x1].flatMap((x) => [y0, y1].flatMap((y) => [z0, z1].map((z) => new THREE.Vector3(x, y, z))))
  function place(name) { // what to show, and from where
    const { W, D, K, laneZ, U, X } = hall, { u, yard } = S.sim.map, top = hall.places.reduce((a, p) => Math.max(a, p.box.max.y), 0)
    const [points, turn, rise] = {
      all: [[...corners(-W / 2, W / 2, 0, top, -D / 2, D / 2), ...corners(X(90 * u), X(860 * u), 0, 2 * K, D / 2, D / 2 + 8 * K)], yard ? 20 : 38, yard ? 50 : 36],
      staging: [corners(X(465 * u), X(975 * u), 0, 2 * K, laneZ + U(110), D / 2 + 2 * K), 12, 62],
      racks: [corners(-W * 0.22, W * 0.22, 0, top, -D * 0.2, laneZ * 0.6), 28, 20],
      packing: [corners(X((yard ? 530 : 700) * u), X(940 * u), 0, 2 * K, laneZ - U(10), laneZ + U(90)), yard ? 28 : 66, yard ? 32 : 24],
      trucks: [corners(X(60 * u), X((yard ? 970 : 900) * u), 0, 4 * K, D / 2 - (yard ? U(215) : 2 * K), D / 2 + 9 * K), 28, yard ? 34 : 24],
    }[name], a = (turn * Math.PI) / 180, b = (rise * Math.PI) / 180, target = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3()), from = new THREE.Vector3(Math.sin(a) * Math.cos(b), Math.sin(b), Math.cos(a) * Math.cos(b)), probe = camera.clone()
    probe.fov = LENS; probe.updateProjectionMatrix()
    const sees = (d) => { probe.position.copy(target).addScaledVector(from, d); probe.lookAt(target); probe.updateMatrixWorld(); return points.map((p) => p.clone().project(probe)) }
    let far
    for (let round = 0; round < 4; round++) {
      let near = 2; far = 1500
      for (let i = 0; i < 24; i++) { const d = (near + far) / 2; if (sees(d).every((v) => Math.abs(v.x) < 0.95 && Math.abs(v.y) < 0.92 && v.z < 1)) far = d; else near = d } // the closest distance that shows every corner
      const b = new THREE.Box3().setFromPoints(sees(far)), h = far * Math.tan((LENS * Math.PI) / 360) // then put them in the middle of the picture
      target.addScaledVector(new THREE.Vector3().setFromMatrixColumn(probe.matrixWorld, 0), ((b.min.x + b.max.x) / 2) * h * camera.aspect).addScaledVector(new THREE.Vector3().setFromMatrixColumn(probe.matrixWorld, 1), ((b.min.y + b.max.y) / 2) * h)
    }
    return { target, position: target.clone().addScaledVector(from, far) }
  }
  function look(name, atOnce = still.matches) {
    if (name === 'drone' && !atOnce) { if (drone) return look('all'); if (hall) { drone = { flight: createFlight(hall, S.sim.map, pose()), pace: null }; flight = null; view = name; onFly(true); ask() } return }
    if (name === 'drone') return ask()
    view = name
    land()
    if (!name || !hall || !size[0]) return
    const to = place(name)
    if (!arrived) { arrived = true; camera.position.copy(to.target).addScaledVector(to.position.clone().sub(to.target).applyAxisAngle(camera.up, 0.7), 1.7); controls.target.copy(to.target); flight = { from: pose(), to, since: performance.now(), long: ARRIVE } } else if (atOnce && flight) flight.to = to
    else if (atOnce) { flight = null; camera.position.copy(to.position); controls.target.copy(to.target); zoom(LENS); controls.update() } else flight = { from: pose(), to, since: performance.now(), long: FLY }
    ask()
  }
  const pose = () => ({ position: camera.position.clone(), target: controls.target.clone(), fov: camera.fov, roll: lean })
  const zoom = (fov) => { if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix() } }
  const land = () => { if (drone) { const { pace } = drone; drone = null; onFly(false); if (pace) onPace(null) } }
  // What the drone may know: only what the shift says.
  function world() {
    const { u } = S.sim.map, all = S.loading, sign = (t) => S.signs.find((s) => s.title.startsWith(t ? `Truck ${t.id},` : 'Carrier truck')), of = (id) => all.find((t) => t.orders.some((o) => o.id === id))
    const free = hall.trucks.findLastIndex((_, i) => trucks[i].v === 0 && trucks[i].to === 0)
    return {
      on: S.sim.on, shipped: S.kpi.shipped, units: S.kpi.onHand, door: free < 0 ? null : hall.doorX(free),
      people: [...crew].filter(([, c]) => c.now).map(([name, c]) => ({ name, type: c.type, lift: c.lift, orders: c.orders, x: hall.X(c.now.x), z: hall.Z(c.now.y) })),
      order: (id) => { const o = S.orders.find((x) => x.id === id); return o ? { status: o.status, lines: o.lines.length, done: o.lines.filter((l) => l.done >= l.qty).length } : of(id)?.orders.find((x) => x.id === id) },
      truck: (id) => { const t = id === null ? all.find((x) => x.status !== 'gone') : of(id), s = sign(t); return (t || !all.length) && s ? { name: t ? s.title.replace('Truck', 'truck') : 'the carrier truck', leaves: t?.leaves ?? 0, x: hall.X(s.x * u) } : null },
    }
  }
  function steer(seconds) { // the drone holds the camera
    const to = drone.flight.step(seconds, world())
    camera.position.copy(to.position); controls.target.copy(to.target); zoom(to.fov)
    camera.lookAt(controls.target); lean = to.roll; camera.rotateZ(lean)
    if (to.pace !== drone.pace) { drone.pace = to.pace; onPace(to.pace) } // slow beside people, fast while an order waits
    return to.about
  }
  controls.addEventListener('start', () => { flight = null; view = null; land() })
  controls.addEventListener('change', () => ask())
  canvas.addEventListener('wheel', (e) => { controls.enableZoom = e.ctrlKey || e.metaKey }, { capture: true, passive: true }) // a plain scroll moves the page

  // ---- signs are ordinary text laid over the picture
  const point = new THREE.Vector3(), shown = [] // where this picture's place names are, so that none covers another
  function pin(i, x, y, z, title, text, cls = '') {
    const el = tags[i] ??= board.appendChild(document.createElement('div'))
    point.set(x, y, z).project(camera)
    el.hidden = point.z > 1 || Math.abs(point.x) > 0.93 || Math.abs(point.y) > 0.97
    if (el.hidden) return
    const said = `${title}|${text}|${cls}`
    if (el.said !== said) { el.said = said; el.className = `sign ${cls}`; el.replaceChildren(Object.assign(document.createElement('b'), { textContent: title }), ...(text ? [Object.assign(document.createElement('span'), { textContent: text })] : [])); el.box = [el.offsetWidth, el.offsetHeight] }
    let left = ((point.x + 1) / 2) * size[0], top = ((1 - point.y) / 2) * size[1]
    if (!cls) {
      const [w, h] = el.box; left = Math.max(w / 2 + 4, Math.min(size[0] - w / 2 - 4, left))
      for (const o of shown.toSorted((a, b) => a.top - b.top)) if (Math.abs(o.left - left) < (o.w + w) / 2 + 4 && top < o.top + o.h + 4 && o.top < top + h + 4) top = o.top + o.h + 4
      shown.push({ left, top, w, h })
    }
    el.style.transform = `translate(${left}px, ${top}px) translate(-50%, ${cls ? '-130%' : '0'})`
  }

  // Where someone keeps to: close to the shelf they work at, or to the right of the way they walk, so that two can pass.
  function beside(c, walks) {
    const x = hall.X(c.now.x), z = hall.Z(c.now.y)
    if (c.held && c.lift != null && [...crew.values()].slice(0, [...crew.values()].indexOf(c)).some((o) => o.held && o.lift != null && o.x === c.x && o.y === c.y)) return [x - Math.sin(c.heading) * 3.8 * hall.K, z - Math.cos(c.heading) * 3.8 * hall.K] // two for one aisle: queue
    if (c.lift != null || c.slot || c.now.y > S.sim.map.lane - 1) return [x, z]
    return c.rack && !walks ? [x + c.rack.side * 0.5 * hall.K, z] : [x - Math.cos(c.heading) * 0.42 * hall.K, z + Math.sin(c.heading) * 0.42 * hall.K]
  }

  // ---- one picture
  function frame(now) {
    waiting = 0
    if (!hall || !S || !size[0] || !canvas.clientWidth) return
    const passed = Math.min(100, now - before) / 1000; before = now
    let moving = S.sim.on; shown.length = 0
    if (flight) {
      const t = Math.min(1, Math.max(0, now - flight.since) / flight.long), e = ease(t)
      camera.position.lerpVectors(flight.from.position, flight.to.position, e); controls.target.lerpVectors(flight.from.target, flight.to.target, e); zoom(flight.from.fov + (LENS - flight.from.fov) * e)
      if (flight.long === FLY) camera.position.y += Math.sin(Math.PI * e) * flight.from.position.distanceTo(flight.to.position) * 0.12 // up and over
      if (t === 1) flight = null; else moving = true
    }
    let about = ''
    if (drone) { about = steer(passed); moving = true } else { controls.update(); lean = flight ? flight.from.roll * (1 - ease(Math.min(1, (now - flight.since) / flight.long))) : 0; camera.rotateZ(lean) }
    const parked = new Set(hall.lifts), draws = []
    for (const c of crew.values()) {
      const t = still.matches ? 1 : Math.min(1, (now - c.since) / GLIDE), at = along(c.path, t), walks = t < 1 && c.far > 1
      const pace = walks ? Math.min(13, (c.far / 12.5 / GLIDE) * 1000 * (2.4 / hall.K)) : 0
      c.now = at; c.step += pace * passed; c.walk += ((walks ? 1 : 0) - c.walk) * Math.min(1, passed * 10)
      const wanted = walks && (at.dx || at.dy) ? Math.atan2(at.dx, at.dy) : c.rack ? (c.rack.side * Math.PI) / 2 : c.desk ? Math.PI : c.cart && c.lift == null ? c.heading : c.turn
      c.turn += Math.atan2(Math.sin(wanted - c.turn), Math.cos(wanted - c.turn)) * (still.matches ? 1 : Math.min(1, passed * 12))
      if (walks || c.lift != null) c.heading = c.turn
      const busy = c.type !== 'idle' && c.type !== 'break'
      draws.push([c, walks, { turn: c.turn, heading: c.heading, walk: c.walk, step: c.step, time: still.matches ? 0 : now / 1000, state: c.held ? 'idle' : { idle: 'idle', break: 'rest', count: 'count' }[c.type] ?? 'work', orders: c.desk === null ? c.cart : 0, carries: walks && c.lift == null && ['receive', 'putaway', 'refill', 'load'].includes(c.type), rides: c.lift != null, reaches: busy && !walks && !c.held, number: STEPS[c.type] ?? '' }])
      if (t < 1 || c.walk > 0.01) moving = true
    }
    const places = apart(draws.map(([c, walks]) => { const [x, z] = beside(c, walks); return { x, z, heading: c.heading, cart: c.cart > 0 && c.desk === null && c.lift == null, fixed: c.lift != null } }), hall.blocks, hall.K)
    for (const [i, [c, walks, body]] of draws.entries()) {
      const wide = [places[i].x - hall.X(c.now.x), places[i].z - hall.Z(c.now.y)], part = still.matches || !c.off ? 1 : Math.min(1, passed * 8)
      c.off = wide.map((v, k) => (c.off?.[k] ?? v) + (v - (c.off?.[k] ?? v)) * part); if (Math.hypot(wide[0] - c.off[0], wide[1] - c.off[1]) > 0.01) moving = true
      const x = hall.X(c.now.x) + c.off[0], z = hall.Z(c.now.y) + c.off[1]
      c.body.set({ ...body, x, z })
      const lift = hall.lifts[c.lift]
      if (lift) { parked.delete(lift); if (lift.set({ x, z, turn: c.turn, loaded: c.pallet, level: walks ? 0 : c.rack?.level ?? 0, seconds: still.matches ? 9 : passed })) moving = true }
    }
    for (const lift of parked) if (lift.park(passed)) moving = true
    for (const t of trucks) {
      if (t.v !== t.to) { const go = still.matches ? 1 : (passed * 1000) / DRIVE; t.v = t.to > t.v ? Math.min(t.to, t.v + go) : Math.max(t.to, t.v - go); moving = true }
      t.body.set((1 - t.v) ** 2 * 26 * hall.K, Math.min(1, t.v * 2.5))
    }
    const chosen = hall.places.find((p) => p.code === selected)
    hall.outline([...hall.places.filter((p) => p.items.some((b) => S.bins[b.i].counting)).map((p) => [p, 'counting']), ...[...new Set([hover, chosen])].filter(Boolean).map((p) => [p, 'chosen'])])
    const { fog } = hall.scene; fog.near = Math.max(Math.max(hall.W, hall.D) * 4.4, camera.position.distanceTo(controls.target) * 1.5); fog.far = fog.near * 1.36 // the haze starts behind the building, however far away the camera is
    if (dark.matches) film.render(); else renderer.render(hall.scene, camera)
    let n = 0
    const { u, lane } = S.sim.map
    if (drone) return caption(about)
    for (const s of S.signs) pin(n++, hall.X(s.x * u), 0, s.outside ? hall.D / 2 + hall.U(s.y) : hall.Z(lane + s.y * u), s.title, s.text ?? '')
    for (const p of new Set([hover, chosen])) if (p) pin(n++, (p.box.min.x + p.box.max.x) / 2, p.box.max.y, (p.box.min.z + p.box.max.z) / 2, p.items.length > 1 ? `${p.code} to ${p.items.at(-1).code}` : p.code, '', 'bin')
    for (; n < tags.length; n++) tags[n].hidden = true
    if (moving) ask()
  }
  const told = board.appendChild(Object.assign(document.createElement('div'), { className: 'told' }))
  function caption(about) { // in the air there is one line of text instead of the signs
    if (told.textContent !== about) told.textContent = about
    for (const t of tags) t.hidden = true
    ask()
  }
  const ask = () => { waiting ||= requestAnimationFrame(frame) }
  function fit() {
    const w = canvas.clientWidth
    if (!w) return
    size = [w, canvas.clientHeight]; for (const t of tags) t.said = null // signs are smaller on a phone: measure them again
    renderer.setPixelRatio(Math.min(2, devicePixelRatio)); renderer.setSize(...size, false); film.setPixelRatio(Math.min(2, devicePixelRatio)); film.setSize(...size)
    camera.aspect = size[0] / size[1]; camera.updateProjectionMatrix()
    look(view, true)
    ask()
  }
  new ResizeObserver(fit).observe(canvas)
  dark.addEventListener('change', () => { if (hall) { raise(); stock(); ask() } })

  // ---- choosing a bin
  const ray = new THREE.Raycaster(), spot = new THREE.Vector3()
  function under(e) {
    const r = canvas.getBoundingClientRect(); ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), camera)
    let best = null, near = Infinity
    for (const p of hall?.places ?? []) if (ray.ray.intersectBox(p.box, spot)) { const d = spot.distanceTo(camera.position); if (d < near) { near = d; best = p } }
    return best
  }
  let down = null
  canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY] })
  canvas.addEventListener('pointermove', (e) => { if (e.buttons) return; const p = under(e); if (p !== hover) { hover = p; canvas.style.cursor = p ? 'pointer' : 'grab'; ask() } })
  canvas.addEventListener('pointerleave', () => { hover = null; ask() })
  canvas.addEventListener('click', (e) => { if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return; const p = under(e); onPick(p && p.code !== selected ? p.code : null) }) // turning the camera is not a click
  canvas.addEventListener('keydown', (e) => {
    const way = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key]
    if (e.key === 'Escape') return onPick(null)
    if (!way || !hall) return
    e.preventDefault()
    const middle = (p) => [(p.box.min.x + p.box.max.x) / 2, (p.box.min.z + p.box.max.z) / 2], from = hall.places.find((p) => p.code === selected)
    if (!from) return onPick(hall.places[0].code)
    const [fx, fz] = middle(from), cost = (p) => { const [x, z] = middle(p), dx = x - fx, dz = z - fz, ahead = dx * way[0] + dz * way[1]; return ahead > 0.1 ? ahead + 4 * Math.abs(dx * way[1] + dz * way[0]) : Infinity }
    const next = hall.places.reduce((a, b) => (cost(b) < cost(a) ? b : a))
    if (cost(next) < Infinity) onPick(next.code)
  })

  function stock() {
    S.bins.forEach((b, i) => hall.setBin(i, b.qty / b.cap, b.reserved / b.cap))
    hall.setAreas(Object.fromEntries(S.areas.map((a) => [a.code, a.qty]))); hall.setTables(S.sim.site?.tables ?? 0); hall.setYard(S.loading.map((t) => t.pallets), S.sim.workers.some((w) => w.type === 'wrap'))
  }
  let built = '', opened = 0
  const layout = () => `${S.sim.cfg?.doors ?? 2} ${S.sim.cfg?.tables ?? 3} ${S.sim.cfg?.forklifts ?? 2} ${S.sim.cfg?.carriers ?? 3}`
  function update(state, chosen, signs) { // signs: [{ x, y, title, text }], placed from the cross aisle, or from the doors if outside
    S = { ...state, signs, chosen }; selected = chosen
    if (!hall) return
    const { workers, site, map: { u, lane } } = S.sim, spots = hall.desks.map((d) => ({ x: (d.x + hall.W / 2) * 12.5, y: (d.z + hall.D / 2) * 12.5, gap: d.gap * 12.5 })), ways = [roundTables(waysOf(S.sim.map), spots), waysOf(S.sim.map, true)], now = performance.now()
    if (built !== layout()) { raise(); built = layout() }
    stock()
    for (const [name, c] of crew) if (!workers.some((w) => w.name === name)) { c.body.remove(); crew.delete(name) }
    const depth = lane + (S.sim.map.yard?.front ?? 165) * u, gap = 11 * hall.K, [px, py] = placesOf(S.sim.map).PACK
    for (const [i, w] of workers.entries()) {
      const c = crew.get(w.name), front = w.y > lane + 20 * u, way = ways[w.lift === null ? 0 : 1], line = [way.lane, way.rear].find((y) => Math.abs(w.y - y) < 1), queues = w.held && line !== undefined // at the end of an aisle or a gate: to one side, so whoever comes out can pass
      const packs = w.type === 'pack' && Math.abs(w.x - px * u) < 100 * u && Math.abs(w.y - lane - py * u) < 30 * u // whoever packs stands at a table of their own
      const rests = w.type === 'idle' || w.type === 'break', keepOut = (p) => (rests ? outOfCage(S.sim.map, p, gap / 2) : p)
      if (c && c.x === w.x && c.y === w.y && !(queues && !c.held) && packs === (c.desk !== null) && !(rests && c.slot && keepOut(c.slot) !== c.slot)) { Object.assign(c, { type: w.type, held: w.held, cart: w.cart, orders: w.orders, pallet: w.pallet, lift: w.lift, rack: w.rack }); continue }
      const used = [...crew].filter(([n]) => n !== w.name).map(([, o]) => o.desk), free = spots.findIndex((_, k) => !used.includes(k)), desk = packs && free >= 0 ? free : null
      const taken = [...hall.stations, ...spots, ...[...crew].filter(([n, o]) => n !== w.name && o.slot).map(([, o]) => o.slot)]
      const slot = desk !== null ? spots[desk] : queues ? freeSpot({ x: w.x - 26, y: line }, taken, w.lift === null ? gap : gap * 1.6, (p) => ({ x: Math.min(w.x - 20, p.x), y: Math.min(line + 5, Math.max(line - 5, p.y)) })) : front ? freeSpot(w, taken, gap, (p) => keepOut({ x: p.x, y: Math.min(depth - 6 * u, Math.max(lane + 46 * u, p.y)) })) : null
      const to = slot ?? { x: w.x, y: w.y }, from = c?.now ?? to, path = walkway(from, to, way)
      crew.set(w.name, { body: c?.body ?? hall.addPerson(), step: c?.step ?? 0, walk: c?.walk ?? 0, turn: c?.turn ?? i, heading: c?.heading ?? 0, off: c?.off, desk, x: w.x, y: w.y, type: w.type, held: w.held, cart: w.cart, orders: w.orders, pallet: w.pallet, lift: w.lift, rack: w.rack, slot, now: from, path, far: span(path), since: now })
    }
    trucks.forEach((t, i) => { t.to = i < hall.trucks.length ? (i < (site?.doors ?? 0) ? 1 : 0) : carrierHere(i - hall.trucks.length) })
    ask()
  }
  return {
    async build(state) { // a different building
      const turn = ++opened
      S = { ...state, signs: S?.signs ?? [], chosen: S?.chosen ?? null }; hall?.dispose(); hall = null
      art ??= await loadArt((p) => `/${p}`)
      await Promise.all([ready, document.fonts.load("600 20px 'IBM Plex Sans'")])
      if (turn !== opened) return // another building came in the meantime
      crew.clear(); trucks = []; hover = null; view ??= 'all'
      raise(); built = layout(); fit(); update(S, S.chosen, S.signs)
    },
    update,
    view: look,
  }
}
