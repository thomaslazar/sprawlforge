import { bboxOf, pointAtT, polylineLength, segmentsIntersect, simplifyPolyline, type Pt } from '../geometry'
import * as trig from '../math'
import { hashSeed, mulberry32 } from '../rng'
import { crossOwners, cutWedges, isWedge, refineStretch, ringsMeet, wedgeCut } from './coast'
import { resample } from './metrics'
import { refineIsland, refineLake } from './lakes'
import { METRO_SIZE, type CharacterField, type CoastStretch, type Island, type Lake, type Reach } from './types'

const CHORD_M = 120          // canalised reaches are drawn as chords within this tolerance of the meandered line
const CANAL_MIN_W = 8        // fixed width of a canal, m, at least (a canal is never a stroke)
const CLEAR_M = 30           // a basin keeps this far from every other body
const SEA_MARGIN_M = 20      // the basin rectangle reaches this far past the coast into the sea, so the mouth is open
const MAX_RELIEF_M = 150     // a basin needs a coast that stays this close to its chord
const QUAY_STEP_M = 500      // a quay runs along its chord's axes and their diagonals, re-routed every this much of the coast
const WALL_TILT = 0.1763     // tan 10 deg: the largest tilt of the shore against a basin's end wall
const MIN_LEG_M = 200         // shortest axis leg of a quay step
const HYP = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)

export interface Basin { id: string; ring: Pt[] }
export interface WaterfrontContext { lakes?: Lake[]; islands?: Island[]; estuaryReachIds?: string[] }

/**
 * A built line on the rectilinear module of its chord (spec 8.3): axes along the chord and its normal, the coast sampled every QUAY_STEP_M and
 * joined by an axis leg and a 45 degree leg, collinear runs merged. Ends stay put, so neighbours still join.
 */
export function rectilinear(line: Pt[]): Pt[] {
  const a = line[0], b = line.at(-1)!, l = HYP(a, b)
  if (l < 2 * QUAY_STEP_M) return cutWedges(line)
  const ux = (b.x - a.x) / l, uy = (b.y - a.y) / l, loc = [...resample(line, QUAY_STEP_M), b].map(p => ({ t: (p.x - a.x) * ux + (p.y - a.y) * uy, o: (p.x - a.x) * -uy + (p.y - a.y) * ux }))
  const pts = [loc[0]]
  for (let i = 1; i < loc.length; i++) {
    const p = pts.at(-1)!, q = loc[i]
    const dt = q.t - p.t, d_o = q.o - p.o, ax = Math.abs(dt), ay = Math.abs(d_o)
    if (Math.abs(ax - ay) < MIN_LEG_M) { pts.push(q); continue } // a leg this short is a notch: the step is one run at about 45 degrees
    pts.push(ax >= ay ? { t: p.t + Math.sign(dt) * (ax - ay), o: p.o } : { t: p.t, o: p.o + Math.sign(d_o) * (ay - ax) }, q) // axis leg, then a 45 degree leg
  }
  const out: Pt[] = []
  for (const q of pts) {
    const w = { x: a.x + ux * q.t - uy * q.o, y: a.y + uy * q.t + ux * q.o }, n = out.length
    if (n && HYP(w, out[n - 1]) < 1) continue
    if (n > 1) { const p = out[n - 2], r = out[n - 1], cr = (r.x - p.x) * (w.y - r.y) - (r.y - p.y) * (w.x - r.x); if (Math.abs(cr) < 1e-6 * HYP(p, r) * HYP(r, w)) { out[n - 1] = w; continue } }
    out.push(w)
  }
  out[0] = a; out[out.length - 1] = b
  return cutWedges(out)
}

/** Spec 8.3: built with probability 0.25 + 0.7 c */
const builtAt = (c: number, roll: number) => roll < 0.25 + 0.7 * c

/**
 * Built waterfront. A coast stretch becomes `quay`, or `basin` (with a rectilinear dock cut of 80-400 m into the land, aligned to the stretch's
 * chord) where the coast allows and nothing else water is in the way. Built stretches are drawn as is (ampM 0).
 * A whole reach (not a slice: the reach is the unit that keeps both end nodes exact) becomes `canalised` with the same probability: chords
 * within 120 m of the meandered line, fixed width, quay banks. Stream-width (`asLine`) reaches and estuary reaches never are.
 * Basin ids are `<stretch id>b`; a basin ring is land to water, so it outranks lakes (body priority basin > lake).
 */
