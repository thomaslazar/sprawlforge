import { intersection, type Polygon } from '../clip'
import { bboxOf, type Pt, type Rect } from '../geometry'
import * as trig from '../math'
import { hashSeed, mulberry32 } from '../rng'
import type { SectorParams } from '../types'
import { estuaryWidths } from './coast'
import { clipLine } from './clip'
import { bodiesIn, buildHydrography } from './index'
import { circleFit, resample } from './metrics'
import { resolveTerrain, waterParamsFor } from './tags'
import { METRO_SIZE, type Hydrography } from './types'

/** Spec 3.5: where a standalone sector's frame sits inside its virtual metro, and which tag constraints it meets. */

const hyp = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)
/** window origins per window edge: a grid of an eighth of the window (spec 3.5 says half; finer meets more features in one frame) */
const GRID_DIV = 8
/** metro seeds tried before a constraint is dropped (spec 3.5 says four; a bay with a river meets its cove and its river in one window in about six of ten metros, so eight keep the miss under 1 %) */
const METROS = 8
const AIM_OFFSETS = [-0.4, -0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3, 0.4] // of the window edge, round a cove
const G = 125, NG = METRO_SIZE / G, LAKE_M2 = 2e4, ISLAND_M2 = 5e3, DROP = [['islands'], ['islands', 'lakes', 'noLakes'], ['islands', 'lakes', 'noLakes', 'bayShape']]

const inRing = (p: Pt, r: Pt[]) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i].y > p.y) !== (r[j].y > p.y) && p.x < ((r[j].x - r[i].x) * (p.y - r[i].y)) / (r[j].y - r[i].y) + r[i].x) c = !c; return c }

/** summed-area table of a NG x NG raster: cells set inside a rect, O(1) */
class Grid {
  private a = new Float64Array((NG + 1) * (NG + 1))
  private raw = new Float64Array(NG * NG)
  set(i: number, j: number) { if (i >= 0 && j >= 0 && i < NG && j < NG) this.raw[j * NG + i] = 1 }
  /** m2 of water in the cell at metro point (x, y), in cells' worth (a cell is G x G m) */
  addM2(x: number, y: number, m2: number) { const i = Math.floor(x / G), j = Math.floor(y / G); if (i >= 0 && j >= 0 && i < NG && j < NG) this.raw[j * NG + i] += m2 / (G * G) }
  /** even-odd fill of a polygon's cell centres */
  fill(poly: Polygon) {
    for (let j = 0; j < NG; j++) {
      const y = (j + 0.5) * G, xs: number[] = []
      for (const r of poly) for (let k = 1; k < r.length; k++) {
        const [x0, y0] = r[k - 1], [x1, y1] = r[k]
        if ((y0 <= y) !== (y1 <= y)) xs.push(x0 + ((y - y0) / (y1 - y0)) * (x1 - x0))
      }
      xs.sort((p, q) => p - q)
      for (let k = 0; k + 1 < xs.length; k += 2) for (let i = Math.ceil(xs[k] / G - 0.5); i < xs[k + 1] / G - 0.5; i++) this.set(i, j)
    }
  }
  build() {
    for (let j = 0; j < NG; j++) for (let i = 0; i < NG; i++) this.a[(j + 1) * (NG + 1) + i + 1] = this.raw[j * NG + i] + this.a[j * (NG + 1) + i + 1] + this.a[(j + 1) * (NG + 1) + i] - this.a[j * (NG + 1) + i]
    return this
  }
  count(r: Rect) {
    const c = (v: number) => Math.max(0, Math.min(NG, Math.round(v / G))), x0 = c(r.x), y0 = c(r.y), x1 = c(r.x + r.w), y1 = c(r.y + r.h), W = NG + 1
    return this.a[y1 * W + x1] - this.a[y0 * W + x1] - this.a[y1 * W + x0] + this.a[y0 * W + x0]
  }
}

interface Index { water: Grid; sea: Grid; reach: Grid; reach2: Grid; estuary: Grid; chains: Pt[][] }
const indexes = new WeakMap<Hydrography, Index>()

