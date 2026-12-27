import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { houseOf, seedBulk } from './bulk.mjs'
import { openWms, WmsError } from './wms.mjs'
import { HOUSE } from './public/settings.js'
import { compareDay, createSim, departures, planCrew, planMix, planToday, planTrouble, seed, settings } from './demo.mjs'
import { checkFiles, openDay, seedDay, summary } from './yours.mjs'

const FILES = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], ...Object.fromEntries(['floor3d.js', 'drone.js', 'warehouse3d.js', 'figures3d.js', 'paths.js', ...['three.module.js', 'three.core.js', 'OrbitControls.js', 'RoomEnvironment.js', 'EffectComposer.js', 'RenderPass.js', 'UnrealBloomPass.js', 'OutputPass.js', 'ShaderPass.js', 'MaskPass.js', 'Pass.js', 'CopyShader.js', 'LuminosityHighPassShader.js', 'OutputShader.js'].map((f) => `vendor/${f}`)].map((f) => [`/${f}`, [f, 'text/javascript']])), '/settings.js': ['settings.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'],
  ...Object.fromEntries(['concrete', 'cardboard', 'worker-work', 'worker-idle', 'worker-rest', 'worker-count', 'head-0', 'head-1', 'head-2', 'truck-side', 'truck-front'].map((n) => [`/art/${n}.jpg`, [`art/${n}.jpg`, 'image/jpeg']])),
  '/logo.svg': ['logo.svg', 'image/svg+xml'], ...Object.fromEntries(['orders', 'deliveries', 'stock'].map((n) => [`/sample/${n}.csv`, [`../sample/${n}.csv`, 'text/csv']])), ...Object.fromEntries([400, 500, 600].map((w) => [`/plex-${w}.woff2`, [`plex-${w}.woff2`, 'font/woff2']])) }

const fail = (message) => { throw new WmsError(message) }
const MAX_BODY = 1e5, MAX_FILES = 1e8 // characters

