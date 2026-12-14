import * as clip from '../clip'
import { bboxOf, pointInRings, ringArea, ringCentroid, segmentsIntersect, simplifyPolyline, type Pt } from '../geometry'
import * as trig from '../math'
import { hashSeed, mulberry32, type Rng } from '../rng'
import { refine } from './detail'
import type { Drainage } from './drainage'
import { hull, resample } from './metrics'
import { METRO_SIZE, N, type Island, type Lake, type LakeProgramme, type MetroWaterParams, type Reach } from './types'

const HA = 10000
const H = 0.8, AMP = 0.15 // refine roughness exponent, amplitude / local radius
const hyp = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)
const area = (r: Pt[]) => Math.abs(ringArea(r))
const logU = (rng: Rng, lo: number, hi: number) => lo * (hi / lo) ** rng.next()
const cellAt = (c: number): Pt => ({ x: (c % N + 0.5) * 250, y: (((c / N) | 0) + 0.5) * 250 })
const toRing = (r: Pt[]): clip.Ring => r.map(p => [p.x, p.y])

/** a ring that passes through the same point twice is two loops: keep the larger */
function unpinch(r: Pt[]): Pt[] {
  for (let again = true; again;) {
    again = false
    const seen = new Map<string, number>()
    for (let j = 0; j < r.length && !again; j++) {
      const k = `${Math.round(r[j].x * 10)},${Math.round(r[j].y * 10)}`, i = seen.get(k)
      if (i === undefined) { seen.set(k, j); continue }
      const loop = r.slice(i, j), rest = [...r.slice(0, i), ...r.slice(j)]
      r = area(loop) > area(rest) ? loop : rest; again = true
    }
  }
  return r
}

/** outer ring of the largest polygon, positive winding, open */
function largest(m: clip.MultiPolygon): Pt[] | null {
  let best: Pt[] | null = null, ba = 0
  for (const poly of m) {
    const r = unpinch(poly[0].slice(0, -1).map(([x, y]) => ({ x, y }))), a = ringArea(r)
    if (Math.abs(a) > ba) { ba = Math.abs(a); best = a < 0 ? r.reverse() : r }
  }
  return best
}

/** Douglas-Peucker on a closed ring (split at the point farthest from r[0]) */
function simplifyRing(r: Pt[], tol: number): Pt[] {
  let j = 0, d = -1
  r.forEach((p, i) => { const e = hyp(p, r[0]); if (e > d) { d = e; j = i } })
  return [...simplifyPolyline(r.slice(0, j + 1), tol).slice(0, -1), ...simplifyPolyline([...r.slice(j), r[0]], tol).slice(0, -1)]
}

/** rotated rectangle, optionally with chamfered corners */
function rect(c: Pt, len: number, wid: number, ang: number, rng: Rng, chamfer: boolean): Pt[] {
  const co = trig.cos(ang), si = trig.sin(ang), hl = len / 2, hw = wid / 2
  const at = (u: number, v: number): Pt => ({ x: c.x + u * co - v * si, y: c.y + u * si + v * co })
  const out: Pt[] = []
  for (const [su, sv] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
    const cut = chamfer && rng.chance(0.6) ? (0.15 + 0.3 * rng.next()) * hw : 0
    if (cut) out.push(at(su * hl, sv * (hw - cut)), at(su * (hl - cut), sv * hw)); else out.push(at(su * hl, sv * hw))
  }
  return out
}

/** Chain of overlapping rectangles, each turned 40..110 degrees from the last (angular = free turns, no chamfers): the lobed outline. Unit-ish scale, caller rescales. */
function chain(c: Pt, ang: number, n: number, rng: Rng, o: { wid: [number, number]; turn: [number, number]; chamfer: boolean }): Pt[] | null {
  const pieces: clip.Polygon[] = []
  let p = c, a = ang
  for (let i = 0; i < n; i++) {
    const len = 1 + 0.5 * rng.next(), wid = len * (o.wid[0] + (o.wid[1] - o.wid[0]) * rng.next())
    pieces.push([toRing(rect(p, len, wid, a, rng, o.chamfer))])
    const step = len * (0.6 + 0.15 * rng.next()) // overlap 25-40 % of the length
    a += (rng.chance(0.5) ? 1 : -1) * (o.turn[0] + (o.turn[1] - o.turn[0]) * rng.next())
    p = { x: p.x + trig.cos(a) * step, y: p.y + trig.sin(a) * step }
  }
  return largest(clip.union(pieces[0], ...pieces.slice(1)))
}

