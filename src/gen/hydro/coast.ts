import { bboxOf, pointAtT, pointInRings, polylineLength, ringArea, ringCentroid, segmentsIntersect, simplifyPolyline, type Pt } from '../geometry'
import * as trig from '../math'
import { hashSeed, mulberry32 } from '../rng'
import { refine } from './detail'
import type { Drainage } from './drainage'
import { BARRIER_M, type buildElevation } from './elevation'
import { refineIsland, refineLake } from './lakes'
import { CELL, METRO_SIZE, N, type CoastStretch, type Island, type Lake, type MetroWaterParams, type Reach, type ShoreType } from './types'

const hyp = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const RELIEF = 120          // m of elevation across the metro: the unit of the ria level (0..0.04 of it)
const RIA_REACH = 12        // cells (3 km) inland that a ria can flood
const MIN_ISLAND_M2 = 20000
const CHECK_M = 50         // crossing checks run at this detail; below it H < 1 displacement outgrows the segment and tiny loops (invisible to rulers >= 50 m) are left to the polygon union
const LN3 = 1.0986122886681098, LN8 = 2.0794415416798357 // funnel ratio 3-8 drawn in log space: no Math.log/exp (portable)
const DX = [1, -1, 0, 0, 1, -1, 1, -1], DY = [0, 0, 1, -1, 1, 1, -1, -1]

/** refine roughness exponent per shore type (spec 4: cliff and rock rough, beach smooth arcs, marsh fine) */
export const COAST_H: Record<ShoreType, number> = { rock: 0.75, cliff: 0.75, beach: 0.9, marsh: 0.8, quay: 0.9, basin: 0.9, riprap: 0.9 }
/** level-1 refine amplitude as a fraction of the median coarse segment, before the inland elevation scaling */
const AMP: Record<ShoreType, number> = { rock: 0.45, cliff: 0.5, beach: 0.2, marsh: 0.17, quay: 0, basin: 0, riprap: 0 }
const BAY_AMP = 0.4             // a natural bay's stretches keep at least this share of their median segment as level-1 amplitude
const MOUTH_MARSH_M = 2500      // low shore this close to an estuary mouth is marsh
const SIMPLIFY_M = 80           // the 250 m contour is thinned to this tolerance: refine then roughens kilometre-scale segments

export interface Estuary {
  reachId: string
  /** funnel: W(x) = W0 * e^(x/L) from centre station `from` (W0 = widthM there) to the mouth, x = arc length from that station */
  from: number
  L: number
  ratio: number
}

/** the funnel widths of an estuary reach over centre stations from..end (the stretch of the reach whose kind is `estuary`); earlier stations keep their own width */
export function estuaryWidths(r: Reach, e: Estuary): number[] {
  const out = r.widthM.slice(), w0 = r.widthM[e.from]
  let x = 0
  for (let i = e.from; i < r.centre.length; i++) {
    if (i > e.from) x += hyp(r.centre[i], r.centre[i - 1])
    out[i] = Math.max(out[i], w0 * Math.E ** (x / e.L))
  }
  return out
}

/** The stretch refined to downToM (H from its type, amplitude from the stretch); ends stay put, so neighbours still join. */
export function refineStretch(s: CoastStretch, seed: number, downToM: number): Pt[] {
  return s.ampM ? refine(s.line, s.id, seed, { downToM, H: s.bay ? Math.min(COAST_H[s.type], COAST_H.marsh) : COAST_H[s.type], ampM: s.ampM }) : s.line.slice()
}

