import { boxOf, pointInRings, ringArea, segmentsIntersect, simplifyPolyline, type Pt } from '../geometry'
import { unionPositive } from '../clip'
import { shoreNear } from '../hydro/clip'
import { inWater } from '../sector/bridges'
import { simplifyFace } from '../streets/graph'
import { STRIP_HALF, levelAt, nearestT } from '../streets/highway'
import type { RoadIndex } from '../streets/trace'
import { distToPolyline } from '../geometry'
import type { Road, RoadClass, Terrain } from '../types'
import * as trig from '../math'

/** no building vertex stands within this many m of a beach shore line (lots/index.ts); SETBACK.beach is the setback of the block edge on it */
export const BEACH_CLEAR = 15
/** the green verge each side of an open stream's bank: no building within half the stream's width plus this of its centre line */
export const STREAM_VERGE_M = 8
/** half-width of an open stream's no-build corridor (water, bank, verge) */
export const streamClear = (s: { widthM: number[] }): number => Math.max(...s.widthM) / 2 + STREAM_VERGE_M
export const SETBACK = { street: 7.5, ramp: 7.0, arterial: 12.0, sunken: 19.0, highway: STRIP_HALF, water: 5.0, beach: 25.0, window: 0, ground: 6.0, other: 7.5 }

/** pad: the frame reaches `pad` past [0, sizeM] (a model in window coordinates, overscan); the generator's own frame has none */
export interface SetbackCtx { index: RoadIndex; highway?: Road; terrain: Terrain; sizeM: number; grounds: Pt[][]; pad?: number }

const BY_CLASS: Record<RoadClass, number> = { street: SETBACK.street, ramp: SETBACK.ramp, arterial: SETBACK.arterial, highway: SETBACK.highway }
const REACH = 2

const dirOf = (a: Pt, b: Pt): Pt => { const l = trig.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l } }
/** unit inward normal of a counter-clockwise (ringArea > 0) edge */
const inward = (d: Pt): Pt => ({ x: -d.y, y: d.x })

/**
 * one setback per edge i -> i+1 (R2): the largest of everything within 2 m of the edge midpoint, else 'other'.
 * With `original` (the unsimplified ring `footprint` was simplified from), an edge between two of its vertices takes the
 * largest setback of the original edges it replaced: a simplified midpoint can sit up to 2 m off its road and miss it.
 */
export function edgeSetbacks(footprint: Pt[], ctx: SetbackCtx, original?: Pt[]): number[] {
  const own = classify(footprint, ctx)
  if (!original) return own
  const o = (ringArea(original) >= 0) === (ringArea(footprint) >= 0) ? original : [...original].reverse()
  const os = classifyOnce(o, ctx), n = o.length
  const key = (p: Pt) => `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}` // clipper output sits on the 1 mm grid
  const at = new Map<string, number>()
  o.forEach((p, k) => { if (!at.has(key(p))) at.set(key(p), k) })
  return footprint.map((a, i) => {
    const ia = at.get(key(a)), ib = at.get(key(footprint[(i + 1) % footprint.length]))
    if (ia === undefined || ib === undefined || ia === ib) return own[i]
    let s = -1
    for (let k = ia; k !== ib; k = (k + 1) % n) s = Math.max(s, os[k])
    return s
  })
}

const classified = new WeakMap<Pt[], { ctx: SetbackCtx; os: number[] }>()
/** `classify` of a block's simplified outline, once per ring object and context: every piece of the block asks for it */
function classifyOnce(footprint: Pt[], ctx: SetbackCtx): number[] {
  const hit = classified.get(footprint)
  if (hit && hit.ctx === ctx) return hit.os
  const os = classify(footprint, ctx)
  classified.set(footprint, { ctx, os })
  return os
}

