import { Clipper, Clipper64, ClipperOffset, ClipType, EndType, FillRule, JoinType, type Path64, type Paths64 } from 'clipper2-ts'
import * as trig from './math'

export type Ring = [number, number][]
export type Polygon = Ring[]
export type MultiPolygon = Polygon[]
/** call sites pass either a Polygon or a MultiPolygon */
export type Geom = Polygon | MultiPolygon

// Clipper2 is integer-only: snap to a 1 mm grid (metres * 1e3). 1e4 would also fit in 2^53 but buys
// nothing, since the generator's own geometry is not accurate to 0.1 mm.
const S = 1000

const polys = (g: Geom): Polygon[] => {
  const first = (g as Polygon[]).find((x) => x.length > 0) // skip empty rings / polygons when sniffing the depth
  if (!first) return []
  return typeof (first as unknown as Ring)[0]?.[0] === 'number' ? [g as Polygon] : (g as MultiPolygon)
}

const area = (p: Path64): number => {
  let a = 0
  for (let k = 0; k < p.length; k++) { const q = p[(k + 1) % p.length]; a += p[k].x * q.y - q.x * p[k].y }
  return a
}

/** false if any coordinate is not finite */
function load(c: Clipper64, g: Geom, subject: boolean): boolean {
  const paths: Paths64 = []
  let ok = true
  for (const poly of polys(g)) {
    poly.forEach((ring, i) => {
      const n = ring.length
      if (ring.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) { ok = false; return }
      const closed = n > 1 && ring[0][0] === ring[n - 1][0] && ring[0][1] === ring[n - 1][1]
      const p = ring.slice(0, closed ? n - 1 : n).map(([x, y]) => ({ x: Math.round(x * S), y: Math.round(y * S) }))
      if (p.length < 3) return
      // outer positive, holes negative: NonZero then unions overlapping operands
      if ((area(p) > 0) !== (i === 0)) p.reverse()
      paths.push(p)
    })
  }
  if (subject) c.addSubject(paths)
  else c.addClip(paths)
  return ok
}

const inside = (pt: { x: number; y: number }, r: Path64): boolean => {
  let ins = false
  for (let i = 0, j = r.length - 1; i < r.length; j = i++)
    if (r[i].y > pt.y !== r[j].y > pt.y && pt.x < ((r[j].x - r[i].x) * (pt.y - r[i].y)) / (r[j].y - r[i].y) + r[i].x) ins = !ins
  return ins
}

function run(op: ClipType, subj: Geom, clips: Geom[]): MultiPolygon {
  const c = new Clipper64()
  let ok = load(c, subj, true)
  for (const g of clips) ok = load(c, g, false) && ok
  if (!ok) return [] // NaN / Infinity in the input
  const sol: Paths64 = []
  if (!c.execute(op, FillRule.NonZero, sol)) return []
  return toMulti(sol)
}

/** rebuild polygons (outer + holes) from raw clipper output */
function toMulti(sol: Paths64): MultiPolygon {
  // ponytail: kept from clipper2-js 1.2.4 (the former engine), which emitted consecutive duplicate and collinear vertices: trim both
  const rings = sol
    .map((p) => Clipper.trimCollinear(p.filter((q, i) => { const r = p[(i + p.length - 1) % p.length]; return q.x !== r.x || q.y !== r.y }), false))
    .filter((p) => p.length >= 3)
  // kept too: executePolyTree was broken in 1.2.4 (throws inside, returns an empty tree): rebuild holes by
  // containment. Outer = positive area, hole = negative, hole goes to the smallest outer holding it.
  const outers: { r: Path64; a: number; holes: Path64[] }[] = []
  const holes: Path64[] = []
  for (const r of rings) { const a = area(r); if (a > 0) outers.push({ r, a, holes: [] }); else holes.push(r) }
  // a hole vertex may lie ON its outer's edge (ray test is then arbitrary): the outer holding most vertices wins
  for (const h of holes) {
    let best: (typeof outers)[number] | undefined
    let bestN = 0
    for (const o of outers) {
      const n = h.reduce((t, q) => t + (inside(q, o.r) ? 1 : 0), 0)
      if (n > bestN || (n === bestN && n > 0 && best && o.a < best.a)) { best = o; bestN = n }
    }
    best?.holes.push(h)
  }
  // closed rings (first point repeated), as polygon-clipping returned them
  const ring = (p: Path64): Ring => { const r = p.map((q) => [q.x / S, q.y / S] as [number, number]); r.push([...r[0]]); return r }
  return outers.map((o) => [ring(o.r), ...o.holes.map(ring)])
}

