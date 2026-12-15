import { inflateFast as inflate, intersection, type Geom } from '../../clip'
import { distToPolyline, interiorCentroid, pointInRings, ringArea, ringNearPolyline, segHit, segmentsIntersect, type Pt } from '../../geometry'
import type { Rng } from '../../rng'
import type { Furniture, FurnitureKind } from '../../types'
import { drawLobes, lobedPond } from '../parks'
import type { Programme } from './programmes'

/** ponds keep this far from the lot edge, structures this far */
const POND_EDGE = 4, STRUCT_EDGE = 3
/** structures and ponds keep this far from each other */
const GAP = 3
const TRIES = 40, CANDS = 5
const ring = (r: Pt[]) => r.map((q) => [q.x, q.y] as [number, number])
const span = (a: number, b: number, rng: Rng) => a + rng.next() * (b - a)

/** a w x d rectangle centred on c, turned by `ang` */
const rect = (c: Pt, w: number, d: number, ang: number): Pt[] => {
  const ca = Math.cos(ang), sa = Math.sin(ang)
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({ x: c.x + (x * w / 2) * ca - (y * d / 2) * sa, y: c.y + (x * w / 2) * sa + (y * d / 2) * ca }))
}

/** footprint sizes by kind, m: [min, max] for each side (pavilion 6-14 and never square, kiosk 3-5, playground 15-30) */
const SIZE: Partial<Record<FurnitureKind, [number, number]>> = { pavilion: [6, 14], kiosk: [3, 5], playground: [15, 30], shed: [3, 6] }
/** a playground needs a lot this big, m2 */
const PLAYGROUND_AREA = 2500

/**
 * Ponds and structures of one green lot, placed first so paths can run to them and woods keep off them.
 * `o.off` is water and holes to stay clear of. Nothing is placed in a lot under the programme's `minArea`.
 * Ponds are lobed polygons at least 4 m from the lot edge; a fountain is not placed here (`fountainAt`, once paths exist).
 * Draws: per pond the lobes, then per try the centre; per structure its size, then per try the centre.
 */