/** marching squares on the padded cell-centre lattice (pad replicates the border): oriented lines with sea (f < 0) on the left of travel */
function contours(f: (i: number, j: number) => number): { open: Pt[][]; closed: Pt[][] } {
  const M = N + 2, at = (i: number, j: number): Pt => ({ x: (i - 0.5) * CELL, y: (j - 0.5) * CELL })
  const val = new Float64Array(M * M)
  for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) val[j * M + i] = f(clamp(i - 1, 0, N - 1), clamp(j - 1, 0, N - 1))
  const crossing = new Map<number, Pt>()
  const edge = (i0: number, j0: number, i1: number, j1: number): number => {
    const k = (Math.min(j0, j1) * M + Math.min(i0, i1)) * 2 + (j0 === j1 ? 0 : 1)
    if (!crossing.has(k)) {
      const a = val[j0 * M + i0], b = val[j1 * M + i1], t = a / (a - b), p = at(i0, j0), q = at(i1, j1)
      crossing.set(k, { x: clamp(p.x + (q.x - p.x) * t, 0, METRO_SIZE), y: clamp(p.y + (q.y - p.y) * t, 0, METRO_SIZE) })
    }
    return k
  }
  const next = new Map<number, number>(), isEnd = new Set<number>()
  for (let j = 0; j + 1 < M; j++) for (let i = 0; i + 1 < M; i++) {
    const v00 = val[j * M + i], v10 = val[j * M + i + 1], v11 = val[(j + 1) * M + i + 1], v01 = val[(j + 1) * M + i]
    if ((v00 < 0) === (v10 < 0) && (v10 < 0) === (v11 < 0) && (v11 < 0) === (v01 < 0)) continue
    const cx = [i, i + 1, i + 1, i], cy = [j, j, j + 1, j + 1], v = [v00, v10, v11, v01], ins = v.map(x => x < 0)
    const n = ins.filter(Boolean).length
    const E = [() => edge(i, j, i + 1, j), () => edge(i + 1, j, i + 1, j + 1), () => edge(i, j + 1, i + 1, j + 1), () => edge(i, j, i, j + 1)] // top right bottom left
    const adj = [[0, 3], [0, 1], [1, 2], [2, 3]]
    const seg = (a: number, b: number, corner: number, inside: boolean) => { // corner: the isolated one; inside: it is a sea corner
      let ka = E[a](), kb = E[b]()
      const p = crossing.get(ka)!, q = crossing.get(kb)!, c = at(cx[corner], cy[corner])
      const cr = (q.x - p.x) * (c.y - p.y) - (q.y - p.y) * (c.x - p.x)
      if ((cr > 0) !== inside) [ka, kb] = [kb, ka]
      next.set(ka, kb); isEnd.add(kb)
    }
    if (n === 1 || n === 3) { const k = ins.findIndex(x => x === (n === 1)); seg(adj[k][0], adj[k][1], k, n === 1) }
    else if (ins[0] === ins[2]) { // diagonal pair: a saddle, resolved by the centre value
      const centreIn = (v[0] + v[1] + v[2] + v[3]) / 4 < 0
      for (let k = 0; k < 4; k++) if (ins[k] === !centreIn) seg(adj[k][0], adj[k][1], k, ins[k])
    } else { // two adjacent sea corners: one segment across the two crossing edges
      const ks = [0, 1, 2, 3].filter(k => ins[k] !== ins[(k + 1) % 4]), edgeOf = (k: number) => E[k]() // corner k to k+1 is edge k
      let ka = edgeOf(ks[0]), kb = edgeOf(ks[1])
      const p = crossing.get(ka)!, q = crossing.get(kb)!, k0 = ins.findIndex(Boolean), c = at(cx[k0], cy[k0])
      if ((q.x - p.x) * (c.y - p.y) - (q.y - p.y) * (c.x - p.x) < 0) [ka, kb] = [kb, ka]
      next.set(ka, kb); isEnd.add(kb)
    }
  }
  const open: Pt[][] = [], closed: Pt[][] = [], seen = new Set<number>()
  const walk = (s: number): Pt[] => { const l: Pt[] = []; for (let k: number | undefined = s; k !== undefined && !seen.has(k); k = next.get(k)) { seen.add(k); l.push(crossing.get(k)!) } return l }
  for (const k of [...next.keys()].sort((a, b) => a - b)) if (!isEnd.has(k)) open.push(walk(k))
  for (const k of [...next.keys()].sort((a, b) => a - b)) if (!seen.has(k)) closed.push(walk(k))
  return { open, closed }
}

/** bilinear sample of a cell-centre field */
function sampler(g: Float64Array) {
  return (p: Pt): number => {
    const fx = clamp(p.x / CELL - 0.5, 0, N - 1.001), fy = clamp(p.y / CELL - 0.5, 0, N - 1.001), i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j
    return (g[j * N + i] * (1 - tx) + g[j * N + i + 1] * tx) * (1 - ty) + (g[(j + 1) * N + i] * (1 - tx) + g[(j + 1) * N + i + 1] * tx) * ty
  }
}

