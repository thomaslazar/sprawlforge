import { difference, intersection, union, unionPositive, type Polygon, type Ring } from '../clip'
import { bboxOf, ringArea, type Pt, type Rect } from '../geometry'
import { waterName } from '../names/water'
import { reachWater } from './banks'
import { estuaryWidths, refineStretch } from './coast'
import { refineIsland, refineLake } from './lakes'
import { METRO_SIZE, type Hydrography, type Reach, type WaterBody } from './types'

type Kind = WaterBody['kind']
const RANK: Record<Kind, number> = { sea: 0, estuary: 1, basin: 2, lake: 3, canal: 4, river: 5 }
const CHUNK = 64        // stations per reach chunk: a reach polygon is the union of whole chunks, so it never depends on which rect asked
const MIN_M2 = 1        // pieces smaller than this are slivers
const meets = (a: Rect, b: Rect) => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h
const ring = (pts: Pt[]): Ring => [...pts.map((p): [number, number] => [p.x, p.y]), [pts[0].x, pts[0].y]]
const area = (poly: Polygon) => Math.abs(ringArea(poly[0].map(([x, y]) => ({ x, y })))) - poly.slice(1).reduce((s, r) => s + Math.abs(ringArea(r.map(([x, y]) => ({ x, y })))), 0)
const polyBox = (polys: Polygon[]): Rect => { const b = bboxOf(polys.flatMap(p => p[0].map(([x, y]) => ({ x, y })))); return b }

interface Feature {
  id: string; kind: Kind; order: number
  box: Rect
  /** the water of this feature that a rect needs at detailM: whole for lakes, basins and the sea, whole chunks for a reach; `key` names exactly what was built */
  build(detailM: number, rect: Rect): { polys: Polygon[]; key: string }
}

const cache = new WeakMap<Hydrography, { features: Feature[]; body: Map<string, Polygon[]>; names: Map<string, string> }>()

function reachFeature(r: Reach, id: string, kind: Kind, from: number, widthM: number[]): Feature | null {
  const to = r.centre.length - 1
  if (to - from < 1) return null
  const rr: Reach = { ...r, widthM }
  const wmax = Math.max(...widthM.slice(from))
  const near = (i: number, rc: Rect): boolean => { // segment i's padded bbox meets rc (no allocation: this runs over every station of a reach per query)
    const a = r.centre[i], b = r.centre[i + 1], g = Math.max(widthM[i], widthM[i + 1]) / 2 + 2
    return Math.min(a.x, b.x) - g <= rc.x + rc.w && rc.x <= Math.max(a.x, b.x) + g && Math.min(a.y, b.y) - g <= rc.y + rc.h && rc.y <= Math.max(a.y, b.y) + g
  }
  const box = bboxOf(r.centre.slice(from)), chunks = new Map<string, Polygon[]>(), spans = new Map<string, Polygon[]>()
  return {
    id, kind, order: r.order,
    box: { x: box.x - wmax / 2 - 2, y: box.y - wmax / 2 - 2, w: box.w + wmax + 4, h: box.h + wmax + 4 },
    build(detailM, rect) {
      let lo = Infinity, hi = -Infinity
      for (let i = from; i < to; i++) if (near(i, rect)) { lo = Math.min(lo, i); hi = Math.max(hi, i + 1) }
      if (lo > hi) return { polys: [], key: '' }
      const c0 = Math.floor((lo - from) / CHUNK), c1 = Math.floor((hi - from - 1) / CHUNK)
      const parts: Polygon[] = []
      for (let c = c0; c <= c1; c++) {
        const ck = `${detailM}|${c}`
        if (!chunks.has(ck)) chunks.set(ck, reachWater(rr, detailM, { from: Math.max(from, from + c * CHUNK - 2), to: Math.min(to, from + (c + 1) * CHUNK + 1) }))
        parts.push(...chunks.get(ck)!)
      }
      const key = `${c0}-${c1}`, sk = `${detailM}|${key}`
      if (!spans.has(sk)) spans.set(sk, parts.length ? union(parts[0], ...parts.slice(1)) : [])
      return { polys: spans.get(sk)!, key }
    },
  }
}

