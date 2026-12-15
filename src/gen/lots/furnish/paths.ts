import { difference, inflate, intersection, stroke, type Geom, type Polygon } from '../../clip'
import { distToPolyline, pointInRings, ringArea, ringCentroid, simplifyPolyline, type Pt } from '../../geometry'
import type { Rng } from '../../rng'
import type { Furniture } from '../../types'
import type { PathStyle } from './programmes'

const STEP = 3, MIN_RUN = 10, MAX_DEG = 3
const pts = (r: [number, number][]): Pt[] => r.map(([x, y]) => ({ x, y }))
const ring = (r: Pt[]) => r.map((q) => [q.x, q.y] as [number, number])
const d2 = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y)
const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
const span = (a: number, b: number, rng: Rng) => a + rng.next() * (b - a)
/** a Geom as a list of polygons (outer ring first, then holes) */
const polysOf = (g: Geom): Polygon[] => (g.length && typeof (g as Polygon)[0][0][0] === 'number' ? [g as Polygon] : (g as Polygon[]))

/** corner-cutting, the ends stay (open) or wrap (closed) */
function chaikin(p: Pt[], n: number, closed = false): Pt[] {
  for (let k = 0; k < n; k++) {
    const o: Pt[] = closed ? [] : [p[0]], m = closed ? p.length : p.length - 1
    for (let i = 0; i < m; i++) { const a = p[i], b = p[(i + 1) % p.length]; o.push(lerp(a, b, 0.25), lerp(a, b, 0.75)) }
    if (!closed) o.push(p[p.length - 1])
    p = o
  }
  return p
}

/** a polyline from a to b through 1–2 midpoints pushed sideways by up to `amp` of its length */
function bend(a: Pt, b: Pt, amp: number, rng: Rng, ok: (p: Pt) => boolean): Pt[] {
  const L = d2(a, b) || 1, nx = -(b.y - a.y) / L, ny = (b.x - a.x) / L, out = [a]
  const ts = rng.chance(0.5) ? [0.5] : [0.33, 0.67]
  for (const t of ts) { let q = lerp(a, b, t), s = (rng.next() * 2 - 1) * amp * L; const m = q; for (let i = 0; i < 4; i++, s /= 2) { q = { x: m.x + nx * s, y: m.y + ny * s }; if (ok(q)) break } out.push(q) }
  return [...out, b]
}

/**
 * Open paths of one green lot, drawn from the programme's styles. Every path lies inside the lot and off `o.off`:
 * a line is resampled and cut where it leaves, so a path may end at a pond's edge as well as at the boundary.
 * `entrances` lie on the lot boundary, `dest` are inner destinations (structures), `o.water` rings get a walk round them.
 * Draws: per style in order; a style that finds nothing to do draws nothing.
 */