function indexOf(h: Hydrography): Index {
  let ix = indexes.get(h)
  if (ix) return ix
  const water = new Grid(), sea = new Grid(), reach = new Grid(), reach2 = new Grid(), estuary = new Grid(), from = new Map(h.estuaries.map(e => [e.reachId, e.from]))
  if (h.coast.length) {
    const p = h.coast[0].line[0]
    for (const b of bodiesIn(h, { x: p.x - 50, y: p.y - 50, w: 100, h: 100 }, 400)) if (b.kind === 'sea') { sea.fill(b.poly); water.fill(b.poly) }
  }
  const closed = (r: Pt[]): Polygon => [[...r.map((p): [number, number] => [p.x, p.y]), [r[0].x, r[0].y]]]
  for (const l of h.lakes) water.fill(closed(l.ring))
  for (const b of h.basins) { water.fill(closed(b.ring)); if (b.id === 'harbour') sea.fill(closed(b.ring)) } // the harbour basin is sea water (unioned into the sea), so it counts for the coastal and bay shares
  const lakes = h.lakes.map(l => ({ ring: l.ring, box: bboxOf(l.ring) }))
  const inLake = (p: Pt) => lakes.some(l => p.x >= l.box.x && p.x <= l.box.x + l.box.w && p.y >= l.box.y && p.y <= l.box.y + l.box.h && inRing(p, l.ring)) // lake water outranks the reach under it
  const est = new Map(h.estuaries.map(e => [e.reachId, e]))
  for (const r of h.reaches) {
    const e = from.get(r.id) ?? Infinity, ew = est.has(r.id) ? estuaryWidths(r, est.get(r.id)!) : r.widthM
    for (let i = 1; i < r.centre.length; i++) water.addM2((r.centre[i].x + r.centre[i - 1].x) / 2, (r.centre[i].y + r.centre[i - 1].y) / 2, hyp(r.centre[i], r.centre[i - 1]) * ew[i]) // river area; where it overlaps the sea or a lake it counts twice: a conservative check
    r.centre.forEach((p, i) => {
      const gi = Math.floor(p.x / G), gj = Math.floor(p.y / G)
      if (i >= e) estuary.set(gi, gj)
      else if (!r.asLine && !inLake(p)) { reach.set(gi, gj); if (r.order >= 2) reach2.set(gi, gj) }
    })
  }
  // coast stretches chained end to start (sea on the left of travel)
  const same = (a: Pt, b: Pt) => hyp(a, b) < 0.5, used = new Set<number>(), chains: Pt[][] = []
  const ls = h.coast.map(s => s.line)
  ls.forEach((l, i) => {
    if (used.has(i) || ls.some((m, j) => j !== i && same(m.at(-1)!, l[0]))) return
    const chain: Pt[] = []
    for (let k = i; k >= 0 && !used.has(k); k = ls.findIndex((m, j) => !used.has(j) && same(ls[k].at(-1)!, m[0]))) { used.add(k); chain.push(...(chain.length ? ls[k].slice(1) : ls[k])) }
    chains.push(chain)
  })
  indexes.set(h, ix = { water: water.build(), sea: sea.build(), reach: reach.build(), reach2: reach2.build(), estuary: estuary.build(), chains })
  return ix
}

const rectPoly = (r: Rect): Polygon => [[[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h], [r.x, r.y]]]
const ringArea = (r: Pt[]) => Math.abs(r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p.x * q.y - q.x * p.y }, 0)) / 2
const meets = (r: Pt[], w: Rect) => r.some(p => p.x >= w.x - 400 && p.x <= w.x + w.w + 400 && p.y >= w.y - 400 && p.y <= w.y + w.h + 400)
const anyRingOver = (rings: Pt[][], w: Rect, m2: number) => {
  const box = rectPoly(w)
  return rings.some(r => meets(r, w) && intersection([[...r.map((p): [number, number] => [p.x, p.y]), [r[0].x, r[0].y]]], box).some(pg => ringArea(pg[0].map(([x, y]) => ({ x, y }))) >= m2))
}

/** Smallest cove in the pocket scan: mouth and depth, as shares of the window edge */
const COVE_MIN = 0.08
const MAX_WATER = 0.5
const LAGOON_MOUTH_M = 40 // a lagoon's inlet is narrower than the COVE_MIN of the window edge

/**
 * The cove of the longest coast run through w (sea on the left of travel): a stretch of the run lying wholly on its right (land) side of the
 * chord between its two ends. Its mouth is that chord, its extent the deepest point behind it. Picks the pocket with the deepest cove whose
 * mouth / extent is 0.25..0.8 (a lagoon: under 0.25, through its inlet) and whose mouth and depth are at least COVE_MIN of the window edge; the pocket must not be a circle arc (T15: rms residual / radius >= 0.08).
 * The window must hold the tag's inlet (`coveAt`).
 */