function classify(footprint: Pt[], ctx: SetbackCtx): number[] {
  const sign = ringArea(footprint) >= 0 ? 1 : -1
  return footprint.map((a, i) => {
    const b = footprint[(i + 1) % footprint.length]
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    let s = -1
    ctx.index.forEachInRadius(m, REACH, (seg) => { s = Math.max(s, BY_CLASS[seg.cls]) })
    if (ctx.highway) {
      const { dist, t } = nearestT(m, ctx.highway.points)
      if (dist <= REACH) s = Math.max(s, ctx.highway.segments && levelAt(ctx.highway.segments, t) === 'sunken' ? SETBACK.sunken : SETBACK.highway)
    }
    const n = inward(dirOf(a, b))
    if (inWater(ctx.terrain, { x: m.x - sign * n.x * 3, y: m.y - sign * n.y * 3 })) s = Math.max(s, SETBACK.water)
    const bs = ctx.terrain.shores?.length ? shoreNear(ctx.terrain, m, SETBACK.beach) : null
    if (bs?.shore.type === 'beach') s = Math.max(s, SETBACK.beach - bs.dist) // the setback reaches 25 m from the sand, from an edge anywhere within that strip (not only the 8 m next to it) // a beach keeps a no-build strip: green, plaza and promenade only (the block edge lies a few m inland of the shore line)
    const pad = ctx.pad ?? 0
    if (Math.min(m.x + pad, m.y + pad, ctx.sizeM + pad - m.x, ctx.sizeM + pad - m.y) <= REACH) s = Math.max(s, SETBACK.window)
    if (ctx.grounds.some((g) => distToPolyline(m, [...g, g[0]]) <= REACH)) s = Math.max(s, SETBACK.ground)
    return s < 0 ? SETBACK.other : s
  })
}

/** counter-clockwise ring with its per-edge values (reversal re-maps the edges) */
const ccw = (ring: Pt[], vals: number[]): { ring: Pt[]; vals: number[] } => {
  if (ringArea(ring) >= 0) return { ring, vals }
  const n = ring.length
  return { ring: [...ring].reverse(), vals: ring.map((_, j) => vals[(n - 2 - j + 2 * n) % n]) }
}

const MIN_PIECE = 200
const SMALL_TURN = (10 * Math.PI) / 180
const SIDE_TURN = (25 * Math.PI) / 180

/** R3: inward offset by per-edge setbacks, bisector joins, positive-fill union; CCW pieces >= 200 m². Holes are dropped (ponytail: a pinched ring that closes on itself loses its courtyard). */
export function buildable(footprint: Pt[], setbacks: number[]): Pt[][] {
  const { ring, vals } = ccw(footprint, setbacks)
  const n = ring.length
  const d = ring.map((a, i) => dirOf(a, ring[(i + 1) % n]))
  const out: Pt[] = []
  for (let i = 0; i < n; i++) {
    const p = (i + n - 1) % n
    const v = ring[i]
    const [dp, dc, np, nc] = [d[p], d[i], inward(d[p]), inward(d[i])]
    const [sp, sc] = [vals[p], vals[i]]
    const cross = dp.x * dc.y - dp.y * dc.x
    const turn = trig.atan2(cross, dp.x * dc.x + dp.y * dc.y)
    if (cross > 0 && Math.abs(turn) >= SMALL_TURN) {
      // convex and sharp: lines meet; fall back to the bisector when the meeting point is too far out
      const p1 = { x: v.x + np.x * sp, y: v.y + np.y * sp }
      const p2 = { x: v.x + nc.x * sc, y: v.y + nc.y * sc }
      const t = ((p2.x - p1.x) * dc.y - (p2.y - p1.y) * dc.x) / cross
      const x = { x: p1.x + dp.x * t, y: p1.y + dp.y * t }
      if (trig.hypot(x.x - v.x, x.y - v.y) <= 2 * Math.max(sp, sc)) { out.push(x); continue }
    }
    const l = trig.hypot(np.x + nc.x, np.y + nc.y) || 1
    const b = { x: (np.x + nc.x) / l, y: (np.y + nc.y) / l }
    const ka = sp / Math.max(0.1, b.x * np.x + b.y * np.y)
    const kb = sc / Math.max(0.1, b.x * nc.x + b.y * nc.y)
    out.push({ x: v.x + b.x * ka, y: v.y + b.y * ka }, { x: v.x + b.x * kb, y: v.y + b.y * kb })
  }
  return unionPositive(out.map((q) => [q.x, q.y]))
    .map((poly) => poly[0].slice(0, -1).map(([x, y]) => ({ x, y })))
    // an inset is never bigger than its footprint: a sliver ring (S42 B6210, a 4-vertex triangle of 0.2 m2) offsets to a big polygon past the land edge, in the water
    .filter((r) => ringArea(r) >= MIN_PIECE && ringArea(r) <= Math.abs(ringArea(footprint)))
}

