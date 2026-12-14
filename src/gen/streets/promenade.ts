import { inWindow, polylineLength, segmentsIntersect, simplifyPolyline, type Pt } from '../geometry'
import { RING_ID_PREFIX } from '../landmarks/place'
import { inWater } from '../sector/bridges'
import type { Road, Terrain } from '../types'
import { smoothBends } from './smooth'
import * as trig from '../math'

/** a coast road: the stretch of an arterial within BAND of the sea, running at least MIN_RUN along it */
const BAND = 130, MIN_RUN = 120
/** the bend into the junction cut off a coast road's end before it is carried on (m) */
const TRIM = 60
/** the longest gap between two coast roads (m), and the longest detour along the coast against the chord */
const MAX_GAP = 700, MIN_GAP = 40, DETOUR = 1.5
const STEP = 10

type Seg = { a: Pt; b: Pt; ring: number; i: number }
const dist = (p: Pt, q: Pt) => trig.hypot(p.x - q.x, p.y - q.y)
const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

/** shore types a promenade follows: built quays and beaches (marsh, cliff and rock have none) */
const WALKABLE = new Set(['quay', 'beach'])
/** a promenade keeps this far from the water (m) */
const OFF_MIN = 15, OFF_MAX = 40

/** slices of one shore that touch within this (m) are one stretch: the hydrography splits it at every type change */
const JOIN_M = 6
/** the offset eases from the road end's own distance to the 15-40 m band over this run from each end (m) */
const TAPER = 100

/**
 * the walkable shore edges of every body (sea, lake, river). Contiguous quay and beach slices chain into one stretch (a promenade bridges a
 * quay-beach change); a marsh, cliff or rock slice breaks the chain. `ring` is the chain, `i` the edge index along it.
 */
function shoreEdges(terrain: Terrain): Seg[] {
  const pool = (terrain.shores ?? []).filter((s) => WALKABLE.has(s.type) && s.line.length >= 2).map((s) => s.line), out: Seg[] = []
  const near = (p: Pt, q: Pt) => dist(p, q) <= JOIN_M
  for (let ring = 0; pool.length; ring++) {
    const c = [...pool.pop()!]
    for (let grown = true; grown;) {
      grown = false
      for (let k = 0; k < pool.length && !grown; k++) {
        const l = pool[k], end = c[c.length - 1], start = c[0]
        const next = near(end, l[0]) ? l.slice(1) : near(end, l[l.length - 1]) ? [...l].reverse().slice(1) : null
        const prev = near(start, l[l.length - 1]) ? l.slice(0, -1) : near(start, l[0]) ? [...l].reverse().slice(0, -1) : null
        if (next) c.push(...next); else if (prev) c.unshift(...prev); else continue
        pool.splice(k, 1); grown = true
      }
    }
    for (let i = 0; i + 1 < c.length; i++) out.push({ a: c[i], b: c[i + 1], ring, i })
  }
  return out
}

/** nearest sea point; `key` orders points along the coast (ring, then edge index and fraction) */
function nearest(p: Pt, sea: Seg[]): { d: number; s: Pt; ring: number; key: number } {
  // ponytail: a linear scan over every shore edge; a grid index if a coast ever holds tens of thousands of edges
  let best = { d: Infinity, s: p, ring: -1, key: 0 }
  for (const g of sea) {
    const dx = g.b.x - g.a.x, dy = g.b.y - g.a.y, t = Math.max(0, Math.min(1, ((p.x - g.a.x) * dx + (p.y - g.a.y) * dy) / (dx * dx + dy * dy || 1)))
    const s = { x: g.a.x + t * dx, y: g.a.y + t * dy }, d = dist(p, s)
    if (d < best.d) best = { d, s, ring: g.ring, key: g.i + t }
  }
  return best
}

/** p moved along the sea normal to `off` from the sea */
function atOffset(p: Pt, sea: Seg[], off: number): Pt {
  let q = p
  for (let k = 0; k < 3; k++) {
    const n = nearest(q, sea), l = n.d || 1
    q = { x: n.s.x + ((q.x - n.s.x) / l) * off, y: n.s.y + ((q.y - n.s.y) / l) * off }
  }
  return q
}

/** pts without their last `len` metres (the cut point exact) */
function trimEnd(pts: Pt[], len: number): Pt[] {
  let left = len
  for (let i = pts.length - 1; i > 0; i--) {
    const l = dist(pts[i - 1], pts[i])
    if (l >= left) return [...pts.slice(0, i), lerp(pts[i], pts[i - 1], left / l)]
    left -= l
  }
  return [pts[0]]
}

/** a coast road's end: the road's `end` lies in the band, the road runs MIN_RUN along the coast before it; `p` the trimmed end, `d` its sea distance */
type End = { road: number; end: 0 | 1; p: Pt; d: number; ring: number; key: number; heads: number }

function coastEnd(pts: Pt[], end: 0 | 1, sea: Seg[]): Omit<End, 'road' | 'end'> | null {
  const ps = end === 1 ? pts : [...pts].reverse() // the end last
  const e = nearest(ps[ps.length - 1], sea)
  if (e.d > BAND) return null
  let len = 0, i = ps.length - 1
  while (i > 0 && nearest(ps[i - 1], sea).d <= BAND) { len += dist(ps[i - 1], ps[i]); i-- }
  if (len < TRIM + MIN_RUN || dist(nearest(ps[i], sea).s, e.s) < MIN_RUN) return null
  const cut = trimEnd(ps, TRIM), p = cut[cut.length - 1], n = nearest(p, sea)
  if (n.ring !== e.ring) return null
  return { p, d: n.d, ring: n.ring, key: n.key, heads: Math.sign(e.key - n.key) }
}