/** scale a ring about its centroid to an exact area */
function toArea(r: Pt[], m2: number): Pt[] {
  const c = ringCentroid(r), k = Math.sqrt(m2 / area(r))
  return r.map(p => ({ x: c.x + (p.x - c.x) * k, y: c.y + (p.y - c.y) * k }))
}

/** DP can make a ring cross itself: tighten the tolerance until it does not */
function coarsen(r: Pt[], radius: number): Pt[] {
  let o = r
  for (let tol = 0.06 * radius, k = 0; k < 4; k++, tol /= 2) { o = simplifyRing(r, tol); if (isSimple(o)) break }
  return o
}

/** level-1 refine amplitude: 0.15 x the local radius, but never more than a fraction of the shorter segments (bigger crosses neighbouring edges) */
function ampFor(ring: Pt[], radius: number, skip: number[] = []): number {
  const len = ring.map((p, i) => skip.includes(i) ? Infinity : hyp(p, ring[(i + 1) % ring.length])).sort((a, b) => a - b)
  return Math.min(AMP * radius, SEG_FRAC * len[Math.floor(len.length / 5)])
}
const SEG_FRAC = 0.3

/** equivalent-circle radius */
const radiusOf = (r: Pt[]) => Math.sqrt(area(r) / Math.PI)

interface Ctx {
  seed: number
  into: Map<string, Reach[]>    // node id -> reaches ending there
}

/** Walk upstream from vertex i of reach r for lengthM, following the largest tributary; side branches met on the way are returned as arms. */
function spineUp(cx: Ctx, r: Reach, i: number, lengthM: number): { pts: Pt[]; ids: string[]; arms: { id: string; pts: Pt[] }[] } {
  const pts: Pt[] = [r.centre[i]], ids = [r.id], arms: { id: string; pts: Pt[] }[] = []
  let len = 0, cur = r, k = i
  for (;;) {
    while (k > 0 && len < lengthM) { len += hyp(cur.centre[k], cur.centre[k - 1]); pts.push(cur.centre[--k]) }
    if (len >= lengthM) break
    const ups = (cx.into.get(cur.from) ?? []).slice().sort((a, b) => b.catchmentKm2 - a.catchmentKm2)
    if (!ups.length) break
    for (const u of ups.slice(1)) arms.push({ id: u.id, pts: u.centre.slice().reverse() })
    cur = ups[0]; ids.push(cur.id); k = cur.centre.length - 1
  }
  return { pts, ids, arms }
}

const pathLength = (l: Pt[]) => l.reduce((s, p, i) => s + (i ? hyp(p, l[i - 1]) : 0), 0)
const sub = (l: Pt[], step: number): Pt[] => { const s = resample(l, step); if (hyp(s.at(-1)!, l.at(-1)!) > step / 4) s.push(l.at(-1)!); return s }
const armPts = (pts: Pt[], len: number): Pt[] => { let d = 0; const o = [pts[0]]; for (let i = 1; i < pts.length && d < len; i++) { d += hyp(pts[i], pts[i - 1]); o.push(pts[i]) } return o }

