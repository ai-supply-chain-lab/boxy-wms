import { AbsoluteFill, Composition, Easing, Img, interpolate, registerRoot, Sequence, staticFile, useCurrentFrame } from 'remotion'
import data from './day.json'
import { Hall } from './Hall.jsx'
import { sizeIn } from '../../public/paths.js'
import { placed, track } from './track.js'

const W = 1080, H = 1350, FPS = 30, K = sizeIn(data.map)
const SCENES = { hook: 135, race: 350, wait: 165, fix: 215, end: 105 }
const INK = '#f3f7fa', SOFT = '#a9bccd', CYAN = '#5ee3f7', GOLD = '#f5b82e' // as in the carousel: cyan is the crew of 6, gold the crew of 12
const font = { fontFamily: "'IBM Plex Sans'", color: INK, fontWeight: 600, letterSpacing: '-0.02em', lineHeight: 1.08 }
const ramp = (f, from, to, a = 0, b = 1, easing = Easing.inOut(Easing.cubic)) => interpolate(f, [from, to], [a, b], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing })
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)

// ---- moving the scene
let tracks
const tracked = (hall) => tracks ??= (() => { // the packing tables are only known once the building stands
  const desks = hall.desks.map((d) => ({ x: (d.x + hall.W / 2) * 12.5, y: (d.z + hall.D / 2) * 12.5, gap: d.gap * 12.5 })), of = (steps) => track(steps, data.map, K, desks, hall.stations.map((p) => ({ x: p.x, y: p.y })))
  return { people: Object.fromEntries(['hero', 'wait', 'last', 'later'].map((k) => [k, of(data[k].steps)])), days: data.days.map((d) => of(d.keys.map((k) => k.people))) }
})()
function stock(hall, { stock, areas, tables, site }) { stock.forEach(([q, r], i) => hall.setBin(i, q / data.bins[i].cap, r / data.bins[i].cap)); hall.setAreas(areas); hall.setTables(tables ?? site.tables) }
function crowd({ hall, crew, time }, where, count, t, fast) {
  const all = Array.from({ length: count }, (_, i) => where(t, i)), at = placed(where, count, t, hall, data.map.lane, fast ? 0 : undefined)
  crew.forEach((body, i) => {
    body.root.visible = i < count
    if (i >= count) return
    const p = all[i], busy = p.type !== 'idle' && p.type !== 'break', moving = p.walk > 0.5
    body.set({ ...at[i], turn: p.turn, heading: p.heading, walk: p.walk, step: fast ? time * 13 + i : (p.far / 12.5) * (2.4 / K), time, state: { idle: 'idle', break: 'rest', count: 'count' }[p.type] ?? 'work', orders: p.cart, carries: moving && (p.hands || ['receive', 'putaway', 'load'].includes(p.type)), reaches: busy && !moving })
  })
}
const shoot = (camera, from, to, fov = 30) => { camera.fov = fov; camera.position.set(...from); camera.lookAt(...to) }
const moment = (key, count, cam, start = 0, extra) => (s) => { stock(s.hall, data[key]); crowd(s, tracked(s.hall).people[key], count, start + s.time); s.hall.carrier.set(0, 1); extra?.(s); cam(s) }

// ---- words
function Line({ from = 0, to = 1e6, y, size = 64, color = INK, children, style }) {
  const f = useCurrentFrame()
  if (f < from || f >= to) return null
  const show = from === 0 ? 1 : ramp(f, from, from + 9, 0, 1, Easing.out(Easing.cubic)), hide = ramp(f, to - 6, to, 1, 0)
  return <div style={{ ...font, position: 'absolute', left: 72, right: 72, top: y, fontSize: size, color, opacity: Math.min(show, hide), transform: `translateY(${(1 - show) * 26}px)`, ...style }}>{children}</div>
}
const Shade = ({ top = 0.92, bottom = 0.8 }) => <AbsoluteFill style={{ background: `linear-gradient(rgb(5 13 21 / ${top}), rgb(5 13 21 / ${top * 0.75}) 17%, rgb(5 13 21 / 0) 40%, rgb(5 13 21 / 0) 58%, rgb(5 13 21 / ${bottom}))` }} />
const view = { data, width: W, height: H }

function Hook() {
  return <AbsoluteFill>
    <Hall {...view} pose={moment('hero', 12, ({ camera, frame }) => { const t = ramp(frame, 0, SCENES.hook, 0, 1, Easing.inOut(Easing.sin)); shoot(camera, mix([14.6, 2.7, 19.4], [25, 17, 33], t), mix([7.6, 2.2, 14.6], [0.5, -1, 1.5], t), 34) })} />
    <Shade />
    <Line y={96} size={92}>I doubled the warehouse crew.</Line>
    <Line from={42} y={1010} size={210} color={GOLD}>+0</Line>
    <Line from={42} y={1216} size={64}>extra orders shipped</Line>
  </AbsoluteFill>
}