export function bayShape(h: Hydrography, w: Rect): { mouth: number; extent: number; rmsRel: number; run: Pt[] } | null {
  if (h.coveAt && (h.coveAt.x < w.x || h.coveAt.x > w.x + w.w || h.coveAt.y < w.y || h.coveAt.y > w.y + w.h)) return null // the bay is the tag's inlet, not a pocket of built quays elsewhere
  const basin = h.bayType === 'harbour' ? h.basins.find(b => b.id === 'harbour') : undefined
  if (basin) { // the harbour is a vector basin unioned into the sea, not a coast stretch: its cove is the basin rectangle itself (mouth edge, then side to the head)
    const [a, b, c] = basin.ring, mouth = hyp(a, b), extent = hyp(b, c)
    if (mouth < w.w * COVE_MIN || extent < w.w * COVE_MIN || mouth / extent < 0.25 || mouth / extent > 0.8) return null
    return { mouth, extent, rmsRel: circleFit(resample([...basin.ring, basin.ring[0]], 50)).rmsRel, run: basin.ring }
  }
  let best: Pt[] = [], len = 0
  for (const c of indexOf(h).chains) for (const run of clipLine(c, null, w)) {
    const l = run.pts.reduce((s, p, i) => s + (i ? hyp(p, run.pts[i - 1]) : 0), 0)
    if (l > len) { len = l; best = run.pts }
  }
  if (len < w.w * 0.5) return null
  best = resample(best, Math.max(100, len / 50)) // chords may end between the coarse coast vertices, on a straight cove wall
  let cove: { mouth: number; extent: number; rmsRel: number; run: Pt[] } | null = null
  const lagoon = h.bayType === 'lagoon' // its pocket is entered through a narrow inlet: the mouth is that inlet, mouth / extent < 0.25
  for (let i = 0; i < best.length - 2; i++) {
    let extent = 0
    for (let j = i + 2; j < best.length; j++) {
      const a = best[i], b = best[j], m = hyp(a, b)
      if (m < (lagoon ? LAGOON_MOUTH_M : w.w * COVE_MIN)) continue
      // the point j - 1 closes the pocket: every point between i and j must stay right of the chord a -> b
      let d = 0
      const ux = (b.x - a.x) / m, uy = (b.y - a.y) / m
      for (let k = i + 1; k < j; k++) d = Math.max(d, -((best[k].x - a.x) * -uy + (best[k].y - a.y) * ux))
      extent = d
      let wholly = true
      for (let k = i + 1; k < j && wholly; k++) wholly = (best[k].x - a.x) * -uy + (best[k].y - a.y) * ux <= 0
      if (!wholly || extent < w.w * COVE_MIN || (lagoon ? m / extent >= 0.25 : m / extent < 0.25 || m / extent > 0.8) || (cove && extent <= cove.extent)) continue
      const pocket = best.slice(i, j + 1), rmsRel = circleFit(resample(pocket, 50)).rmsRel
      if (rmsRel >= 0.08) cove = { mouth: m, extent, rmsRel, run: pocket }
    }
  }
  return cove
}

type Check = (h: Hydrography, w: Rect) => boolean
const frac = (n: number, w: Rect) => (n * G * G) / (w.w * w.h)
const mid = (w: Rect): Rect => ({ x: w.x + w.w / 3, y: w.y + w.h / 3, w: w.w / 3, h: w.h / 3 })
export const CHECKS: Record<string, Check> = {
  /** the city needs ground: all water of the window (sea, estuary, river, lake, canal, basin) is at most this share of it */
  land: (h, w) => frac(indexOf(h).water.count(w), w) <= MAX_WATER,
  coastal: (h, w) => { const f = frac(indexOf(h).sea.count(w), w); return f >= 0.15 && f <= 0.45 },
  bay: (h, w) => { const f = frac(indexOf(h).sea.count(w), w); return f >= 0.15 && f <= 0.5 },
  bayShape: (h, w) => bayShape(h, w) !== null,
  inland: (h, w) => indexOf(h).sea.count(w) === 0 && indexOf(h).estuary.count(w) === 0,
  river: (h, w) => indexOf(h).reach2.count(mid(w)) + indexOf(h).estuary.count(mid(w)) > 0,
  noRiver: (h, w) => indexOf(h).reach.count(w) === 0,
  /** the lakes tag wants a lake, not a string of ponds: a pond chain does not count (noLakes still rejects any lake over 2 ha) */
  lakes: (h, w) => anyRingOver(h.lakes.filter(l => l.programme !== 'pond-chain').map(l => l.ring), w, LAKE_M2),
  noLakes: (h, w) => !anyRingOver(h.lakes.map(l => l.ring), w, LAKE_M2),
  islands: (h, w) => anyRingOver(h.islands.map(i => i.ring), w, ISLAND_M2),
}
// cheapest first ('land' is never in DROP: every window keeps half its area as ground): a window is dropped at its first failing constraint. 'bayShape' is the bay's shape check, listed apart so it can be dropped alone.
// Inland islands only live in lakes, so 'islands' there replaces 'noLakes' (the island's own lake is allowed).
export const namesFor = (r: ReturnType<typeof resolveTerrain>): string[] => [
  'land',
  r.landform === 'bay' ? 'bay' : r.landform,
  r.river ? 'river' : 'noRiver',
  ...(r.landform === 'bay' ? ['bayShape'] : []),
  ...(r.lakes ? ['lakes'] : r.islands && r.landform === 'inland' ? [] : ['noLakes']),
  ...(r.islands ? ['islands'] : []),
]

