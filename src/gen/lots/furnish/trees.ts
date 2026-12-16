import { intersection, type Geom } from '../../clip'
import { bboxOf, pointInRings, ringArea, ringsContainsFn, segmentsIntersect, type Pt } from '../../geometry'
import type { Rng } from '../../rng'
import type { Furniture } from '../../types'

const MAX_PTS = 24, MAX_DOTS = 40
const ring = (r: Pt[]) => r.map((q) => [q.x, q.y] as [number, number])
const pts = (r: [number, number][]): Pt[] => r.map(([x, y]) => ({ x, y }))

/** the ring cut down to at most `max` points by dropping the vertex with the smallest corner triangle */
function decimate(r: Pt[], max: number): Pt[] {
  const a = [...r]
  while (a.length > max) {
    let k = 0, best = Infinity
    for (let i = 0; i < a.length; i++) {
      const p = a[(i + a.length - 1) % a.length], q = a[i], s = a[(i + 1) % a.length]
      const t = Math.abs((q.x - p.x) * (s.y - p.y) - (s.x - p.x) * (q.y - p.y))
      if (t < best) { best = t; k = i }
    }
    a.splice(k, 1)
  }
  return a
}

/** a noise-warped, stretched, turned blob of mean radius r (never a circle or ellipse: three harmonics bend the outline) */
function blob(c: Pt, r: number, rng: Rng): Pt[] {
  const N = 20, asp = 0.6 + rng.next() * 0.4, rot = rng.next() * Math.PI, ph = [rng.next() * 6.3, rng.next() * 6.3, rng.next() * 6.3]
  const am = [0.12 + rng.next() * 0.12, 0.08 + rng.next() * 0.1, 0.05 + rng.next() * 0.08]
  return Array.from({ length: N }, (_, i) => {
    const t = (i / N) * 2 * Math.PI
    const k = r * (1 + am[0] * Math.sin(2 * t + ph[0]) + am[1] * Math.sin(3 * t + ph[1]) + am[2] * Math.sin(5 * t + ph[2]))
    const x = k * Math.cos(t), y = k * Math.sin(t) * asp
    return { x: c.x + x * Math.cos(rot) - y * Math.sin(rot), y: c.y + x * Math.sin(rot) + y * Math.cos(rot) }
  })
}

/** tree dots 6..9 m apart on a jittered grid inside the ring, at most MAX_DOTS */
function dotsIn(r: Pt[], rng: Rng): Pt[] {
  const b = bboxOf(r), s = 6 + rng.next() * 3, out: Pt[] = []
  for (let y = b.y + s / 2; y < b.y + b.h; y += s)
    for (let x = b.x + s / 2; x < b.x + b.w; x += s) {
      const q = { x: x + (rng.next() - 0.5) * s * 0.4, y: y + (rng.next() - 0.5) * s * 0.4 }
      if (pointInRings(q, [r])) out.push(q)
    }
  const step = Math.max(1, Math.ceil(out.length / MAX_DOTS))
  return out.filter((_, i) => i % step === 0).slice(0, MAX_DOTS)
}

const outerMemo = new WeakMap<Geom, { pts: Pt[]; edges: [Pt, Pt][]; inside: (p: Pt) => boolean }>()
/** a lot's outer ring, its edges and a point test, built once per lot geometry */
function outerOf(geom: Geom) {
  let o = outerMemo.get(geom)
  if (!o) { const r = pts(geom[0] as [number, number][]); o = { pts: r, edges: r.map((c, j) => [c, r[(j + 1) % r.length]] as [Pt, Pt]), inside: ringsContainsFn([geom[0] as [number, number][]]) }; outerMemo.set(geom, o) }
  return o
}