const LAP = [[0, 7], [20, 7], [100, 9], [150, 9], [220, 12 + 50 / 60], [270, 12 + 50 / 60], [295, 14.5]]
const hour = (f) => { const i = Math.max(0, LAP.findLastIndex(([at]) => f >= at)), [a, x] = LAP[i], [b, y] = LAP[i + 1] ?? [a + 1, x]; return ramp(f, a, b, x, y, Easing.inOut(Easing.quad)) }
function Race() {
  const f = useCurrentFrame(), h = hour(f), minutes = Math.round(h * 60)
  const shipped = data.days.map(({ count }) => { const t = (h - 7) * 12, i = Math.min(count.length - 2, Math.floor(t + 1e-6)); return Math.round(count[i] + (count[i + 1] - count[i]) * (t - i)) })
  return <AbsoluteFill style={{ background: '#050d15' }}>
    <div style={{ ...font, position: 'absolute', left: 72, top: 64, fontSize: 104, fontVariantNumeric: 'tabular-nums' }}>{String(Math.floor(minutes / 60)).padStart(2, '0')}:{String(minutes % 60).padStart(2, '0')}</div>
    <div style={{ ...font, position: 'absolute', right: 72, top: 78, fontSize: 34, fontWeight: 500, color: SOFT, textAlign: 'right', letterSpacing: 0, lineHeight: 1.3 }}>Same orders, same building<br />Time-lapse of one shift</div>
    {data.days.map(({ crew }, d) => <div key={crew} style={{ position: 'absolute', left: 36, top: 206 + d * 486, width: W - 72, height: 466, borderRadius: 28, overflow: 'hidden' }}>
      <Hall data={data} width={W - 72} height={466} pose={(s) => {
        const t = (hour(s.frame) - 7) * 4, key = data.days[d].keys[Math.min(data.days[d].keys.length - 1, Math.round(t))]
        stock(s.hall, key); crowd(s, (at, i) => { const p = tracked(s.hall).days[d](at, i); return t % 1 < 0.02 ? { ...p, walk: 0 } : p }, crew, t, true); s.hall.carrier.set(0, 1)
        shoot(s.camera, [1.8, 27, 36], [1.8, 0, 10.4], 21.5)
      }} />
      <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(90deg, rgb(5 13 21 / .82), rgb(5 13 21 / 0) 45%)' }} />
      <div style={{ ...font, position: 'absolute', left: 36, top: 30, fontSize: 54 }}>{crew} people</div>
      <div style={{ ...font, position: 'absolute', left: 36, bottom: 74, fontSize: 132, color: d ? GOLD : CYAN, fontVariantNumeric: 'tabular-nums' }}>{shipped[d]}</div>
      <div style={{ ...font, position: 'absolute', left: 36, bottom: 32, fontSize: 34, fontWeight: 500, color: SOFT, letterSpacing: 0 }}>orders shipped</div>
    </div>)}
    <Line from={100} to={156} y={1212} size={52}>09:00. 12 people are 69 orders ahead.</Line>
    <Line from={220} to={276} y={1212} size={52}>12:50. 6 people have caught up.</Line>
    <Line from={295} y={1212} size={52}>14:30. The truck leaves. 389 each.</Line>
  </AbsoluteFill>
}

function Wait() {
  return <AbsoluteFill>
    <Hall {...view} pose={moment('wait', 12, ({ camera, frame }) => { const t = ramp(frame, 0, SCENES.wait, 0, 1, Easing.inOut(Easing.sin)); shoot(camera, mix([19.4, 2.9, 15.4], [21, 6.4, 12.6], t), mix([7, 1.2, 18.6], [4.6, 0, 18.3], t), 36) }, 0, ({ hall }) => hall.scene.traverse((o) => { if (o.name === 'extinguisher') o.visible = o.position.x < 0 }))} />
    <Shade />
    <Line y={96} size={64} color={SOFT}>10:20, the shift with 12 people</Line>
    <Line from={14} y={1000} size={96}><span style={{ color: GOLD }}>11 of 12</span> are waiting for work.</Line>
  </AbsoluteFill>
}

