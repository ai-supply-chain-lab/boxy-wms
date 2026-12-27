// Writes the made-up sample files. Run it again and you get exactly the same ones: node sample/make.mjs
import { writeFileSync } from 'node:fs'

let s = 4242
const random = () => (s = (s * 16807) % 2147483647) / 2147483647, between = (a, b) => a + Math.floor(random() * (b - a + 1))
const DAYS = { '2026-03-02': 280, '2026-03-03': 310, '2026-03-04': 260, '2026-03-05': 420, '2026-03-06': 340 }, PRODUCTS = 160
const sku = (i) => `SKU-${String(i + 1).padStart(4, '0')}`
const rank = Array.from({ length: PRODUCTS }, (_, i) => [random(), i]).sort((a, b) => a[0] - b[0]).map((r) => r[1])
const popular = () => rank[Math.floor(PRODUCTS * random() ** 2.6)] // a few products get most of the lines
const clock = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
const write = (name, rows) => writeFileSync(new URL(name, import.meta.url), rows.map((r) => r.join(',')).join('\n') + '\n')

const orders = [], deliveries = [], sold = Array(PRODUCTS).fill(0), arriving = Array(PRODUCTS).fill(0)
let order = 50001, delivery = 9001
for (const [day, n] of Object.entries(DAYS)) {
  // Orders come in from 05:30 to 15:30, most of them in the morning.
  for (const min of Array.from({ length: n }, () => 330 + Math.floor(600 * random() ** 1.4)).sort((a, b) => a - b)) {
    for (const p of new Set(Array.from({ length: between(1, 5) }, popular))) { const qty = between(1, 6); sold[p] += qty; orders.push([order, day, clock(min), sku(p), qty]) }
    order++
  }
  for (const min of [435, 560, 700]) {
    for (const p of new Set(Array.from({ length: 12 }, popular))) { const qty = 12 * between(2, 6); arriving[p] += qty; deliveries.push([`D-${delivery}`, day, clock(min), sku(p), qty]) }
    delivery++
  }
}
write('orders.csv', [['Order', 'Date', 'Time', 'Product', 'Quantity'], ...orders])
write('deliveries.csv', [['Delivery', 'Date', 'Time', 'Product', 'Quantity'], ...deliveries])
write('stock.csv', [['Product', 'Quantity'], ...sold.map((n, i) => [sku(i), Math.max(12, Math.ceil(n * 0.45) + between(0, 30))])])
