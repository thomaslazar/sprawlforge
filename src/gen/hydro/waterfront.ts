import { bboxOf, pointAtT, polylineLength, segmentsIntersect, simplifyPolyline, type Pt } from '../geometry'
import * as trig from '../math'
import { hashSeed, mulberry32 } from '../rng'
import { isWedge, ringsMeet, settle, wedgeCut } from './coast'
import { refine } from './detail'
import { refineIsland, refineLake } from './lakes'
import { builtLine, splitAt, subCuts } from './stretches'
import { METRO_SIZE, type BankSlice, type CharacterField, type CoastStretch, type Island, type Lake, type Reach, type ShoreType } from './types'

const CHORD_M = 120          // canalised reaches are drawn as chords within this tolerance of the meandered line
const CANAL_MIN_W = 8        // fixed width of a canal, m, at least (a canal is never a stroke)
const CLEAR_M = 30           // a basin keeps this far from every other body
const SEA_MARGIN_M = 20      // the basin rectangle reaches this far past the coast into the sea, so the mouth is open
const MAX_RELIEF_M = 150     // a basin needs a coast that stays this close to its chord
const WALL_TILT = 0.1763     // tan 10 deg: the largest tilt of the shore against a basin's end wall
const BASIN_SHARE = 0.3      // of the built sub-stretches (300-1200 m, a third of the old 1-3 km stretches) that try a dock cut
const swap = (t: ShoreType): ShoreType => t === 'quay' ? 'riprap' : 'quay'
const MAX_KIND_RUN_M = 1200  // no kind of built shore runs longer than this without another between
const WINDOW_M = 3000        // a window this long round built shore shows three kinds
const RUN_CAP_M = [2200, 2800] // a built run is broken by a natural pocket before this length (the drawn line is a few percent longer than the coarse one: under 3 km)
const BUILT_AMP_M = 70       // cap of the level-1 amplitude a built line is refined with before it is straightened (floor: half of it)
const HYP = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)

export interface Basin { id: string; ring: Pt[] }
export interface WaterfrontContext { lakes?: Lake[]; islands?: Island[]; estuaryReachIds?: string[]; /** true where the coast belongs to a natural bay (everything but the harbour type): a stretch with a vertex there is never built */ natural?: (p: Pt) => boolean }

/** index of the stretch that continues each one (its first point is the other's last), or -1 */
function chainNext(cs: CoastStretch[]): number[] {
  return cs.map(c => cs.findIndex(d => d !== c && HYP(d.line[0], c.line.at(-1)!) < 0.5))
}
/** indices along the coast, each chain from its start; a stretch is listed once */
function chainOrder(next: number[]): number[] {
  const out: number[] = [], seen = new Set<number>(), starts = new Set(next.filter(j => j >= 0))
  const walk = (i: number) => { for (let k = i; k >= 0 && !seen.has(k); k = next[k]) { seen.add(k); out.push(k) } }
  next.forEach((_, i) => { if (!starts.has(i)) walk(i) })
  next.forEach((_, i) => walk(i))
  return out
}

