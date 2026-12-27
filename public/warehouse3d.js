// The warehouse as a real 3D scene, in metres. The live floor and the LinkedIn video both use it.
// It only draws what it is told: how full a bin is, where a person stands, which door has a truck.
import * as THREE from 'three'
import { laneX, placesOf, sizeIn } from './paths.js'
import { DRIVE, FOOT } from './settings.js'
import { RoomEnvironment } from './vendor/RoomEnvironment.js'
import { ELBOW, HIP, KNEE, NECK, SHOULDER, SIGN, SIGNS, TRUCK, joint, paintBarcode, paintSign, truckShapes, workerShapes } from './figures3d.js'

const M = 12.5 // floor units in a metre, as in demo.mjs
const FONT = "'IBM Plex Sans', system-ui, sans-serif"
export const THEMES = {
  dark: { sky: '#0a1622', ground: '#1b2733', floor: '#46586b', wall: '#22384d', upright: '#24589a', beam: '#3f6fa3', deck: '#2a3f54', pad: '#22b8cf', packing: '#f5b82e', walkway: '#19c8e6', steel: '#7f93a6', paint: '#dce8f2', sun: 2.5, fill: 0.5, env: 0.42, neon: 1 },
  light: { sky: '#e9eef3', ground: '#d5dee6', floor: '#a9b7c5', wall: '#c9d5df', upright: '#1f5f8e', beam: '#5f8bad', deck: '#8ea1b2', pad: '#0b8fa3', packing: '#d39a10', walkway: '#0b8fa3', steel: '#7c91a5', paint: '#33475b', sun: 2.5, fill: 0.75, env: 0.35, neon: 0 },
}
const VESTS = ['work', 'idle', 'rest', 'count']
const TEAL = '#35d6ee'
const LIFT = 1.2 // forklifts are drawn a little larger than life, but must still fit between the racks