// ---- daylight pictures for the carousel, one per frame
const SHOTS = [
  ['hero', 12, 1, [25, 22, 36], [0.5, 6.8, 0], 40],
  ['wait', 12, 0, [17.6, 2.5, 13.8], [7.6, 2.55, 18.4], 38],
  ['last', 6, 33, [24, 10, 54], [5.5, 6.8, 22], 34],
  ['later', 6, 6, [27, 11, 38], [6.5, 6.6, 15], 38],
  ['hero', 12, 6, [0, 40, 46], [0, 9.5, 0], 41],
]
function Stills() {
  const [key, count, time, from, to, fov] = SHOTS[useCurrentFrame()]
  return <Hall {...view} scale={2} samples={48} dark={false} pose={(s) => moment(key, count, ({ camera }) => shoot(camera, from, to, fov), 0, ({ hall }) => { if (key === 'last') hall.carrier.set(8, 1) })({ ...s, time })} />
}

const CUT = 95
function Fix() {
  const f = useCurrentFrame(), orders = Math.round(ramp(f, CUT + 20, CUT + 60, 389, 404, Easing.out(Easing.quad)))
  return <AbsoluteFill>
    <Sequence durationInFrames={CUT}>
      <Hall {...view} pose={moment('last', 6, ({ camera, frame }) => shoot(camera, mix([25, 9, 42], [28, 11, 47], ramp(frame, 0, CUT)), mix([8, 0.5, 19], [9, 0, 24], ramp(frame, 0, CUT)), 32), 28.5, ({ hall, time }) => { const t = Math.max(0, time - 1); hall.carrier.set(t * t * 4.2, 1) })} />
      <Shade />
      <Line y={96} size={64}>14:30. The truck leaves.<br /><span style={{ color: SOFT }}>4 of 6 people are still working.</span></Line>
    </Sequence>
    <Sequence from={CUT}>
      <Hall {...view} pose={moment('later', 6, ({ camera, frame }) => shoot(camera, mix([27, 10, 33], [24, 13, 34], ramp(frame, 0, 120)), mix([7, 1, 12], [6, 0.5, 11], ramp(frame, 0, 120)), 32), 6)} />
      <Shade bottom={0.92} />
      <Line y={96} size={76}>So I kept 6 people and moved the truck 30 minutes later.</Line>
      <Line from={20} y={960} size={190} color={CYAN} style={{ fontVariantNumeric: 'tabular-nums' }}>{orders}</Line>
      <Line from={20} y={1160} size={60}>orders shipped, not 389</Line>
      <Line from={62} y={1234} size={60}>+15 orders, 0 extra people</Line>
    </Sequence>
  </AbsoluteFill>
}

function End() {
  return <AbsoluteFill>
    <Hall {...view} pose={moment('hero', 12, ({ camera, frame }) => { const a = 0.72 - frame * 0.0009; shoot(camera, [Math.sin(a) * 46, 32, Math.cos(a) * 46], [0, 3.5, 0], 34) }, 6)} />
    <AbsoluteFill style={{ background: 'rgb(5 13 21 / .62)' }} />
    <Line y={330} size={118}>What is holding your warehouse back?</Line>
    <Line from={12} y={790} size={52} color={SOFT} style={{ fontWeight: 500, letterSpacing: 0, lineHeight: 1.3 }}>Simulate it before you hire.</Line>
    <div style={{ ...font, position: 'absolute', left: 72, bottom: 84, display: 'flex', alignItems: 'center', gap: 28, fontSize: 72 }}><Img src={staticFile('logo.svg')} style={{ width: 120, height: 120, borderRadius: 26 }} />BOXY</div>
    <div style={{ ...font, position: 'absolute', right: 72, bottom: 104, fontSize: 32, fontWeight: 500, color: SOFT, textAlign: 'right', letterSpacing: 0, lineHeight: 1.35 }}>Simulated shift,<br />made-up data</div>
  </AbsoluteFill>
}

const parts = [[SCENES.hook, Hook], [SCENES.race, Race], [SCENES.wait, Wait], [SCENES.fix, Fix], [SCENES.end, End]], length = parts.reduce((a, [n]) => a + n, 0)
const Video = () => <AbsoluteFill style={{ background: '#050d15' }}>{parts.map(([n, Part], i) => <Sequence key={i} from={parts.slice(0, i).reduce((a, [m]) => a + m, 0)} durationInFrames={n}><Part /></Sequence>)}</AbsoluteFill>
registerRoot(() => <>
  <Composition id="boxy" component={Video} width={W} height={H} fps={FPS} durationInFrames={length} />
  <Composition id="stills" component={Stills} width={W} height={H} fps={FPS} durationInFrames={SHOTS.length} />
</>)