/** Valley or reservoir lake: a lumpy strip along the stream above the spill, with arms up the side valleys. A reservoir is cut square across the valley at the outlet. */
function streamLake(cx: Ctx, id: string, outlet: Reach, spill: Pt, areaM2: number, rng: Rng, dam: boolean): { ring: Pt[]; ampM: number; straight?: number[]; inlets: string[] } | null {
  let vi = 0, best = Infinity
  outlet.centre.forEach((p, i) => { const d = hyp(p, spill); if (d < best) { best = d; vi = i } })
  const ratio = 3 + 4 * rng.next(), lumps = [0, 0, 0, 0].map(() => 0.6 + 0.8 * rng.next()), armRng = mulberry32(hashSeed(cx.seed, 'lake-arm', id))
  areaM2 = Math.min(50 * HA, Math.max(0.6 * HA, areaM2)) // the correction lands within ~12 %: keep it inside 0.5-60 ha
  const avail = pathLength(spineUp(cx, outlet, vi, 8000).pts), hwMax = Math.max(15, avail / 8) // a headwater cannot feed a fat lake: width is bounded by 1/8 of the stream above the spill
  let hw = Math.min(hwMax, Math.sqrt(areaM2 / (4 * ratio))), out: { ring: Pt[]; inlets: string[]; straight?: number[] } | null = null
  for (let it = 0; it < 4; it++) {
    const sp = spineUp(cx, outlet, vi, ratio * 2 * hw)
    if (sp.pts.length < 2) return null
    const line = sub(sp.pts, Math.max(20, hw * 1.2)), n = line.length - 1, pieces: clip.Polygon[] = []
    const secs = Math.min(4, Math.max(1, Math.floor(n / 3)))
    for (let s = 0; s < secs; s++) {
      const part = line.slice(Math.floor(s * n / secs), Math.floor((s + 1) * n / secs) + 1)
      if (part.length > 1) pieces.push(...clip.stroke(toRing(part), hw * lumps[s] * (dam && s === 0 ? 1.35 : 1)))
    }
    for (let b = 0, nb = rng.int(2, 3); b < nb && n >= 2; b++) { // side bays: keep the strip from reading as a sausage
      const k = rng.int(1, n - 1), a = trig.atan2(line[k + 1 > n ? n : k + 1].y - line[k - 1].y, line[k + 1 > n ? n : k + 1].x - line[k - 1].x) + (rng.chance(0.5) ? 1 : -1) * (Math.PI / 2 + 0.5 * (rng.next() - 0.5))
      const bl = hw * (1.6 + 0.8 * rng.next())
      pieces.push([toRing(rect({ x: line[k].x + trig.cos(a) * bl * 0.45, y: line[k].y + trig.sin(a) * bl * 0.45 }, bl, hw * (0.7 + 0.6 * rng.next()), a, rng, true))])
    }
    const inlets = sp.ids.slice(1)
    for (const a of sp.arms.slice(0, dam ? 4 : 3)) {
      const ap = armPts(a.pts, (0.5 + 1.5 * armRng.next()) * 2.5 * hw)
      if (ap.length > 1) { pieces.push(...clip.stroke(toRing(sub(ap, Math.max(20, hw * 0.8))), hw * (0.35 + 0.25 * armRng.next()))); inlets.push(a.id) }
    }
    let shape: clip.MultiPolygon = clip.union(pieces[0], ...pieces.slice(1)), anchor: Pt | null = null, u: Pt | null = null
    if (dam) {
      anchor = line[0]; const f = line[Math.min(line.length - 1, 1 + Math.ceil(hw / Math.max(12, hw / 1.5)))], d = hyp(anchor, f) || 1
      u = { x: (f.x - anchor.x) / d, y: (f.y - anchor.y) / d }
      const B = 1e5, nx = -u.y, ny = u.x
      shape = clip.intersection(shape, [[[anchor.x + nx * B, anchor.y + ny * B], [anchor.x + nx * B + u.x * B, anchor.y + ny * B + u.y * B], [anchor.x - nx * B + u.x * B, anchor.y - ny * B + u.y * B], [anchor.x - nx * B, anchor.y - ny * B]]])
    }
    let ring = largest(shape)
    if (!ring) return null
    const A = area(ring)
    if ((A > areaM2 * 1.2 || A < areaM2 / 1.2) && it < 3) { hw = Math.min(hwMax, hw * Math.sqrt(areaM2 / A)); continue }
    let straight: number[] | undefined
    if (anchor && u) {
      const on = (p: Pt) => Math.abs((p.x - anchor!.x) * u!.x + (p.y - anchor!.y) * u!.y) < 0.01
      const i = ring.findIndex((p, k) => on(p) && on(ring![(k + 1) % ring!.length]) && hyp(p, ring![(k + 1) % ring!.length]) > hw)
      if (i >= 0) {
        ring = [...ring.slice(i), ...ring.slice(0, i)]
        const chainPts = simplifyPolyline([...ring.slice(1), ring[0]], 0.06 * Math.sqrt(A / Math.PI))
        ring = [ring[0], ...chainPts.slice(0, -1)]; straight = [0]
      } else ring = coarsen(ring, Math.sqrt(A / Math.PI))
    } else ring = coarsen(ring, Math.sqrt(A / Math.PI))
    if (!isSimple(ring)) return null
    out = { ring, inlets, straight }
    break
  }
  return out && { ...out, ampM: ampFor(out.ring, Math.min(radiusOf(out.ring), 1.5 * hw), out.straight) }
}