const picture = (w, h, paint) => { const c = new OffscreenCanvas(w, h); paint(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t }
const noise = (n) => { const s = Math.sin(n * 127.1) * 43758.5453; return s - Math.floor(s) } // the same every time, so nothing flickers
function cartonPicture(board) {
  return picture(512, 512, (g, w) => {
    g.drawImage(board, 0, 0, w, w)
    g.fillStyle = 'rgb(255 238 205 / .42)'; g.fillRect(0, w * 0.45, w, w * 0.1)
    g.strokeStyle = 'rgb(70 40 12 / .55)'; g.lineWidth = 9; g.strokeRect(0, 0, w, w); g.lineWidth = 3; g.beginPath(); g.moveTo(0, w / 2); g.lineTo(w, w / 2); g.stroke()
    g.fillStyle = '#f4f1ea'; g.fillRect(w * 0.62, w * 0.64, w * 0.26, w * 0.2); g.fillStyle = '#3a2a18'; for (let i = 0; i < 9; i++) g.fillRect(w * 0.65 + i * 12, w * 0.67, 4 + (i % 3) * 2, w * 0.1)
  })
}
const words = (text, color, px = 150) => picture(1024, 192, (g, w, h) => { g.fillStyle = color; g.font = `600 ${px}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, h / 2 + 8) })

const WRAP_SPOTS = 12, LANE_MAX = 60, YARD = WRAP_SPOTS + 1 + 6 * LANE_MAX // pallets drawn on their way out
// cfg: { map, bins, doors, tables, dark, logo (an image, optional) }. Bins at one place are given lowest level first.
export function createWarehouse(renderer, { map, bins, doors = 2, tables = 3, forklifts = 0, carriers = 1, dark = true, logo, art, names = true }) {
  const T = THEMES[dark ? 'dark' : 'light'], scene = new THREE.Scene(), u = map.u, W = (1000 * u) / M, yard = map.yard, D = (map.lane + (yard?.front ?? 165) * u) / M, at = placesOf(map)
  const X = (x) => x / M - W / 2, Z = (y) => y / M - D / 2, U = (n) => (n * u) / M, laneZ = Z(map.lane)
  const K = sizeIn(map)
  const trash = []
  const mat = (color, o = {}) => { const m = new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0, ...o }); trash.push(m); if (o.map) trash.push(o.map); return m }
  const geo = (g) => { trash.push(g); return g }
  const cube = geo(new THREE.BoxGeometry(1, 1, 1))
  function add(parent, geometry, material, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1, shadow = true) {
    const m = new THREE.Mesh(geometry, material); m.position.set(x, y, z); m.scale.set(sx, sy, sz); m.castShadow = shadow; m.receiveShadow = true; parent.add(m); return m
  }

  // ---- light
  scene.background = new THREE.Color(T.sky); scene.fog = new THREE.Fog(T.sky, Math.max(W, D) * 4.4, Math.max(W, D) * 6)
  const pmrem = new THREE.PMREMGenerator(renderer), room = pmrem.fromScene(new RoomEnvironment(), 0.04); pmrem.dispose(); trash.push(room)
  scene.environment = room.texture; scene.environmentIntensity = T.env
  scene.add(new THREE.HemisphereLight('#dcecff', dark ? '#1a2a3a' : '#c9d3dc', T.fill))
  const sun = new THREE.DirectionalLight('#fff2df', T.sun), reach = Math.hypot(W, D) / 2 + 8 * K
  sun.position.set(-W * 0.35, Math.max(W, D) * 0.95, D * 0.42); sun.castShadow = true
  sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03; sun.shadow.radius = 3
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: Math.max(W, D) * 3 })
  scene.add(sun, sun.target)

  // ---- the building
  const flat = (material, x, y, z, w, d) => { const m = add(scene, plane, material, x, y, z, 1, 1, 1, false); m.scale.set(w, d, 1); m.rotation.x = -Math.PI / 2; return m }
  const plane = geo(new THREE.PlaneGeometry(1, 1)), slab = new THREE.Texture(art.concrete); slab.colorSpace = THREE.SRGBColorSpace; slab.anisotropy = 8; slab.needsUpdate = true; slab.wrapS = slab.wrapT = THREE.RepeatWrapping; slab.repeat.set(W / 9, D / 9)
  const ground = new THREE.MeshLambertMaterial({ color: T.ground }); trash.push(ground); flat(ground, 0, -0.14, 0, W * 12, W * 12)
  flat(mat(T.floor, { map: slab, roughness: 0.42, metalness: 0.08 }), 0, 0, 0, W, D)
  const paint = (color, opacity = 1) => mat(color, { transparent: opacity < 1, opacity, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -2 })
  const lane = T.neon ? mat(T.walkway, { emissive: T.walkway, emissiveIntensity: 0.55 }) : paint(T.walkway)
  // Light spilling from the neon on to the floor: a soft picture added on top, far cheaper than real lamps.
  const soft = picture(4, 64, (g, w, h) => { const f = g.createLinearGradient(0, 0, 0, h); for (let i = 0; i <= 8; i++) f.addColorStop(i / 8, `rgb(255 255 255 / ${(1 - Math.abs(i / 4 - 1)) ** 2})`); g.fillStyle = f; g.fillRect(0, 0, w, h) }); trash.push(soft)
  const spill = (color, strength) => { const m = new THREE.MeshBasicMaterial({ color, map: soft, transparent: true, opacity: strength, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3 }); trash.push(m); return m }
  const cyanSpill = spill(T.walkway, 0.34), goldSpill = spill(T.packing, 0.24)
  const glow = (m, x, z, length, breadth, turned) => { if (!T.neon) return; const p = flat(m, x, 0.02, z, length, breadth); p.receiveShadow = false; if (turned) p.rotation.z = Math.PI / 2 }
  const edge = yard ? FOOT / 2 : U(9), roadZ = laneZ + U(yard?.road.drive ?? 0), footZ = laneZ + U(yard?.road.foot ?? 0)
  for (const e of [-edge, edge]) { flat(lane, 0, 0.012, laneZ + e, W - U(12), Math.max(0.09, U(1.6))); glow(cyanSpill, 0, laneZ + e, W - U(12), 1.7 * K) }
  const stopFill = paint('#d8323c', 0.2), stopEdge = paint('#d8323c', 0.8), padFill = paint(T.pad, 0.16), padEdge = paint(T.pad, 0.6), goldFill = paint(T.packing, 0.1), goldEdge = T.neon ? mat(T.packing, { emissive: T.packing, emissiveIntensity: 0.45 }) : paint(T.packing), label = (text, x, z, w) => flat(mat('#fff', { map: words(text, T.paint), transparent: true, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -4 }), x, 0.016, z, w, (w * 192) / 1024)
  for (const [[x, y], w, name] of [[at.DOCK, 220, 'RECEIVING'], [at.BREAK, 92, 'BREAK'], [at.HOLD, yard ? 104 : 130, 'ON HOLD'], [at.PACK, 220, 'PACKING'], ...(forklifts ? [[[at.BAY[0], 66], 134, 'FORKLIFTS']] : []), ...(yard ? [[at.WRAP, 152, 'WRAPPING']] : [])]) {
    const cx = X(x * u), cz = laneZ + U(y), pw = U(w), pd = U(name === 'FORKLIFTS' ? 100 : 80), t = Math.max(0.05, U(1.2)), gold = name === 'PACKING' || name === 'WRAPPING', edge = gold ? goldEdge : name === 'ON HOLD' ? stopEdge : padEdge
    flat(gold ? goldFill : name === 'ON HOLD' ? stopFill : padFill, cx, 0.01, cz, pw, pd)
    for (const s of [-1, 1]) { flat(edge, cx, 0.013, cz + (s * pd) / 2, pw, t); flat(edge, cx + (s * pw) / 2, 0.013, cz, t, pd); if (gold) { glow(goldSpill, cx, cz + (s * pd) / 2, pw, 1.5 * K); glow(goldSpill, cx + (s * pw) / 2, cz, pd, 1.5 * K, true) } }
    if (names) label(name, cx, cz + pd / 2 + U(11), Math.min(pw, U(150)))
  }
  const levels = Math.max(...bins.map((b) => Number(b.level ?? 0))) + 1
  // Width and depth of a bin, and the height from one level to the next. Pallet racks are bigger than pick shelves.
  const sizeOf = ({ cell, H }) => { const [cw, cd] = cell.map((n) => n / M); return { cw, cd, H: H ?? Math.min(2.3, Math.max(1.4, cw * 0.95)) } }, shelf = sizeOf(map), rack = map.bulk && sizeOf(map.bulk), size = (b) => (b.type === 'bulk' ? rack : shelf)
  const wallH = Math.max(5 * K, (rack ?? shelf).H * levels + 2)
  // Walls only have an inside, so the ones between the camera and the floor disappear by themselves.
  const ribs = picture(64, 4, (g) => { g.fillStyle = '#fff'; g.fillRect(0, 0, 64, 4); g.fillStyle = 'rgb(0 0 0 / .28)'; g.fillRect(0, 0, 7, 4); g.fillStyle = 'rgb(0 0 0 / .1)'; g.fillRect(7, 0, 22, 4) }); ribs.wrapS = ribs.wrapT = THREE.RepeatWrapping; ribs.repeat.set(1.6, 1)
  const wallMat = mat(T.wall, { roughness: 0.7, metalness: 0.2, map: ribs }), doorW = Math.min(3 * K, U(180 / doors) * 0.86), doorH = doorW * 1.35, doorX = (i) => X((90 + (180 / doors) * (i + 0.5)) * u), carrierXs = yard ? Array.from({ length: carriers }, (_, i) => X(laneX(map, carriers, i) * u)) : [X(820 * u)], carrierW = Math.min(3 * K, U(yard ? ((yard.lanes[1] - yard.lanes[0]) / carriers) * 0.86 : 130))
  const wall = (w, x, z, turn, holes = []) => {
    const s = new THREE.Shape([[-w / 2, 0], [w / 2, 0], [w / 2, wallH], [-w / 2, wallH]].map((p) => new THREE.Vector2(...p)))
    for (const [hx, hw, hh] of holes) s.holes.push(new THREE.Path([[hx - hw / 2, 0.01], [hx + hw / 2, 0.01], [hx + hw / 2, hh], [hx - hw / 2, hh]].map((p) => new THREE.Vector2(...p))))
    const m = add(scene, geo(new THREE.ShapeGeometry(s)), wallMat, x, 0, z, 1, 1, 1, false); m.rotation.y = turn; return m
  }
  wall(W, 0, -D / 2, 0); wall(D, -W / 2, 0, Math.PI / 2); wall(D, W / 2, 0, -Math.PI / 2)
  wall(W, 0, D / 2, Math.PI, [...Array.from({ length: doors }, (_, i) => [-doorX(i), doorW, doorH]), ...carrierXs.map((x) => [-x, carrierW, carrierW * 1.35])])
  const curb = mat(dark ? '#4a6784' : '#aebccb'), bumper = mat('#e0a92a', { roughness: 0.6 })
  for (const [x, z, w, d] of [[0, -D / 2 - 0.12, W + 0.48, 0.24], [-W / 2 - 0.12, 0, 0.24, D], [W / 2 + 0.12, 0, 0.24, D]]) add(scene, cube, curb, x, 0.05, z, w, 0.35, d)
  for (const [x, w] of [...Array.from({ length: doors }, (_, i) => [doorX(i), doorW]), ...carrierXs.map((x) => [x, carrierW])]) for (const s of [-1, 1]) add(scene, cube, bumper, x + (s * w) / 2, 0.35 * K, D / 2, 0.13 * K, 0.7 * K, 0.13 * K)
  if (logo) {
    const badge = picture(512, 512, (g) => { g.beginPath(); g.roundRect(0, 0, 512, 512, 110); g.clip(); g.drawImage(logo, 0, 0, 512, 512) }), s = wallH * 0.5
    add(scene, plane, mat('#fff', { map: badge, transparent: true, depthWrite: false, roughness: 0.8 }), -W * 0.18, wallH * 0.62, -D / 2 + 0.05, s, s, 1, false)
    add(scene, plane, mat('#fff', { map: words('BOXY', dark ? '#f3f7fa' : '#0f2a44', 185), transparent: true, depthWrite: false, roughness: 0.8 }), -W * 0.18 + s * 2.05, wallH * 0.62, -D / 2 + 0.05, s * 3, s * 0.5625, 1, false)
  }

  // ---- racks. Everything that repeats is one instanced mesh
  const places = [...Map.groupBy(bins.map((b, i) => ({ ...b, i })), (b) => `${b.x} ${b.y}`).values()].map((items) => {
    const x = X(items[0].x), z = Z(items[0].y), { cw, cd, H } = size(items[0])
    return { items, code: items[0].code, box: new THREE.Box3(new THREE.Vector3(x - cw / 2, 0, z - cd / 2), new THREE.Vector3(x + cw / 2, H * items.length, z + cd / 2)) }
  })
  const many = bins.length > 1500, nx = shelf.cw > 2.4 ? 3 : 2, nz = 2, ny = many ? 1 : 2, per = nx * nz * ny, m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), p3 = new THREE.Vector3(), s3 = new THREE.Vector3(), none = new THREE.Matrix4().makeScale(0, 0, 0)
  const instanced = (material, count, shadow = true) => { const m = new THREE.InstancedMesh(cube, material, count); m.castShadow = shadow; m.receiveShadow = true; m.frustumCulled = false; scene.add(m); trash.push(m); return m }
  const put = (mesh, i, x, y, z, sx, sy, sz, turn = 0) => mesh.setMatrixAt(i, m4.compose(p3.set(x, y, z), q.setFromAxisAngle(up, turn), s3.set(sx, sy, sz)))
  const posts = instanced(mat(T.upright, { roughness: 0.45, metalness: 0.25 }), places.length * 4), beams = instanced(mat(T.beam, { roughness: 0.45, metalness: 0.25 }), bins.length * 2, !many), decks = instanced(mat(T.deck, { roughness: 0.6, metalness: 0.3 }), bins.length, !many)
  const lines = T.neon ? instanced(mat(T.walkway, { emissive: T.walkway, emissiveIntensity: many ? 0.4 : 0.8 }), bins.length * 2, false) : null, feet = instanced(mat('#e0a92a', { roughness: 0.6 }), places.length * 4, false)
  const seat = [] // the middle of each bin's shelf
  places.forEach(({ items, box }, i) => {
    const { cw, cd, H } = size(items[0]), h = H * (items.length - 1) + 0.8
    let n = 0
    for (const x of [box.min.x, box.max.x]) for (const z of [box.min.z, box.max.z]) { put(feet, i * 4 + n, x, 0.16, z, 0.17, 0.32, 0.17); put(posts, i * 4 + n++, x, h / 2, z, 0.1, h, 0.1) }
    items.forEach((b, level) => {
      const x = (box.min.x + box.max.x) / 2, z = (box.min.z + box.max.z) / 2, y = level * H + 0.14
      seat[b.i] = [x, y, z]
      put(decks, b.i, x, y - 0.03, z, cw - 0.04, 0.05, cd - 0.04)
      ;[box.min.x, box.max.x].forEach((bx, k) => { put(beams, b.i * 2 + k, bx, y - 0.05, z, 0.07, 0.13, cd); lines && put(lines, b.i * 2 + k, bx + (k ? 0.042 : -0.042), y - 0.03, z, 0.015, 0.07, cd) })
    })
  })
  const kraft = cartonPicture(art.cardboard), carton = mat('#ffffff', { map: kraft, roughness: 0.88 }), tape = mat(TEAL, { roughness: 0.5, emissive: TEAL, emissiveIntensity: dark ? 0.22 : 0 }), timber = mat('#8a6a45', { roughness: 0.95 })
  const cartons = instanced(carton, bins.length * per, !many), bands = instanced(tape, bins.length * per, false), pallets = instanced(timber, bins.length, false)
  for (let i = 0; i < bins.length * per; i++) { const v = 0.86 + noise(i + 0.77) * 0.22; cartons.setColorAt(i, new THREE.Color(v, v * 0.985, v * 0.96)) }
  const was = []
  // A full pallet: many cartons under stretch film, drawn as one block.
  const wrapped = rack && mat('#ffffff', { roughness: 0.32, metalness: 0.05, map: picture(512, 512, (g, w) => {
    for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) g.drawImage(kraft.image, (x * w) / 3, (y * w) / 5, w / 3, w / 5)
    g.fillStyle = 'rgb(226 238 248 / .3)'; g.fillRect(0, 0, w, w)
    for (let i = 0; i < 16; i++) { g.strokeStyle = `rgb(255 255 255 / ${0.12 + noise(i) * 0.25})`; g.lineWidth = 2 + noise(i + 9) * 7; g.beginPath(); g.moveTo(0, noise(i + 3) * w); g.lineTo(w, noise(i + 3) * w + (noise(i + 5) - 0.5) * 90); g.stroke() }
    g.fillStyle = '#fbfaf6'; g.fillRect(w * 0.36, w * 0.4, w * 0.28, w * 0.2); g.fillStyle = '#1d2a36'; for (let i = 0; i < 11; i++) g.fillRect(w * 0.39 + i * 11, w * 0.43, 3 + (i % 3) * 2, w * 0.1)
  }) })
  const blocks = rack && instanced(wrapped, bins.length + 5 + YARD), belts = rack && instanced(tape, bins.length, false) // then five on the dock and those on their way out
  if (rack) for (let i = 0; i < blocks.count; i++) { blocks.setMatrixAt(i, none); const v = 0.84 + noise(i + 0.3) * 0.2; blocks.setColorAt(i, new THREE.Color(v, v, v * 1.01)); if (i < bins.length) belts.setMatrixAt(i, none) }
  function setPallet(i, full, held) {
    const [x, y, z] = seat[i], { cw, cd, H } = rack, w = cw - 0.12, d = cd - 0.2, h = (H - 0.42) * full, key = `${full} ${held > 0}`
    if (was[i] === key) return
    was[i] = key
    if (full) { put(blocks, i, x, y + 0.12 + h / 2, z, w, h, d); put(pallets, i, x, y + 0.06, z, w, 0.12, d) } else { blocks.setMatrixAt(i, none); pallets.setMatrixAt(i, none) }
    if (full && held) put(belts, i, x, y + 0.12 + h * 0.75, z, w + 0.02, 0.12, d + 0.02); else belts.setMatrixAt(i, none)
    blocks.instanceMatrix.needsUpdate = belts.instanceMatrix.needsUpdate = pallets.instanceMatrix.needsUpdate = true
  }
  // full and held run from 0 to 1. Cartons promised to an order carry a teal band.
  function setBin(i, full, held) {
    if (bins[i].type === 'bulk') return setPallet(i, full, held)
    const n = Math.min(per, Math.ceil(full * per)), h = Math.min(n, Math.ceil(held * per)), key = n * 100 + h
    if (was[i] === key) return
    was[i] = key
    const [x, y, z] = seat[i], { cw, cd, H } = size(bins[i]), gw = (cw - 0.16) / nx, gd = (cd - 0.24) / nz, gh = Math.min((H - 0.42) / ny, many ? 1 : 0.95)
    for (let k = 0; k < per; k++) {
      const at = i * per + k
      if (k >= n) { cartons.setMatrixAt(at, none); bands.setMatrixAt(at, none); continue }
      const cx = x + ((k % nx) - (nx - 1) / 2) * gw, cz = z + ((Math.floor(k / nx) % nz) - (nz - 1) / 2) * gd, cy = y + 0.12 + (Math.floor(k / (nx * nz)) + 0.5) * gh, turn = (noise(at) - 0.5) * 0.09
      put(cartons, at, cx, cy, cz, gw * 0.91, gh * 0.985, gd * 0.91, turn)
      if (k >= n - h) put(bands, at, cx, cy, cz, gw * 0.925, gh, gd * 0.2, turn); else bands.setMatrixAt(at, none)
    }
    if (n) put(pallets, i, x, y + 0.06, z, cw - 0.2, 0.11, cd - 0.24); else pallets.setMatrixAt(i, none)
    for (const mesh of [cartons, bands, pallets]) { const size = mesh === pallets ? 16 : per * 16; mesh.instanceMatrix.addUpdateRange(i * size, size); mesh.instanceMatrix.needsUpdate = true }
  }
  for (const mesh of [cartons, bands, pallets]) for (let i = 0; i < mesh.count; i++) mesh.setMatrixAt(i, none)
  const aisles = [...Map.groupBy(places, (p) => p.code.split('-')[0])], every = Math.ceil(aisles.length / 13)
  aisles.forEach(([name, list], i) => {
    if (i % every) return
    const x = (Math.min(...list.map((p) => p.box.min.x)) + Math.max(...list.map((p) => p.box.max.x))) / 2
    for (const z of yard ? [Z(map.ends.racks[1]) - 1.3, Z(map.ends.racks[0]) + 1.3] : [laneZ - U(26)]) label(name, x, z, Math.min(U(300), 9 * K))
  })

  // ---- labels: every bin's code on the aisle side of its beam, and the aisle on the end of every rack
  const middle = new Map(aisles.map(([name, list]) => [name, (Math.min(...list.map((p) => p.box.min.x)) + Math.max(...list.map((p) => p.box.max.x))) / 2])), sideOf = (p) => ((p.box.min.x + p.box.max.x) / 2 <= middle.get(p.code.split('-')[0]) ? 1 : -1)
  { // all codes share one picture and all plates one shape, so thousands cost no more than one
    const [tw, th] = bins.length > 800 ? [128, 40] : [256, 80], cols = Math.floor(4096 / tw), high = Math.ceil(bins.length / cols) * th
    const codes = picture(4096, high, (g) => { g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `600 ${th * 0.5}px ${FONT}`; bins.forEach((b, i) => { const x = (i % cols) * tw, y = Math.floor(i / cols) * th; g.fillStyle = '#dfe6ec'; g.fillRect(x, y, tw, th); g.fillStyle = '#0b1620'; g.fillText(b.code, x + tw / 2, y + th * 0.3, tw - 10); paintBarcode(g, b.code, x + 4, y + th * 0.54, tw - 8, th * 0.4) }) })
    const spots = [], ways = [], uvs = [], faces = []
    places.forEach((p) => p.items.forEach((b) => {
      const s = sideOf(p), { cd } = size(b), w = Math.min(cd * 0.7, 0.72 * K), h = (w * th) / tw, x = (s > 0 ? p.box.max.x : p.box.min.x) + s * 0.08, y = Math.max(h / 2 + 0.02, seat[b.i][1] - 0.05), z = seat[b.i][2], u0 = ((b.i % cols) * tw) / 4096, v1 = 1 - (Math.floor(b.i / cols) * th) / high, n = spots.length / 3
      for (const [a, up2] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) { spots.push(x, y + (up2 - 0.5) * h, z - (s * a * w) / 2); ways.push(s, 0, 0); uvs.push(u0 + ((a + 1) / 2) * (tw / 4096), v1 - (1 - up2) * (th / high)) }
      faces.push(n, n + 1, n + 2, n, n + 2, n + 3)
    }))
    const plates = geo(new THREE.BufferGeometry()); plates.setAttribute('position', new THREE.Float32BufferAttribute(spots, 3)); plates.setAttribute('normal', new THREE.Float32BufferAttribute(ways, 3)); plates.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2)); plates.setIndex(faces)
    add(scene, plates, mat('#ffffff', { map: codes, emissiveMap: codes, emissive: '#ffffff', emissiveIntensity: 0.22, roughness: 0.6 }), 0, 0, 0, 1, 1, 1, false)
  }
  const yellow = paint('#e8b21c'), stripes = picture(128, 128, (g) => { g.fillStyle = '#e8b21c'; g.fillRect(0, 0, 128, 128); g.fillStyle = '#15191d'; for (const x of [-128, 0, 128]) { g.beginPath(); for (const p of [[x, 128], [x + 64, 128], [x + 192, 0], [x + 128, 0]]) g.lineTo(...p); g.fill() } })
  const hazard = (w, h) => { const map = stripes.clone(); map.wrapS = map.wrapT = THREE.RepeatWrapping; map.repeat.set(Math.max(1, Math.round(w / h)), 1); map.needsUpdate = true; return mat('#ffffff', { map, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -3 }) }
  trash.push(stripes)
  const columns = [...Map.groupBy(places, (p) => p.box.min.x).values()].map((list) => ({ list, x: (list[0].box.min.x + list[0].box.max.x) / 2, w: list[0].box.max.x - list[0].box.min.x, front: Math.max(...list.map((p) => p.box.max.z)), back: Math.min(...list.map((p) => p.box.min.z)), side: sideOf(list[0]), name: list[0].code.split('-')[0] }))
  const guards = new Map(), line = Math.max(0.09, U(1.6))
  for (const c of columns) {
    const h = Math.min(0.42 * K, 0.7), key = c.w.toFixed(2), n = c.list.flatMap((p) => p.items.map((b) => b.code.split('-')[1])).sort(), w = Math.min(c.w * 0.92, 1.5 * K)
    if (!guards.has(key)) guards.set(key, hazard(c.w, h))
    add(scene, cube, guards.get(key), c.x, h / 2, c.front + 0.16, c.w, h, 0.12) // stops a truck before it hits the rack
    flat(yellow, c.x + c.side * (c.w / 2 + 0.24), 0.011, (c.front + c.back) / 2, line, c.front - c.back)
    const board = picture(256, 256, (g) => { g.fillStyle = '#0f2a44'; g.fillRect(0, 0, 256, 256); g.strokeStyle = '#22b8cf'; g.lineWidth = 10; g.strokeRect(9, 9, 238, 238); g.fillStyle = '#f3f7fa'; g.textAlign = 'center'; g.font = `600 ${c.name.length > 2 ? 84 : 150}px ${FONT}`; g.fillText(c.name, 128, 158, 220); g.font = `500 40px ${FONT}`; g.fillText(`${n[0]} to ${n.at(-1)}`, 128, 220, 220) })
    add(scene, plane, mat('#ffffff', { map: board, emissiveMap: board, emissive: '#ffffff', emissiveIntensity: 0.3 }), c.x, Math.max(h + w / 2 + 0.1, Math.min(1.75 * K, c.list[0].box.max.y - w / 2)), c.front + 0.1, w, w, 1, false)
  }

  // ---- floor markings
  const white = paint(T.neon ? '#7d8a97' : '#ffffff'), stencil = (text, x, z, w) => flat(mat('#ffffff', { map: words(text, T.neon ? '#93a2b0' : T.paint), transparent: true, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -4 }), x, 0.018, z, w, (w * 192) / 1024)
  const bars = picture(256, 8, (g) => { g.fillStyle = T.neon ? '#7d8a97' : '#ffffff'; for (let i = 0; i < 6; i++) g.fillRect(i * 43 + 9, 0, 25, 8) }), cross = mat('#ffffff', { map: bars, transparent: true, depthWrite: false, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -3 })
  const zebra = (x, z, w, d) => flat(cross, x, 0.02, z, w, d) // people cross here
  { // the way in on foot, from the staff door past the protective gear to the cross aisle
    const foot = paint('#0f9d58', dark ? 0.45 : 0.6), x = -W / 2 + 1.25 * K, from = laneZ + U(18), to = yard ? footZ : laneZ + U(164), w = 0.8 * K
    flat(foot, x, 0.011, (from + to) / 2, w, to - from); for (const s of [-1, 1]) flat(white, x + (s * w) / 2, 0.013, (from + to) / 2, line, to - from)
  }
  if (yard) { // walkways behind and in front of the racks and along the forklifts' road, fenced off except where people or forklifts cross
    const strip = paint('#0f9d58', dark ? 0.32 : 0.4), across = [...middle.values()], gate = U(62), [backFoot, backDrive, frontDrive] = [map.ends.foot[0], map.ends.drive[0], map.ends.drive[1]].map(Z), rails = []
    for (const z of [backFoot, laneZ, footZ]) { flat(strip, 0, 0.0105, z, W - 0.3, FOOT); if (z !== laneZ) for (const s of [-1, 1]) flat(white, 0, 0.012, z + (s * FOOT) / 2, W - 0.3, line * 0.8) }
    for (const x of across) for (const z of [backDrive, frontDrive]) zebra(x, z, 1.8, DRIVE - 0.3)
    for (const x of [X(at.DOCK[0] * u), ...carrierXs]) zebra(x, roadZ, 2, DRIVE - 0.3)
    const over = [...yard.gates.drive.flatMap((g) => [[g, laneZ, gate], [g, footZ, gate]]), ...(forklifts ? [[at.BAY[0], laneZ, U(134)]] : []), [at.WRAP[0], footZ, U(152)]] // forklifts cross the walkway here
    for (const [x, z, w] of over) zebra(X(x * u), z, FOOT, w).rotation.z = Math.PI / 2
    const fence = (z, gaps) => { // gaps: [middle, width]
      let from = -W / 2 + 0.3
      for (const [a, b] of [...gaps.map(([x, w]) => [x - w / 2, x + w / 2]), [W / 2 - 0.3, W / 2]].sort((p, q) => p[0] - q[0])) { if (a - from > 0.5) rails.push([from, a, z]); from = Math.max(from, b) }
    }
    const open = across.map((x) => [x, 2]), gates = yard.gates.drive.map((g) => [X(g * u), gate])
    fence(backFoot + FOOT / 2 + 0.1, open); fence(laneZ - FOOT / 2 - 0.1, [...open, ...gates, ...(forklifts ? [[X(at.BAY[0] * u), U(134)]] : [])])
    fence(footZ + FOOT / 2 + 0.1, [...gates, [X(at.WRAP[0] * u), U(152)], [X(at.DOCK[0] * u), 2.2], ...carrierXs.map((x) => [x, 2.2])])
    const posts = rails.flatMap(([a, b, z]) => { const n = Math.max(1, Math.round((b - a) / 2)); return Array.from({ length: n + 1 }, (_, i) => [a + ((b - a) * i) / n, z]) }), guard = instanced(yellow, rails.length * 2 + posts.length)
    // Ontario Reg. 851, s. 14: the top rail is 0.91 to 1.07 m high, with a rail halfway
    rails.forEach(([a, b, z], i) => [0.5, 1].forEach((y, k) => put(guard, i * 2 + k, (a + b) / 2, y, z, b - a, 0.07, 0.07)))
    posts.forEach(([x, z], i) => put(guard, rails.length * 2 + i, x, 0.52, z, 0.1, 1.04, 0.1))
  }
  const doorsteps = [...Array.from({ length: doors }, (_, i) => ['DOCK', i, doorX(i), doorW]), ...carrierXs.map((x, i) => ['DOOR', i, x, carrierW])]
  for (const [name, i, x, w] of doorsteps) { const d = Math.min(0.5 * K, U(16)); flat(hazard(w, d), x, 0.014, D / 2 - d / 2 - 0.05, w, d); stencil(`${name} ${i + 1}`, x, laneZ + U(yard ? yard.front - 32 : 122), Math.min(w * 1.1, 3.4 * K)) }
  if (!yard) zebra(X(at.BREAK[0] * u), laneZ, U(56), U(30))
  const boards = Object.keys(SIGNS), signs = picture(SIGN[0] * boards.length, SIGN[1], (g) => boards.forEach((k, i) => paintSign(g, k, i * SIGN[0], 0))), signMat = mat(dark ? '#98a1a9' : '#ffffff', { map: signs, emissiveMap: signs, emissive: '#ffffff', emissiveIntensity: dark ? 0.12 : 0.25, roughness: 0.6 })
  const signGeo = Object.fromEntries(boards.map((k, i) => { const g = geo(new THREE.PlaneGeometry(1, 1)), uv = g.attributes.uv; for (let v = 0; v < 4; v++) uv.setX(v, (i + uv.getX(v)) / boards.length); return [k, g] }))
  const sign = (kind, x, y, z, w, turn = 0) => { add(scene, signGeo[kind], signMat, x, y, z, w, w * 1.25, 1, false).rotation.y = turn }
  const warn = (x, z, w) => { const m = add(scene, signGeo.forklift, signMat, x, 0.022, z, w, w * 1.25, 1, false); m.rotation.x = -Math.PI / 2 }
  if (yard) { // the forklifts' road between the packing side and the staging lanes, with a way in at each gate
    const [x0, x1] = [X(20 * u), X(980 * u)], z = roadZ, half = DRIVE / 2, arrow = geo(new THREE.ShapeGeometry(new THREE.Shape([[-0.5, 0.12], [0, 0.12], [0, 0.34], [0.5, 0], [0, -0.34], [0, -0.12], [-0.5, -0.12]].map((p) => new THREE.Vector2(...p)))))
    for (const s of [-1, 1]) flat(yellow, (x0 + x1) / 2, 0.012, z + s * half, x1 - x0, line)
    const point = (x, z2, turn) => { const m = add(scene, arrow, white, x, 0.015, z2, 1.7, 1.7, 1, false); m.rotation.set(-Math.PI / 2, 0, turn) }
    for (const x of [330, ...Array.from({ length: carriers - 1 }, (_, i) => yard.lanes[0] + ((i + 1) * (yard.lanes[1] - yard.lanes[0])) / carriers)]) { point(X(x * u), z + 1, 0); point(X(x * u), z - 1, Math.PI) } // keep right
    for (const g of yard.gates.drive) { warn(X(g * u), laneZ + U(62), Math.min(U(48), 1.5)); for (const s of [-1, 1]) flat(yellow, X(g * u) + s * U(28), 0.012, laneZ + U(66), line, U(100)) }
    for (const g of yard.gates.foot) flat(paint('#0f9d58', dark ? 0.32 : 0.4), X(g * u), 0.0105, laneZ + U(66), U(24), U(104))
  }

  // ---- where the hand scanners recharge, beside the break room
  const ready = mat('#3ddc84', { emissive: '#3ddc84', emissiveIntensity: dark ? 1.4 : 0.6 }), casing = mat('#1b2631', { roughness: 0.5 }), gantry2 = mat('#e0a92a', { roughness: 0.5 }), glass = mat('#0f2a44', { emissive: '#22b8cf', emissiveIntensity: 0.6 })
  const BOLT = [[62, 14], [28, 72], [52, 72], [42, 114], [82, 52], [57, 52], [74, 14]], GO = '#0a7d43', MUST = '#0b5fae', STAGE = '#0f2a44', NO = '#b3141f'
  // A board with one or two lines of text, facing the doors unless its parent is turned.
  const board = (text, color, icon, small) => picture(512, small ? 192 : 128, (g, w, h) => { g.fillStyle = color; g.fillRect(0, 0, w, h); g.strokeStyle = g.fillStyle = '#eef2f5'; g.lineWidth = 6; g.strokeRect(6, 6, w - 12, h - 12); if (icon) { g.beginPath(); for (const q of icon) g.lineTo(...q); g.fill() } g.textBaseline = 'middle'; g.textAlign = icon ? 'left' : 'center'; g.font = `600 ${small ? 76 : 52}px ${FONT}`; g.fillText(text, icon ? 104 : w / 2, small ? 74 : 68, icon ? 392 : 470); if (small) { g.font = `500 40px ${FONT}`; g.fillText(small, w / 2, 146, 470) } })
  const plaque = (text, x, y, z, w, { color = GO, icon = BOLT, small, on = scene } = {}) => { const map = board(text, color, icon, small); return add(on, plane, mat(dark ? '#aab4bc' : '#ffffff', { map, emissiveMap: map, emissive: '#ffffff', emissiveIntensity: 0.2, side: THREE.DoubleSide }), x, y, z, w, w * (small ? 0.375 : 0.25), 1, false) }
  const cradle = (x, y, z, on = scene) => { // the scanner standing in it, its screen and the charging light
    add(on, cube, curb, x, y + 0.03 * K, z, 0.17 * K, 0.07 * K, 0.2 * K); add(on, cube, casing, x, y + 0.16 * K, z, 0.075 * K, 0.22 * K, 0.07 * K)
    add(on, cube, gantry2, x, y + 0.29 * K, z, 0.13 * K, 0.1 * K, 0.2 * K); add(on, cube, glass, x, y + 0.345 * K, z + 0.02 * K, 0.1 * K, 0.015 * K, 0.13 * K, false); add(on, cube, ready, x, y + 0.04 * K, z + 0.105 * K, 0.07 * K, 0.025 * K, 0.015 * K, false)
  }
  {
    const x = X(at.BREAK[0] * u), z = laneZ + U(yard ? 106 : 112), w = Math.min(U(84), 1.9 * K), d = 0.5 * K, h = 0.8 * K, n = 6
    add(scene, cube, casing, x, h, z, w, 0.06 * K, d); add(scene, cube, curb, x, h + 0.36 * K, z - d / 2, w, 0.72 * K, 0.04 * K)
    for (const a of [-1, 1]) for (const b of [-1, 1]) add(scene, cube, curb, x + a * (w / 2 - 0.05 * K), h / 2, z + b * (d / 2 - 0.05 * K), 0.06 * K, h, 0.06 * K)
    plaque('Scanner charging', x, h + 0.53 * K, z - d / 2 + 0.03 * K, w * 0.92)
    for (let i = 0; i < n; i++) cradle(x + ((i + 0.5) / n - 0.5) * w * 0.94, h + 0.03 * K, z)
  }

  // ---- a work station for every stage: computer, label printer and two scanner chargers
  const STATIONS = yard ? [['1 Receiving', 330, 310], ['2 Put away', 330, 370], ['3 Picking', 972, 62], ['4 Packing', at.PACK[0] + 78, 84], ['5 Loading', 430, 340]] : [['1 Receiving', 262, 84], ['2 Put away', 292, 132], ['3 Picking', 604, 60], ['4 Packing', 668, 60], ['5 Loading', 740, 132]]
  const wood = mat('#c79a62', { roughness: 0.55 })
  for (const [name, x, y] of STATIONS) {
    const g = new THREE.Group(), w = 1.3 * K, d = 0.5 * K, h = 0.86 * K; g.position.set(X(x * u), 0, laneZ + U(y)); scene.add(g)
    add(g, cube, wood, 0, h, 0, w, 0.05 * K, d); for (const a of [-1, 1]) { add(g, cube, curb, a * (w / 2 - 0.05 * K), h / 2, 0, 0.06 * K, h, d * 0.9); add(g, cube, curb, a * (w / 2 - 0.05 * K), h + 0.5 * K, -d / 2 + 0.03 * K, 0.04 * K, K, 0.04 * K) }
    const view = picture(256, 160, (c) => { c.fillStyle = '#071521'; c.fillRect(0, 0, 256, 160); c.fillStyle = '#22b8cf'; c.fillRect(0, 0, 256, 30); c.fillStyle = '#eef2f5'; c.font = `600 21px ${FONT}`; c.fillText(name, 10, 22); for (let i = 0; i < 5; i++) { c.fillStyle = i === 1 ? '#f5b82e' : '#3a5a74'; c.fillRect(12, 44 + i * 22, 90 + noise(i + x) * 130, 11) } })
    add(g, cube, casing, -0.3 * K, h + 0.3 * K, -0.08 * K, 0.48 * K, 0.31 * K, 0.035 * K); add(g, cube, casing, -0.3 * K, h + 0.09 * K, -0.09 * K, 0.05 * K, 0.16 * K, 0.04 * K); add(g, cube, casing, -0.3 * K, h + 0.032 * K, -0.08 * K, 0.22 * K, 0.015 * K, 0.15 * K)
    add(g, plane, mat('#ffffff', { map: view, emissiveMap: view, emissive: '#ffffff', emissiveIntensity: 0.7 }), -0.3 * K, h + 0.3 * K, -0.06 * K, 0.45 * K, 0.28 * K, 1, false); add(g, cube, casing, -0.3 * K, h + 0.035 * K, 0.13 * K, 0.4 * K, 0.02 * K, 0.13 * K)
    add(g, cube, curb, 0.15 * K, h + 0.14 * K, 0, 0.25 * K, 0.23 * K, 0.3 * K); add(g, cube, casing, 0.15 * K, h + 0.1 * K, 0.153 * K, 0.18 * K, 0.03 * K, 0.01 * K); add(g, cube, ready, 0.24 * K, h + 0.21 * K, 0.153 * K, 0.025 * K, 0.025 * K, 0.01 * K, false) // printer
    const tag = picture(128, 96, (c) => { c.fillStyle = '#eef2f5'; c.fillRect(0, 0, 128, 96); c.fillStyle = '#0b1620'; c.fillRect(12, 10, 70, 9); paintBarcode(c, 'BOXY', 4, 32, 120, 50) }), label = add(g, plane, mat(dark ? '#aab4bc' : '#ffffff', { map: tag, side: THREE.DoubleSide }), 0.15 * K, h + 0.075 * K, 0.21 * K, 0.17 * K, 0.13 * K, 1, false); label.rotation.x = -1.1 // coming out of the printer
    for (const c of [0.41, 0.56]) cradle(c * K, h + 0.025 * K, 0, g)
    plaque(name, 0, h + 0.86 * K, -d / 2 + 0.06 * K, w * 0.96, { color: STAGE, icon: null, on: g })
  }

  // ---- quarantine and returns: a red cage, open to the cross aisle only
  {
    const x = X(at.HOLD[0] * u), z0 = laneZ + U(at.HOLD[1] - 40), z1 = laneZ + U(at.HOLD[1] + 40), w = U(yard ? 104 : 130), tall = 0.95 * K, high = 2.3 * K, bar = 0.05 * K, cage = mat('#c8202b', { roughness: 0.45, metalness: 0.2 })
    const mesh = picture(64, 64, (g) => { g.strokeStyle = '#e8717a'; g.lineWidth = 5; g.strokeRect(0, 0, 64, 64) }); mesh.wrapS = mesh.wrapT = THREE.RepeatWrapping
    const fence = (cx, cz, long, turn) => { const map = mesh.clone(); map.repeat.set(Math.round(long / (0.16 * K)), 6); map.needsUpdate = true; add(scene, plane, mat('#ffffff', { map, transparent: true, side: THREE.DoubleSide, depthWrite: false }), cx, tall / 2, cz, long, tall, 1, false).rotation.y = turn; const rail = add(scene, cube, cage, cx, tall, cz, long, bar, bar); rail.rotation.y = turn }
    fence(x, z1, w, 0); for (const s of [-1, 1]) { fence(x + (s * w) / 2, (z0 + z1) / 2, z1 - z0, Math.PI / 2); add(scene, cube, cage, x + (s * w) / 2, tall / 2, z1, bar * 1.6, tall, bar * 1.6); add(scene, cube, cage, x + (s * w) / 2, high / 2, z0, bar * 1.6, high, bar * 1.6) }
    trash.push(mesh); add(scene, cube, cage, x, high, z0, w, bar * 1.6, bar * 1.6)
    plaque('HOLD: do not use', x, high - 0.42 * K, z0 + 0.06 * K, Math.min(w * 0.94, 2.4 * K), { color: NO, icon: null, small: 'Quarantine and returns' })
  }

  // ---- protective gear, on the wall by the staff entrance: helmets, vests, gloves and glasses
  {
    const g = new THREE.Group(), w = 1.35 * K; g.position.set(-W / 2 + 0.02, 0, laneZ + U(yard ? 68 : 94)); g.rotation.y = Math.PI / 2; scene.add(g)
    const blue = mat(MUST, { roughness: 0.6 }), dome = geo(new THREE.SphereGeometry(1, 18, 10, 0, 7, 0, Math.PI / 2)), vestShape = geo(new THREE.ShapeGeometry(new THREE.Shape([[-0.3, 0.5], [-0.14, 0.5], [0, 0.2], [0.14, 0.5], [0.3, 0.5], [0.4, 0.2], [0.34, -0.5], [-0.34, -0.5], [-0.4, 0.2]].map((q) => new THREE.Vector2(...q))))), hats = ['#e9edf0', '#f5b82e', '#e9edf0', '#f5b82e'].map((c) => mat(dark && c !== '#f5b82e' ? '#aab4bc' : c, { roughness: 0.35 })), lime = mat('#35c6d6', { roughness: 0.8, side: THREE.DoubleSide }), shine = mat('#c5ccd2', { roughness: 0.3 })
    add(g, cube, blue, 0, 1.1 * K, 0.03 * K, w, 1.75 * K, 0.05 * K)
    for (const y of [0.36, 1.42]) add(g, cube, curb, 0, y * K, 0.2 * K, w, 0.04 * K, 0.34 * K)
    hats.forEach((m, i) => { const x = ((i + 0.5) / 4 - 0.5) * w; add(g, dome, m, x, 1.45 * K, 0.2 * K, 0.13 * K, 0.13 * K, 0.15 * K); add(g, cube, m, x, 1.455 * K, 0.33 * K, 0.18 * K, 0.02 * K, 0.1 * K); add(g, vestShape, lime, x, 0.98 * K, (0.1 + (i % 2) * 0.05) * K, 0.42 * K, 0.62 * K, 1); add(g, cube, shine, x, 0.88 * K, (0.108 + (i % 2) * 0.05) * K, 0.27 * K, 0.045 * K, 0.01 * K, false) })
    for (const [i, text] of ['Gloves', 'Glasses', 'Shoes'].entries()) { const map = board(text, i % 2 ? '#5b4a36' : '#6b563c', null); add(g, cube, casing, ((i + 0.5) / 3 - 0.5) * w, 0.5 * K, 0.2 * K, w * 0.29, 0.24 * K, 0.28 * K); add(g, plane, mat(dark ? '#c5ccd2' : '#ffffff', { map }), ((i + 0.5) / 3 - 0.5) * w, 0.5 * K, 0.345 * K, w * 0.27, w * 0.0675, 1, false) }
    plaque('Stop: wear your PPE', 0, 2.2 * K, 0.07 * K, w * 1.05, { color: MUST, icon: null, small: 'before you enter the warehouse', on: g })
  }

  // ---- safety signs, an exit and an extinguisher on the walls
  const big = 1.15 * K, eye = Math.min(wallH * 0.56, 3.1 * K)
  ;['hat', 'vest', ...(forklifts ? ['forklift'] : []), 'smoke'].forEach((k, i) => sign(k, W * 0.27 + (i - 1.5) * big * 1.18, wallH * 0.62, -D / 2 + 0.06, big))
  const drum = geo(new THREE.CylinderGeometry(1, 1, 1, 20)), red = mat('#c8202b', { roughness: 0.4 }), green = mat('#0a7d43', { roughness: 0.6, emissive: '#0a7d43', emissiveIntensity: 0.25 }), exitZ = yard ? footZ : laneZ + U(140), fireZ = laneZ + U(yard ? 285 : 48), tall = 2.15 * K * 0.86
  for (const s of [-1, 1]) {
    const x = (s * W) / 2, turn = (-s * Math.PI) / 2, clear = Math.min(U(40), 1.5 * K)
    for (const z of [exitZ, ...(yard ? [Z(map.ends.foot[0])] : [])]) { // a way out at both ends of the racks
      add(scene, plane, green, x - s * 0.11, tall / 2, z, yard ? FOOT : 1.1 * K, tall, 1, false).rotation.y = turn; // like the walls, only seen from inside
      add(scene, cube, curb, x - s * 0.14, tall * 0.48, z + (yard ? 0.35 : 0.3 * K), 0.06, 0.06 * K, 0.34 * K, false)
      sign('exit', x - s * 0.08, Math.max(eye, tall + big * 0.7), z, big, turn)
    }
     sign('fire', x - s * 0.08, eye, fireZ, big * 0.85, turn); sign('aid', x - s * 0.08, eye, fireZ + (yard ? 1 : -1) * big * 1.05, big * 0.85, turn)
    add(scene, drum, red, x - s * 0.3 * K, 0.62 * K, fireZ, 0.13 * K, 0.62 * K, 0.13 * K).name = 'extinguisher'; add(scene, plane, red, x - s * 0.08, 0.62 * K, fireZ, 0.6 * K, 1.1 * K, 1, false).rotation.y = turn
    for (const z of yard ? [fireZ] : [exitZ, fireZ]) { const m = flat(hazard(1.2 * K, 0.3 * K), x - s * clear, 0.014, z, 1.3 * K, 0.22 * K); m.rotation.z = Math.PI / 2; for (const e of [-1, 1]) flat(yellow, x - (s * clear) / 2, 0.013, z + e * 0.65 * K, clear, line) } // keep clear
  }

  // ---- goods standing on the floor: at the dock, on hold and on the packing tables
  const loose = instanced(carton, 7 * 8 + tables), looseTimber = instanced(timber, 7 + YARD), side = yard ? 1.2 : U(24)
  for (let i = 0; i < loose.count; i++) loose.setMatrixAt(i, none)
  const stands = [...Array.from({ length: 5 }, (_, i) => [X((at.DOCK[0] - 88 + i * 42) * u), laneZ + U(at.DOCK[1] - 24)]), ...Array.from({ length: 2 }, (_, i) => [X((at.HOLD[0] - 26 + i * 48) * u), laneZ + U(at.HOLD[1] - 16)])]
  function pile(n, units) { // one carton per 20 units
    const [x, z] = stands[n], count = Math.min(8, Math.ceil(units / 20)), s = side / 2
    if (count) put(looseTimber, n, x, 0.07, z, side, 0.13, side); else looseTimber.setMatrixAt(n, none)
    for (let k = 0; k < 8; k++) if (k < count) put(loose, n * 8 + k, x + ((k % 2) - 0.5) * s, 0.13 + (Math.floor(k / 4) + 0.5) * s * 0.8, z + ((Math.floor(k / 2) % 2) - 0.5) * s, s * 0.92, s * 0.79, s * 0.92, (noise(n * 8 + k) - 0.5) * 0.1); else loose.setMatrixAt(n * 8 + k, none)
  }
  function setAreas({ DOCK = 0, HOLD = 0 }) {
    for (let i = 0; i < 5; i++) {
      if (!rack) { pile(i, Math.max(0, DOCK - i * 160)); continue }
      const [x, z] = stands[i], full = Math.min(1, Math.max(0, DOCK / 480 - i)), h = 1.58 * full
      if (full) { put(blocks, bins.length + i, x, 0.13 + h / 2, z, 1.2, h, 1.2); put(looseTimber, i, x, 0.07, z, 1.2, 0.13, 1.2) } else { blocks.setMatrixAt(bins.length + i, none); looseTimber.setMatrixAt(i, none) }
      blocks.instanceMatrix.needsUpdate = true
    }
    for (let i = 0; i < 2; i++) pile(5 + i, Math.max(0, HOLD - i * 160))
    loose.instanceMatrix.needsUpdate = looseTimber.instanceMatrix.needsUpdate = true
  }
  const benches = [], desks = [], top = mat('#c79a62', { roughness: 0.55 }), bar = mat('#ffe2a0', { emissive: T.packing, emissiveIntensity: dark ? 2 : 0.5 }), gantry = mat('#e0a92a', { roughness: 0.5 }), leg = mat(T.steel, { roughness: 0.4, metalness: 0.5 }), screen = mat('#0f2a44', { emissive: '#22b8cf', emissiveIntensity: 0.6 })
  {
    const rows = Math.ceil(tables / 10), cols = Math.ceil(tables / rows), step = 200 / cols, w = U(Math.min(44, step * 0.74)), d = U(rows > 1 ? 13 : 19), h = 0.92 * K * 0.86
    for (let i = 0; i < tables; i++) {
      const x = X((at.PACK[0] - 100 + (i % cols) * step + step / 2) * u), z = laneZ + U(30 + Math.floor(i / cols) * 21)
      add(scene, cube, top, x, h, z, w, 0.07 * K, d)
      for (const a of [-1, 1]) for (const b of [-1, 1]) add(scene, cube, leg, x + a * (w / 2 - 0.05 * K), h / 2, z + b * (d / 2 - 0.05 * K), 0.06 * K, h, 0.06 * K)
      for (const a of [-1, 1]) add(scene, cube, gantry, x + a * (w / 2 - 0.04 * K), h + 0.42 * K, z - d * 0.42, 0.045 * K, 0.84 * K, 0.045 * K)
      add(scene, cube, bar, x, h + 0.84 * K, z - d * 0.36, w, 0.045 * K, 0.1 * K, false)
      const post = add(scene, cube, leg, x + w * 0.36, h + 0.18 * K, z - d * 0.3, 0.04 * K, 0.34 * K, 0.04 * K); post.castShadow = false
      add(scene, cube, screen, x + w * 0.36, h + 0.42 * K, z - d * 0.3, Math.min(w * 0.26, 0.4 * K), 0.24 * K, 0.03 * K)
      desks.push({ x, gap: U(step / 2), z: z + d / 2 + 0.34 * K, box: { x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2 } })
      benches.push([x - w * 0.08, h + 0.035 * K, z, Math.min(w * 0.42, 0.62 * K)])
    }
  }
  // ---- the yard: pallets being filled and wrapped, and a staging lane in front of every carrier door
  const slots = [], turntable = []
  if (yard) {
    const [left, right, topY, endY] = yard.lanes, wide = U((right - left) / carriers), deep = U(endY - topY), t = Math.max(0.05, U(1.2)), step = 1.35, side2 = Math.max(1, Math.floor((wide / 2 - 1.2) / step)), rows = Math.floor(deep / step)
    for (const x of carrierXs) {
      const z = laneZ + U((topY + endY) / 2)
      flat(padFill, x, 0.01, z, wide * 0.94, deep)
      for (const s of [-1, 1]) { flat(padEdge, x + (s * wide * 0.94) / 2, 0.013, z, t, deep); flat(padEdge, x, 0.013, z + (s * deep) / 2, wide * 0.94, t); glow(cyanSpill, x + (s * wide * 0.94) / 2, z, deep, 1.1 * K, true) }
      // Both sides of a middle aisle for the forklift, from the door back.
      slots.push(Array.from({ length: LANE_MAX }, (_, i) => { const flatSpots = rows * side2 * 2, k = i % flatSpots, s = k % 2 ? 1 : -1, c = Math.floor(k / 2) % side2, r = Math.floor(k / (side2 * 2)); return [x + s * (1.3 + c * step + 0.1), Math.floor(i / flatSpots), z + deep / 2 - (r + 0.5) * step] }))
    }
    const mx = X((at.WRAP[0] + 50) * u), mz = laneZ + U(at.WRAP[1] + 4), disc = geo(new THREE.CylinderGeometry(1, 1, 1, 32))
    add(scene, disc, leg, mx, 0.06, mz, 1.05, 0.12, 1.05); add(scene, cube, gantry, mx, 1.35, mz - 1.35, 0.32, 2.7, 0.28); add(scene, cube, bar, mx, 2.74, mz - 1.35, 0.4, 0.08, 0.36, false); add(scene, disc, screen, mx, 1.2, mz - 1.08, 0.13, 0.7, 0.13)
    turntable.push(mx, mz)
  }
  const filling = yard && instanced(carton, WRAP_SPOTS * 16)
  if (yard) for (let i = 0; i < filling.count; i++) filling.setMatrixAt(i, none)
  // outbound: per truck, its pallets in the order they were started. wrapping: the machine is running.
  function setYard(outbound, wrapping) {
    if (!yard) return
    const base = bins.length + 5, block = (k, x, y, z, units) => { const h = 0.3 + 1.28 * Math.min(1, units / 480); put(blocks, base + k, x, y + 0.13 + h / 2, z, 1.2, h, 1.2); put(looseTimber, 7 + k, x, y + 0.07, z, 1.2, 0.13, 1.2) }
    for (let k = 0; k < YARD; k++) { blocks.setMatrixAt(base + k, none); looseTimber.setMatrixAt(7 + k, none) }
    for (let i = 0; i < filling.count; i++) filling.setMatrixAt(i, none)
    let spot = 0, first = wrapping
    outbound.forEach((pallets, t) => pallets.forEach((p, i) => {
      if (p.status === 'staged' && i < LANE_MAX) { const [x, layer, z] = slots[t][i]; return block(WRAP_SPOTS + 1 + t * LANE_MAX + i, x, layer * 1.75, z, p.qty) }
      if (p.status === 'built' && first) { first = false; return block(WRAP_SPOTS, turntable[0], 0.1, turntable[1], p.qty) }
      if (!['open', 'built', 'wrapped'].includes(p.status) || p.order_id || spot >= WRAP_SPOTS) return
      const x = X((at.WRAP[0] - 68) * u) + (spot % 4) * 1.4, z = laneZ + U(at.WRAP[1] - 27) + Math.floor(spot / 4) * 1.4, k = spot++
      if (p.status === 'wrapped') return block(k, x, 0, z, p.qty)
      put(looseTimber, 7 + k, x, 0.07, z, 1.2, 0.13, 1.2)
      for (let c = 0; c < Math.min(16, Math.ceil(p.qty / 30)); c++) put(filling, k * 16 + c, x + ((c % 2) - 0.5) * 0.58, 0.13 + (Math.floor(c / 4) + 0.5) * 0.38, z + ((Math.floor(c / 2) % 2) - 0.5) * 0.58, 0.55, 0.37, 0.55, (noise(k * 16 + c) - 0.5) * 0.12)
    }))
    blocks.instanceMatrix.needsUpdate = looseTimber.instanceMatrix.needsUpdate = filling.instanceMatrix.needsUpdate = true
  }
  function setTables(busy) { benches.forEach(([x, y, z, s], i) => (i < busy ? put(loose, 56 + i, x, y + s * 0.34, z, s, s * 0.68, s * 0.75, (noise(i) - 0.5) * 0.3) : loose.setMatrixAt(56 + i, none))); loose.instanceMatrix.needsUpdate = true }
  { // break room: two tables, stools and a plant
    const round = geo(new THREE.CylinderGeometry(1, 1, 1, 28)), leaf = mat('#3f8f6b'), pot = mat('#c9d5df')
    for (const x of [at.BREAK[0] - 20, at.BREAK[0] + 20]) {
      const cx = X(x * u), cz = laneZ + U(30), r = Math.min(U(11), 0.6 * K)
      add(scene, round, top, cx, 0.8 * K, cz, r, 0.05 * K, r); add(scene, round, leg, cx, 0.4 * K, cz, 0.05 * K, 0.8 * K, 0.05 * K)
    }
    const px = X((at.BREAK[0] + 38) * u), pz = laneZ + U(24)
    add(scene, round, pot, px, 0.25 * K, pz, 0.2 * K, 0.5 * K, 0.2 * K)
    for (let i = 0; i < 7; i++) { const l = add(scene, geo(new THREE.SphereGeometry(1, 10, 8)), leaf, px + Math.cos(i * 2.4) * 0.17 * K, (0.75 + noise(i) * 0.45) * K, pz + Math.sin(i * 2.4) * 0.17 * K, 0.1 * K, 0.34 * K, 0.1 * K); l.rotation.set(Math.sin(i * 2.4) * 0.5, 0, -Math.cos(i * 2.4) * 0.5) }
  }

  // ---- people
  const photo = (name) => { const t = new THREE.Texture(art[name]); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.needsUpdate = true; return t }
  const boots = mat('#141d27'), looks = Object.fromEntries(VESTS.map((k) => { const map = photo(`worker-${k}`); return [k, mat('#ffffff', { map, emissiveMap: map, emissive: '#ffffff', emissiveIntensity: dark ? 0.16 : 0, roughness: 0.8 })] })), faces = [0, 1, 2].map((i) => mat('#ffffff', { map: photo(`head-${i}`), roughness: 0.55 }))
  const shape = workerShapes(), ring = geo(new THREE.CylinderGeometry(1, 1, 1, 24)); Object.values(shape).flat().forEach(geo)
  const badges = Object.fromEntries(['1', '2', '3', '4', '5', '?'].map((n) => { const m = new THREE.SpriteMaterial({ depthTest: false, sizeAttenuation: false, map: picture(128, 128, (c) => { c.fillStyle = n === '?' ? '#946500' : '#0f2a44'; c.strokeStyle = '#fff'; c.lineWidth = 9; c.beginPath(); c.arc(64, 64, 54, 0, 7); c.fill(); c.stroke(); c.fillStyle = '#fff'; c.font = `600 74px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(n, 64, 69) }) }); trash.push(m, m.map); return [n, m] }))
  let hired = 0
  // Hard hats, sized to the head: white, with yellow for every third worker.
  shape.head.computeBoundingBox()
  const { min: low, max: high } = shape.head.boundingBox, skull = [(high.x - low.x) * 0.56, (high.y - low.y) * 0.4, (high.z - low.z) * 0.56], brow = high.y - (high.y - low.y) * 0.34, hatShape = geo(new THREE.SphereGeometry(1, 18, 9, 0, 7, 0, Math.PI / 2)), brim = geo(new THREE.CylinderGeometry(1, 1, 1, 20)), shells = ['#d5dce2', '#d5dce2', '#f5b82e'].map((c) => mat(c, { roughness: 0.35 }))
  const hardHat = (head, n) => { const m = shells[n % 3], x = (low.x + high.x) / 2, z = (low.z + high.z) / 2; add(head, hatShape, m, x, brow, z, ...skull); add(head, brim, m, x, brow, z + skull[2] * 0.22, skull[0] * 1.08, 0.014, skull[2] * 1.2) }
  function addPerson() {
    const root = new THREE.Group(), body = new THREE.Group(), vest = [], n = hired++
    root.scale.setScalar(K); root.add(body); scene.add(root)
    const limb = (parent, geometry, x, y) => { const pivot = new THREE.Group(); pivot.position.set(x, y, 0); parent.add(pivot); vest.push(add(pivot, geometry, looks.work)); return pivot }
    // Two parts that bend in the middle: shoulder and elbow, hip and knee.
    const pair = (upper, lower, from, to) => [-1, 1].map((s, i) => { const [x, y] = joint(from, s), [x2, y2] = joint(to, s), a = limb(body, upper[i], x, y); return [a, limb(a, lower[i], x2 - x, y2 - y)] })
    vest.push(add(body, shape.torso, looks.work))
    const legs = pair(shape.thigh, shape.shin, HIP, KNEE), arms = pair(shape.upperArm, shape.forearm, SHOULDER, ELBOW)
    const head = new THREE.Group(); head.position.set(...joint(NECK), 0); body.add(head); add(head, shape.head, faces[(n * 2) % 3]); hardHat(head, n)
    const box = add(body, cube, carton, 0, 1.12, 0.42, 0.44, 0.34, 0.36)
    const cart = new THREE.Group(); root.add(cart); cart.position.z = 1.02
    add(cart, cube, leg, 0, 0.24, 0, 0.7, 0.05, 1); for (const x of [-0.28, 0.28]) { add(cart, cube, leg, x, 0.62, -0.48, 0.04, 0.8, 0.04); for (const z of [-0.38, 0.38]) { const w = add(cart, ring, boots, x, 0.1, z, 0.1, 0.06, 0.1); w.rotation.z = Math.PI / 2 } }
    add(cart, cube, leg, 0, 1.02, -0.48, 0.6, 0.04, 0.04)
    const load = Array.from({ length: 6 }, (_, i) => add(cart, cube, carton, ((i % 2) - 0.5) * 0.34, 0.27 + (Math.floor(i / 4) + 0.5) * 0.3, ((Math.floor(i / 2) % 2) - 0.5) * 0.46 + 0.02, 0.32, 0.29, 0.43))
    const badge = new THREE.Sprite(badges['1']); badge.position.y = 2.12; badge.scale.setScalar(0.022 / K); badge.renderOrder = 5; root.add(badge)
    let look = 'work'
    return {
      root,
      // walk: 0 standing to 1 striding. step: distance walked, in strides. time: seconds, for small movements.
      set({ x, z, turn, walk = 0, step = 0, time = 0, state = 'work', orders = 0, carries = false, reaches = false, rides = false, number = '', heading = turn }) { // heading: where the trolley points. It stays in the aisle while its picker turns to the shelf
        root.position.set(x, 0, z); root.rotation.y = turn; body.scale.setScalar(rides ? LIFT / K : 1); badge.position.y = rides ? 2.75 * LIFT / K : 2.12
        const swing = Math.sin(step) * 0.62 * walk, still = 1 - walk, t = time + n * 1.7, push = !rides && orders > 0, holds = push && Math.cos(heading - turn) > 0.8
        cart.rotation.y = heading - turn; cart.position.set(Math.sin(heading - turn) * 1.02, 0, Math.cos(heading - turn) * 1.02)
        legs.forEach(([hip, knee], i) => { const phase = step + i * Math.PI; hip.rotation.x = Math.sin(phase) * 0.5 * walk; knee.rotation.x = (0.08 + Math.max(0, -Math.cos(phase)) * 0.85) * walk })
        body.position.y = (Math.abs(Math.cos(step)) * 0.035 - 0.03) * walk; body.rotation.set(walk * 0.06, Math.sin(t * 0.5) * 0.09 * still, Math.sin(t * 0.8) * 0.012 * still)
        if (rides) { legs.forEach(([hip, knee]) => { hip.rotation.x = -1.45; knee.rotation.x = 1.35 }); body.position.y = -0.22 * LIFT / K; body.rotation.set(0, 0, 0) } // sitting
        arms.forEach(([shoulder, elbow], i) => {
          const s = i ? 1 : -1, work = Math.sin(t * 5 + i * 1.9) * 0.22
          const [up, bend, out] = rides ? [-0.75, -0.6, 0.02] : carries && !push ? [-0.5, -1.05, -0.02] : holds ? [-0.5, -0.62, 0.02] : reaches ? [-0.75 + work, -0.75 - work, -0.06] : [-s * swing * 0.75, -0.12 - 0.3 * walk, 0]
          shoulder.rotation.set(up, 0, s * out); elbow.rotation.x = bend
        })
        head.rotation.set(reaches ? 0.25 : 0.03, Math.sin(t * 0.7) * 0.5 * still * (reaches ? 0 : 1), 0)
        if (state !== look) { look = state; for (const m of vest) m.material = looks[state] }
        box.visible = carries && !push; cart.visible = push; load.forEach((c, i) => (c.visible = i < orders))
        badge.visible = number !== ''; if (badge.visible) badge.material = badges[number]
      },
      remove() { scene.remove(root) },
    }
  }

  // ---- forklifts. The origin is the driver's seat and the forks point ahead
  function addForklift(i) {
    const root = new THREE.Group(), mast = new THREE.Group(), forks = new THREE.Group(), s = LIFT; root.scale.setScalar(s); root.add(mast, forks); scene.add(root)
    const paintwork = mat('#f5b82e', { roughness: 0.35, metalness: 0.15 }), dim = mat('#1b2631', { roughness: 0.6 }), lamp = mat('#fff7de', { emissive: '#ffe9ae', emissiveIntensity: dark ? 2.4 : 0.8 }), beacon = mat('#ff9a2e', { emissive: '#ff8a1e', emissiveIntensity: dark ? 2.6 : 1 })
    const box = (m, x, y, z, w, h, d, to = root) => add(to, cube, m, x, y, z, w, h, d)
    box(paintwork, 0, 0.42, 0.1, 1.12, 0.34, 1.75); box(paintwork, 0, 0.72, -0.72, 1.12, 0.62, 0.62); box(dim, 0, 0.62, -0.08, 0.6, 0.12, 0.55); box(dim, 0, 0.98, -0.36, 0.56, 0.56, 0.1) // chassis, counterweight, seat
    box(paintwork, 0, 0.78, 0.72, 1, 0.5, 0.2); box(dim, 0, 1.06, 0.55, 0.36, 0.05, 0.3)
    for (const x of [-0.5, 0.5]) { box(dim, x, 1.5, 0.76, 0.06, 1.35, 0.06); box(dim, x, 1.55, -0.82, 0.06, 1.25, 0.06); box(lamp, x * 0.8, 1.98, 0.84, 0.16, 0.1, 0.06) }
    for (let k = 0; k < 6; k++) box(dim, 0, 2.18, -0.8 + k * 0.32, 1.06, 0.05, 0.06)
    for (const x of [-0.5, 0.5]) box(dim, x, 2.18, 0, 0.06, 0.06, 1.68)
    box(beacon, 0.36, 2.28, -0.7, 0.13, 0.15, 0.13)
    for (const x of [-0.52, 0.52]) for (const z of [-0.68, 0.62]) { const w = add(root, ring, boots, x, 0.27, z, 0.27, 0.2, 0.27); w.rotation.z = Math.PI / 2 }
    for (const x of [-0.32, 0.32]) { box(dim, x, 1.12, 1, 0.09, 2.1, 0.12); box(leg, x, 0.5, 1.06, 0.07, 1, 0.08, mast) }
    box(dim, 0, 0.42, 0.06, 0.92, 0.55, 0.05, forks); for (const x of [-0.26, 0.26]) box(leg, x, 0.12, 0.62, 0.12, 0.05, 1.12, forks)
    forks.position.z = 1.08
    const goods = new THREE.Group(); forks.add(goods); goods.position.set(0, 0.15, 0.72)
    if (rack) { box(timber, 0, 0.06, 0, 1.05, 0.12, 1.05, goods); box(wrapped, 0, 0.12 + 0.68, 0, 1.03, 1.36, 1.03, goods) }
    let height = 0
    const bay = [X((at.BAY[0] + (i - (forklifts - 1) / 2) * Math.min(56, 134 / forklifts)) * u), laneZ + U(at.BAY[1])], post = bay[1] + 1.25 * s // as deep as the forks are long, so that nothing sticks out into a walkway
    // its charger, with a cable that is only plugged in while the forklift stands here
    add(scene, cube, casing, bay[0], 0.7, post, 0.56, 1.4, 0.3); add(scene, cube, glass, bay[0], 1.12, post + 0.16, 0.34, 0.2, 0.02, false)
    const light = add(scene, cube, ready, bay[0], 1.44, post, 0.56, 0.07, 0.3, false), cable = add(scene, geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([[0.2, 1, -0.14], [0.42, 0.5, -0.22], [0.36, 0.5, -0.4], [0.1, 0.85 * s, -0.5]].map((p) => new THREE.Vector3(...p))), 16, 0.035, 6)), casing, bay[0], 0, post)
    if (i === 0) plaque('Forklift charging', X(at.BAY[0] * u), 2.05, post, Math.min(U(112), 3))
    if (i === 0) for (const a of [-1, 1]) add(scene, cube, casing, X(at.BAY[0] * u) + a * Math.min(U(50), 1.35), 0.95, post - 0.03, 0.07, 1.9, 0.05)
    const plug = (on) => { light.visible = cable.visible = on }
    return {
      // level: the rack level the forks are at. seconds: since the last picture.
      set({ x, z, turn, loaded = false, level = 0, seconds = 1 }) {
        root.position.set(x, 0, z); root.rotation.y = turn; goods.visible = loaded; plug(false)
        const to = (level * (rack?.H ?? 0)) / s; height += Math.sign(to - height) * Math.min(Math.abs(to - height), seconds * 7)
        forks.position.y = height; mast.children.forEach((m) => { const h = Math.max(1, height + 1); m.scale.y = h; m.position.y = h / 2 + 0.05 })
        return height !== to
      },
      park(seconds) { const moving = this.set({ x: bay[0], z: bay[1], turn: Math.PI, seconds }); plug(true); return moving },
    }
  }
  const lifts = Array.from({ length: forklifts }, (_, i) => addForklift(i)); lifts.forEach((l) => l.park())

  // ---- trucks. The open back stands at the door and the cab points away
  const body3 = truckShapes(); Object.values(body3).forEach(geo)
  const mark = logo && mat('#fff', { map: picture(256, 256, (c) => { c.beginPath(); c.roundRect(0, 0, 256, 256, 56); c.clip(); c.drawImage(logo, 0, 0, 256, 256) }), transparent: true, depthWrite: false }), brand = logo && mat('#fff', { map: words('BOXY', '#0f2a44', 185), transparent: true, depthWrite: false })
  function addTruck(x, width) {
    const root = new THREE.Group(), k = width / 3; root.position.set(x, 0, D / 2 + 0.15 * K); root.scale.setScalar(k); scene.add(root)
    const clear = { transparent: true }, white = mat('#eef3f6', { roughness: 0.4, ...clear }), inside = mat('#9fb0bf', clear), rubber = mat('#10161d', { roughness: 0.95, ...clear }), neon = mat('#4fdcf0', { emissive: '#22b8cf', emissiveIntensity: dark ? 2 : 0.4, ...clear }), red = mat('#c0392b', { emissive: '#ff5a48', emissiveIntensity: 1.2, ...clear }), lamp = mat('#fff7de', { emissive: '#ffe9ae', emissiveIntensity: dark ? 2.4 : 0.8, ...clear })
    const sides = mat('#ffffff', { map: photo('truck-side'), roughness: 0.45, ...clear }), nose = mat('#ffffff', { map: photo('truck-front'), roughness: 0.35, ...clear })
    const { length: L, width: w0, floor: f0, top: t0, axles, wheel } = TRUCK, h0 = t0 - f0, box = (m, bx, by, bz, w, h, d) => add(root, cube, m, bx, by, bz, w, h, d)
    box(inside, 0, f0, L / 2, w0 - 0.08, 0.08, L); box(white, 0, t0, L / 2, w0, 0.06, L); box(white, 0, f0 + h0 / 2, L - 0.04, w0 - 0.02, h0, 0.06)
    const brow = add(root, body3.brow, nose, 0, t0 - 0.45, L + 0.001); brow.castShadow = false
    add(root, body3.cab, [sides, nose])
    for (const s of [-1, 1]) {
      box(inside, s * (w0 / 2 - 0.04), f0 + h0 / 2, L / 2, 0.05, h0, L)
      const face = add(root, body3.wall, sides, s * (w0 / 2 + 0.002), f0 + h0 / 2, L / 2, 1, 1, 1, false); face.rotation.y = (s * Math.PI) / 2
      box(neon, s * (w0 / 2 + 0.01), f0 - 0.02, L / 2, 0.03, 0.05, L); box(neon, s * (w0 / 2 - 0.06), 0.52, 3.9, 0.05, 0.06, 2.6); box(red, s * 1.05, 0.72, -0.02, 0.24, 0.12, 0.05)
      if (logo) {
        const a = add(root, plane, mark, s * (w0 / 2 + 0.012), 2.3, L / 2 + s * 1.45, 1.15, 1.15, 1, false), b = add(root, plane, brand, s * (w0 / 2 + 0.012), 2.3, L / 2 - s * 0.75, 3.4, 0.64, 1, false)
        a.rotation.y = b.rotation.y = (s * Math.PI) / 2; a.renderOrder = b.renderOrder = 1 // over the side panel, which also fades
      }
      for (const z of axles) { const w = add(root, ring, rubber, s * 1, wheel, z, wheel, 0.36, wheel), r = add(root, body3.rim, sides, s * 1.185, wheel, z); w.rotation.z = Math.PI / 2; r.rotation.y = (s * Math.PI) / 2 }
      box(lamp, s * 0.95, 1.05, TRUCK.nose - 0.02, 0.2, 0.14, 0.05); box(rubber, s * 1.42, 2.1, 7.2, 0.2, 0.5, 0.1); box(rubber, s * 1.3, 2.3, 7.2, 0.2, 0.04, 0.04)
    }
    box(rubber, 0, 0.62, L / 2 + 0.6, 0.9, 0.24, L + 1)
    const cargo = Array.from({ length: 12 }, (_, i) => box(carton, ((i % 3) - 1) * 0.76, f0 + 0.04 + (Math.floor(i / 3) % 2) * 0.6 + 0.3, 1.3 + Math.floor(i / 6) * 0.85, 0.7, 0.58, 0.78)), skins = new Set(); root.traverse((m) => m.isMesh && [m.material].flat().forEach((x) => skins.add(x))); skins.delete(carton)
    const z0 = root.position.z
    return { root, cargo, set(away, fade = 1) { root.position.z = z0 + away; root.visible = fade > 0.01; for (const m of skins) { m.opacity = fade; m.transparent = fade < 1 || !!m.map } } }
  }
  const trucks = Array.from({ length: doors }, (_, i) => addTruck(doorX(i), doorW * 0.92)), outbound = carrierXs.map((x) => addTruck(x, carrierW * 0.92)), carrier = outbound[0]
  trucks.forEach((t) => t.set(0, 0)); outbound.forEach((t) => t.set(0, 1))

  // ---- outlines around bins
  const edges = geo(new THREE.EdgesGeometry(cube)), frame = (color) => { const m = new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true }); trash.push(m); return m }, gold = frame(dark ? '#f5b82e' : '#9a6200'), bright = frame(dark ? '#8df0ff' : '#075e6d'), frames = []
  function outline(list) { // [place, 'counting' or 'chosen']
    while (frames.length < list.length) { const f = new THREE.LineSegments(edges, gold); f.renderOrder = 4; scene.add(f); frames.push(f) }
    frames.forEach((f, i) => { f.visible = i < list.length; if (f.visible) { list[i][0].box.getCenter(f.position); list[i][0].box.getSize(f.scale).addScalar(0.08); f.material = list[i][1] === 'counting' ? gold : bright } })
  }

  return {
    scene, places, stations: STATIONS.map(([, x, y]) => ({ x: x * u, y: map.lane + y * u })), W, D, K, X, Z, U, laneZ, wallH, trucks, carrier, carriers: outbound, lifts, sun, tables: benches, desks, blocks: [...places.map(({ box: b }) => ({ x0: b.min.x, x1: b.max.x, z0: b.min.z, z1: b.max.z })), ...desks.map((d) => d.box), ...STATIONS.map(([, x, y]) => ({ x0: X(x * u) - 0.65 * K, x1: X(x * u) + 0.65 * K, z0: laneZ + U(y) - 0.25 * K, z1: laneZ + U(y) + 0.25 * K }))], setBin, setAreas, setTables, setYard, addPerson, outline, doorX, doorH, carrierX: carrierXs[0],
    dispose() { for (const t of trash) t.dispose(); sun.shadow.dispose() },
  }
}