export function paths(lot: Pt[], styles: PathStyle[], dest: Pt[], entrances: Pt[], rng: Rng, o: { water?: Pt[][]; off?: Geom[] } = {}): Furniture[] {
  const off = (o.off ?? []).flatMap(polysOf).map((pg) => pg.map(pts))
  const ok = (p: Pt) => pointInRings(p, [lot]) && !off.some((pg) => pointInRings(p, pg))
  const c = ringCentroid(lot), area = Math.abs(ringArea(lot))
  const bx = lot.map((q) => q.x), by = lot.map((q) => q.y), x0 = Math.min(...bx), y0 = Math.min(...by), w = Math.max(...bx) - x0, h = Math.max(...by) - y0
  const items: Furniture[] = []
  // pulled 0.4 m inwards, so the end counts as inside though it sits on the boundary
  const pull = (p: Pt): Pt => { const L = d2(p, c) || 1; return { x: p.x + ((c.x - p.x) * 0.4) / L, y: p.y + ((c.y - p.y) * 0.4) / L } }
  const nodes: Pt[] = []
  for (const p of [...entrances.map(pull), ...dest]) if (nodes.every((q) => d2(p, q) > 8)) nodes.push(p)

  /** `line` resampled and cut into the runs that lie in the lot, off the water; runs under MIN_RUN are dropped */
  const emit = (line: Pt[], width: number): void => {
    const s: Pt[] = [line[0]]
    for (let i = 0; i + 1 < line.length; i++) {
      const n = Math.max(1, Math.ceil(d2(line[i], line[i + 1]) / STEP))
      for (let k = 1; k <= n; k++) s.push(lerp(line[i], line[i + 1], k / n))
    }
    let run: Pt[] = []
    const flush = () => {
      const r = simplifyPolyline(run, 0.4)
      if (r.length > 1 && r.reduce((t, q, i) => t + (i ? d2(q, r[i - 1]) : 0), 0) >= MIN_RUN) items.push({ kind: 'path', ring: r, open: true, width: Math.round(width * 2) / 2 })
      run = []
    }
    // a run reaches the edge it is cut at: the last inside point is pushed out by bisection
    const edge = (inP: Pt, outP: Pt): Pt => { for (let i = 0; i < 7; i++) { const m = lerp(inP, outP, 0.5); if (ok(m)) inP = m; else outP = m } return inP }
    s.forEach((q, i) => {
      if (ok(q)) { if (!run.length && i && !ok(s[i - 1])) run.push(edge(q, s[i - 1])); run.push(q) }
      else { if (run.length) run.push(edge(s[i - 1], q)); flush() }
    })
    flush()
  }

  /** a graph over the nodes (and a few waypoints): a degree-capped spanning tree plus cross links, each link bent */
  const net = (extra: number, wp: number, amp: number, smooth: number, width: [number, number]): void => {
    const g = [...nodes]
    for (let i = 0, t = 0; i < wp && t < 40; t++) {
      const q = { x: x0 + rng.next() * w, y: y0 + rng.next() * h }
      if (ok(q) && g.every((r) => d2(q, r) > 0.15 * Math.max(w, h))) { g.push(q); i++ }
    }
    const n = g.length, deg = new Array<number>(n).fill(0), cost = g.map((a) => g.map((b) => d2(a, b) * span(0.7, 1.3, rng)))
    const used = new Set<string>(), links: [number, number][] = [], inT = new Set<number>([0])
    const link = (i: number, j: number) => { links.push([i, j]); used.add(`${Math.min(i, j)}:${Math.max(i, j)}`); deg[i]++; deg[j]++ }
    while (inT.size < n) {
      let best: [number, number] | null = null, bc = Infinity
      for (const i of inT) if (deg[i] < MAX_DEG) for (let j = 0; j < n; j++) if (!inT.has(j) && cost[i][j] < bc) { bc = cost[i][j]; best = [i, j] }
      if (!best) break
      link(...best); inT.add(best[1])
    }
    for (let e = 0; e < extra; e++) {
      const cand: [number, number][] = []
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (deg[i] < MAX_DEG && deg[j] < MAX_DEG && !used.has(`${i}:${j}`) && d2(g[i], g[j]) > 0.25 * Math.max(w, h)) cand.push([i, j])
      if (!cand.length) break
      // a link that ends at a node of degree 2 makes a junction
      const hub = cand.filter(([i, j]) => deg[i] === 2 || deg[j] === 2)
      link(...rng.pick(hub.length ? hub : cand))
    }
    // a waypoint is a bend in the net, never a dead end: links to a waypoint that only one link reaches go
    for (let again = true; again;) {
      again = false
      for (let k = links.length - 1; k >= 0; k--) for (const v of links[k]) if (v >= nodes.length && deg[v] === 1) { deg[links[k][0]]--; deg[links[k][1]]--; links.splice(k, 1); again = true; break }
    }
    for (const [i, j] of links) {
      const line = bend(g[i], g[j], amp, rng, ok)
      emit(smooth ? chaikin(line, smooth) : line, span(width[0], width[1], rng))
    }
  }

  for (const st of styles) {
    if (st === 'net') net(rng.int(2, 3), rng.int(3, 4), 0.1, 0, [2, 3])
    else if (st === 'curves') net(1, rng.int(1, 2), 0.25, 2, [2, 3.5])
    else if (st === 'loop') {
      // the lot less a band along its boundary, biggest piece; the band is 8–15 m, at most half the lot's mean width
      const d = Math.min(span(8, 15, rng), (area / Math.max(1, lot.reduce((t, q, i) => t + d2(q, lot[(i + 1) % lot.length]), 0))) * 1.0)
      if (d < 2) continue
      const inner = difference([ring(lot)], stroke([...ring(lot), ring(lot)[0]], d)).sort((a, b) => Math.abs(ringArea(pts(b[0]))) - Math.abs(ringArea(pts(a[0]))))[0]
      if (!inner) continue
      const r = chaikin(pts(inner[0]), 2, true)
      emit([...r, r[0]], span(3, 4, rng))
    } else if (st === 'water') {
      for (const wr of (o.water ?? []).filter((r) => Math.abs(ringArea(r)) > 20).slice(0, 2)) {
        const big = inflate(ring(wr), span(4, 6, rng)).sort((a, b) => Math.abs(ringArea(pts(b[0]))) - Math.abs(ringArea(pts(a[0]))))[0]
        if (!big) continue
        const r = pts(big[0])
        emit([...r, r[0]], span(2.5, 3.5, rng))
      }
    } else if (st === 'avenue') {
      // the longest straight chord between two entrances (or lot corners) that stays in the lot
      const ends = [...nodes, ...lot.map(pull)]
      let best: [Pt, Pt] | null = null, bl = 40
      for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
        const L = d2(ends[i], ends[j])
        if (L <= bl) continue
        let all = true
        for (let k = 0; k <= Math.ceil(L / STEP) && all; k++) all = ok(lerp(ends[i], ends[j], k / Math.ceil(L / STEP)))
        if (all) { bl = L; best = [ends[i], ends[j]] }
      }
      if (!best) continue
      const [a, b] = best, ux = (b.x - a.x) / bl, uy = (b.y - a.y) / bl, wd = span(4, 5, rng)
      items.push({ kind: 'path', ring: [a, b], open: true, width: Math.round(wd * 2) / 2 })
      if (bl < 20) continue
      const geom: Geom = off.length ? difference([ring(lot)], ...(o.off ?? [])) : [ring(lot)]
      for (const side of [-1, 1]) {
        const k = side * (wd / 2 + 2.5), P = (t: number, s: number): [number, number] => [a.x + ux * t - uy * s, a.y + uy * t + ux * s]
        const strip = [P(5, k - 1.5), P(bl - 5, k - 1.5), P(bl - 5, k + 1.5), P(5, k + 1.5)]
        const piece = intersection(geom, [strip]).filter((pg) => pg.length === 1).sort((p, q) => Math.abs(ringArea(pts(q[0]))) - Math.abs(ringArea(pts(p[0]))))[0]
        if (!piece || piece[0].length > 24 || Math.abs(ringArea(pts(piece[0]))) < 5) continue
        const r = pts(piece[0]), dots: Pt[] = []
        for (let t = 5; t < bl - 4 && dots.length < 40; t += span(6, 8, rng)) { const [x, y] = P(t, k); if (pointInRings({ x, y }, [r])) dots.push({ x, y }) }
        items.push({ kind: 'trees', ring: r, dots })
      }
    }
  }
  return items
}

