// The worker and the truck, shaped from pictures of their front, side and back.
// Numbers below are pixels in those pictures (public/art), turned into metres here.
import * as THREE from 'three'

const NAMES = ['concrete', 'cardboard', 'worker-work', 'worker-idle', 'worker-rest', 'worker-count', 'head-0', 'head-1', 'head-2', 'truck-side', 'truck-front']
const image = (src) => new Promise((done, fail) => { const i = new Image(); i.onload = () => done(i); i.onerror = () => fail(new Error(`Missing picture ${src}`)); i.src = src })
export const loadArt = async (url) => Object.fromEntries(await Promise.all(NAMES.map(async (n) => [n, await image(url(`art/${n}.jpg`))])))

// ---- worker
const S = 0.00138, MID = 371, SOLE = 1445 // metres per pixel, the middle of the body, the ground
const TORSO = [[372, 322, 420, -40, 32], [388, 268, 474, -62, 50], [410, 230, 512, -78, 70], [450, 224, 518, -90, 88], [520, 228, 514, -95, 98], [600, 228, 514, -92, 100], [700, 224, 518, -90, 98], [792, 224, 518, -88, 94], [806, 236, 506, -82, 86], [806, 340, 402, -30, 30]]
const HEAD = [[395, 330, 412, -42, 36], [348, 330, 412, -44, 38], [338, 326, 416, -54, 72], [310, 312, 430, -68, 84], [270, 302, 440, -76, 90], [230, 299, 443, -80, 88], [206, 296, 446, -84, 92], [206, 284, 459, -110, 132], [198, 284, 459, -110, 130], [190, 292, 450, -98, 102], [160, 295, 447, -95, 96], [125, 312, 430, -78, 78], [106, 338, 404, -46, 46], [100, 364, 378, -8, 8]]
const UPPER_ARM = [[390, 236, 262, -14, 14], [402, 212, 262, -34, 34], [450, 178, 246, -44, 42], [520, 162, 228, -44, 42], [600, 144, 216, -42, 40], [670, 128, 208, -40, 38], [694, 134, 200, -32, 30]]
const FOREARM = [[664, 138, 200, -30, 30], [680, 126, 206, -39, 38], [702, 128, 202, -38, 36], [712, 136, 196, -30, 29], [764, 130, 186, -27, 26], [768, 121, 188, -32, 32], [820, 113, 194, -34, 40], [870, 115, 190, -30, 42], [915, 132, 180, -18, 30], [925, 148, 164, -4, 12]]
const THIGH = [[790, 236, 364, -82, 74], [890, 222, 366, -82, 72], [1000, 216, 357, -74, 66], [1130, 214, 344, -66, 60], [1150, 232, 326, -48, 44]]
const SHIN = [[1112, 232, 326, -46, 44], [1130, 216, 343, -66, 60], [1200, 216, 333, -64, 56], [1300, 216, 321, -60, 54], [1345, 216, 315, -58, 56], [1346, 208, 306, -52, 64], [1375, 196, 304, -62, 100], [1410, 186, 304, -64, 165], [1444, 182, 305, -64, 170], [1445, 236, 262, -10, 60]]
const mirrored = (rows) => rows.map(([y, a, b, ...z]) => [y, 2 * MID - b, 2 * MID - a, ...z])