/** window origins on an eighth-window grid inside the metro, in the seeded visiting order */
export function candidates(seed: number, k: number, size: number, aims: Pt[] = []): Rect[] {
  const step = size / GRID_DIV, n = Math.floor((METRO_SIZE - size) / step) + 1, out: Rect[] = []
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) out.push({ x: i * step, y: j * step, w: size, h: size })
  const rng = mulberry32(hashSeed(seed, 'window', k))
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rng.next() * (i + 1)); [out[i], out[j]] = [out[j], out[i]] }
  if (!aims.length) return out
  // a bay's inlet is known: its neighbourhood is visited first, then the grid
  const near: Rect[] = []
  for (const aim of aims) for (const dy of AIM_OFFSETS) for (const dx of AIM_OFFSETS)
    near.push({ x: Math.min(METRO_SIZE - size, Math.max(0, Math.round((aim.x + dx * size - size / 2) / G) * G)), y: Math.min(METRO_SIZE - size, Math.max(0, Math.round((aim.y + dy * size - size / 2) / G) * G)), w: size, h: size })
  for (let i = near.length - 1; i > 0; i--) { const j = Math.floor(rng.next() * (i + 1)); [near[i], near[j]] = [near[j], near[i]] }
  return [...near, ...out]
}

/** exported for tests */
export const windowMemo = new Map<string, { h: Hydrography; rect: Rect; met: string[] }>()

/**
 * The virtual metro's hydrography and the window of `params.size` km inside it that meets the tags (spec 3.5).
 * Tries metro seeds k = 0..METROS-1, then drops islands, lakes and the bay shape in that order and rescans k = 0;
 * never fails (the last resort is the best-scoring window of that final scan).
 */
export function hydrographyFor(params: SectorParams): { h: Hydrography; rect: Rect; met: string[] } {
  const key = [params.seed, params.size, params.landform, params.river, params.lakes, params.islands].join('|')
  const hit = windowMemo.get(key)
  if (hit) { windowMemo.delete(key); windowMemo.set(key, hit); return hit } // touch: least recently used goes first
  const r = resolveTerrain(params), wp = waterParamsFor(r, params.seed, params.size * 1000)
  const all = namesFor(r), size = params.size * 1000
  const search = (k: number, names: string[]) => {
    const h = buildHydrography(hashSeed(params.seed, 'metro-ctx', k), wp)
    const cs = candidates(params.seed, k, size, h.coveAt ? [h.coveAt, h.coveHead!] : [])
    let best = { h, rect: cs[0], met: [] as string[], miss: true }
    for (const rect of cs) {
      const met: string[] = []
      for (const n of all) { if (CHECKS[n](h, rect)) met.push(n); else if (names.includes(n)) break }
      if (names.every(n => met.includes(n))) return { h, rect, met, miss: false }
      if (met.length > best.met.length) best = { h, rect, met, miss: true }
    }
    return best
  }
  let out: ReturnType<typeof search> | undefined
  for (let k = 0; k < METROS && !out; k++) { const s = search(k, all); if (!s.miss) out = s }
  for (let d = 0; d < DROP.length && !out; d++) { const s = search(0, all.filter(n => !DROP[d].includes(n))); if (!s.miss || d === DROP.length - 1) out = s }
  const { h, rect, met } = out!
  const result = { h, rect, met }
  windowMemo.set(key, result)
  if (windowMemo.size > 4) windowMemo.delete(windowMemo.keys().next().value!) // each entry keeps a whole metro alive
  return result
}