// file: the demo warehouse. yours: your checked files, kept apart from it.
export function createApp(file, yours) {
  const wms = openWms(file)
  if (!wms.db.prepare('SELECT 1 FROM users').get()) seed(wms)
  const sim = createSim(wms), demo = { wms, sim, real: null }
  let now = demo, planning = false, data = yours && existsSync(yours) ? JSON.parse(readFileSync(yours, 'utf8')) : null
  const alone = async (work) => {
    if (planning) throw new WmsError('Still working on the last one. Try again in a moment')
    planning = true
    try { return await work() } finally { planning = false }
  }
  const use = (next) => { now.sim.pause(); now = next }
  // A real day always starts from its own opening stock, so every replay is comparable.
  // With cfg, the start is tried on the new day first, so a refused one leaves the old day alone.
  const replay = (real, cfg) => { const w = openWms(); seedDay(w, real); const sim = createSim(w, undefined, real); if (cfg) sim.start(cfg); use({ wms: w, sim, real }) }
  // The building you can shape. It is kept until the app stops, and never touches the demo's file.
  let bulk = null
  const shapeOf = (cfg) => Object.fromEntries(Object.keys(HOUSE).map((k) => [k, cfg[k]]))
  const openBulk = (cfg = settings()) => { const w = openWms(); seedBulk(w, cfg); return { wms: w, sim: createSim(w, undefined, null, houseOf(cfg)), real: null, bulk: true, cfg, house: shapeOf(cfg) } }
  const fresh = (cfg) => { if (now.bulk) return use(bulk = openBulk(cfg ?? now.cfg)); if (now.real) return replay(now.real, cfg); sim.reset(); wms.wipe(); seed(wms) }
  const keep = (next) => {
    if (yours && next) { writeFileSync(`${yours}.new`, JSON.stringify(next), { mode: 0o600 }); renameSync(`${yours}.new`, yours) }
    if (yours && !next) rmSync(yours, { force: true })
    data = next
  }

  const posts = {
    '/api/act': (b) => now.wms.act(b.user, b.name, b.payload, b.key),
    '/api/sim': (b) => {
      if (b.do === 'start') { const cfg = settings(b.cfg); if (b.fresh || now.real || (now.bulk && JSON.stringify(now.house) !== JSON.stringify(shapeOf(cfg)))) { if (now.bulk) departures(cfg); fresh(cfg) } now.sim.start(b.cfg) }
      if (b.do === 'start' || b.do === 'run') now.sim.run(b.pace)
      if (b.do === 'pause') now.sim.pause()
      return now.sim.view()
    },
    '/api/plan': (b) => alone(() => planCrew(b, now.real, now.bulk)),
    '/api/mix': (b) => alone(() => planMix(b, now.real, now.bulk)),
    '/api/today': (b) => alone(() => planToday(b, now.real, now.bulk)),
    '/api/trouble': (b) => alone(() => planTrouble(b, now.real, now.bulk)),
    '/api/compare': async (b) => {
      const files = data, result = await alone(() => compareDay(b.cfg, now.real, b.actual))
      if (data === files) keep({ ...data, actual: { ...data.actual, [result.day]: { ...b.actual, crew: result.crew } } })
      return result
    },
    '/api/reset': () => { fresh(); return {} },
    '/api/files': (b) => { const next = checkFiles(b); keep({ ...next, setup: data?.setup }); if (now.real) posts['/api/demo']({ bulk: true }); return summary(data) },
    '/api/day': (b) => { replay(openDay(data ?? fail('Load your files first'), b)); keep({ ...data, setup: b }); return {} },
    '/api/demo': (b) => { use(!b.bulk ? demo : b.cfg ? (bulk = openBulk(settings(b.cfg))) : (bulk ??= openBulk())); return {} },
    '/api/forget': () => { if (now.real) posts['/api/demo']({ bulk: true }); keep(null); return {} },
  }
  async function body(req, max) {
    let s = ''
    req.setEncoding('utf8') // a letter can be split over two chunks
    for await (const c of req) if ((s += c).length > max) throw new WmsError('Request is too large')
    try { return Object(JSON.parse(s)) } catch { throw new WmsError('Bad request') }
  }

  const server = createServer(async (req, res) => {
    const send = (status, data) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data))
    try {
      // Local only: refuse other host names and cross-site posts.
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')) return send(403, { error: 'Local use only' })
      const url = new URL(req.url, 'http://localhost')
      if (req.method === 'POST' && Object.hasOwn(posts, url.pathname)) {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(415, { error: 'Send JSON' })
        return send(200, await posts[url.pathname](await body(req, url.pathname === '/api/files' ? MAX_FILES : MAX_BODY)))
      }
      if (req.method !== 'GET') return send(405, { error: 'Not allowed' })
      if (url.pathname === '/api/state') return send(200, { ...now.wms.state(), sim: now.sim.view(), house: now.house })
      if (url.pathname === '/api/audit') return send(200, now.wms.audit())
      if (url.pathname === '/api/data') return send(200, summary(data))
      if (url.pathname === '/api/ledger') return send(200, now.wms.ledger(url.searchParams.get('sku') ?? ''))
      if (!Object.hasOwn(FILES, url.pathname)) return send(404, { error: 'Not found' })
      const [name, type] = FILES[url.pathname]
      res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' }).end(readFileSync(new URL(`public/${name}`, import.meta.url)))
    } catch (e) {
      if (e instanceof WmsError) return send(400, { error: e.message })
      console.error(e)
      send(500, { error: 'Something went wrong. Check the server log' })
    }
  })
  return { server, wms, sim, open: posts['/api/demo'] }
}

if (import.meta.main) {
  const dir = new URL('data/', import.meta.url)
  mkdirSync(dir, { recursive: true })
  const port = Number(process.env.PORT) || 4300
  const { server, open } = createApp(fileURLToPath(new URL('wms.sqlite', dir)), fileURLToPath(new URL('yours.json', dir)))
  open({ bulk: true })
  server.listen(port, '127.0.0.1', () => console.log(`BOXY WMS: http://localhost:${port}`))
}