/** counter-clockwise (y up) position along the metro boundary, 0..4S */
function perimeter(p: Pt): number {
  const S = METRO_SIZE, d = [p.y, S - p.x, S - p.y, p.x], k = d.indexOf(Math.min(...d))
  return k === 0 ? p.x : k === 1 ? S + p.y : k === 2 ? 2 * S + (S - p.x) : 3 * S + (S - p.y)
}

/** the sea: coast chains (sea on their left) closed along the metro boundary counter-clockwise, islands cut out */
function seaPolys(h: Hydrography, detailM: number): Polygon[] {
  const S = METRO_SIZE, P = 4 * S
  const lines = h.coast.map(s => refineStretch(s, h.metroSeed, detailM))
  const same = (a: Pt, b: Pt) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5
  const used = new Array(lines.length).fill(false), chains: Pt[][] = []
  for (let i = 0; i < lines.length; i++) {
    if (used[i] || lines.some((l, j) => j !== i && same(l.at(-1)!, lines[i][0]))) continue
    const chain: Pt[] = []
    for (let k = i; k >= 0 && !used[k]; k = lines.findIndex((l, j) => !used[j] && same(lines[k].at(-1)!, l[0]))) { used[k] = true; chain.push(...(chain.length ? lines[k].slice(1) : lines[k])) }
    chains.push(chain)
  }
  const done = new Array(chains.length).fill(false), rings: Polygon[] = []
  for (let c0 = 0; c0 < chains.length; c0++) {
    if (done[c0]) continue
    const pts: Pt[] = []
    for (let c = c0, guard = 0; guard <= chains.length; guard++) {
      done[c] = true; pts.push(...chains[c])
      const te = perimeter(chains[c].at(-1)!)
      let next = -1, best = Infinity
      chains.forEach((ch, j) => { const dl = (((perimeter(ch[0]) - te) % P) + P) % P; if (dl < best) { best = dl; next = j } })
      for (let k = 1; k <= 4; k++) { const q = ((Math.floor(te / S) + k) * S), dq = q - te; if (dq > 0 && dq < best) pts.push([{ x: S, y: 0 }, { x: S, y: S }, { x: 0, y: S }, { x: 0, y: 0 }][(((q / S) % 4) + 3) % 4]) }
      c = next; if (c === c0) break
    }
    rings.push(...unionPositive(ring(pts)))
  }
  if (!rings.length) return []
  const sea = rings.length > 1 ? union(rings[0], ...rings.slice(1)) : rings
  const isl = h.islands.filter(i => i.in === 'sea').map(i => [ring(refineIsland(i, h.metroSeed, detailM))])
  return (isl.length ? difference(sea, ...isl) : sea).filter(p => area(p) >= MIN_M2)
}

function lakePolys(h: Hydrography, id: string, detailM: number): Polygon[] {
  const l = h.lakes.find(x => x.id === id)!
  const isl = h.islands.filter(i => i.in === id).map(i => [ring(refineIsland(i, h.metroSeed, detailM))])
  const outer: Polygon = [ring(refineLake(l, h.metroSeed, detailM))]
  return isl.length ? difference(outer, ...isl) : union(outer)
}

function features(h: Hydrography): Feature[] {
  const out: Feature[] = [], whole = (id: string, kind: Kind, box: Rect, make: (d: number) => Polygon[]) => {
    const memo = new Map<number, Polygon[]>()
    out.push({ id, kind, order: 0, box, build: d => { if (!memo.has(d)) memo.set(d, make(d)); return { polys: memo.get(d)!, key: '' } } })
  }
  const S = METRO_SIZE
  if (h.params.sea && h.coast.length) whole('sea', 'sea', { x: 0, y: 0, w: S, h: S }, d => seaPolys(h, d))
  const est = new Map(h.estuaries.map(e => [e.reachId, e]))
  for (const r of h.reaches) {
    if (r.asLine) continue // streams are lines, not bodies
    const e = est.get(r.id), kind: Kind = r.programme === 'canalised' ? 'canal' : 'river'
    if (e) {
      const g = reachFeature(r, r.id + 'e', 'estuary', e.from, estuaryWidths(r, e)), rv = reachFeature({ ...r, centre: r.centre.slice(0, e.from + 1), widthM: r.widthM.slice(0, e.from + 1) }, r.id, kind, 0, r.widthM.slice(0, e.from + 1))
      if (g) out.push(g)
      if (rv) out.push(rv)
    } else { const f = reachFeature(r, r.id, kind, 0, r.widthM); if (f) out.push(f) }
  }
  for (const b of h.basins) { const bx = bboxOf(b.ring); whole(b.id, 'basin', bx, () => [[ring(b.ring)]]) }
  for (const l of h.lakes) { const bx = bboxOf(l.ring), g = 3 * l.ampM + 10; whole(l.id, 'lake', { x: bx.x - g, y: bx.y - g, w: bx.w + 2 * g, h: bx.h + 2 * g }, d => lakePolys(h, l.id, d)) }
  return out.sort((a, b) => RANK[a.kind] - RANK[b.kind] || b.order - a.order || (a.id < b.id ? -1 : 1))
}