const WEDGE_COS = 0.5 // a corner under 60 deg (cos 60)
/** the corner p-q-r of a line is a V notch: it turns by more than 120 deg, to the land side (a land wedge: a right turn, sea on the left) or to the sea side (a thin inlet) */
export function isWedge(p: Pt, q: Pt, r: Pt): boolean {
  const ax = q.x - p.x, ay = q.y - p.y, bx = r.x - q.x, by = r.y - q.y
  return -(ax * bx + ay * by) / ((hyp(q, p) * hyp(r, q)) || 1) > WEDGE_COS
}
/** the two points that cut a wedge p-q-r: equally far from q along both edges (half the shorter one), so the cut leaves 90 deg or more */
export function wedgeCut(p: Pt, q: Pt, r: Pt): [Pt, Pt] {
  const la = hyp(q, p) || 1, lb = hyp(r, q) || 1, d = Math.min(la, lb) / 2
  return [{ x: q.x + (p.x - q.x) * d / la, y: q.y + (p.y - q.y) * d / la }, { x: q.x + (r.x - q.x) * d / lb, y: q.y + (r.y - q.y) * d / lb }]
}
/**
 * Cuts the tip off every V notch of an open line, land wedge or sea inlet: a corner under 60 deg is
 * replaced by the two points of `wedgeCut`, which leaves angles of 90 deg or more there. Ends stay put.
 */
export function cutWedges(line: Pt[]): Pt[] {
  let cur = line
  for (let pass = 0; pass < 40; pass++) {
    const out: Pt[] = [cur[0]], add = (q: Pt) => { if (hyp(q, out.at(-1)!) >= 3) out.push(q) } // cuts of neighbouring wedges meet half-way: no slivers
    let cut = false
    for (let i = 1; i + 1 < cur.length; i++) {
      const p = cur[i - 1], q = cur[i], r = cur[i + 1]
      if (isWedge(p, q, r)) {
        cut = true
        const [m1, m2] = wedgeCut(p, q, r)
        add(m1); add(m2)
      } else add(q)
    }
    if (out.length > 1 && hyp(cur.at(-1)!, out.at(-1)!) < 3) out.pop()
    out.push(cur.at(-1)!)
    cur = out
    if (!cut) break
  }
  return cur
}

/** cut an open line into stretches of 1-3 km at its own vertices, so neighbours share end points exactly */
function split(line0: Pt[], rng: ReturnType<typeof mulberry32>): Pt[][] {
  const line: Pt[] = [line0[0]] // a long straight run is cut into pieces of at most 800 m, so stretches can come out at 1-3 km
  for (let i = 1; i < line0.length; i++) {
    const a = line0[i - 1], b = line0[i], n = Math.ceil(hyp(a, b) / 800)
    for (let k = 1; k <= n; k++) line.push(k === n ? b : { x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n })
  }
  const out: Pt[][] = []
  let start = 0, acc = 0, want = 1000 + 2000 * rng.next()
  for (let i = 1; i < line.length; i++) {
    acc += hyp(line[i], line[i - 1])
    if (acc >= want && polylineLength(line.slice(i)) >= 1000) { out.push(line.slice(start, i + 1)); start = i; acc = 0; want = 1000 + 2000 * rng.next() }
  }
  out.push(line.slice(start))
  return out
}