/** `shape` cut to the lot, at most MAX_PTS points: dropping a vertex can leave the lot, so the cut is redone after each decimation */
export function fitTo(geom: Geom, shape: Pt[], minArea: number): Pt[] | null {
  // fast path (most blobs): no holes, the shape inside the lot with no lot corner poking into it, so the clip would return it whole
  if (geom.length === 1 && shape.length <= MAX_PTS && Math.abs(ringArea(shape)) > minArea) {
    const o = outerOf(geom), sb = bboxOf(shape)
    // only the lot edges whose box meets the blob's can touch it (dense park rings run to some hundred vertices)
    const near = o.edges.filter(([c, d]) => Math.max(c.x, d.x) >= sb.x && Math.min(c.x, d.x) <= sb.x + sb.w && Math.max(c.y, d.y) >= sb.y && Math.min(c.y, d.y) <= sb.y + sb.h)
    if (shape.every((q) => o.inside(q)) && !o.pts.some((q) => q.x >= sb.x && q.x <= sb.x + sb.w && q.y >= sb.y && q.y <= sb.y + sb.h && pointInRings(q, [shape])) && !shape.some((a, i) => near.some(([c, d]) => segmentsIntersect(a, shape[(i + 1) % shape.length], c, d)))) return shape // no crossing edges either: a thin spike of the lot can cross the blob with no vertex inside
  }
  let cl = biggest(intersection(geom, [ring(shape)]), minArea)
  for (let i = 0; cl && cl.length > MAX_PTS && i < 4; i++) cl = biggest(intersection(geom, [ring(decimate(cl, MAX_PTS))]), minArea)
  return cl && cl.length <= MAX_PTS ? cl : null
}

/** the biggest hole-free piece of a clip result */
function biggest(g: [number, number][][][], minArea: number): Pt[] | null {
  let best: Pt[] | null = null, ba = minArea
  for (const pg of g) if (pg.length === 1) { const r = pts(pg[0].slice(0, -1)), a = Math.abs(ringArea(r)); if (a > ba) { ba = a; best = r } }
  return best
}

/**
 * woods (lobed tree clusters over `share` of the ground) and one lawn over the rest.
 * `geom` is the lot less any holes; every item lies inside it. `scatter` m2 per loose copse on the lawn.
 */
export function woodsAndLawn(geom: Geom, lotRing: Pt[], area: number, share: number, scatter: number, rng: Rng, copses = 1): Furniture[] {
  const lot = pts((geom as [number, number][][])[0] ?? [])
  const bb = bboxOf(lot), target = area * Math.min(0.9, share), maxR = Math.max(3, 0.45 * Math.sqrt(area))
  const woods: { ring: Pt[]; c: Pt; r: number }[] = []
  let covered = 0
  const tryCluster = (c: Pt, r: number): boolean => {
    const cl = fitTo(geom, blob(c, r, rng), 12)
    if (!cl) return false
    woods.push({ ring: cl, c, r }); covered += Math.abs(ringArea(cl)); return true
  }
  // a big lot (an arcology ground) holds more clusters: one per 2,500 m2, 16 to 60
  // and bigger ones: radii grow with the lot's side past 120 m, so the share is reached however big the lot
  const cap = Math.min(80, Math.max(16, Math.round(area / 2500))), grow = Math.max(1, Math.sqrt(area) / 120)
  for (let i = 0; i < 8 * cap && covered < target && woods.length < cap; i++) {
    const c = { x: bb.x + rng.next() * bb.w, y: bb.y + rng.next() * bb.h }, r = Math.min(maxR, (8 + rng.next() * 14) * grow)
    if (!pointInRings(c, [lot]) || woods.some((w) => Math.hypot(w.c.x - c.x, w.c.y - c.y) < 0.9 * (w.r + r))) continue
    tryCluster(c, r)
  }
  // a lot always holds a few trees
  for (let i = 0; !woods.length && i < 20; i++) tryCluster({ x: bb.x + rng.next() * bb.w, y: bb.y + rng.next() * bb.h }, Math.min(maxR, 6))
  const items: Furniture[] = woods.map((w) => ({ kind: 'trees', ring: w.ring, dots: dotsIn(w.ring, rng) }))
  // the lawn is the lot's own outline, drawn first; woods and water paint over it (a ring holds no holes)
  const lawn = lotRing
  {
    items.unshift({ kind: 'lawn', ring: lawn })
    // loose copses of one to three trees on the lawn, one per `scatter` m2 (times `copses`), at most 30 (times `copses`)
    const n = scatter ? Math.min(Math.ceil(30 * copses), Math.floor((copses * Math.abs(ringArea(lawn))) / scatter)) : 0, lb = bboxOf(lawn)
    for (let i = 0, tries = 0; i < n && tries < 4 * n; tries++) {
      const c = { x: lb.x + rng.next() * lb.w, y: lb.y + rng.next() * lb.h }, r = 2.5 + rng.next() * 2.5
      if (!pointInRings(c, [lawn]) || woods.some((w) => Math.hypot(w.c.x - c.x, w.c.y - c.y) < w.r + r)) continue
      const cp = fitTo(geom, blob(c, r, rng), 4)
      if (!cp) continue
      items.push({ kind: 'trees', ring: cp, dots: [c].filter((q) => pointInRings(q, [cp])) }); i++
    }
  }
  return items
}