export const intersection = (a: Geom, ...b: Geom[]): MultiPolygon => run(ClipType.Intersection, a, b)
/** a minus the union of the subtrahends */
export const difference = (a: Geom, ...b: Geom[]): MultiPolygon => run(ClipType.Difference, a, b)
export const union = (a: Geom, ...b: Geom[]): MultiPolygon => run(ClipType.Union, a, b)

/** positive-fill union of one self-overlapping ring, taken as given (no reorientation): loops of the opposite winding vanish */
export const unionPositive = (ring: Ring): MultiPolygon => {
  if (ring.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return []
  const c = new Clipper64()
  c.addSubject([ring.map(([x, y]) => ({ x: Math.round(x * S), y: Math.round(y * S) }))])
  const sol: Paths64 = []
  return c.execute(ClipType.Union, FillRule.Positive, sol) ? toMulti(sol) : []
}

// kept from clipper2-js 1.2.4, whose ClipperOffset returned self-crossing rings, so offsets are a union of sausages: the shape, a rectangle along every edge and an 8-gon disc on every vertex
const sausage = (pts: Ring, closed: boolean, d: number): Polygon[] => {
  const out: Polygon[] = []
  const n = closed ? pts.length : pts.length - 1
  for (let i = 0; i < n; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length], l = trig.hypot(bx - ax, by - ay)
    if (l < 1e-9) continue
    const nx = (-(by - ay) / l) * d, ny = ((bx - ax) / l) * d
    out.push([[[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]]])
  }
  for (const [x, y] of pts) out.push([Array.from({ length: 8 }, (_, j): [number, number] => [x + d * trig.cos((Math.PI * j) / 4), y + d * trig.sin((Math.PI * j) / 4)])])
  return out
}

/** a closed ring grown by d > 0 metres, round corners */
export const inflate = (r: Ring, d: number): MultiPolygon => union([r], ...sausage(r, true, d))

/** an open polyline as a strip of width 2 * hw metres with round ends and joins */
export const stroke = (line: Ring, hw: number): MultiPolygon => { const [first, ...rest] = sausage(line, false, hw); return union(first, ...rest) }

/** `offset` through Clipper's own offsetter: the same shapes as `inflate` / `stroke` (round joins and ends, a rounder arc than the 8-gon) at a third of the cost on dense rings. For the park and furnishing clips; the hydrography keeps the sausages its seeds were drawn with. */
function offset(pts: Ring, d: number, closed: boolean): MultiPolygon {
  if (!(d > 0)) return [] // a zero-width strip is nothing (the offsetter would hand the path back)
  if (pts.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return []
  const p = pts.map(([x, y]) => ({ x: Math.round(x * S), y: Math.round(y * S) }))
  if (closed && p.length > 1 && p[0].x === p[p.length - 1].x && p[0].y === p[p.length - 1].y) p.pop()
  if (p.length < (closed ? 3 : 2)) return []
  if (closed && area(p) < 0) p.reverse()
  const o = new ClipperOffset(2, Math.max(0.2, 0.076 * d) * S), sol: Paths64 = []
  o.addPath(p, JoinType.Round, closed ? EndType.Polygon : EndType.Round)
  o.execute(d * S, sol)
  return toMulti(sol)
}
/** a closed ring grown by d > 0 metres (see `offset`) */
export const inflateFast = (r: Ring, d: number): MultiPolygon => offset(r, d, true)
/** an open polyline as a strip of width 2 * hw metres (see `offset`) */
export const strokeFast = (line: Ring, hw: number): MultiPolygon => offset(line, hw, false)
