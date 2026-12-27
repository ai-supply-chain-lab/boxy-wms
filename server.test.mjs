import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { get } from 'node:http'
import { createApp } from './server.mjs'
import { HOUSE } from './public/settings.js'

async function serve(work, yours) {
  const { server } = createApp(undefined, yours)
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const port = server.address().port, url = `http://127.0.0.1:${port}`
  const post = async (path, body) => { const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() } }
  const state = async () => (await fetch(`${url}/api/state`)).json()
  try { await work({ post, state, port }) } finally { await post('/api/sim', { do: 'pause' }); server.close() }
}

test('a reset keeps the shelf size and refill level the building was built with', () => serve(async ({ post, state }) => {
  const cfg = { shelf: 60, refillAt: 20 }
  await post('/api/demo', { bulk: true, cfg })
  const built = (await state()).bins
  await post('/api/reset', {})
  const after = await state()
  assert.deepEqual(after.bins, built)
  assert.deepEqual(Object.keys(after.house), Object.keys(HOUSE))
}))

test('refused settings leave the shift and the building as they were', () => serve(async ({ post, state }) => {
  await post('/api/demo', { bulk: true })
  await post('/api/sim', { do: 'start', cfg: {}, pace: 240 }); await post('/api/sim', { do: 'pause' })
  const before = await state()
  for (const more of [{ fresh: true, cfg: { carriers: 6, between: 240 } }, { cfg: { carriers: 6, between: 240, pickAisles: 4 } }]) {
    assert.equal((await post('/api/sim', { do: 'start', pace: 240, ...more })).status, 400)
    assert.deepEqual(await state(), before)
  }
}))

test('a refused start leaves a replayed day as it was', () => serve(async ({ post, state }) => {
  await post('/api/files', { orders: 'Order,Date,Product,Quantity\n1,2026-03-02 23:00,A1,2' })
  await post('/api/day', { aisles: 2, bays: 5, levels: 1, cap: 60, bay: 2.7, gap: 5, opens: '22:00', day: '2026-03-02' })
  assert.equal((await post('/api/sim', { do: 'start', cfg: { hours: 2 }, pace: 240 })).status, 200)
  await post('/api/sim', { do: 'pause' })
  const before = await state()
  assert.equal((await post('/api/sim', { do: 'start', cfg: { hours: 8 }, pace: 240 })).status, 400)
  assert.deepEqual(await state(), before)
}))

test('another host name is refused', () => serve(async ({ port }) => {
  const status = await new Promise((done, lost) => get({ host: '127.0.0.1', port, path: '/api/state', headers: { host: 'evil.example' } }, (r) => { r.resume(); done(r.statusCode) }).on('error', lost))
  assert.equal(status, 403)
}))

test('a number below its minimum is refused with a message, not a database error', () => serve(async ({ post }) => {
  const { status, data } = await post('/api/act', { user: 'Sam', name: 'createOrder', payload: { kind: 'out', party: 'X', lines: [{ sku: 'P100', qty: 0 }] }, key: 'k1' })
  assert.deepEqual([status, data.error], [400, 'Quantity must be a whole number, 1 or more'])
}))