/** Spec 8.3: built with probability 0.25 + 0.7 c */
const builtAt = (c: number, roll: number) => roll < 0.25 + 0.7 * c
/** marsh is low-character shore only: where the character at its middle is this high it is a beach */
export const MARSH_MAX_C = 0.35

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
  // 1. every stretch is cut into sub-stretches of 300-1200 m; each rolls built or natural on its own (and a built run is broken by a natural pocket before 3 km)
  interface Sub { id: string; parent: number; k: number; line: Pt[]; len: number; mid: Pt; built: boolean; wantBasin: boolean; depth: number; lenRoll: number; posRoll: number; kindRoll: number }
  const succ = chainNext(coast), subs: Sub[][] = coast.map((s, i) => {
    const parts = splitAt(s.line, subCuts(polylineLength(s.line), mulberry32(hashSeed(seed, 'waterfront-split', s.id))))
    return parts.map((line, k): Sub => {
      const id = parts.length === 1 ? s.id : `${s.id}.${k}`, rng = mulberry32(hashSeed(seed, 'waterfront', id)), mid = pointAtT(line, 0.5), roll = rng.next()
      return { id, parent: i, k, line, len: polylineLength(line), mid, built: builtAt(character(mid), roll) && !line.some(q => ctx.natural?.(q)), wantBasin: rng.next() < BASIN_SHARE, depth: 80 + 320 * rng.next(), lenRoll: rng.next(), posRoll: rng.next(), kindRoll: rng.next() }
    })
  })
  const chain = chainOrder(succ), flat = chain.flatMap(i => subs[i])
  const linked = (a: Sub, b: Sub) => a.parent === b.parent || succ[a.parent] === b.parent
  let run = 0
  flat.forEach((sub, n) => {
    if (n > 0 && !linked(flat[n - 1], sub)) run = 0
    const cap = RUN_CAP_M[0] + (RUN_CAP_M[1] - RUN_CAP_M[0]) * mulberry32(hashSeed(seed, 'waterfront-cap', sub.id)).next()
    if (sub.built && run + sub.len > cap) sub.built = false // a natural pocket: a beach or a park edge in the built district
    run = sub.built ? run + sub.len : 0
  })
  // 2. a built run follows the refined natural line, then straight pieces of 50-150 m that never turn more than 20 degrees; its ends stay put
  const lineOf = new Map<Sub, Pt[]>()
  for (let n = 0; n < flat.length; n++) {
    if (!flat[n].built || (n > 0 && flat[n - 1].built && linked(flat[n - 1], flat[n]))) continue
    let e = n
    while (e + 1 < flat.length && flat[e + 1].built && linked(flat[e], flat[e + 1])) e++
    const runSubs = flat.slice(n, e + 1), dense: Pt[] = []
    for (const sub of runSubs) {
      const amp = Math.min(BUILT_AMP_M, Math.max(BUILT_AMP_M / 2, 0.5 * coast[sub.parent].ampM)), l = amp ? refine(sub.line, sub.id, seed, { downToM: 20, H: 0.9, ampM: amp }) : sub.line
      dense.push(...(dense.length ? l.slice(1) : l))
    }
    const mouths = reaches.filter((r, i) => r.centre.length > 1 && runSubs.some(sub => { // the rivers that meet this part of the coast
      const b = bboxOf(sub.line), c = centres[i].box
      if (b.x > c.x + c.w || c.x > b.x + b.w || b.y > c.y + c.h || c.y > b.y + b.h) return false
      for (let j = 1; j < sub.line.length; j++) for (let k = 1; k < r.centre.length; k++) if (segmentsIntersect(sub.line[j - 1], sub.line[j], r.centre[k - 1], r.centre[k])) return true
      return false
    })).map(r => r.centre.at(-1)!)
    const built = builtLine(dense, hashSeed(seed, 'waterfront-line', runSubs[0].id), mouths).map(p => ({ x: Math.min(METRO_SIZE, Math.max(0, p.x)), y: Math.min(METRO_SIZE, Math.max(0, p.y)) }))
    built[0] = dense[0]; built[built.length - 1] = dense.at(-1)!
    const cum = [0]
    for (let i = 1; i < built.length; i++) cum.push(cum[i - 1] + HYP(built[i], built[i - 1]))
    const cuts = runSubs.slice(0, -1).map(sub => { // where each sub-stretch ends on the new line: the foot of its old end point, which adds no corner
      const q = sub.line.at(-1)!
      let best = Infinity, at = 0
      for (let i = 1; i < built.length; i++) {
        const a = built[i - 1], b = built[i], dx = b.x - a.x, dy = b.y - a.y, t = Math.min(1, Math.max(0, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy || 1))), d = HYP(q, { x: a.x + dx * t, y: a.y + dy * t })
        if (d < best) { best = d; at = cum[i - 1] + t * (cum[i] - cum[i - 1]) }
      }
      return at
    }).map((c, i, all) => Math.max(c, (all[i - 1] ?? 0) + 1))
    splitAt(built, cuts).forEach((l, i) => lineOf.set(runSubs[i], l))
    n = e
  }
  // the stretches: a built sub-stretch alone; consecutive natural ones of one parent joined again, under the parent's own id when it is natural throughout
  interface Rec { s: CoastStretch; sub?: Sub }
  const recs: Rec[] = []
  coast.forEach((s, i) => {
    if (subs[i].every(q => !q.built)) { recs.push({ s }); return }
    let nat: Sub[] = []
    const flush = () => { if (nat.length) recs.push({ s: { ...s, id: `${s.id}.${nat[0].k}`, line: nat.flatMap((q, j) => j ? q.line.slice(1) : q.line) } }); nat = [] }
    for (const q of subs[i]) {
      if (!q.built) { nat.push(q); continue }
      flush(); recs.push({ s: { ...s, id: q.id, line: lineOf.get(q)!, ampM: 0 }, sub: q })
    }
    flush()
  })
  // a join that makes a V notch is cut too: the tip goes, and the two cut points are joined by a piece that belongs to the natural side, so a built line keeps its turns under 20 degrees
  const lines = recs.map(r => r.s), next = chainNext(lines)
  for (let i = 0; i < lines.length; i++) {
    const c = lines[i], n = next[i]
    if (n < 0 || c.line.length < 2 || lines[n].line.length < 2) continue
    const p = c.line.at(-2)!, j = c.line.at(-1)!, r = lines[n].line[1]
    if (!isWedge(p, j, r)) continue
    const [m1, m2] = wedgeCut(p, j, r), builtC = !!recs[i].sub, builtN = !!recs[n].sub
    if (builtC && !builtN) { lines[i] = { ...c, line: [...c.line.slice(0, -1), m1] }; lines[n] = { ...lines[n], line: [m1, m2, ...lines[n].line.slice(1)] } }
    else if (builtN && !builtC) { lines[i] = { ...c, line: [...c.line.slice(0, -1), m1, m2] }; lines[n] = { ...lines[n], line: [m2, ...lines[n].line.slice(1)] } }
    else { lines[i] = { ...c, line: [...c.line.slice(0, -1), m1, m2] }; lines[n] = { ...lines[n], line: [m2, ...lines[n].line.slice(1)] } }
  }
  settle(lines, seed)
  // 3. a built sub-stretch is a basin (a rectilinear dock cut, against the final lines so the ring reaches past the shore it opens onto), riprap or quay; no kind runs over 1200 m
  const boxes = new Map(lines.map(s => [s, bboxOf(s.line)]))
  const out = lines.slice(), order = chainOrder(next)
  let prev = -1, runType = '', runLen = 0, runN = 0, runVaried = false, pos = 0, lastBuilt: { type: string; end: number } | null = null // the last built stretch's kind and where it ended on the chain
  for (const i of order) {
    const q = recs[i].sub
    const len = polylineLength(lines[i].line)
    if (i !== order[0] && next[order[order.indexOf(i) - 1]] !== i) { pos = 0; lastBuilt = null } // a new chain
    if (!q) { prev = -1; pos += len; continue }
    if (prev < 0 || next[prev] !== i) { runType = ''; runLen = 0; runN = 0; runVaried = false }
    const s = lines[i], c = character(q.mid)
    let type: ShoreType = q.kindRoll < 0.35 + 0.4 * c ? 'quay' : 'riprap'
    const fits = (t: string) => t !== runType || runLen + len <= MAX_KIND_RUN_M
    const again = (t: string) => lastBuilt?.type === t && pos - lastBuilt.end < WINDOW_M // the same kind as the built stretch just before, within 3 km
    if (q.wantBasin && fits('basin') && !again('basin')) {
      const ring = basinRing(s, q.depth, q.lenRoll, q.posRoll)
      if (ring && !blocked(ring, s)) { basins.push({ id: s.id + 'b', ring }); type = 'basin' }
    }
    if (type !== 'basin' && (!fits(type) || (runN >= 2 && !runVaried && type === runType))) type = type === 'quay' ? 'riprap' : 'quay'
    if (type !== 'basin' && !fits(type)) type = 'quay' // a basin before: any of the two fits
    if (type !== 'basin' && again(type) && fits(swap(type))) type = swap(type) // three kinds in any 3 km round built shore: a quay is not followed by a quay within 3 km if a natural stretch or a riprap can come between
    runVaried = runVaried || (runN > 0 && type !== runType)
    runLen = type === runType ? runLen + len : len; runType = type; runN++
    out[i] = { ...s, type, ampM: 0 }
    lastBuilt = { type, end: pos + len }
    pos += len
    prev = i
  }
  // marsh is natural shore only: it never abuts a built stretch (a beach there)
  const isBuilt = (j: number) => j >= 0 && BUILT_KINDS.includes(out[j].type)
  out.forEach((o, i) => { if (o.type === 'marsh' && (isBuilt(next[i]) || next.some((n, j) => n === i && isBuilt(j)) || character(pointAtT(o.line, 0.5)) >= MARSH_MAX_C)) out[i] = { ...o, type: 'beach' } })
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
    return { ...r, programme: 'canalised', bank: 'quay', centre, widthM: centre.map(() => w), oxbows: [], bars: [] }
  })())
  const withBanks = (r: Reach): Reach => {
    if (r.asLine || r.centre.length < 2) return r
    const banks = bankSlices(r, seed, character, noCanal.has(r.id)), by = new Map<ShoreType, number>()
    for (const b of banks) by.set(b.kind, (by.get(b.kind) ?? 0) + b.s1 - b.s0)
    return { ...r, banks, bank: [...by].sort((a, b) => b[1] - a[1])[0]?.[0] ?? r.bank }
  }
  return { coast: out, reaches: rs.map(withBanks), basins }
}