const keys = new WeakMap<Hydrography, Map<string, string>>()
/**
 * The name key of a reach: walk downstream while the current reach is the largest-catchment inflow (ties: lower id) of its downstream node
 * and a reach leaves that node; the last reach is the key. A river keeps one name along its main stem, a tributary has its own.
 */
export function riverKey(h: Hydrography, id: string): string {
  let m = keys.get(h)
  if (!m) keys.set(h, m = new Map())
  const hit = m.get(id)
  if (hit) return hit
  const by = new Map(h.reaches.map(r => [r.id, r]))
  let cur = by.get(id)
  for (let guard = 0; cur && guard < 10000; guard++) {
    const node = cur.to, c = cur
    const inflow = h.reaches.filter(r => r.to === node).sort((a, b) => b.catchmentKm2 - a.catchmentKm2 || (a.id < b.id ? -1 : 1))
    const next = h.reaches.find(r => r.from === node)
    if (!next || inflow[0].id !== c.id) break
    cur = next
  }
  const key = cur?.id ?? id
  m.set(id, key)
  return key
}

const nameOf = (h: Hydrography, id: string, kind: Kind, pack: string) => {
  const base = kind === 'estuary' ? id.slice(0, -1) : id
  return waterName(h.metroSeed, kind === 'river' || kind === 'canal' || kind === 'estuary' ? riverKey(h, base) : id, kind, pack)
}

/**
 * The water bodies that meet `rect` (metro metres) at detailM, disjoint by priority sea > estuary > basin > lake > canal > river
 * (ties: higher Strahler order, then id; a body is differenced by every earlier one). A body cut in pieces by a higher one comes
 * back as several entries with the same id. Reaches are built in whole chunks of stations, so polygons never depend on the rect.
 * Bodies are NOT clipped to `rect` (whole feature, or the chunk span a reach needs), and split bodies repeat their id, so consumers group by id.
 * `pack` is the flavour pack that names them. Stream-width reaches (asLine) are lines, not bodies. Memoised per (id, detailM).
 */
export function bodiesIn(h: Hydrography, rect: Rect, detailM: number, pack = 'generic'): WaterBody[] {
  let c = cache.get(h)
  if (!c) cache.set(h, c = { features: features(h), body: new Map(), names: new Map() })
  const { features: fs } = c, res: WaterBody[] = []
  const raw = (f: Feature, r: Rect) => {
    const { polys, key } = f.build(detailM, r), k = `${f.id}|${detailM}|${key}`
    return { polys, k }
  }
  for (let i = 0; i < fs.length; i++) {
    const f = fs[i]
    if (!meets(f.box, rect)) continue
    const { polys, k } = raw(f, rect)
    if (!polys.length) continue
    let out = c.body.get(k)
    if (!out) {
      const box = polyBox(polys), higher: Polygon[] = []
      for (let j = 0; j < i; j++) if (meets(fs[j].box, box)) higher.push(...raw(fs[j], box).polys)
      out = (higher.length ? difference(polys, ...higher) : polys).filter(p => area(p) >= MIN_M2)
      c.body.set(k, out)
    }
    const r4: Polygon = [[[rect.x, rect.y], [rect.x + rect.w, rect.y], [rect.x + rect.w, rect.y + rect.h], [rect.x, rect.y + rect.h], [rect.x, rect.y]]]
    for (const poly of out) if (f.kind !== 'sea' || intersection(poly, r4).length) res.push({ id: f.id, kind: f.kind, poly, name: c.names.get(pack + f.id) ?? (c.names.set(pack + f.id, nameOf(h, f.id, f.kind, pack)), c.names.get(pack + f.id)!) })
  }
  return res
}