/** 2–4 spread points of the lot's edges that lie on the block outline (the street side); none there: the 2 lot corners nearest it */
export function streetEntrances(lot: Pt[], block: Pt[], rng: Rng): Pt[] {
  const bl = [...block, block[0]], cand: { p: Pt; len: number }[] = []
  for (let i = 0; i < lot.length; i++) {
    const a = lot[i], b = lot[(i + 1) % lot.length], len = d2(a, b)
    if (len > 6 && distToPolyline(a, bl) < 1 && distToPolyline(b, bl) < 1) for (const t of [0.2, 0.5, 0.8]) cand.push({ p: lerp(a, b, t), len })
  }
  if (!cand.length) {
    const near = [...lot].sort((p, q) => distToPolyline(p, bl) - distToPolyline(q, bl)), a = near[0]
    return [a, near.find((q) => d2(q, a) > 10) ?? near[1]].filter(Boolean)
  }
  const n = rng.int(2, 4), out = [cand.sort((p, q) => q.len - p.len)[0].p]
  while (out.length < n) {
    const far = cand.reduce((bst, q) => { const m = Math.min(...out.map((r) => d2(q.p, r))); return m > bst.m ? { m, p: q.p } : bst }, { m: 8, p: null as Pt | null })
    if (!far.p) break
    out.push(far.p)
  }
  return out
}