const BANK_SLICE_M = [200, 800]
const BUILT_KINDS: string[] = ['quay', 'riprap', 'basin']
const FLIP: Record<string, ShoreType> = { quay: 'riprap', riprap: 'quay', marsh: 'beach', beach: 'marsh' }
/**
 * Each bank of a reach as a sequence of 200-800 m slices (side L/R of the flow), each with a kind drawn from the character field at its middle:
 * quay or riprap where it is built up, marsh or a natural sandy bank where it is not (marsh on an estuary). A canalised reach is quay
 * with an odd park slice. A side over 2 km never has one kind only.
 */
export function bankSlices(r: Reach, seed: number, character: CharacterField, estuary: boolean): BankSlice[] {
  const total = polylineLength(r.centre), out: BankSlice[] = []
  for (const side of ['L', 'R'] as const) {
    const rng = mulberry32(hashSeed(seed, 'bank', r.id, side)), mine: BankSlice[] = []
    for (let at = 0; at < total - 1e-6;) {
      let len = BANK_SLICE_M[0] + (BANK_SLICE_M[1] - BANK_SLICE_M[0]) * rng.next()
      if (total - at - len < BANK_SLICE_M[0]) len = total - at
      const c = character(pointAtT(r.centre, (at + len / 2) / total)), u = rng.next(), v = rng.next()
      const kind: ShoreType = r.programme === 'canalised' ? (u < 0.85 ? 'quay' : 'beach')
        : !estuary && builtAt(c, u) ? (v < 0.35 + 0.4 * c ? 'quay' : 'riprap')
        : estuary ? (v < 0.8 ? 'marsh' : 'beach') : (v < 0.55 ? 'marsh' : 'beach')
      mine.push({ side, s0: at, s1: at + len, kind: kind === 'marsh' && c >= MARSH_MAX_C ? 'beach' : kind }); at += len
    }
    if (r.programme === 'canalised') { // quay is the majority of a side; a park slice breaks a side over 2 km
      const park = () => mine.filter(b => b.kind !== 'quay').reduce((t, b) => t + b.s1 - b.s0, 0)
      for (const b of mine) if (park() > total / 2 && b.kind !== 'quay') b.kind = 'quay'
      if (total > 2000 && mine.every(b => b.kind === 'quay')) mine[mine.length >> 1].kind = 'beach'
    } else if (total > 2000 && mine.length > 1 && mine.every(b => b.kind === mine[0].kind)) { const m = mine[mine.length >> 1]; m.kind = m.kind === 'beach' && character(pointAtT(r.centre, (m.s0 + m.s1) / 2 / total)) >= MARSH_MAX_C ? 'riprap' : FLIP[m.kind] } // a built-up beach side varies with riprap, never marsh
    out.push(...mine)
  }
  // marsh is natural shore only: a beach where a built slice is next to it or across the water from it; a side over 2 km that this leaves with one kind gets a riprap slice
  // where no marsh lies across (a marsh there would turn beach in turn), so the rule holds for both
  const built = (b: BankSlice) => b.kind === 'quay' || b.kind === 'riprap'
  const touches = (m: BankSlice, b: BankSlice) => (b.side === m.side ? b.s0 <= m.s1 + 1e-6 && b.s1 >= m.s0 - 1e-6 : b.s0 < m.s1 && b.s1 > m.s0)
  for (let pass = 0; pass < 3; pass++) {
    for (const m of out) if (m.kind === 'marsh' && out.some(b => built(b) && touches(m, b))) m.kind = 'beach'
    let again = false
    for (const side of ['L', 'R'] as const) {
      const mine = out.filter(b => b.side === side)
      if (total <= 2000 || mine.length < 2 || !mine.every(b => b.kind === mine[0].kind)) continue
      const mid = (b: BankSlice) => Math.abs((b.s0 + b.s1) / 2 - total / 2)
      const free = mine.filter(b => !out.some(o => o.kind === 'marsh' && o.side !== side && touches(b, o)))
      const pick = (free.length ? free : mine).reduce((a, b) => (mid(b) < mid(a) ? b : a))
      pick.kind = FLIP[pick.kind] === 'marsh' ? 'riprap' : FLIP[pick.kind]
      again = true
    }
    if (!again) break
  }
  return out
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