/** blob lake / pond / quarry from a rectangle chain */
function blob(c: Pt, ang: number, areaM2: number, rng: Rng, kind: 'lake' | 'pond' | 'quarry'): Pt[] {
  const q = kind === 'quarry'
  for (let tries = 0; tries < 8; tries++) {
    const r = chain(c, ang, q ? rng.int(2, 5) : kind === 'pond' ? rng.int(3, 4) : rng.int(3, 5), rng, q ? { wid: [0.4, 0.9], turn: [0, 1.2], chamfer: false } : { wid: [0.35, 0.7], turn: [0.7, 1.9], chamfer: true })
    if (r && area(r) > 1e-6 && (q || area(r) / area(hull(r)) <= 0.85)) {
      const s = toArea(r, areaM2), o = q ? s : coarsen(s, radiusOf(s))
      if (isSimple(o)) return o
    }
    ang += 0.7
  }
  const s = toArea(rect(c, 2, 1, ang, rng, true), areaM2) // chain never merged: a chamfered rectangle
  return s
}

/** an island blob inside the drawn lake (8 m outline, 6 m clear of the shore), itself simple when drawn, or null */
function islandIn(lake: Lake, islandId: string, seed: number, rng: Rng): Pt[] | null {
  const R = radiusOf(lake.ring), c = ringCentroid(lake.ring)
  let ring: Pt[] | null = null // drawn outline, only worth refining for a candidate that clears the coarse ring
  for (let t = 0; t < 12; t++) {
    const ang = rng.next() * 2 * Math.PI, d = rng.next() * 0.55 * R, at = { x: c.x + trig.cos(ang) * d, y: c.y + trig.sin(ang) * d }
    if (!pointInRings(at, [lake.ring]) || lake.ring.some(q => hyp(at, q) < 0.3 * R)) continue
    const r = (0.12 + 0.12 * rng.next()) * R, b = blob(at, rng.next() * 6.28, Math.PI * r * r, rng, 'pond')
    if (!b.every(p => pointInRings(p, [lake.ring]) && lake.ring.every(q => hyp(p, q) > 0.2 * R))) continue
    const shore = (ring ??= refineLake(lake, seed, 8))
    const drawn = refineIsland({ id: islandId, ring: b, in: lake.id }, seed, 8)
    if (isSimple(drawn) && drawn.every(p => pointInRings(p, [shore]) && shore.every(q => hyp(p, q) > 6))) return b
  }
  return null
}

const WEIGHTS: ReadonlyArray<readonly [LakeProgramme, number]> = [['valley', 3], ['reservoir', 1.5], ['quarry', 1], ['pond-chain', 1.5], ['island-lake', 1.5]]