/** distance from p to the polyline segments of a spatial grid, and whether segment a-b crosses any of them */
function segGrid(lines: Pt[][], cs = 500) {
  const grid = new Map<number, [Pt, Pt][]>(), key = (x: number, y: number) => x * 4096 + y
  for (const l of lines) for (let i = 0; i + 1 < l.length; i++) {
    const a = l[i], b = l[i + 1]
    for (let gx = Math.floor(Math.min(a.x, b.x) / cs); gx <= Math.floor(Math.max(a.x, b.x) / cs); gx++) for (let gy = Math.floor(Math.min(a.y, b.y) / cs); gy <= Math.floor(Math.max(a.y, b.y) / cs); gy++) {
      const k = key(gx + 1, gy + 1); (grid.get(k) ?? grid.set(k, []).get(k)!).push([a, b])
    }
  }
  /** true when the ring crosses a line or has a vertex within clearM of one */
  return (ring: Pt[], clearM: number): boolean => {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length], seen = new Set<[Pt, Pt]>()
      for (let gx = Math.floor((Math.min(a.x, b.x) - clearM) / cs); gx <= Math.floor((Math.max(a.x, b.x) + clearM) / cs); gx++) for (let gy = Math.floor((Math.min(a.y, b.y) - clearM) / cs); gy <= Math.floor((Math.max(a.y, b.y) + clearM) / cs); gy++) {
        for (const s of grid.get(key(gx + 1, gy + 1)) ?? []) {
          if (seen.has(s)) continue
          seen.add(s)
          if (segmentsIntersect(a, b, s[0], s[1])) return true
          const dx = s[1].x - s[0].x, dy = s[1].y - s[0].y, t = clamp(((a.x - s[0].x) * dx + (a.y - s[0].y) * dy) / (dx * dx + dy * dy || 1), 0, 1)
          if (hyp(a, { x: s[0].x + dx * t, y: s[0].y + dy * t }) < clearM) return true
        }
      }
    }
    return false
  }
}

/** owners (indices into lines) of segments that cross or touch a segment of another line or a non-adjacent one of their own; segments that share an end point with a neighbouring line's are not counted */
export function crossOwners(lines: Pt[][]): Set<number> {
  const cs = 100, grid = new Map<number, [number, number][]>(), bad = new Set<number>()
  lines.forEach((l, li) => {
    for (let i = 0; i + 1 < l.length; i++) {
      const a = l[i], b = l[i + 1], seen = new Set<number>()
      for (let gx = Math.floor(Math.min(a.x, b.x) / cs); gx <= Math.floor(Math.max(a.x, b.x) / cs); gx++) for (let gy = Math.floor(Math.min(a.y, b.y) / cs); gy <= Math.floor(Math.max(a.y, b.y) / cs); gy++) {
        const k = gx * 100003 + gy, bucket = grid.get(k)
        if (!bucket) { grid.set(k, [[li, i]]); continue }
        for (const [lj, j] of bucket) {
          const tag = lj * 1e6 + j
          if (seen.has(tag)) continue
          seen.add(tag)
          const m = lines[lj], c = m[j], e = m[j + 1], touch = (lj === li && Math.abs(i - j) <= 1) || (lj !== li && ((c.x === a.x && c.y === a.y) || (c.x === b.x && c.y === b.y) || (e.x === a.x && e.y === a.y) || (e.x === b.x && e.y === b.y)))
          if (!touch && segmentsIntersect(a, b, c, e)) { bad.add(li); bad.add(lj) }
        }
        bucket.push([li, i])
      }
    }
  })
  return bad
}

/** halve the amplitude of stretches whose CHECK_M outline crosses itself or a neighbour, then draw those straight if it still does */
export function settle(coast: CoastStretch[], seed: number): void {
  const drawn = coast.map(s => refineStretch(s, seed, CHECK_M))
  for (let round = 0; round < 5; round++) {
    const bad = crossOwners(drawn)
    if (!bad.size) return
    for (const i of bad) { coast[i].ampM = round < 3 ? coast[i].ampM / 2 : 0; drawn[i] = refineStretch(coast[i], seed, CHECK_M) }
  }
}

/** two simple closed rings overlap: an edge crosses, or one lies inside the other */
export function ringsMeet(a: Pt[], b: Pt[]): boolean {
  for (let i = 0; i < a.length; i++) {
    const p = a[i], q = a[(i + 1) % a.length], x0 = Math.min(p.x, q.x), x1 = Math.max(p.x, q.x), y0 = Math.min(p.y, q.y), y1 = Math.max(p.y, q.y)
    for (let j = 0; j < b.length; j++) {
      const r = b[j], t = b[(j + 1) % b.length]
      if (Math.max(r.x, t.x) < x0 || Math.min(r.x, t.x) > x1 || Math.max(r.y, t.y) < y0 || Math.min(r.y, t.y) > y1) continue
      if (segmentsIntersect(p, q, r, t)) return true
    }
  }
  return pointInRings(a[0], [b]) || pointInRings(b[0], [a])
}

