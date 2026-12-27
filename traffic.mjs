// Who has to wait for whom where forklifts and people share the floor.
// A rack aisle, a gate and a staging lane are narrow: a forklift needs one to itself, people can share. First come, first served.
// Nobody holds one narrow place while waiting for another, so the crew can never lock itself up.
const AHEAD = 3.5, BESIDE = 1 // metres a forklift keeps free of people, in front and to each side

// racks: where the racks begin and end. drive: the forklifts' lines (see waysOf). lanes: the middle of each staging lane.
export function createTraffic({ workers, racks: [back, front], metre, drive, lanes }) {
  const lines = new Map() // narrow place -> who is waiting for it, in order of arrival
  const same = (a, b) => Math.abs(a - b) < 1, inside = (p) => p.y > back && p.y < front
  function narrow(a, b) { // the narrow place that the way from a to b lies in
    if (!same(a.x, b.x)) return null
    if (inside(a) || inside(b)) return `aisle ${Math.round(a.x)}`
    const top = Math.min(a.y, b.y), bottom = Math.max(a.y, b.y)
    if (top > front && bottom < drive.road + 1 && drive.gates.some((g) => same(g, a.x))) return `gate ${Math.round(a.x)}`
    return bottom > drive.road + 1 && lanes.some((x) => same(x, a.x)) ? `lane ${Math.round(a.x)}` : null
  }
  const leaves = (a, b, place) => place.startsWith('aisle') ? !inside(b) : place.startsWith('lane') && b.y < a.y
  function mayEnter(w, place) {
    const line = lines.get(place) ?? [], before = line.includes(w) ? line.slice(0, line.indexOf(w)) : line, clash = (o) => o !== w && (o.riding || w.riding)
    if (workers().some((o) => o.zone === place && clash(o)) || before.some(clash)) { if (!line.includes(w)) lines.set(place, [...line, w]); return false }
    lines.set(place, line.filter((o) => o !== w))
    w.zone = place
    return true
  }
  // Whoever waits for a turn stands aside, or the two could wait for each other for ever. So does whoever has nothing to do.
  function walkerAhead(w, to) {
    const long = Math.hypot(to.x - w.x, to.y - w.y)
    if (long < 1e-9) return false
    const dx = (to.x - w.x) / long, dy = (to.y - w.y) / long
    return workers().some((o) => {
      if (o === w || o.riding || o.held || !o.job) return false
      const x = o.x - w.x, y = o.y - w.y, ahead = x * dx + y * dy
      return ahead > 0 && ahead < Math.min(AHEAD * metre, long + metre) && Math.abs(x * dy - y * dx) < BESIDE * metre
    })
  }
  // Whether w has to stand still now instead of going on to the point `to`.
  return function mustWait(w, to) {
    const place = narrow(w, to)
    if (w.zone && w.zone !== place) w.zone = null
    if (place && w.zone !== place && !leaves(w, to, place) && !mayEnter(w, place)) return true
    return w.riding && walkerAhead(w, to)
  }
}