export function features(lot: Pt[], prog: Programme, rng: Rng, o: { off?: Geom[] } = {}): Furniture[] {
  const area = Math.abs(ringArea(lot))
  if (area < prog.minArea || area < 400) return []
  const xs = lot.map((q) => q.x), ys = lot.map((q) => q.y), x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0
  // the lot's longest edge sets the way rectangles and ponds lie
  const ang = lot.reduce((b, q, i) => { const n = lot[(i + 1) % lot.length], l = Math.hypot(n.x - q.x, n.y - q.y); return l > b.l ? { l, a: Math.atan2(n.y - q.y, n.x - q.x) } : b }, { l: 0, a: 0 }).a
  const items: Furniture[] = [], grown: Geom[] = []
  const fits = (r: Pt[], edge: number): boolean => {
    const closed = [...lot, lot[0]]
    if (!r.every((p) => pointInRings(p, [lot]) && distToPolyline(p, closed) >= edge)) return false
    // vertices inside the lot can still have a lot edge cross between them (a notch, a reflex corner)
    for (let i = 0; i < r.length; i++) for (let j = 0; j < lot.length; j++) if (segmentsIntersect(r[i], r[(i + 1) % r.length], lot[j], lot[(j + 1) % lot.length])) return false
    if (lot.some((q) => pointInRings(q, [r]))) return false
    if ((o.off ?? []).some((g) => intersection([ring(r)], g).length)) return false
    return !grown.some((g) => intersection([ring(r)], g).length)
  }
  const add = (kind: FurnitureKind, r: Pt[]) => { items.push({ kind, ring: r }); centres.push(interiorCentroid(r)); grown.push(inflate(ring(r), GAP)) }
  // of up to CANDS fitting footprints the one farthest from what is placed, so gathering spots spread over a big lot (the first one when nothing is placed)
  const centres: Pt[] = []
  const farthest = (cs: Pt[][]): Pt[] => cs.reduce((b, r) => { const c = interiorCentroid(r), d = Math.min(...centres.map((q) => Math.hypot(q.x - c.x, q.y - c.y))); return d > b.d ? { d, r } : b }, { d: -1, r: cs[0] }).r
  const pick = (): Pt => ({ x: x0 + rng.next() * w, y: y0 + rng.next() * h })

  // a big lot holds several: a pond per 25,000 m2, a pavilion or kiosk per 10,000 (at most 6), a playground per 20,000
  const count = (per: number, cap: number) => Math.min(cap, 1 + Math.floor(area / per))
  if (prog.water && area >= 1200) {
    for (let n = count(25000, 3); n > 0; n--) {
      const len0 = Math.min(0.5 * Math.sqrt(area), 70) * span(0.8, 1, rng), lobes = drawLobes(rng)
      pond: for (const s of [1, 0.8, 0.65, 0.5]) {
        if (len0 * s < 10) break
        const found: Pt[][] = []
        for (let i = 0; i < 10 && found.length < (centres.length ? CANDS : 1); i++) {
          const r = lobedPond(pick(), len0 * s, ang + (rng.next() - 0.5) * 0.6, lobes)
          if (r && fits(r, POND_EDGE)) found.push(r)
        }
        if (found.length) { add('pond', farthest(found)); break pond }
      }
    }
  }
  for (const kind of prog.structures) {
    const sz = SIZE[kind]
    if (!sz || (kind === 'playground' && area < PLAYGROUND_AREA)) continue
    for (let n = kind === 'playground' ? count(20000, 2) : kind === 'shed' ? 1 : count(10000, 6); n > 0; n--) {
      // never a square: the long side is at least 1.35 x the minimum, the short at most 0.85 x the long
      const a = span(kind === 'playground' ? sz[0] : sz[0] * 1.35, sz[1], rng), b = kind === 'playground' ? span(sz[0], sz[1], rng) : Math.max(sz[0], a * span(0.55, 0.85, rng))
      const found: Pt[][] = []
      for (let i = 0; i < TRIES && found.length < (centres.length ? CANDS : 1); i++) { const r = rect(pick(), a, b, ang); if (fits(r, STRUCT_EDGE)) found.push(r) }
      if (found.length) add(kind, farthest(found))
    }
  }
  return items
}

/** structures a path must reach */
const REACHED: FurnitureKind[] = ['pavilion', 'kiosk', 'playground']
const pathsOf = (items: Furniture[]) => items.filter((f) => f.kind === 'path')
/** true where a path comes within 1.5 m of the footprint */
export const reached = (r: Pt[], items: Furniture[]): boolean => pathsOf(items).some((p) => ringNearPolyline(r, p.ring, 1.5))

/**
 * A short path from every pavilion, kiosk and playground no path reaches to the nearest point of a path (or, with none, of the lot edge):
 * a straight way that crosses no pond or structure. Draws nothing.
 */