export interface Side { pts: Pt[]; chord: [Pt, Pt]; setback: number }

/** R4: maximal chains of edges turning < 25° between consecutive edges with one setback class */
export function sidesOf(piece: Pt[], edgeSetback?: number[]): Side[] {
  const n = piece.length
  const sb = (i: number) => edgeSetback?.[i] ?? 0
  const d = piece.map((a, i) => dirOf(a, piece[(i + 1) % n]))
  const brk = (i: number) => { // break between edge i-1 and edge i
    const p = (i + n - 1) % n
    return sb(p) !== sb(i) || Math.abs(trig.atan2(d[p].x * d[i].y - d[p].y * d[i].x, d[p].x * d[i].x + d[p].y * d[i].y)) >= SIDE_TURN
  }
  const start = Array.from({ length: n }, (_, i) => i).find(brk)
  if (start === undefined) return [{ pts: [...piece, piece[0]], chord: [piece[0], piece[n >> 1]], setback: sb(0) }] // ponytail: closed smooth ring, chord = diameter
  const sides: Side[] = []
  let pts: Pt[] = []
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n
    if (k > 0 && brk(i)) { pts.push(piece[i]); sides.push({ pts, chord: [pts[0], piece[i]], setback: sb((i + n - 1) % n) }); pts = [] }
    pts.push(piece[i])
  }
  pts.push(piece[start])
  sides.push({ pts, chord: [pts[0], piece[start]], setback: sb((start + n - 1) % n) })
  return sides
}

/** setback of each piece edge: the footprint edge whose offset line holds its midpoint (±0.05 m); bisector joins take the previous edge's */
export function pieceSetbacks(piece: Pt[], footprint: Pt[], setbacks: number[]): number[] {
  const f = ccw(footprint, setbacks)
  const fn = f.ring.length
  const res: (number | undefined)[] = piece.map((a, j) => {
    const b = piece[(j + 1) % piece.length]
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    // an offset line runs past its edge's span where a bisector join extends it: by the larger adjacent setback at each end
    let best = -1, bestGap = Infinity
    f.ring.forEach((p, k) => {
      const q = f.ring[(k + 1) % fn]
      const dk = dirOf(p, q), nk = inward(dk), len = trig.hypot(q.x - p.x, q.y - p.y)
      if (Math.abs((m.x - p.x) * nk.x + (m.y - p.y) * nk.y - f.vals[k]) > 0.05) return
      const along = (m.x - p.x) * dk.x + (m.y - p.y) * dk.y
      const lo = -Math.max(f.vals[k], f.vals[(k + fn - 1) % fn]) - 0.05
      const hi = len + Math.max(f.vals[k], f.vals[(k + 1) % fn]) + 0.05
      if (along < lo || along > hi) return
      const gap = Math.max(0, -along, along - len) // distance to the un-extended span; ties keep the first
      if (gap < bestGap) { best = k; bestGap = gap }
    })
    return best < 0 ? undefined : f.vals[best]
  })
  const n = res.length
  for (let pass = 0; pass < 2; pass++) for (let j = 0; j < n; j++) if (res[j] === undefined) res[j] = res[(j + n - 1) % n]
  return res.map((v) => v ?? SETBACK.other)
}

/** a 16-gon holding the disc of radius r around c */
const disc = (c: Pt, r: number): Pt[] => {
  const R = r / trig.cos(Math.PI / 16)
  return Array.from({ length: 16 }, (_, k) => ({ x: c.x + R * trig.cos(((k + 0.5) * Math.PI) / 8), y: c.y + R * trig.sin(((k + 0.5) * Math.PI) / 8) }))
}