// A closed shape through oval slices, wearing the pictures: front half and back half, and for the head its sides too.
// `inside` keeps the picture lookup within the part itself, away from a neighbour or the background.
function loft(rows, px, py, inside = (x, y) => [x, y], head = false) {
  const position = [], normal = [], uv = [], index = [], wide = head ? 1440 : 1120, high = head ? 320 : 1390, q = Math.PI / 4
  const arcs = head ? [['front', q, 3 * q], ['side', 3 * q, 5 * q], ['back', 5 * q, 7 * q], ['side', 7 * q, 9 * q]] : [['front', 0, Math.PI], ['back', Math.PI, 2 * Math.PI]]
  for (const [view, from, to] of arcs) {
    const base = position.length / 3, around = head ? 5 : 9
    rows.forEach(([y, x0, x1, z0, z1], i) => {
      const cx = (x0 + x1) / 2, rx = (x1 - x0) / 2, [a, b] = [rows[Math.max(0, i - 1)], rows[Math.min(rows.length - 1, i + 1)]], slope = Math.max(-2, Math.min(2, ((a[2] - a[1]) - (b[2] - b[1])) / 2 / (a[0] - b[0] || 1)))
      for (let k = 0; k <= around; k++) {
        const t = from + (k / around) * (to - from), c = Math.cos(t), s = Math.sin(t), z = s < 0 ? -z0 : z1, turn = (1 - (2 * (t % Math.PI || (k ? Math.PI : 0))) / Math.PI) * (s < 0 || view === 'back' ? -1 : 1)
        position.push((cx + rx * c - px) * S, (py - y) * S, z * s * S)
        const n = new THREE.Vector3(c / rx, 0, s / Math.max(z, 1)).normalize(); n.y = slope; n.normalize(); normal.push(n.x, n.y, n.z)
        // Clothes wrap part of the way round, so their sides do not smear. A face must not stretch, so it stays flat.
        const [seen, row] = inside(cx + rx * (head ? c * 0.94 : c * 0.45 + turn * 0.42), y)
        uv.push((view === 'side' ? 1120 + 1024 - z * s * 0.94 - 860 : view === 'back' ? 1680 - (seen - MID) - 840 : seen - 90) / wide, 1 - (row - 80) / high)
        if (i && k) { const v = base + i * (around + 1) + k, up = v - around - 1, f = [v, v - 1, up, up, v - 1, up - 1]; index.push(...(y > rows[0][0] ? f : f.reverse())) }
      }
    })
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(index)
  return g
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
export const HIP = [287, 815], KNEE = [276, 1130], SHOULDER = [222, 415], ELBOW = [166, 682], NECK = [MID, 370]
export const joint = ([x, y], side = -1) => [(side < 0 ? x - MID : MID - x) * S, (SOLE - y) * S]
export function workerShapes() {
  const flip = (x) => 2 * MID - x, both = (rows, [x, y], inside) => [loft(rows, x, y, inside), loft(mirrored(rows), flip(x), y, inside && ((u, v) => { const [a, b] = inside(flip(u), v); return [flip(a), b] }))]
  const sleeve = (x, y) => [Math.min(x, 218), Math.max(y, 440)], leg = (x, y) => [x, Math.max(y, 835)], vest = (x, y) => [clamp(x, 236, 506), clamp(y, 372, 788)]
  return { torso: loft(TORSO, MID, SOLE, vest), head: loft(HEAD, ...NECK, undefined, true), upperArm: both(UPPER_ARM, SHOULDER, sleeve), forearm: both(FOREARM, ELBOW), thigh: both(THIGH, HIP, leg), shin: both(SHIN, KNEE) }
}

// ---- truck. The door is at 0 and the front points along z
const M = 0.0059, DOOR = 2540, GROUND = 690, CAB = [[1278, 605], [1270, 560], [1275, 500], [1290, 470], [1306, 400], [1340, 285], [1352, 262], [1385, 250], [1535, 247], [1558, 262], [1574, 310], [1582, 600], [1556, 600], [1545, 560], [1510, 532], [1470, 526], [1430, 535], [1402, 565], [1392, 605]]
const side = (px, py) => [(px - 1250) / 1330, 1 - (py - 80) / 640], front = (px, py) => [(px - 340) / 490, 1 - (py - 80) / 640]
export const TRUCK = { length: (DOOR - 1590) * M, width: 2.57, floor: (GROUND - 520) * M, top: (GROUND - 105) * M, nose: (DOOR - 1270) * M, axles: [(DOOR - 2195) * M, (DOOR - 1470) * M], wheel: 0.43 }
function panel(w, h, [x0, y0, x1, y1], at) { const g = new THREE.PlaneGeometry(w, h); g.attributes.uv.array.set([at(x0, y0), at(x1, y0), at(x0, y1), at(x1, y1)].flat()); return g }
export function truckShapes() {
  const cab = new THREE.ExtrudeGeometry(new THREE.Shape(CAB.map(([x, y]) => new THREE.Vector2((DOOR - x) * M, (GROUND - y) * M))), { depth: 2.42, bevelEnabled: false }).rotateY(-Math.PI / 2).translate(1.21, 0, 0), { position: p, normal: n, uv } = cab.attributes
  for (let i = 0; i < p.count; i++) { const y = GROUND - p.getY(i) / M; uv.setXY(i, ...(Math.abs(n.getX(i)) > 0.9 ? side(DOOR - p.getZ(i) / M, y) : front(585 + (p.getX(i) / M) * 0.97, Math.max(y, 256)))) }
  const rim = new THREE.CircleGeometry(TRUCK.wheel, 28), ruv = rim.attributes.uv
  for (let i = 0; i < ruv.count; i++) ruv.setXY(i, ...side(1470 + (ruv.getX(i) - 0.5) * 142, 618 - (ruv.getY(i) - 0.5) * 142))
  return { cab, rim, wall: panel(TRUCK.length, TRUCK.top - TRUCK.floor, [1590, 107, 2540, 518], side), brow: panel(TRUCK.width, 0.9, [368, 107, 802, 230], front) }
}

// ---- safety signs, in the usual colours: blue = you must, yellow = watch out, green = the way to safety, red = fire
export const SIGNS = { hat: ['#0b5fae', 'Hard hat'], vest: ['#0b5fae', 'Hi-vis vest'], forklift: ['#f7c600', 'Forklifts'], smoke: ['#c8202b', 'No smoking'], exit: ['#0a7d43', 'Exit'], aid: ['#0a7d43', 'First aid'], fire: ['#c8202b', 'Extinguisher'] }
export const SIGN = [256, 320] // pixels
export function paintSign(g, kind, x, y) { // one sign, with its corner at x, y
  const [color, text] = SIGNS[kind], white = '#eef2f5', dark = '#14181c', shape = (fill, points) => { g.fillStyle = fill; g.beginPath(); points.forEach((p) => g.lineTo(...p)); g.closePath(); g.fill() }, disc = (fill, cx, cy, r, from = 0, to = 7) => { g.fillStyle = fill; g.beginPath(); g.arc(cx, cy, r, from, to); g.fill() }, box = (fill, ...r) => { g.fillStyle = fill; g.fillRect(...r) }
  g.save(); g.translate(x, y)
  const solid = ['exit', 'aid', 'fire'].includes(kind)
  box(solid ? color : white, 0, 0, ...SIGN); g.strokeStyle = solid ? white : color; g.lineWidth = 8; g.strokeRect(8, 8, SIGN[0] - 16, SIGN[1] - 16)
  g.fillStyle = solid ? white : dark; g.font = "600 36px 'IBM Plex Sans', system-ui, sans-serif"; g.textAlign = 'center'; g.fillText(text, 128, 284, 220)
  if (kind === 'hat' || kind === 'vest') disc(color, 128, 128, 96)
  if (kind === 'hat') { disc(white, 128, 142, 56, Math.PI, 2 * Math.PI); box(white, 58, 142, 140, 15); box(color, 121, 90, 14, 34) }
  if (kind === 'vest') { shape(white, [[88, 66], [112, 66], [128, 104], [144, 66], [168, 66], [182, 98], [172, 192], [84, 192], [74, 98]]); box(color, 80, 132, 96, 11); box(color, 80, 158, 96, 11); box(color, 125, 104, 6, 88) }
  if (kind === 'forklift') {
    shape(dark, [[128, 26], [238, 220], [18, 220]]); shape(color, [[128, 50], [218, 208], [38, 208]])
    shape(dark, [[96, 188], [96, 150], [108, 150], [108, 116], [146, 116], [154, 160], [154, 188]]); shape(color, [[115, 123], [140, 123], [146, 150], [115, 150]]); box(dark, 160, 104, 7, 88); box(dark, 160, 185, 36, 7); disc(dark, 107, 190, 11); disc(dark, 144, 190, 11)
  }
  if (kind === 'smoke') { box(dark, 68, 122, 90, 17); box('#d98a4a', 160, 122, 18, 17); g.strokeStyle = color; g.lineWidth = 19; g.beginPath(); g.arc(128, 128, 86, 0, 7); g.moveTo(67, 67); g.lineTo(189, 189); g.stroke() }
  if (kind === 'exit') {
    box(white, 140, 42, 74, 176); g.strokeStyle = white; g.lineWidth = 17; g.lineCap = g.lineJoin = 'round'; disc(white, 104, 66, 16)
    for (const line of [[[100, 94], [86, 140], [112, 166], [102, 208]], [[86, 140], [66, 176], [36, 180]], [[98, 98], [70, 112], [56, 136]], [[100, 98], [122, 122], [136, 116]]]) { g.beginPath(); line.forEach((p) => g.lineTo(...p)); g.stroke() }
  }
  if (kind === 'aid') { box(white, 103, 48, 50, 160); box(white, 48, 103, 160, 50) }
  if (kind === 'fire') { g.beginPath(); g.fillStyle = white; g.roundRect(98, 92, 60, 124, 16); g.fill(); box(white, 118, 66, 20, 28); box(white, 104, 54, 62, 13); g.strokeStyle = white; g.lineWidth = 10; g.beginPath(); g.moveTo(106, 62); g.quadraticCurveTo(66, 74, 72, 136); g.stroke() }
  g.restore()
}

// ---- barcodes: Code 128, set B, which nearly every warehouse scanner reads. Each number is the width of a bar or gap, in turn, starting with a bar.
const CODE128 = '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'.split(' ')
const START_B = 104, STOP = 106
export function code128(text) {
  const values = [...text].map((c) => c.charCodeAt(0) - 32)
  if (values.some((v) => v < 0 || v > 94)) throw new Error(`${text} has a letter this barcode cannot hold`)
  return [START_B, ...values, values.reduce((sum, v, i) => sum + v * (i + 1), START_B) % 103, STOP].map((v) => CODE128[v]).join('')
}
export function paintBarcode(g, text, x, y, w, h) { // whole pixels only, or a scanner cannot tell the widths apart
  const widths = [...code128(text)].map(Number), total = widths.reduce((a, b) => a + b), one = Math.floor(w / total)
  if (one < 1) return
  let at = x + Math.floor((w - total * one) / 2)
  widths.forEach((n, i) => { if (i % 2 === 0) g.fillRect(at, y, n * one, h); at += n * one })
}