/** crescent from a bend arc of a lowland meander, offset outside the belt; width ~ the reach's width */
function oxbowsOf(seed: number, r: Reach): { id: string; ring: Pt[]; ampM: number }[] {
  const rng = mulberry32(hashSeed(seed, 'oxbow', r.id)), out: { id: string; ring: Pt[]; ampM: number }[] = []
  const W = r.widthM.reduce((s, w) => s + w, 0) / r.widthM.length, cell = r.id.slice(1)
  const mk = (arc: Pt[], k: number) => {
    const s = largest(clip.stroke(toRing(arc), W / 2)); if (!s) return
    const ring = simplifyRing(s, W / 6)
    if (ring.length >= 4) out.push({ id: `L${cell}o${k}`, ring, ampM: ampFor(ring, W / 2) })
  }
  r.oxbows.forEach((o, k) => mk(sub(o, Math.max(5, W / 2)), 10 + k))
  if (r.programme !== 'lowland-meander' || !rng.chance(1 / 3)) return out
  const c = sub(r.centre, Math.max(1.5 * W, 40)), cr: number[] = []
  for (let i = 1; i + 1 < c.length; i++) cr.push((c[i].x - c[i - 1].x) * (c[i + 1].y - c[i].y) - (c[i].y - c[i - 1].y) * (c[i + 1].x - c[i].x))
  const turn = (i: number) => trig.atan2(cr[i - 1], (c[i].x - c[i - 1].x) * (c[i + 1].x - c[i].x) + (c[i].y - c[i - 1].y) * (c[i + 1].y - c[i].y)) // signed turn at vertex i
  const runs: [number, number, number][] = [] // first vertex, last vertex, signed total turn
  for (let i = 1; i + 1 < c.length; i++) {
    const t = turn(i)
    if (Math.abs(t) < 0.02) continue
    const last = runs.at(-1)
    if (last && Math.sign(last[2]) === Math.sign(t) && i - last[1] <= 2) { last[1] = i; last[2] += t } else runs.push([i, i, t])
  }
  const good = runs.filter(x => Math.abs(x[2]) >= (120 * Math.PI) / 180)
  for (let k = 0, n = rng.int(1, 2); k < n && good.length; k++) {
    const [a, b, tot] = good.splice(rng.int(0, good.length - 1), 1)[0], want = (120 + 150 * rng.next()) * Math.PI / 180
    let acc = 0, e = a
    while (e < b && Math.abs(acc) < want) acc += turn(e++)
    const sgn = Math.sign(tot), arc: Pt[] = []
    for (let i = a - 1; i <= e + 1 && i < c.length; i++) {
      const p = c[Math.max(0, i - 1)], q = c[Math.min(c.length - 1, i + 1)], l = hyp(p, q) || 1
      const nx = (q.y - p.y) / l * sgn, ny = -(q.x - p.x) / l * sgn // outside the bend: right of travel for a left turn
      arc.push({ x: c[i].x + nx * 2.5 * W, y: c[i].y + ny * 2.5 * W })
    }
    if (arc.length >= 4) mk(arc, k)
  }
  return out
}

/** 1-4 ponds of 0.5-4 ha strung along the stream upstream of the vertex of `r` nearest `near` */
function pondChain(cx: Ctx, id: string, r: Reach, near: Pt, rng: Rng, base: { inlets: string[]; outlet: string | null; islandIds: string[] }, n: number): Lake[] {
  let vi = 0, best = Infinity
  r.centre.forEach((q, i) => { const e = hyp(q, near); if (e < best) { best = e; vi = i } })
  const line = spineUp(cx, r, vi, 4000), ls = sub(line.pts, 15), made: Lake[] = []
  let s = 0
  for (let k = 0; k < n; k++) {
    const pa = logU(rng, 0.5, 4) * HA, R = Math.sqrt(pa / Math.PI)
    s += R * 1.5 + 30
    let acc = 0, j = 1
    while (j < ls.length - 1 && acc < s) acc += hyp(ls[j], ls[j - 1]), j++
    if (acc < s) break
    const at = ls[j], ang = trig.atan2(ls[j].y - ls[j - 1].y, ls[j].x - ls[j - 1].x), ring = blob(at, ang, pa, rng, 'pond')
    made.push({ ...base, id: `${id}p${k}`, programme: 'pond-chain', ring, ampM: ampFor(ring, radiusOf(ring)) })
    s += R * 1.5
  }
  return made
}