export function spurs(lot: Pt[], items: Furniture[]): Furniture[] {
  const out: Furniture[] = []
  const blocked = (self: Furniture) => items.filter((f) => f !== self && f.kind !== 'lawn' && f.kind !== 'trees' && f.kind !== 'path' && !f.open).map((f) => f.ring)
  for (const s of items.filter((f) => REACHED.includes(f.kind))) {
    if (reached(s.ring, [...items, ...out])) continue
    const c = interiorCentroid(s.ring), others = blocked(s)
    // points along the paths, 5 m clear of every path end (entrances and junctions keep their caps)
    const net = pathsOf([...items, ...out]).flatMap((p) => p.ring.slice(1).flatMap((b, i) => { const a = p.ring[i], k = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 4)); return Array.from({ length: k }, (_, j) => ({ x: a.x + ((b.x - a.x) * j) / k, y: a.y + ((b.y - a.y) * j) / k })) }).filter((q) => [p.ring[0], p.ring[p.ring.length - 1]].every((e) => Math.hypot(q.x - e.x, q.y - e.y) >= 5)))
    const edge = lot.flatMap((q, i) => { const n = lot[(i + 1) % lot.length], k = Math.max(1, Math.ceil(Math.hypot(n.x - q.x, n.y - q.y) / 6)); return Array.from({ length: k }, (_, j) => ({ x: q.x + ((n.x - q.x) * j) / k, y: q.y + ((n.y - q.y) * j) / k })) })
    const targets = (net.length ? net : edge).sort((p, q) => Math.hypot(p.x - c.x, p.y - c.y) - Math.hypot(q.x - c.x, q.y - c.y)).slice(0, 12)
    for (const t of targets) {
      const L = Math.hypot(t.x - c.x, t.y - c.y)
      if (L < 3) continue
      // the way out of the footprint: where the line from the centre to t leaves it
      let start = c
      for (let i = 0; i < s.ring.length; i++) { const k = segHit(c, { x: c.x + (t.x - c.x) * 3, y: c.y + (t.y - c.y) * 3 }, s.ring[i], s.ring[(i + 1) % s.ring.length]); if (k !== null) start = { x: c.x + (t.x - c.x) * 3 * k, y: c.y + (t.y - c.y) * 3 * k } }
      let clear = true
      for (let k = 0; k <= Math.ceil(L / 2) && clear; k++) { const q = { x: start.x + ((t.x - start.x) * k) / Math.ceil(L / 2), y: start.y + ((t.y - start.y) * k) / Math.ceil(L / 2) }; clear = pointInRings(q, [lot]) && !others.some((r) => pointInRings(q, [r])) }
      if (clear) { out.push({ kind: 'path', ring: [start, t], open: true, width: 2 }); break }
    }
  }
  return out
}

/** a fountain basin: an octagon of radius 2.5-3.5 m */
const basin = (c: Pt, r: number): Pt[] => Array.from({ length: 8 }, (_, j) => ({ x: c.x + r * Math.cos((Math.PI * (2 * j + 1)) / 8), y: c.y + r * Math.sin((Math.PI * (2 * j + 1)) / 8) }))

/**
 * One fountain where paths meet (an end on another path, or two paths crossing), clear of ponds and structures; null when no junction has room.
 * Of the junctions with room the one farthest from every pond and structure wins. Draws: the radius.
 */
export function fountainAt(lot: Pt[], items: Furniture[], rng: Rng): Furniture | null {
  const ps = pathsOf(items), at: Pt[] = [], closed = [...lot, lot[0]]
  ps.forEach((p, i) => {
    for (const e of [p.ring[0], p.ring[p.ring.length - 1]]) if (distToPolyline(e, closed) > 3 && ps.some((q, j) => j !== i && distToPolyline(e, q.ring) < 2)) at.push(e)
    ps.forEach((q, j) => {
      if (j <= i) return
      for (let a = 0; a + 1 < p.ring.length; a++) for (let b = 0; b + 1 < q.ring.length; b++) { const t = segHit(p.ring[a], p.ring[a + 1], q.ring[b], q.ring[b + 1]); if (t !== null) at.push({ x: p.ring[a].x + (p.ring[a + 1].x - p.ring[a].x) * t, y: p.ring[a].y + (p.ring[a + 1].y - p.ring[a].y) * t }) }
    })
  })
  const r = span(2.5, 3.5, rng)
  const spots = items.filter((f) => f.kind !== 'lawn' && f.kind !== 'trees' && !f.open).map((f) => interiorCentroid(f.ring))
  const hard = items.filter((f) => f.kind !== 'lawn' && !f.open).map((f) => inflate(ring(f.ring), 1.5)) // woods too: the basin is cleared of trees
  let best: { d: number; b: Pt[] } | null = null
  for (const c of at) {
    const b = basin(c, r)
    if (!b.every((p) => pointInRings(p, [lot]) && distToPolyline(p, closed) >= STRUCT_EDGE) || hard.some((g) => intersection([ring(b)], g).length)) continue
    const d = Math.min(Infinity, ...spots.map((q) => Math.hypot(q.x - c.x, q.y - c.y))) // the junction farthest from the other spots
    if (!best || d > best.d) best = { d, b }
  }
  return best ? { kind: 'fountain', ring: best.b } : null
}