/** the path between two trimmed ends at their sea distances (blended), or null when it leaves the land or detours */
function pathBetween(a: End, b: End, sea: Seg[], terrain: Terrain, sizeM: number): Pt[] | null {
  const chord = dist(a.p, b.p)
  if (chord < MIN_GAP || chord > MAX_GAP) return null
  const n = Math.ceil(chord / STEP), pts = [a.p]
  for (let i = 1; i < n; i++) {
    const raw = a.d + ((b.d - a.d) * i) / n, banded = Math.min(OFF_MAX, Math.max(OFF_MIN, raw)), w = Math.min(1, (Math.min(i, n - i) * chord) / n / TAPER)
    pts.push(atOffset(lerp(a.p, b.p, i / n), sea, raw + (banded - raw) * w)) // an end keeps its own distance, the run settles into the band
  }
  pts.push(b.p)
  for (let i = 1; i < pts.length; i++) if (dist(pts[i - 1], pts[i]) > 4 * STEP) return null // the offset jumped (a headland or an inlet)
  if (polylineLength(pts) > DETOUR * chord) return null
  if (pts.some((p) => inWater(terrain, p) || !inWindow(p, sizeM))) return null
  return pts
}

/** the path crosses one of `lines` away from its two ends (15 m) */
function crosses(pts: Pt[], lines: Pt[][]): boolean {
  const a = pts[0], b = pts[pts.length - 1], end = (p: Pt) => dist(p, a) < 15 || dist(p, b) < 15
  for (let i = 1; i < pts.length; i++) {
    if (end(pts[i]) || end(pts[i - 1])) continue
    for (const line of lines) for (let j = 1; j < line.length; j++) if (segmentsIntersect(pts[i - 1], pts[i], line[j - 1], line[j])) return true
  }
  return false
}
/**
 * Coast roads carried on (user 2026-12-08): where an arterial running along the sea ends by bending into a junction and the next coast
 * road along the shore begins within MAX_GAP, the two become one road following the coast between them (their end bends cut away); the
 * roads it passes keep running down to the shore and cross it. Every other coast road, end and inland bend stays as traced.
 * Any body's quay or beach shore gets them (sea, lake, river), a marsh, cliff or rock shore none; they keep 15-40 m off the water. `fixed`: roads it may not cross (the highway, frontage roads).
 */
export function shorePromenade(arterials: Road[], terrain: Terrain, sizeM: number, fixed: Pt[][]): Road[] {
  const sea = shoreEdges(terrain)
  if (!sea.length) return arterials
  const ends: End[] = []
  arterials.forEach((r, road) => {
    if (r.id.startsWith(RING_ID_PREFIX) || r.points.length < 2) return
    for (const end of [0, 1] as const) { const c = coastEnd(r.points, end, sea); if (c && c.heads) ends.push({ ...c, road, end }) }
  })
  ends.sort((x, y) => x.ring - y.ring || x.key - y.key)
  // a bridge: an end heading up the coast, then the next end along it heading back down (the two face each other across the gap)
  const bridges: { a: End; b: End; pts: Pt[] }[] = []
  for (let i = 0; i + 1 < ends.length; i++) {
    const a = ends[i], b = ends[i + 1]
    if (a.ring !== b.ring || a.heads < 0 || b.heads > 0 || a.road === b.road) continue
    const pts = pathBetween(a, b, sea, terrain, sizeM)
    if (pts && !crosses(pts, fixed)) bridges.push({ a, b, pts: simplifyPolyline(pts, 5) })
  }
  if (!bridges.length) return arterials
  // merge: road a (its end trimmed) + the bridge + road b (trimmed); a road end is found by its endpoint, which merging keeps
  const roads: (Road | null)[] = arterials.map((r) => r)
  const tip = (e: End) => arterials[e.road].points[e.end === 0 ? 0 : arterials[e.road].points.length - 1]
  const find = (q: Pt) => { for (let k = 0; k < roads.length; k++) { const r = roads[k]; if (r?.points[0] === q) return { k, r, end: 0 }; if (r?.points[r.points.length - 1] === q) return { k, r, end: 1 } } return null }
  const joints = new Set<Pt>()
  for (const { a, b, pts } of bridges) {
    const x = find(tip(a)), y = find(tip(b))
    if (!x || !y || x.k === y.k) continue // it would close a loop
    const pa = x.end === 1 ? x.r.points : [...x.r.points].reverse(), pb = y.end === 0 ? y.r.points : [...y.r.points].reverse()
    const merged = [...trimEnd(pa, TRIM).slice(0, -1), ...pts, ...trimEnd([...pb].reverse(), TRIM).reverse().slice(1)]
    joints.add(pts[0]); joints.add(pts[pts.length - 1])
    roads[x.k] = { ...x.r, points: merged }; roads[y.k] = null
  }
  // smooth only the bridges and the joints: the roads' own vertices stay
  const own = new Set(arterials.flatMap((r) => r.points))
  return roads.flatMap((r, k) => (!r ? [] : r === arterials[k] ? [r] : [{ ...r, points: smoothBends(r.points, 120, (v) => own.has(v) && !joints.has(v)) }]))
}