/** Lakes on the drainage: depressions whose spill sits on a stream, kept with p.lakeBias, each with one of six programmes, plus synthesised oxbows. */
export function buildLakes(seed: number, p: MetroWaterParams, d: Drainage, reaches: Reach[], tarnAt: Pt | null = null): { lakes: Lake[]; islands: Island[] } {
  const cx: Ctx = { seed, into: new Map() }
  for (const r of reaches) (cx.into.get(r.to) ?? cx.into.set(r.to, []).get(r.to)!).push(r)
  const edgeOf = new Map<number, number>()
  d.edges.forEach((e, i) => { for (let k = 0; k < e.cells.length - 1; k++) edgeOf.set(e.cells[k], i) })
  const lakes: Lake[] = [], islands: Island[] = [], rings = new Map<Lake, Pt[]>() // rings: the settled 8 m outline of each lake
  const add = (l: Lake) => { rings.set(l, settle(l, x => refineLake(x, seed, 8))); lakes.push(l) }
  for (const dep of d.depressions) {
    const ei = edgeOf.get(dep.spillCell)
    if (ei === undefined || !mulberry32(hashSeed(seed, 'lake-keep', dep.spillCell)).chance(p.lakeBias)) continue
    const outlet = reaches[ei], id = 'L' + dep.spillCell, rng = mulberry32(hashSeed(seed, 'lake', id))
    const prog = rng.weighted(p.islandBias >= 0.5 ? WEIGHTS.map(([k, w]) => [k, k === 'island-lake' ? 12 : w] as const) : WEIGHTS), spill = cellAt(dep.spillCell)
    let mx = 0, my = 0
    for (const c of dep.cells) { const q = cellAt(c); mx += q.x; my += q.y }
    const mid = { x: mx / dep.cells.length, y: my / dep.cells.length }
    const base = { inlets: [] as string[], outlet: outlet.id, islandIds: [] as string[] }
    const A = prog === 'island-lake' ? logU(rng, 8, 60) * HA : prog === 'quarry' ? logU(rng, 0.5, 15) * HA : logU(rng, 0.5, 60) * HA
    let made: Lake[] = []
    if (prog === 'valley' || prog === 'reservoir') {
      const s = streamLake(cx, id, outlet, spill, A, rng, prog === 'reservoir')
      if (s) made = [{ ...base, id, programme: prog, ring: s.ring, ampM: s.ampM, straight: s.straight, inlets: s.inlets }]
    }
    if (!made.length && (prog === 'pond-chain')) made = pondChain(cx, id, outlet, spill, rng, base, rng.int(2, 4))
    if (!made.length) {
      const q = prog === 'quarry', ring = blob(q ? mid : spill, rng.next() * 6.28, A, rng, q ? 'quarry' : 'lake')
      made = [{ ...base, id, programme: q ? 'quarry' : prog === 'valley' || prog === 'reservoir' || prog === 'pond-chain' ? prog : 'island-lake', outlet: q ? null : outlet.id, ring, ampM: q ? 0 : ampFor(ring, radiusOf(ring)) }]
    }
    for (const l of made) {
      add(l)
      if (l.programme !== 'island-lake' || prog !== 'island-lake') continue
      const ir = mulberry32(hashSeed(seed, 'lake-island', id))
      for (let k = 0, n = ir.int(1, 3); k < n; k++) { const iid = `I${dep.spillCell}_${k}`, b = islandIn(l, iid, seed, ir); if (b) { islands.push({ id: iid, ring: b, in: id }); l.islandIds.push(iid) } }
    }
  }
  // a lakes-tag bay: a tarn just behind the inlet's head, in the same frame as the inlet
  if (tarnAt && p.lakeBias >= 0.5) {
    const trng = mulberry32(hashSeed(seed, 'lake-cove-tarn')), ring = blob(tarnAt, trng.next() * 6.28, logU(trng, 4, 10) * HA, trng, 'lake')
    add({ id: `L${Math.floor(tarnAt.y / 250) * N + Math.floor(tarnAt.x / 250)}c`, programme: 'island-lake', ring, islandIds: [], inlets: [], outlet: null, ampM: ampFor(ring, radiusOf(ring)) })
  }
  // an islands-tag inland metro also gets island tarns off the streams (no outlet): their windows hold an island without a river in frame
  if (p.islandBias >= 0.5 && !p.sea) {
    const pts = reaches.flatMap(r => r.centre.filter((_, i) => i % 8 === 0)), trng = mulberry32(hashSeed(seed, 'lake-tarns'))
    for (let k = 0; k < 4; k++) {
      let best: Pt | null = null, bestD = -1
      for (let t = 0; t < 40 && bestD < 2300; t++) {
        const c = { x: 1500 + trng.next() * (METRO_SIZE - 3000), y: 1500 + trng.next() * (METRO_SIZE - 3000) }
        const dist = Math.min(...pts.map(q => hyp(c, q)))
        if (dist > bestD) { bestD = dist; best = c }
      }
      const cell = Math.floor(best!.y / 250) * N + Math.floor(best!.x / 250), id = `L${cell}t`, ring = blob(best!, trng.next() * 6.28, logU(trng, 8, 40) * HA, trng, 'lake')
      const l: Lake = { id, programme: 'island-lake', ring, islandIds: [], inlets: [], outlet: null, ampM: ampFor(ring, radiusOf(ring)) }
      add(l)
      const ir = mulberry32(hashSeed(seed, 'lake-island', id))
      for (let q = 0, n = ir.int(1, 3); q < n; q++) { const iid = `I${cell}t_${q}`, b = islandIn(l, iid, seed, ir); if (b) { islands.push({ id: iid, ring: b, in: id }); l.islandIds.push(iid) } }
    }
  }
  // a lakes-tag metro (lakeBias >= 0.5) also strings ponds along streams, so a window holds a handful rather than one lake
  if (p.lakeBias >= 0.5) for (const r of reaches) {
    const rng = mulberry32(hashSeed(seed, 'lake-ponds', r.id))
    if (r.centre.length < 8 || !rng.chance(0.1 + 0.5 * (p.lakeBias - 0.5))) continue
    const at = r.centre[rng.int(2, r.centre.length - 1)]
    for (const l of pondChain(cx, `${r.id}x`, r, at, rng, { inlets: [], outlet: r.id, islandIds: [] }, rng.int(1, 4))) add(l)
  }
  // a lakes-tag metro with sea also strings ponds along the last stretch of the streams that end at the sea: lakes 1.2-3 km from the coast
  if (p.sea && p.lakeBias >= 0.5) {
    const mouths = new Set(d.nodes.filter(n => n.kind === 'mouth').map(n => n.id))
    for (const r of reaches) {
      const rng = mulberry32(hashSeed(seed, 'lake-coastal', r.id))
      if (!mouths.has(r.to) || r.centre.length < 8 || !rng.chance(0.95)) continue
      let k = r.centre.length - 1, run = 0
      const want = 1200 + 1800 * rng.next()
      while (k > 2 && run < want) { run += hyp(r.centre[k], r.centre[k - 1]); k-- }
      if (run < 1000) continue
      if (rng.chance(0.6)) { // one lake of at least a few ha on the stream; the chain's small ponds string on beside it (disjoint pass)
        const ring = blob(r.centre[k], rng.next() * 6.28, logU(rng, 3, 9) * HA, rng, 'lake')
        add({ id: `${r.id}k`, programme: 'valley', ring, islandIds: [], inlets: [], outlet: r.id, ampM: ampFor(ring, radiusOf(ring)) })
      }
      for (const l of pondChain(cx, `${r.id}c`, r, r.centre[Math.max(2, k - 6)], rng, { inlets: [], outlet: r.id, islandIds: [] }, rng.int(2, 4))) add(l)
    }
  }
  for (const r of reaches) for (const o of oxbowsOf(seed, r)) add({ id: o.id, programme: 'oxbow', ring: o.ring, islandIds: [], inlets: [], outlet: null, ampM: o.ampM })
  // disjoint: a later lake (ponds, oxbows come last) that overlaps an earlier one is dropped, with its islands
  const kept: { l: Lake; draw: Pt[]; box: ReturnType<typeof bboxOf> }[] = []
  for (const l of lakes) {
    const draw = rings.get(l)!, box = bboxOf(draw)
    const hit = kept.some(k => k.box.x < box.x + box.w && k.box.x + k.box.w > box.x && k.box.y < box.y + box.h && k.box.y + k.box.h > box.y
      && clip.intersection([toRing(draw)], [toRing(k.draw)]).some(poly => area(poly[0].map(([x, y]) => ({ x, y }))) > 0.5))
    if (!hit) kept.push({ l, draw, box })
  }
  const ids = new Set(kept.map(k => k.l.id))
  return { lakes: kept.map(k => k.l), islands: islands.filter(i => ids.has(i.in)) }
}