/**
 * R2 safety net: the strip (rectangle + end discs) of every road segment that comes nearer the piece than its class
 * setback less SIMPLIFY_SLACK. The buildable minus these keeps every point at least setback - 2 m from every
 * centreline, where the per-edge classification misses a road that curves off an edge midpoint or runs along a window
 * edge. The 2 m are R1's simplification budget: a chord may sit that far inside its road side (T8 allows it); cutting
 * those too would carve most pieces into disc arcs (P1 +40 %).
 */
export const SIMPLIFY_SLACK = 2

export function roadClearance(piece: Pt[], ctx: SetbackCtx): Pt[][] {
  const bb = boxOf(piece), closed = [...piece, piece[0]]
  const near = (a: Pt, b: Pt, s: number): boolean => {
    if (Math.max(a.x, b.x) < bb.x0 - s || Math.min(a.x, b.x) > bb.x1 + s || Math.max(a.y, b.y) < bb.y0 - s || Math.min(a.y, b.y) > bb.y1 + s) return false
    if (pointInRings(a, [piece]) || piece.some((p, i) => segmentsIntersect(a, b, p, piece[(i + 1) % piece.length]))) return true
    return Math.min(distToPolyline(a, closed), distToPolyline(b, closed), ...piece.map((p) => distToPolyline(p, [a, b]))) < s - 1e-3
  }
  const out: Pt[][] = []
  const add = (a: Pt, b: Pt, s0: number) => {
    const s = s0 - SIMPLIFY_SLACK
    if (!near(a, b, s)) return
    const n = inward(dirOf(a, b))
    out.push([{ x: a.x - n.x * s, y: a.y - n.y * s }, { x: b.x - n.x * s, y: b.y - n.y * s }, { x: b.x + n.x * s, y: b.y + n.y * s }, { x: a.x + n.x * s, y: a.y + n.y * s }], disc(a, s), disc(b, s))
  }
  const c = { x: (bb.x0 + bb.x1) / 2, y: (bb.y0 + bb.y1) / 2 }, R = trig.hypot(bb.x1 - bb.x0, bb.y1 - bb.y0) / 2 + SETBACK.arterial
  ctx.index.forEachInRadius(c, R, (seg) => add(seg.a, seg.b, BY_CLASS[seg.cls]))
  const hw = ctx.highway
  if (hw) {
    const pts = hw.points
    let total = 0
    for (let i = 0; i + 1 < pts.length; i++) total += trig.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y)
    let acc = 0
    for (let i = 0; i + 1 < pts.length; i++) {
      const l = trig.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y)
      add(pts[i], pts[i + 1], hw.segments && levelAt(hw.segments, (acc + l / 2) / (total || 1)) === 'sunken' ? SETBACK.sunken : SETBACK.highway)
      acc += l
    }
  }
  // an open stream's corridor is cut out of the piece, so lots lay out on the land beside it
  for (const st of ctx.terrain.streams ?? []) {
    const s = streamClear(st)
    for (let i = 1; i < st.centre.length; i++) {
      const a = st.centre[i - 1], b = st.centre[i]
      if (!near(a, b, s)) continue
      const n = inward(dirOf(a, b))
      out.push([{ x: a.x - n.x * s, y: a.y - n.y * s }, { x: b.x - n.x * s, y: b.y - n.y * s }, { x: b.x + n.x * s, y: b.y + n.y * s }, { x: a.x + n.x * s, y: a.y + n.y * s }], disc(a, s), disc(b, s))
    }
  }
  return out
}

/** R1: simplifyFace, then Douglas-Peucker at 2 m on the closed ring */
export function simplifyR1(fp: Pt[]): Pt[] {
  const f = simplifyFace(fp)
  const s = simplifyPolyline([...f, f[0]], 2).slice(0, -1)
  return s.length >= 3 ? s : f
}
