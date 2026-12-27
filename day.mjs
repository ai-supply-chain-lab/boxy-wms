// Runs simulated shifts in their own thread, each on its own copy of the warehouse.
import { parentPort } from 'node:worker_threads'
import { openWms } from './wms.mjs'
import { houseOf, seedBulk } from './bulk.mjs'
import { createSim, seed } from './demo.mjs'
import { seedDay } from './yours.mjs'

parentPort.on('message', ({ day, real, bulk, cfg }) => {
  const wms = openWms()
  real ? seedDay(wms, real) : bulk ? seedBulk(wms, cfg) : seed(wms)
  const sim = createSim(wms, day, real, bulk ? houseOf(cfg) : null)
  sim.start(cfg)
  sim.advance(cfg.hours * 3600)
  // Orders nobody could start although every unit is in the building: they wait for a refill, not for a delivery.
  const inHouse = wms.db.prepare(`SELECT count(*) n FROM orders o WHERE o.kind = 'out' AND o.status = 'new' AND NOT EXISTS (SELECT 1 FROM lines l WHERE l.order_id = o.id
    AND l.qty > (SELECT coalesce(sum(s.qty - s.reserved),0) FROM stock s JOIN bins b ON b.code = s.bin WHERE s.sku = l.sku AND b.type IN ('rack','bulk')))`).get().n
  const noStock = wms.db.prepare(`SELECT count(DISTINCT o.id) n FROM orders o JOIN lines l ON l.order_id = o.id WHERE o.kind = 'out' AND o.status = 'new'
    AND l.qty > (SELECT coalesce(sum(s.qty - s.reserved),0) FROM stock s JOIN bins b ON b.code = s.bin WHERE s.sku = l.sku AND b.type = 'rack')`).get().n
  parentPort.postMessage({ ...sim.result(), noStock, inHouse })
  wms.db.close()
})