/** true when no two non-adjacent edges of the closed ring cross (grid-bucketed) */
function isSimple(r: Pt[]): boolean {
  const n = r.length
  let per = 0
  for (let i = 0; i < n; i++) per += hyp(r[i], r[(i + 1) % n])
  const cs = Math.max(1, (4 * per) / n), grid = new Map<number, number[]>()
  const cell = (v: number) => Math.floor(v / cs)
  for (let i = 0; i < n; i++) {
    const a = r[i], b = r[(i + 1) % n], seen = new Set<number>()
    for (let gx = cell(Math.min(a.x, b.x)); gx <= cell(Math.max(a.x, b.x)); gx++) for (let gy = cell(Math.min(a.y, b.y)); gy <= cell(Math.max(a.y, b.y)); gy++) {
      const k = gx * 100003 + gy, bucket = grid.get(k)
      if (!bucket) { grid.set(k, [i]); continue }
      for (const j of bucket) {
        if (seen.has(j) || j === i - 1 || (i === n - 1 && j === 0)) continue
        seen.add(j)
        if (segmentsIntersect(a, b, r[j], r[(j + 1) % n])) return false
      }
      bucket.push(i)
    }
  }
  return true
}

/** halve the refine amplitude until the outline at 8 m does not cross itself (narrow necks of a chain); returns that outline */
function settle<T extends { ampM: number }>(l: T, draw: (l: T) => Pt[]): Pt[] {
  let ring = draw(l)
  for (let k = 0; k < 4 && l.ampM > 0 && !isSimple(ring); k++) { l.ampM /= 2; ring = draw(l) }
  if (l.ampM > 0 && !isSimple(ring)) { l.ampM = 0; ring = draw(l) } // a neck too thin to roughen
  return ring
}

/** The lake outline refined to downToM (H 0.8, amplitude from the lake); a straight (dam) segment is kept as is. */
export function refineLake(l: Lake, seed: number, downToM: number): Pt[] {
  const n = l.ring.length, out: Pt[] = []
  for (let i = 0; i < n; i++) {
    const a = l.ring[i], b = l.ring[(i + 1) % n]
    if (!l.ampM || l.straight?.includes(i)) out.push(a)
    else out.push(...refine([a, b], l.id, seed, { downToM, H, ampM: l.ampM, firstSeg: i }).slice(0, -1))
  }
  return out
}

export function refineIsland(i: Island, seed: number, downToM: number): Pt[] {
  const n = i.ring.length, amp = ampFor(i.ring, radiusOf(i.ring)), out: Pt[] = []
  for (let k = 0; k < n; k++) out.push(...refine([i.ring[k], i.ring[(k + 1) % n]], i.id, seed, { downToM, H, ampM: amp, firstSeg: k }).slice(0, -1))
  return out
}
