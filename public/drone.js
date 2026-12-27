// The drone: it flies in acts and follows one real order from the shelf to its truck. Each act says where the camera wants to be; the camera chases that, fast over a distance and slow when near.
import * as THREE from 'three'

const GAP = 0.8 // metres the drone keeps from a rack, less in a narrow aisle
const TURN = 0.8, BANK = 0.24, MAX_BANK = 0.14 // radians a second it may turn, and how far the picture leans into it
const STEP = 1 / 60
const SLOW = 10, STEADY = 60, FAST = 960 // simulated seconds a second: close to people, at the packing tables, and while an order only waits
const V = (x, y, z) => new THREE.Vector3(x, y, z)

// A spring without overshoot. Returns the next value and changes speed.v.
function chase(now, goal, speed, smooth, limit = Infinity) {
  const w = 2 / smooth, x = w * STEP, fade = 1 / (1 + x + 0.48 * x * x + 0.235 * x ** 3), off = now.clone().sub(goal).clampLength(0, limit * smooth), aim = now.clone().sub(off)
  const push = speed.v.clone().addScaledVector(off, w).multiplyScalar(STEP)
  speed.v.addScaledVector(push, -w).multiplyScalar(fade)
  return aim.add(off.add(push).multiplyScalar(fade))
}

// hall: the building. from: where the camera is now. step(seconds, world) gives the next picture.
// world: { on, people: [{ name, type, lift, orders, x, z }], order: (id) => { status, done, lines }, truck: (id) => { name, x, waits }, door: x of a free dock door or null, shipped, units }
export function createFlight({ W, D, K: size, laneZ, U, X, places, doorH = 0 }, { u, yard }, from) {
  const K = Math.min(2.1, 1.12 + W / 100) // the camera keeps its distance by the size of the hall, not of the people
  const top = Math.max(...places.map((p) => p.box.max.y)), far = Math.max(W, D), front = D / 2, head = 2.7 * K
  const sides = [...new Set(places.map((p) => p.box.min.x))].sort((a, b) => a - b), ends = [...new Set(places.map((p) => p.box.max.x))].sort((a, b) => a - b)
  const aisles = ends.slice(0, -1).map((x) => { const next = sides.find((s) => s > x + 0.01); return { x: (x + next) / 2, room: next - x } }).filter((g) => g.room > 1.4), widest = aisles.reduce((a, b) => (b.room > a.room ? b : a), { x: 0, room: 2 })
  const keep = Math.min(GAP, Math.min(...aisles.map((g) => g.room), 9) / 2 - 0.15), inRack = (p) => places.some(({ box: b }) => p.y < b.max.y + GAP && p.x > b.min.x - keep && p.x < b.max.x + keep && p.z > b.min.z - keep && p.z < b.max.z + keep)
  const back = Math.min(...places.map((p) => p.box.min.z)), pack = X((yard ? 820 : 800) * u), bench = laneZ + U(40)

  let eye = from.position.clone(), look = from.target.clone(), fov = from.fov, roll = from.roll, way = look.clone().sub(eye).normalize(), rate = 0, over = 0
  const speed = { v: V(0, 0, 0) }, turn = { v: V(0, 0, 0) }
  let act = -1, time = 0, subject = null, order = null, since = null, doorX = null, lost = 0, side = 0, said = ''

  // Behind and above someone: along their aisle while they are between racks, slowly round them in the open.
  function behind(p, w) {
    if (p.z < laneZ - 1) {
      const aisle = aisles.reduce((a, b) => (Math.abs(b.x - p.x) < Math.abs(a.x - p.x) ? b : a), widest)
      return { eye: V(aisle.x, p.lift === null ? head * 1.15 : head * 1.5, Math.min(p.z + 6.5 * K, front - 2)), look: V(p.x, size, p.z), fov: 44 }
    }
    side += STEP * 0.12
    const a = Math.sin(side) * 0.7
    return { eye: V(THREE.MathUtils.clamp(p.x + Math.sin(a) * 7 * K, -W / 2 + 1.5, W / 2 - 1.5), head * 1.25, Math.min(p.z + Math.cos(a) * 7 * K, front - 1.5)), look: V(p.x, size, p.z), fov: 42 }
  }
  const find = (w) => w.people.find((p) => p.name === subject), near = (goal, d) => eye.distanceTo(goal) < d
  const JOBS = { refill: 'refilling a pick shelf', receive: 'unloading a truck', putaway: 'putting a pallet away', pick: 'fetching a full pallet', load: 'loading a truck', wrap: 'taking a pallet to be wrapped', count: 'counting' }
  const whole = (w) => `Whole floor: ${w.shipped.toLocaleString('en-US')} orders shipped`
  const stage = (w) => { // what is true of the order right now
    const o = w.order(order), t = w.truck(order)
    if (!o) return said
    if (o.status === 'picking') return `Order ${order}: picking, ${o.done} of ${o.lines} ${o.lines === 1 ? 'item' : 'items'} done`
    if (o.status === 'picked') return `Order ${order}: picked, ${w.people.some((p) => p.orders.includes(order)) ? 'still on the cart' : 'on its way through packing'}`
    if (o.status === 'packed') return `Order ${order}: packed, waiting for ${t ? t.name : 'a truck with space'}`
    return o.status === 'shipped' ? `Order ${order}: on ${t ? t.name : 'its truck'}` : `Order ${order}: ${o.status}`
  }

  // The cart to follow: with enough left to see, and with the order that leaves first, so the flight can end at its truck.
  function picker(w) {
    const left = (id) => { const o = w.order(id); return o?.status === 'picking' ? o.lines - o.done : 0 }
    const list = w.people.filter((p) => p.lift === null).flatMap((p) => p.orders.map((id) => ({ name: p.name, id, own: left(id), leaves: w.truck(id)?.leaves ?? Infinity, all: p.orders.reduce((a, x) => a + left(x), 0) })))
    return list.filter((x) => x.own).sort((a, b) => (b.all >= 3) - (a.all >= 3) || (a.leaves === b.leaves ? b.all - a.all || b.own - a.own : a.leaves - b.leaves))[0]
  }

  // begin: false leaves the act out. aim: where to be, what to look at, how wide. over: when to go on. speed: the spring's seconds and the top speed in metres a second.
  const ACTS = [
    { aim: (t) => { const a = 0.62 - t * 0.05; return { eye: V(Math.sin(a) * far * 0.85, far * 0.66, front * 0.5 + Math.cos(a) * far * 0.8), look: V(0, 0, D * 0.08), fov: 34 } }, over: (t) => t > 5.5, smooth: 1.7, say: whole },
    { begin: (w) => { doorX = doorH > 2.7 * K ? w.door : null }, pace: SLOW, aim: () => ({ eye: V(doorX ?? pack - U(200), doorX === null ? top + 3.5 * K : (2.1 * K + doorH) / 2, front + 9 * K), look: V(doorX ?? pack - U(200), 1.6 * K, laneZ), fov: 50 }), over: (t, w, goal) => near(goal.eye, 2.2) || t > 6, smooth: 1, limit: 34, say: whole },
    { pace: SLOW, aim: () => ({ eye: V(doorX ?? pack - U(200), doorX === null ? head * 1.6 : (2.1 * K + doorH) / 2, laneZ + U(70)), look: V(doorX ?? pack - U(200), 1.8 * K, laneZ - 6), fov: 58 }), over: (t, w, goal) => near(goal.eye, 3) || t > 5, smooth: 1, limit: 26, say: (w) => `Through the ${doorX === null ? 'front' : 'dock door'}: ${w.units.toLocaleString('en-US')} units in the building` },
    { // a forklift at work
      begin: (w) => { subject = w.people.find((p) => p.lift !== null && JOBS[p.type])?.name; return !!subject }, pace: SLOW,
      aim: (t, w) => { const p = find(w); return p ? behind(p, w) : null }, over: (t, w) => { const p = find(w); lost = p && p.lift !== null && JOBS[p.type] ? 0 : lost + STEP; return t > 11 || lost > 0.8 }, smooth: 0.85, limit: 30,
      say: (w) => { const p = find(w); return p && JOBS[p.type] ? `Forklift: ${JOBS[p.type]}` : said },
    },
    { // a lookout over the racks until somebody has a cart worth following
      begin: (w) => w.on && !(picker(w)?.all >= 3), aim: (t) => ({ eye: V(W * 0.12 + t * 0.4, top + 2.5 * K, laneZ + 6 * K), look: V(0, 0, laneZ - D * 0.2), fov: 46 }), over: (t, w) => t > 12 || (t > 2 && picker(w)?.all >= 3), smooth: 1.3, limit: 26,
      say: (w) => `Racks: ${w.units.toLocaleString('en-US')} units in the building`,
    },
    { // one order, with whoever picks it
      begin(w) {
        const best = picker(w)
        order = best?.id ?? null; subject = best?.name; since = null; return order !== null
      }, pace: SLOW, smooth: 0.8, limit: 28,
      aim: (t, w) => { const p = find(w); return p ? behind(p, w) : null }, over: (t, w) => { lost = find(w)?.orders.includes(order) ? 0 : lost + STEP; if (since === null && w.order(order)?.status !== 'picking') since = t; return t > 45 || lost > 0.4 || (since !== null && t > since + 6) }, say: stage,
    },
    // nobody to follow: a low run down the widest aisle, and up at its end
    { begin: () => order === null, aim: () => ({ eye: V(widest.x, head, laneZ + U(35)), look: V(widest.x, head * 0.8, back), fov: 50 }), over: (t, w, goal) => near(goal.eye, 1.5) || t > 6, smooth: 1, limit: 26, say: (w) => `Racks: ${w.units.toLocaleString('en-US')} units in the building` },
    { begin: () => order === null, aim: () => ({ eye: V(widest.x, head, back + (laneZ - back) * 0.2), look: V(widest.x, head * 0.7, back - D * 0.2), fov: 58 }), over: (t, w, goal) => near(goal.eye, 1.5) || t > 7, smooth: 1.3, limit: 14, say: (w) => `Racks: ${w.units.toLocaleString('en-US')} units in the building` },
    { // packing: hold still and let the people move
      begin: () => { since = null }, pace: STEADY, aim: (t) => ({ eye: V(pack - U(120) + t * 0.12 * K, head * 1.2, bench + 6.5 * K), look: V(pack, 0.8 * K, bench), fov: 40 }), smooth: 1.3, limit: 26,
      over: (t, w) => { if (order === null) return t > 7; if (since === null && ['packed', 'shipped'].includes(w.order(order)?.status)) since = t; return t > 24 || (t > 5 && since !== null && t > since + 2) }, say: (w) => (order === null ? 'Packing' : stage(w)),
    },
    { // its truck, in time-lapse until it is loaded
      begin: () => { since = null }, pace: () => (order === null ? null : since === null ? FAST : SLOW), smooth: 1.4, limit: 26,
      aim: (t, w) => { const x = (order !== null && w.truck(order)?.x) || w.truck(null)?.x || pack; return { eye: V(THREE.MathUtils.clamp(x - 6 * K + t * 0.15 * K, -W / 2 + 1.5, W / 2 - 1.5), head * 1.7, front - 10.5 * K), look: V(x, 1.2 * K, front - K), fov: 42 } },
      over: (t, w) => { if (order === null) return t > 6; if (since === null && w.order(order)?.status === 'shipped') since = t; return t > 20 || (t > 5 && since !== null && t > since + 3) }, say: (w) => (order === null ? 'Trucks' : stage(w)),
    },
    { aim: (t) => ({ eye: V(-W * 0.2 - t * 0.5, top + far * 0.55, front * 0.9 + far * 0.25), look: V(0, 0, 0), fov: 38 }), over: (t) => t > 6, smooth: 1.9, say: whole },
  ]

  function next(w) {
    do { act = (act + 1) % ACTS.length; if (act === 0) order = null } while (ACTS[act].begin?.(w) === false)
    time = 0; lost = 0
  }
  // One small step. A step into a rack slides along it, and the drone climbs until the way is free.
  function fly(goal, a) {
    const old = eye, aim = goal.eye.clone()
    if (over > 0) { over -= STEP; aim.y = Math.max(aim.y, top + 2 * GAP) }
    const to = chase(eye, aim, speed, a.smooth, a.limit)
    if (!inRack(to)) { eye = to; return }
    if (!inRack(V(to.x, old.y, to.z))) { eye = V(to.x, old.y, to.z); speed.v.y = 0; return } // above a rack: stay up until the aisle
    over = 0.7
    const slide = [V(old.x, to.y, to.z), V(to.x, to.y, old.z), V(old.x, to.y, old.z)].find((p) => !inRack(p))
    if (slide) { if (slide.x === old.x) speed.v.x *= 0.9; if (slide.z === old.z) speed.v.z *= 0.9; eye = slide } else eye = V(old.x, old.y + STEP * 3, old.z)
  }

  let last = null
  return {
    get time() { return time }, get act() { return act },
    step(seconds, w) {
      if (act < 0) next(w)
      for (let n = Math.max(1, Math.round(seconds / STEP)); n > 0; n--) {
        time += STEP
        const a = ACTS[act], goal = a.aim(time, w) ?? last
        last = goal
        fly(goal, a)
        look = chase(look, goal.look, turn, a.smooth * 0.55)
        const want = look.clone().sub(eye).normalize(), angle = way.angleTo(want), room = Math.min(TURN, angle * 2.4)
        rate += THREE.MathUtils.clamp(room - rate, -STEP * 2.4, STEP * 1.6)
        const yaw = Math.atan2(way.x, way.z)
        if (angle > 1e-5) way.applyAxisAngle(way.clone().cross(want).normalize(), Math.min(angle, rate * STEP))
        const spun = Math.atan2(way.x, way.z) - yaw
        roll += (THREE.MathUtils.clamp((Math.atan2(Math.sin(spun), Math.cos(spun)) / STEP) * BANK, -MAX_BANK, MAX_BANK) - roll) * STEP * 2
        fov += (goal.fov - fov) * STEP * 1.1
        said = a.say(w)
        if (a.over(time, w, goal)) next(w)
      }
      return { position: eye, target: eye.clone().addScaledVector(way, Math.max(4, look.distanceTo(eye))), fov, roll, about: said, pace: (w.on && (ACTS[act].pace?.call ? ACTS[act].pace() : ACTS[act].pace)) || null }
    },
  }
}