export function applyWaterfront(seed: number, character: CharacterField, coast: CoastStretch[], reaches: Reach[], ctx: WaterfrontContext = {}): { coast: CoastStretch[]; reaches: Reach[]; basins: Basin[] } {
  const obstacles = [...(ctx.lakes ?? []).map(l => refineLake(l, seed, 40)), ...(ctx.islands ?? []).map(i => refineIsland(i, seed, 40))].map(ring => ({ ring, box: bboxOf(ring) }))
  const centres = reaches.map(r => ({ r, box: bboxOf(r.centre) }))
  const basins: Basin[] = []
  // 1. which stretches are built, and their final lines: on the rectilinear module; a stretch whose staircase crosses itself or a neighbour, or changes where a river
  // meets the shore, keeps its coast line; a join that makes a land wedge is cut (the first stretch ends on the cut's far end, the next starts there)
  const plan = coast.map(s => {
    const rng = mulberry32(hashSeed(seed, 'waterfront', s.id))
    return { built: builtAt(character(pointAtT(s.line, 0.5)), rng.next()), wantBasin: rng.next() < 0.5, depth: 80 + 320 * rng.next(), lenRoll: rng.next(), posRoll: rng.next() }
  })
  /** how often the reach centre lines cross a line: a quay that gains or loses a crossing has moved a river mouth onto land or off the shore */
  const crossings = (line: Pt[]) => { const lb = bboxOf(line); let n = 0; for (const c of centres) if (!(c.box.x > lb.x + lb.w || lb.x > c.box.x + c.box.w || c.box.y > lb.y + lb.h || lb.y > c.box.y + c.box.h)) for (let i = 1; i < c.r.centre.length; i++) for (let j = 1; j < line.length; j++) if (segmentsIntersect(c.r.centre[i - 1], c.r.centre[i], line[j - 1], line[j])) n++; return n }
  const lines = coast.map((s, i): CoastStretch => plan[i].built ? { ...s, type: 'quay', ampM: 0, line: rectilinear(s.line) } : s)
  const bad = crossOwners(lines.map(s => refineStretch(s, seed, 50)))
  lines.forEach((s, i) => {
    if (!plan[i].built) return
    if (bad.has(i) || crossings(s.line) !== crossings(coast[i].line)) lines[i] = { ...s, line: coast[i].line }
  })
  for (let i = 0; i < lines.length; i++) {
    const c = lines[i], n = lines.findIndex(d => d !== c && HYP(d.line[0], c.line.at(-1)!) < 0.5)
    if (n < 0 || c.line.length < 2 || lines[n].line.length < 2) continue
    const p = c.line.at(-2)!, j = c.line.at(-1)!, r = lines[n].line[1]
    if (!isWedge(p, j, r)) continue
    const [m1, m2] = wedgeCut(p, j, r)
    lines[i] = { ...c, line: [...c.line.slice(0, -1), m1, m2] }
    lines[n] = { ...lines[n], line: [m2, ...lines[n].line.slice(1)] }
  }
  // 2. basins are cut against the final lines, so the ring reaches past the shore it opens onto
  const boxes = new Map(lines.map(s => [s, bboxOf(s.line)]))
  const out = lines.map((s, i): CoastStretch => {
    const q = plan[i]
    if (!q.built) return s
    if (q.wantBasin) {
      const ring = basinRing(s, q.depth, q.lenRoll, q.posRoll)
      if (ring && !blocked(ring, s)) { basins.push({ id: s.id + 'b', ring }); return { ...s, type: 'basin' } }
    }
    return s
  })
  function basinRing(s: CoastStretch, depth: number, lenRoll: number, posRoll: number): Pt[] | null {
    const a = s.line[0], b = s.line.at(-1)!, l = HYP(a, b)
    if (l < 300) return null
    const ux = (b.x - a.x) / l, uy = (b.y - a.y) / l, nx = -uy, ny = ux     // n: left of travel = the sea side
    const len = Math.min(150 + 450 * lenRoll, 0.7 * l), t0 = (l - len) * (0.3 + 0.4 * posRoll), t1 = t0 + len
    let lo = Infinity, hi = -Infinity
    const loc = s.line.map(p => ({ t: (p.x - a.x) * ux + (p.y - a.y) * uy, o: (p.x - a.x) * nx + (p.y - a.y) * ny }))
    for (const q of loc) if (q.t >= t0 - 1 && q.t <= t1 + 1) { lo = Math.min(lo, q.o); hi = Math.max(hi, q.o) }
    for (let i = 1; i < loc.length; i++) for (const t of [t0, t1]) { // the line where it crosses the rectangle's end edges
      const p = loc[i - 1], q = loc[i]
      if ((p.t - t) * (q.t - t) < 0) {
        if (Math.abs(q.o - p.o) > WALL_TILT * Math.abs(q.t - p.t)) return null // the shore meets a basin wall at 80 degrees or more on both sides, or the corner is a land wedge
        const o = p.o + (q.o - p.o) * (t - p.t) / (q.t - p.t); lo = Math.min(lo, o); hi = Math.max(hi, o)
      }
    }
    if (!isFinite(lo) || hi - lo > MAX_RELIEF_M) return null
    const top = hi + SEA_MARGIN_M, bottom = lo - depth, w = (t: number, o: number): Pt => ({ x: a.x + ux * t + nx * o, y: a.y + uy * t + ny * o })
    const ring = [w(t0, top), w(t1, top), w(t1, bottom), w(t0, bottom)]
    return ring.every(p => p.x > 100 && p.y > 100 && p.x < METRO_SIZE - 100 && p.y < METRO_SIZE - 100) ? ring : null
  }
  function blocked(ring: Pt[], own: CoastStretch): boolean {
    const box = bboxOf(ring), pad = CLEAR_M, near = (o: { x: number; y: number; w: number; h: number }) => o.x < box.x + box.w + pad && o.x + o.w > box.x - pad && o.y < box.y + box.h + pad && o.y + o.h > box.y - pad
    for (const o of obstacles) if (near(o.box) && (ringsMeet(ring, o.ring) || tooClose(ring, o.ring))) return true
    for (const bs of basins) if (near(bboxOf(bs.ring)) && (ringsMeet(ring, bs.ring) || tooClose(ring, bs.ring))) return true
    for (const c of centres) {
      if (!near(c.box)) continue
      for (let i = 0; i < c.r.centre.length; i++) {
        const p = c.r.centre[i], pd = c.r.widthM[i] / 2 + CLEAR_M
        if (p.x >= box.x - pd && p.x <= box.x + box.w + pd && p.y >= box.y - pd && p.y <= box.y + box.h + pd && inside(ring, p, pd)) return true
      }
    }
    for (const s of lines) { // another stretch of the coast crossing or inside the rectangle (a peninsula, the far shore of an inlet)
      if (s === own || !near(boxes.get(s)!)) continue
      if (s.line.some(p => inside(ring, p, 0))) return true
      for (let i = 0; i < ring.length; i++) for (let j = 1; j < s.line.length; j++) if (segmentsIntersect(ring[i], ring[(i + 1) % 4], s.line[j - 1], s.line[j])) return true
    }
    return false
  }
  const noCanal = new Set(ctx.estuaryReachIds ?? [])
  const rsOut: Reach[] = []
  const rs = reaches.map((r, i): Reach => rsOut[i] = ((): Reach => {
    if (r.asLine || noCanal.has(r.id) || r.centre.length < 2) return r
    const rng = mulberry32(hashSeed(seed, 'waterfront', r.id))
    if (!builtAt(character(pointAtT(r.centre, 0.5)), rng.next())) return r
    const centre = simplifyPolyline(r.centre, CHORD_M)
    if (centre.length < 2 || polylineLength(centre) < 1) return r
    const cb = bboxOf(centre) // chords cut corners: not where one would cross a reach that does not share a node with this one
    for (let j = 0; j < reaches.length; j++) {
      const o = rsOut[j] ?? reaches[j], ob = centres[j].box
      if (j === i || o.from === r.from || o.from === r.to || o.to === r.from || o.to === r.to) continue
      if (cb.x > ob.x + ob.w || ob.x > cb.x + cb.w || cb.y > ob.y + ob.h || ob.y > cb.y + cb.h) continue
      for (let a = 1; a < centre.length; a++) for (let b = 1; b < o.centre.length; b++) if (segmentsIntersect(centre[a - 1], centre[a], o.centre[b - 1], o.centre[b])) return r
    }
    const w = Math.max(CANAL_MIN_W, r.widthM.reduce((x, y) => x + y, 0) / r.widthM.length)
    return { ...r, programme: 'canalised', bank: 'quay', centre, widthM: centre.map(() => w), oxbows: [] }
  })())
  return { coast: out, reaches: rs, basins }
}

/** distance from p to the ring's edges */
function edgeDist(ring: Pt[], p: Pt): number {
  let min = Infinity
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], dx = b.x - a.x, dy = b.y - a.y, t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
    min = Math.min(min, HYP(p, { x: a.x + dx * t, y: a.y + dy * t }))
  }
  return min
}

/** p inside the convex ring, or within `pad` of it */
function inside(ring: Pt[], p: Pt, pad: number): boolean {
  const side = ring.map((a, i) => { const b = ring[(i + 1) % ring.length]; return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) })
  return side.every(v => v >= 0) || side.every(v => v <= 0) || edgeDist(ring, p) <= pad
}

/** a vertex of one ring within CLEAR_M of the other (`rect` is convex) */
function tooClose(rect: Pt[], o: Pt[]): boolean {
  return o.some(p => inside(rect, p, CLEAR_M)) || rect.some(p => edgeDist(o, p) <= CLEAR_M)
}