/** an irregular rock: star-shaped ring of 7-10 vertices around c, elongated along `ang` */
function skerry(c: Pt, areaM2: number, ang: number, rng: ReturnType<typeof mulberry32>): Pt[] {
  const n = rng.int(7, 10), el = 1 + 0.8 * rng.next(), R = Math.sqrt(areaM2 / Math.PI), co = trig.cos(ang), si = trig.sin(ang), out: Pt[] = []
  for (let k = 0; k < n; k++) {
    const th = (2 * Math.PI * (k + 0.3 * (rng.next() - 0.5))) / n, r = R * (0.75 + 0.5 * rng.next()), u = trig.cos(th) * r * el, v = trig.sin(th) * r / el
    out.push({ x: c.x + u * co - v * si, y: c.y + u * si + v * co })
  }
  return out
}

/**
 * Vector coast: the sea contour of the filled elevation (rias flood coarse valleys by a seeded 0-0.04 of the relief within 3 km of the sea), cut into
 * typed 1-3 km stretches C<index>; offshore islands (contour components plus rock chains off high ground, density from islandBias) kept
 * disjoint from each other, the coast and the lakes; estuary funnels for order >= 3 reaches that end at the sea.
 */
export function buildCoast(seed: number, p: MetroWaterParams, elev: ReturnType<typeof buildElevation>, d: Drainage, reaches: Reach[], lakes: Lake[] = []): { coast: CoastStretch[]; islands: Island[]; estuaryReachIds: string[]; estuaries: Estuary[] } {
  if (!p.sea) return { coast: [], islands: [], estuaryReachIds: [], estuaries: [] }
  const NN = N * N, sea = new Uint8Array(NN)
  for (let c = 0; c < NN; c++) sea[c] = d.filled[c] < 0 ? 1 : 0
  // --- rias: valley cells (>= 0.5 km2 draining) near the sea flood up to the raised level, if connected to the sea
  const raise = mulberry32(hashSeed(seed, 'coast-ria')).next() * 0.04 * RELIEF, f = d.filled.slice()
  if (raise > 0) {
    const dist = new Int32Array(NN).fill(-1), q = new Int32Array(NN), flood = new Uint8Array(NN)
    let qn = 0
    for (let c = 0; c < NN; c++) if (sea[c]) { dist[c] = 0; flood[c] = 1 }
    for (let c = 0; c < NN; c++) { // shore seeds: sea cells with a land neighbour
      if (!sea[c]) continue
      const i = c % N, j = (c / N) | 0
      if ((i > 0 && !sea[c - 1]) || (i < N - 1 && !sea[c + 1]) || (j > 0 && !sea[c - N]) || (j < N - 1 && !sea[c + N])) q[qn++] = c
    }
    const nfl = Array.from(q.subarray(0, qn))
    for (let h = 0; h < qn; h++) {
      const c = q[h]; if (dist[c] >= RIA_REACH) continue
      const i = c % N, j = (c / N) | 0
      for (let k = 0; k < 8; k++) { const a = i + DX[k], b = j + DY[k]; if (a < 0 || b < 0 || a >= N || b >= N) continue; const n = b * N + a; if (dist[n] < 0) { dist[n] = dist[c] + 1; q[qn++] = n } }
    }
    for (let h = 0; h < nfl.length; h++) {
      const c = nfl[h], i = c % N, j = (c / N) | 0
      for (let k = 0; k < 8; k++) {
        const a = i + DX[k], b = j + DY[k]; if (a < 0 || b < 0 || a >= N || b >= N) continue
        const n = b * N + a
        if (!flood[n] && d.acc[n] >= 0.5 && dist[n] >= 0 && dist[n] <= RIA_REACH && d.filled[n] < raise) { flood[n] = 1; f[n] = d.filled[n] - raise; nfl.push(n) }
      }
    }
  }
  const { open, closed } = contours((i, j) => f[j * N + i])
  const rng = mulberry32(hashSeed(seed, 'coast-split')), lines = open.filter(l => l.length > 1).sort((a, b) => polylineLength(b) - polylineLength(a))
  // --- estuaries: order >= 3 reaches that end at the sea
  const mouth = new Set(d.nodes.filter(n => n.kind === 'mouth').map(n => n.id)), estuaries: Estuary[] = []
  for (const r of reaches) {
    if (r.order < 3 || !mouth.has(r.to)) continue
    const er = mulberry32(hashSeed(seed, 'estuary', r.id)), L = 1000 + 2000 * er.next(), lnRatio = LN3 + (LN8 - LN3) * er.next(), ratio = Math.E ** lnRatio, len = L * lnRatio
    let from = r.centre.length - 1, run = 0
    while (from > 0 && run < len) { run += hyp(r.centre[from], r.centre[from - 1]); from-- }
    if (from < r.centre.length - 1) estuaries.push({ reachId: r.id, from, L, ratio })
  }
  const mouths = estuaries.map(e => reaches.find(r => r.id === e.reachId)!.centre.at(-1)!)
  // --- stretches, typed from the ground 1.2 km inland and from how open the sea is around them
  const fh = sampler(d.filled), isSea = (x: number, y: number) => { const i = Math.floor(x / CELL), j = Math.floor(y / CELL); return i >= 0 && j >= 0 && i < N && j < N ? sea[j * N + i] : 1 }
  const coast: CoastStretch[] = []
  for (const line of lines) for (const part of split(cutWedges(simplifyPolyline(line, SIMPLIFY_M)), rng)) {
    const id = 'C' + coast.length, m = part[Math.floor(part.length / 2)], a = part[Math.max(0, Math.floor(part.length / 2) - 1)], b = part[Math.min(part.length - 1, Math.floor(part.length / 2) + 1)]
    const l = hyp(a, b) || 1, nx = -(b.y - a.y) / l, ny = (b.x - a.x) / l // left normal: the sea side
    const z = fh({ x: m.x - nx * 1200, y: m.y - ny * 1200 }), srng = mulberry32(hashSeed(seed, 'coast', id))
    let seaN = 0, all = 0
    for (let dj = -8; dj <= 8; dj++) for (let di = -8; di <= 8; di++) if (di * di + dj * dj <= 64) { all++; seaN += isSea(m.x + di * CELL, m.y + dj * CELL) }
    const open_ = seaN / all
    let type: ShoreType = z >= 14 ? 'cliff' : z >= 6.5 ? 'rock' : open_ > 0.58 || part.some(q => mouths.some(o => hyp(q, o) < MOUTH_MARSH_M)) ? 'marsh' : 'beach' // low ground within 2.5 km of an estuary mouth is marsh (spec 9.1, class 4)
    // a natural bay: marsh round a lagoon's inner shore and at a bight's head, and a floor on the amplitude, so the wall is never left a bare chord
    const cv = elev.coveAtPt?.(m), inBay = !!elev.natural && part.some(q => elev.natural!(q))
    if (cv && ((elev.bayType === 'lagoon' && cv.sd < 200 && cv.cu > BARRIER_M - 150) || (elev.bayType === 'bight' && cv.sd < 200 && cv.cu > 0.55 * cv.head))) type = 'marsh'
    const segs = part.slice(1).map((q, k) => hyp(q, part[k])).sort((x, y) => x - y), med = segs[segs.length >> 1]
    coast.push({ id, line: part, type, ampM: Math.max(AMP[type] * med * (0.6 + 0.8 * clamp(z / 20, 0, 1)) * (0.85 + 0.3 * srng.next()), inBay ? BAY_AMP * med : 0), ...(inBay && (elev.bayType === 'lagoon' || elev.bayType === 'bight') ? { bay: true } : {}) })
  }
  settle(coast, seed)
  // --- islands: contour components (land inside) plus rock chains off high-ground stretches
  const drawn = coast.map(s => refineStretch(s, seed, 20)), near = segGrid(drawn)
  const cand: Island[] = []
  for (const r of closed) {
    if (r.length < 4) continue
    const sgn = ringArea(r) // land inside <=> the ring runs with the sea on its left: counter-clockwise on screen is negative area
    if (sgn >= 0 || -sgn < MIN_ISLAND_M2) continue
    const c = ringCentroid(r)
    cand.push({ id: 'I' + (Math.min(N - 1, Math.floor(c.y / CELL)) * N + Math.min(N - 1, Math.floor(c.x / CELL))), ring: r, in: 'sea' })
  }
  const irng = mulberry32(hashSeed(seed, 'coast-skerries'))
  for (const s of coast) {
    const high = s.type === 'rock' || s.type === 'cliff'
    if (!high && p.islandBias < 0.5) continue // the islands tag also strews skerries off low shores
    if (!irng.chance(p.islandBias * (p.islandBias >= 0.5 ? 1.4 : 0.35))) continue
    const a = s.line[0], b = s.line.at(-1)!, mid = s.line[Math.floor(s.line.length / 2)], l = hyp(a, b) || 1, nx = -(b.y - a.y) / l, ny = (b.x - a.x) / l
    const cell = Math.min(N - 1, Math.floor(mid.y / CELL)) * N + Math.min(N - 1, Math.floor(mid.x / CELL)), ang = trig.atan2(ny, nx), n = irng.int(2, 5)
    let dd = 350 + 400 * irng.next()
    for (let k = 0; k < n; k++) {
      const A = Math.min(4e6, 5000 * irng.next() ** (-1 / 0.7)), R = Math.sqrt(A / Math.PI), jit = (irng.next() - 0.5) * 600
      dd += R * 1.5
      const c = { x: mid.x + nx * dd - ny * jit, y: mid.y + ny * dd + nx * jit }
      dd += R * 1.5 + 100 + 250 * irng.next()
      if (c.x < 200 || c.y < 200 || c.x > METRO_SIZE - 200 || c.y > METRO_SIZE - 200 || fh(c) > -1) continue
      cand.push({ id: `I${cell}s${k}`, ring: skerry(c, A, ang + 1.57 * irng.next(), irng), in: 'sea' })
    }
  }
  // sound (spec 9.1, class 5): a chain of 4-9 irregular islands 1.3-2.6 km off the mainland shore, 1.8-4 km apart along it, 0.3-2.7 km2 each
  if (elev.coastClass === 'sound' && lines.length) {
    const cr = mulberry32(hashSeed(seed, 'coast-chain')), main = lines[0], total = polylineLength(main)
    for (let at = 600 + 1200 * cr.next(), k = 0; at < total - 600; k++, at += 1800 + 2200 * cr.next()) {
      const t = at / total, a = pointAtT(main, Math.max(0, t - 0.01)), b = pointAtT(main, Math.min(1, t + 0.01)), m = pointAtT(main, t), l = hyp(a, b) || 1
      const tx = (b.x - a.x) / l, ty = (b.y - a.y) / l, off = 1300 + 1300 * cr.next(), A = 3e5 * (1 + 8 * cr.next() ** 2), c = { x: m.x - ty * off, y: m.y + tx * off }, ring = skerry(c, A, trig.atan2(ty, tx), cr)
      if (c.x < 200 || c.y < 200 || c.x > METRO_SIZE - 200 || c.y > METRO_SIZE - 200 || fh(c) > -1) continue
      cand.push({ id: `I${Math.min(N - 1, Math.floor(c.y / CELL)) * N + Math.min(N - 1, Math.floor(c.x / CELL))}c${k}`, ring, in: 'sea' })
    }
  }
  // disjoint pass, in order: a candidate that meets the coast, an earlier island or a lake (at 20 m) is dropped
  const islands: Island[] = [], keep: { draw: Pt[]; box: ReturnType<typeof bboxOf> }[] = []
  for (const l of lakes) { const ring = refineLake(l, seed, 20); keep.push({ draw: ring, box: bboxOf(ring) }) }
  const seen = new Set<string>()
  for (const c of cand) {
    if (seen.has(c.id)) continue
    const draw = refineIsland(c, seed, 20), box = bboxOf(draw)
    if (crossOwners([draw]).size || near(draw, 30) || (/[sc]\d+$/.test(c.id) && !draw.every(q => fh(q) < -0.3))) continue
    const hit = keep.some(k => k.box.x < box.x + box.w && k.box.x + k.box.w > box.x && k.box.y < box.y + box.h && k.box.y + k.box.h > box.y && ringsMeet(draw, k.draw))
    if (hit) continue
    seen.add(c.id); keep.push({ draw, box }); islands.push(c)
  }
  return { coast, islands, estuaryReachIds: estuaries.map(e => e.reachId), estuaries }
}
