// Records real moments from the simulator for the video. The day is the made-up sample day of March 5, the one in the LinkedIn carousel.
import { readFileSync, writeFileSync } from 'node:fs'
import { createSim } from '../demo.mjs'
import { DEFAULTS } from '../public/settings.js'
import { openWms } from '../wms.mjs'
import { checkFiles, openDay, seedDay } from '../yours.mjs'

const SEED = 11, at = (h, m = 0, s = 0) => (h - 7) * 3600 + m * 60 + s // the shift opens at 07:00
const csv = (name) => readFileSync(new URL(`../sample/${name}.csv`, import.meta.url), 'utf8')
const real = openDay(checkFiles({ orders: csv('orders'), deliveries: csv('deliveries'), stock: csv('stock') }), { aisles: 6, bays: 12, levels: 2, cap: 60, bay: 2.7, gap: 5, opens: '07:00', day: '2026-03-05' })
function start(cfg) { const wms = openWms(); seedDay(wms, real); const sim = createSim(wms, SEED, real); sim.start({ ...DEFAULTS, ...cfg }); return { wms, sim, clock: 0 } }
const goTo = (run, t) => { if (t > run.clock) run.sim.advance(t - run.clock); run.clock = t }
const people = (run) => run.sim.view().workers.map((w) => [+w.x.toFixed(1), +w.y.toFixed(1), w.type, w.cart, w.rack?.side ?? 0])
const stock = (run) => run.wms.state().bins.map((b) => [b.qty, b.reserved])
const areas = (run) => Object.fromEntries(run.wms.state().areas.map((a) => [a.code, a.qty]))
const shipped = (run) => run.sim.view().result.shipped
const scene = (run) => ({ stock: stock(run), areas: areas(run), site: run.sim.view().site, shipped: shipped(run) })

// A short stretch in one-second steps.
function moment(cfg, from, seconds) {
  const run = start(cfg); goTo(run, from)
  const first = scene(run), steps = [people(run)]
  for (let s = 1; s <= seconds; s++) { goTo(run, from + s); steps.push(people(run)) }
  return { from, ...first, steps }
}
// The whole day: people and stock every 15 minutes, orders shipped every 5.
function day(crew) {
  const run = start({ crew }), keys = [], count = []
  for (let t = 0; t <= at(14, 30); t += 300) { goTo(run, t); count.push(t ? shipped(run) : 0); if (t % 900 === 0) keys.push({ people: people(run), stock: stock(run), areas: areas(run), tables: run.sim.view().site.tables }) }
  return { crew, count, keys }
}
const base = start({ crew: 12 }), out = {
  map: base.sim.view().map, bins: base.wms.state().bins.map(({ code, x, y, cap }) => ({ code, x, y, cap })),
  hero: moment({ crew: 12 }, at(7, 48), 40), wait: moment({ crew: 12 }, at(10, 20), 30), last: moment({ crew: 6 }, at(14, 29, 30), 40), later: moment({ crew: 6, cutoff: 0 }, at(14, 40), 40),
  days: [day(6), day(12)], end: { six: 0, later: 0 },
}
for (const [key, cutoff] of [['six', 30], ['later', 0]]) { const runs = [11, 22, 33].map((seed) => { const wms = openWms(); seedDay(wms, real); const sim = createSim(wms, seed, real); sim.start({ ...DEFAULTS, crew: 6, cutoff }); sim.advance(1e6); return sim.result().shipped }); out.end[key] = runs }
writeFileSync(new URL('src/day.json', import.meta.url), JSON.stringify(out))
const idle = (m) => m.steps[0].filter((p) => p[2] === 'idle').length, on = (c, t) => out.days[c].count[t / 300]
process.stdout.write(`${JSON.stringify({ end: out.end, waiting: idle(out.wait), hero: out.hero.steps[0].map((p) => p[2]), last: out.last.steps[0].map((p) => p[2]), later: out.later.steps.map((s) => s.map((p) => p[2][0]).join('')).filter((_, i) => i % 8 === 0), at9: [on(0, 7200), on(1, 7200)], at1240: [on(0, 20400), on(1, 20400)], last14: [on(0, 27000), on(1, 27000)] })}\n`)
