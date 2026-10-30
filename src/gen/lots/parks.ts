import { difference, inflate, intersection, stroke, union, type Geom } from '../clip'
import { pointInRings, ringArea, ringCentroid, type Pt } from '../geometry'
import type { Rng } from '../rng'
import { distToPolyline } from '../terrain/rivers'
import { fitBox, subBox } from './fitbox'
import { solids, type LotOut } from './layout'
import { simpleParts } from './strips'

const ring = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
const geom = (p: Pt[]): Geom => [ring(p)]
const distToRing = (p: Pt, r: Pt[]) => distToPolyline(p, [...r, r[0]])
const MIN_AREA = 0.5, CLEAR = 3, TREE_SPACE = 3, TRIES = 30
// R58: spots for the pond (first SPOTS) and the pavilion (PAV_SPOTS: those, then the four side midpoints and four corners of the outer band, half + 1 m + 0.3 x 6 m in from the box edge)
const SPOTS = 9, PAV_SPOTS = 17, LOOP_INSET = 0.25, MIN_SIDE = 40, SHRINK = [1, 0.75, 0.5], RHO = 6, TOL = 0.4

/** R57: parks per district by area in ha and sparseness (at most 3) */
export const parkCount = (ha: number, sparse: boolean): number => Math.min(3, (ha >= 40 ? 2 : ha >= 12 ? 1 : 0) + (sparse && ha >= 12 ? 1 : 0))

/** Douglas-Peucker (tolerance in m) on an open chain; kept points are on the chain */
const dp = (t: Pt[], tol: number): Pt[] => {
  const dev = (p: Pt, a: Pt, b: Pt) => { const l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / l }
  const keep = (a: number, b: number): Pt[] => { let k = -1, m = tol; for (let i = a + 1; i < b; i++) { const d = dev(t[i], t[a], t[b]); if (d > m) { m = d; k = i } } return k < 0 ? [] : [...keep(a, k), t[k], ...keep(k, b)] }
  return [t[0], ...keep(0, t.length - 1), t[t.length - 1]]
}
/** a closed ring with the points that deviate < tol from the chord of their neighbours dropped: the shore has 40-100 points and the offset unions cost per point */
const simplify = (r: Pt[], tol: number): Pt[] => {
  const far = r.reduce((b, p, i) => (Math.hypot(p.x - r[0].x, p.y - r[0].y) > Math.hypot(r[b].x - r[0].x, r[b].y - r[0].y) ? i : b), 0)
  return [...dp(r.slice(0, far + 1), tol), ...dp([...r.slice(far), r[0]], tol).slice(1, -1)]
}

/** closed (ring) or open (polyline, ends kept) corner cutting: every vertex becomes the points at 1/4 and 3/4 of its two edges */
const chaikin = (pts: Pt[], closed: boolean, passes = 2): Pt[] => {
  let p = pts
  for (let k = 0; k < passes; k++) {
    const out: Pt[] = closed ? [] : [p[0]], n = closed ? p.length : p.length - 1
    for (let i = 0; i < n; i++) { const a = p[i], b = p[(i + 1) % p.length]; out.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y }, { x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y }) }
    if (!closed) out.push(p[p.length - 1])
    p = out
  }
  return p
}

/**
 * R58: the contents of a park area in its fit-box frame (the fit box of the area against its longest edge). Each park draws a programme first (weights 0.25 / 0.25 / 0.20 / 0.15 / 0.15, normalised over what the box allows):
 * `lake` (box >= 80 x 80: a lobed pond, a shore path round it inflated 5..9 m, a full ring or half a ring, 3-5 edge entrances with bent spokes to what remains of the ring), `meadow` (no pond: 2-4 entrances paired by
 * bent paths, trees near the edge, open lawn in the middle), `formal` (box >= 60 x 60: a 4 m ring inset 0.25 w x 0.25 d with rounded corners, one spoke, the lobed pond inside with chance 0.5), `grove` (no pond: many large
 * clusters, one bent path between two opposite entrances and a second with chance 0.5), `pitch` (box >= 70 x 50: a 60 x 40 m pitch, 40 x 25 m in a box under 90 x 60, centred in the box and drawn as the outline and the
 * halfway line in `details`; one bent path from an entrance to the nearest corner, ending 3 m short; 2-3 tree clusters). A box with a short side under 40 m gets one bent 3 m path between two opposite entrances whatever
 * the draw says. A lake that fits no pond continues as a meadow. Lots: `plaza` strips (each less what is before it), `pool` pond, `green` rest, `details`: the pitch, the pavilion (when asked) and the Ø 2 m hexagon trees.
 * Draws in order: the programme; small box: the bend (sign, size); formal: the spoke side, the pond chance, then the lobes (when a pond is wanted); lake: the start spot 0..8, the lobes, the shore offset 5..9 m, the
 * ring chance, the half-ring angle (half ring only), the entrance count 3..5, per entrance up to 20 perimeter fractions, per entrance the bend (sign, size); meadow: the entrance count 2..4 and their fractions, per path
 * the bend (a path that would leave the area bends the other way, else runs straight; with 4 entrances the pair 3-4 that misses path 1-2 runs both ends to its midpoint, one bend); grove: the bend of the opposite path, the second-path chance, then two entrances (fractions) and their bend; pitch: one entrance (fractions) and its bend. Lobes: the count 2..4 and per lobe length, width,
 * sign and angle (four draws; once, reused by every shrink pass). Then the pavilion shape and start 0..16 (the nine spots, then the eight outer-band points; a formal park without a pond tries its centre first; only with a
 * pavilion), the trees: the cluster count, per cluster its centre (up to 30 tries; a meadow keeps it, and its scattered trees, within 25 m of the edge), radius and per tree up to 30 tries (angle, radius), then the scattered trees (one per
 * 600 m² of green for lake and formal, 1 000 meadow, 300 grove, none for pitch; up to 30 tries each: x, y).
 */
type Kind = 'lake' | 'meadow' | 'formal' | 'grove' | 'pitch'
const KINDS: [Kind, number][] = [['lake', 0.25], ['meadow', 0.25], ['formal', 0.2], ['grove', 0.15], ['pitch', 0.15]]
// trees per programme: cluster count, radius range (m), m² of green per scattered tree (0: none), cap, centre within this distance of the edge
const TREES: Record<Kind, { c: [number, number]; r: [number, number]; scatter: number; cap: number; edge?: number }> = {
  lake: { c: [3, 6], r: [8, 20], scatter: 600, cap: 200 }, formal: { c: [3, 6], r: [8, 20], scatter: 600, cap: 200 },
  meadow: { c: [2, 4], r: [8, 20], scatter: 1000, cap: 200, edge: 25 }, grove: { c: [6, 10], r: [10, 20], scatter: 300, cap: 300 },
  pitch: { c: [2, 3], r: [8, 20], scatter: 0, cap: 200 },
}
export function parkContents(area: Pt[], rng: Rng, o: { pavilion: boolean }): { lots: LotOut[]; details: Pt[][]; kind: Kind } {
  const draw0 = rng.next()
  const [ea, eb] = area.map((p, i): [Pt, Pt] => [p, area[(i + 1) % area.length]]).reduce((x, y) => (Math.hypot(y[1].x - y[0].x, y[1].y - y[0].y) > Math.hypot(x[1].x - x[0].x, x[1].y - x[0].y) ? y : x))
  const box = fitBox(area, [ea, eb]), at = (x: number, y: number) => subBox(box, x, y, 0, 0).origin, world = (r: Pt[]) => r.map((p) => at(p.x, p.y))
  const u = { x: Math.cos(box.angle), y: Math.sin(box.angle) }
  const q = area.map((p) => ({ x: (p.x - box.origin.x) * u.x + (p.y - box.origin.y) * u.y, y: -(p.x - box.origin.x) * u.y + (p.y - box.origin.y) * u.x }))
  const x0 = Math.min(...q.map((p) => p.x)) - 1, x1 = Math.max(...q.map((p) => p.x)) + 1, y0 = Math.min(...q.map((p) => p.y)) - 1, y1 = Math.max(...q.map((p) => p.y)) + 1
  const cx = box.w / 2, cy = box.d / 2, S = Math.min(box.w, box.d), L = Math.max(box.w, box.d), small = S < MIN_SIDE
  const allowed = (k: Kind) => (k === 'lake' ? S >= 80 : k === 'formal' ? S >= 60 : k === 'pitch' ? L >= 70 && S >= 50 : true)
  const opts = KINDS.filter(([k]) => allowed(k))
  let kind: Kind = opts[opts.length - 1][0], rest = draw0 * opts.reduce((t, [, w]) => t + w, 0)
  for (const [k, w] of opts) { if (rest < w) { kind = k; break } rest -= w }
  const formal = kind === 'formal', h = (formal ? 4 : 3) / 2
  const rect = (ax: number, ay: number, bx: number, by: number): Pt[] => [{ x: ax, y: ay }, { x: bx, y: ay }, { x: bx, y: by }, { x: ax, y: by }]
  const G = (r: Pt[]): Geom => geom(world(r))
  const areaG = geom(area)
  const rrect = (ax: number, ay: number, bx: number, by: number, r: number): Pt[] => [[bx - r, by - r, 0], [ax + r, by - r, 1], [ax + r, ay + r, 2], [bx - r, ay + r, 3]].flatMap(([mx, my, qd]) => Array.from({ length: 7 }, (_, j) => ({ x: mx + r * Math.cos((Math.PI / 2) * (qd + j / 6)), y: my + r * Math.sin((Math.PI / 2) * (qd + j / 6)) })))
  const bend = (a: Pt, b: Pt, sg: number, mag: number): Pt[] => { // entrance a to target b through a midpoint shifted sideways by mag of the distance; two corner cuts; straight under 10 m
    const l = Math.hypot(b.x - a.x, b.y - a.y)
    if (l < 10) return [a, b]
    const m = { x: (a.x + b.x) / 2 - ((b.y - a.y) / l) * sg * mag * l, y: (a.y + b.y) / 2 + ((b.x - a.x) / l) * sg * mag * l }
    return chaikin([a, m, b], false)
  }
  const bendDraw = () => { const sg = rng.next() < 0.5 ? -1 : 1; return { sg, mag: 0.1 + rng.next() * 0.15 } }
  const strokeG = (line: Pt[]): Geom => stroke(ring(line), h)
  const lobeDraws: { lf: number; wf: number; sg: number; da: number }[] = []
  const drawLobes = () => {
    for (let n = rng.int(2, 4), i = 0; i < n; i++) { const lf = i ? 0.5 + rng.next() * 0.4 : 0.7 + rng.next() * 0.3, wf = 0.35 + rng.next() * 0.25, sg = rng.next() < 0.5 ? -1 : 1, da = (i ? 20 + rng.next() * 50 : rng.next() * 30) * (Math.PI / 180); lobeDraws.push({ lf, wf, sg, da }) }
  }
  // the lobed shore at spot (mx, my), every length scaled by f: rotated rectangles joined end to end, unioned, the largest ring, two corner cuts
  const lobed = (f: number, mx: number, my: number): Pt[] | null => {
    const A = 2 * Math.max(0.2 * box.w, 0.16 * box.d), long = 0.2 * box.w >= 0.16 * box.d ? 0 : Math.PI / 2
    let len = 0, ang = long, c = { x: mx, y: my }
    const rects: Geom[] = lobeDraws.map((l, i) => {
      if (i === 0) { len = f * l.lf * A; ang = long + l.sg * l.da } else { const pl = len, pa = ang; len = pl * l.lf; ang = pa + l.sg * l.da; c = { x: c.x + (pl / 2 - 0.3 * len) * Math.cos(pa), y: c.y + (pl / 2 - 0.3 * len) * Math.sin(pa) } }
      const wd = l.wf * len, ca = Math.cos(ang), sa = Math.sin(ang)
      return [ring([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => ({ x: c.x + (a * len / 2) * ca - (b * wd / 2) * sa, y: c.y + (a * len / 2) * sa + (b * wd / 2) * ca })))]
    })
    const rings = solids(rects.reduce((a, b) => union(a, b)) as Array<[number, number][][]>)
    if (!rings.length) return null
    const big = rings.reduce((a, b) => (Math.abs(ringArea(b)) > Math.abs(ringArea(a)) ? b : a))
    let r = big
    for (let k = 0; k < 2 && r.length * 2 <= 128; k++) r = chaikin(r, true, 1)
    return world(r)
  }
  const spot = (k: number): [number, number] => k < 4 ? [(k % 2 ? 3 : 1) * (box.w / 4), (k < 2 ? 1 : 3) * (box.d / 4)] : k === 4 ? [cx, cy] : [[cx, box.d / 4], [cx, 3 * box.d / 4], [box.w / 4, cy], [3 * box.w / 4, cy]][k - 5] as [number, number]
  const outside = (r: Pt[]) => solids(difference(geom(r), areaG)).reduce((t, x) => t + Math.abs(ringArea(x)), 0) // m² of the ring beyond the area (a reflex corner can poke between two vertices)
  const edgeOk = (r: Pt[], margin: number) => r.every((p) => pointInRings(p, [area]) && distToRing(p, area) >= margin) && outside(r) < 1


  let strips: Geom[] = [], pond: Pt[] | null = null, pitchR: Pt[] | null = null, pitchLine: Pt[] | null = null
  const bendIn = (a: Pt, b: Pt, bd: { sg: number; mag: number }): Pt[] => { // the bent path when it stays in the area, else bent the other way, else straight (entrances on one edge)
    for (const sg of [bd.sg, -bd.sg]) { const pl = bend(a, b, sg, bd.mag); if (pl.slice(1, -1).every((p) => pointInRings(p, [area]))) return pl }
    return [a, b]
  }
  const along = (a: Pt, b: Pt, inside = false): Pt[] => { const bd = bendDraw(), pl = inside ? bendIn(a, b, bd) : bend(a, b, bd.sg, bd.mag); strips.push(strokeG(pl)); return pl }
  const opposite = () => { // the area edge crossings of the long axis through the box centre
    const alongX = box.w >= box.d, ts: number[] = []
    for (let i = 0; i < q.length; i++) {
      const a = q[i], b = q[(i + 1) % q.length], [pa, pb, ca, cb, c0] = alongX ? [a.y, b.y, a.x, b.x, cy] : [a.x, b.x, a.y, b.y, cx]
      if (pa !== pb && pa > c0 !== pb > c0) ts.push(ca + ((c0 - pa) / (pb - pa)) * (cb - ca))
    }
    if (!ts.length) return null // the axis misses the area (a sliver): no path
    const lo = Math.min(...ts), hi = Math.max(...ts)
    return alongX ? [at(lo, cy), at(hi, cy)] : [at(cx, lo), at(cx, hi)]
  }
  const perim = area.map((p, i) => Math.hypot(area[(i + 1) % area.length].x - p.x, area[(i + 1) % area.length].y - p.y)), total = perim.reduce((t, v) => t + v, 0)
  const pointAt = (t: number): Pt => { let r = t * total, i = 0; while (r > perim[i] && i < perim.length - 1) r -= perim[i++]; const a = area[i], b = area[(i + 1) % area.length], f = r / perim[i]; return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f } }
  const entrances = (n: number, taken: Pt[] = []): Pt[] => { // n edge entrances, 25 m apart and 10 m off the corners (fewer when 20 tries fail)
    const got: Pt[] = []
    for (; n > 0; n--) for (let tr = 0; tr < 20; tr++) {
      const p = pointAt(rng.next())
      if ([...taken, ...got].every((e) => Math.hypot(e.x - p.x, e.y - p.y) >= 25) && area.every((v) => Math.hypot(v.x - p.x, v.y - p.y) >= 10)) { got.push(p); break }
    }
    return got
  }
  const midOf = (pl: Pt[]): Pt => { const k = pl.length >> 1; return pl.length % 2 ? pl[k] : { x: (pl[k - 1].x + pl[k].x) / 2, y: (pl[k - 1].y + pl[k].y) / 2 } }
  let kPond = 0, wantPond = false
  const place = (margin: number): Pt[] | null => { for (const f of SHRINK) for (let i = 0; i < SPOTS; i++) { const r = lobed(f, ...spot((kPond + i) % SPOTS)); if (r && edgeOk(r, margin)) return r } return null }
  if (small) { const o2 = opposite(); if (o2) along(o2[0], o2[1]) }
  else if (formal) {
    const ix = LOOP_INSET * box.w, iy = LOOP_INSET * box.d, side = rng.int(0, 3), rho = RHO
    wantPond = rng.next() < 0.5
    const ringG = difference(G(rrect(ix - h, iy - h, box.w - ix + h, box.d - iy + h, rho + h)), G(rrect(ix + h, iy + h, box.w - ix - h, box.d - iy - h, rho - h)))
    const spoke = [rect(cx - h, y0, cx + h, iy), rect(cx - h, box.d - iy, cx + h, y1), rect(x0, cy - h, ix, cy + h), rect(box.w - ix, cy - h, x1, cy + h)][side]
    strips = [ringG, G(spoke)]
    if (wantPond) drawLobes()
  } else if (kind === 'lake') {
    kPond = rng.int(0, SPOTS - 1); drawLobes()
    const d = 5 + rng.next() * 4 // the shore offset; the pond keeps the whole loop (offset + path + 3 m) inside the area, else 8 m off the edge (the edge then cuts the loop)
    pond = place(d + h + CLEAR) ?? place(8)
    if (!pond) kind = 'meadow'
    else {
      const cm = simplify(pond, TOL) // offsets by d + TOL: the simplified ring is off the shore by at most TOL, so the loop keeps its distance
      const centre = solids(inflate(ring(cm), d + TOL) as Array<[number, number][][]>)[0]
      const outer = inflate(ring(cm), d + TOL + h), inner = inflate(ring(cm), d + TOL - h), edgeBand = stroke(ring([...area, area[0]]), CLEAR)
      const fullRing = rng.next() < 0.5, pc = ringCentroid(pond)
      const th = fullRing ? 0 : rng.next() * 2 * Math.PI, nx = Math.cos(th), ny = Math.sin(th), far = 2000
      const side = (p: Pt) => fullRing || (p.x - pc.x) * nx + (p.y - pc.y) * ny >= 0 // the kept half of the ring: the side the drawn direction points to
      const halfG: Geom[] = fullRing ? [] : [geom([{ x: pc.x - far * -ny, y: pc.y - far * nx }, { x: pc.x - far * -ny + far * nx, y: pc.y - far * nx + far * ny }, { x: pc.x + far * -ny + far * nx, y: pc.y + far * nx + far * ny }, { x: pc.x + far * -ny, y: pc.y + far * nx }])]
      strips.push(halfG.reduce((a, b) => intersection(a, b), intersection(difference(outer, inner), difference(areaG, edgeBand)))) // intersection(a, b, c) clips by the union of b and c
      const samples: Pt[] = []
      for (let i = 0; i < centre.length; i++) { const a = centre[i], b = centre[(i + 1) % centre.length], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2)); for (let j = 0; j < n; j++) samples.push({ x: a.x + ((b.x - a.x) * j) / n, y: a.y + ((b.y - a.y) * j) / n }) }
      const usable = samples.filter((p) => side(p) && pointInRings(p, [area]) && distToRing(p, area) >= CLEAR)
      for (const e of entrances(rng.int(3, 5))) {
        const bd = bendDraw(); if (!usable.length) continue
        const dist = (p: Pt) => Math.hypot(p.x - e.x, p.y - e.y), shy = (pl: Pt[]) => pl.some((p, i) => distToRing(p, pond!) < CLEAR + h + 0.3 || distToRing({ x: (p.x + pl[(i + 1) % pl.length].x) / 2, y: (p.y + pl[(i + 1) % pl.length].y) / 2 }, pond!) < CLEAR + h + 0.3)
        const byDist = [...usable].sort((m, n) => dist(m) - dist(n)) // the nearest ring point the spoke reaches without coming within 3 m of the pond (the far side of a half ring is behind it)
        const pl = byDist.map((t) => bend(e, t, bd.sg, bd.mag)).find((x) => !shy(x))
        if (pl) strips.push(strokeG(pl)) // none reaches the ring clear of the pond: the entrance gets no spoke
      }
    }
  }
  if (!small && kind === 'meadow') {
    const es = entrances(rng.int(2, 4)), p1 = es.length >= 2 ? along(es[0], es[1], true) : null
    if (p1 && es.length === 3) along(es[2], midOf(p1), true)
    if (p1 && es.length === 4) { // the pair 3-4 must meet path 1-2, else both run to its midpoint (one network)
      const bd = bendDraw(), p2 = bendIn(es[2], es[3], bd)
      if (intersection(strokeG(p1), strokeG(p2)).length) strips.push(strokeG(p2))
      else for (const e of [es[2], es[3]]) strips.push(strokeG(bendIn(e, midOf(p1), bd)))
    }
    if (!p1) { const o2 = opposite(); if (o2) along(o2[0], o2[1]) } // fewer than two entrances fit: one bent path
  } else if (!small && kind === 'grove') {
    const o2 = opposite()
    if (o2) along(o2[0], o2[1])
    if (rng.next() < 0.5) { const es = entrances(2, o2 ?? []); if (es.length === 2) along(es[0], es[1], true) }
  } else if (!small && kind === 'pitch') {
    const big = L >= 90 && S >= 60, pl = big ? 60 : 40, ps = big ? 40 : 25, [pw, pd] = box.w >= box.d ? [pl, ps] : [ps, pl]
    const r = rect(cx - pw / 2, cy - pd / 2, cx + pw / 2, cy + pd / 2)
    pitchR = world(r); pitchLine = world(pw >= pd ? [{ x: cx, y: cy - pd / 2 }, { x: cx, y: cy + pd / 2 }] : [{ x: cx - pw / 2, y: cy }, { x: cx + pw / 2, y: cy }])
    const [e] = entrances(1)
    if (e) {
      const corner = pitchR.reduce((a, b) => (Math.hypot(b.x - e.x, b.y - e.y) < Math.hypot(a.x - e.x, a.y - e.y) ? b : a)), bd = bendDraw()
      const cut = difference(strokeG(bend(e, corner, bd.sg, bd.mag)), inflate(ring(pitchR), CLEAR + 0.4)) // the path stops 3 m short of the pitch (0.4 m for the clipper's coarse corner arcs)
      if (cut.length) strips.push(cut)
    }
  }
  // lots: each strip clipped to the area and less the strips before it, so the plaza lots do not overlap
  const keep = (r: Pt[]) => Math.abs(ringArea(r)) >= MIN_AREA
  let pathGeom: Geom = strips.length ? strips.reduce((a, b) => union(a, b)) : []
  let paths: Pt[][] = []; const seen: Geom[] = []
  for (const g of strips) {
    const cut = intersection(difference(g, ...seen), areaG)
    paths.push(...solids(cut).filter(keep)); seen.push(g)
  }
  if (kind === 'lake' && paths.length > 1) { // the edge can cut the shore path in two with no spoke on one piece: that piece is dropped, the rest is one network
    const comps = solids(paths.map((r) => inflate(ring(r), 0.05)).reduce((a, b) => union(a, b)) as Array<[number, number][][]>)
    if (comps.length > 1) { const m = (c: Pt[]) => paths.filter((r) => pointInRings(r[0], [c])).reduce((s, r) => s + Math.abs(ringArea(r)), 0), best = comps.reduce((a, b) => (m(b) > m(a) ? b : a)); paths = paths.filter((r) => pointInRings(r[0], [best])); pathGeom = paths.map(geom).reduce((x, y) => union(x, y)) }
  }
  const green = solids(difference(areaG, pathGeom)).filter(keep)
  const lots: LotOut[] = paths.map((poly) => ({ poly, kind: 'plaza', role: 'path', buildings: [] }))
  const pathU = paths.length ? paths.map(geom).reduce((x, y) => union(x, y)) : []
  const near = (p: Pt, r: Pt[]) => pointInRings(p, [r]) || distToRing(p, r) < CLEAR
  const clear = (r: Pt[]) => r.every((p) => pointInRings(p, [area]) && !paths.some((qq) => near(p, qq)) && !(pitchR && near(p, pitchR))) && outside(r) < 1 && !(pathU.length && intersection(geom(r), pathU).length)
  if (formal && wantPond) for (const f of SHRINK) { if (pond) break; const r = lobed(f, cx, cy); if (r && clear(r)) pond = r }
  if (pond) lots.push({ poly: pond, kind: 'pool', buildings: [] })
  lots.push(...green.map((poly) => ({ poly, kind: 'green' as const, buildings: [] })))
  // the clipper's round-offs leave repeated points and spikes; emit() would then split a lot and take its overlap with the pond away, so every ring is made simple here
  for (const l of [...lots]) { const ps = simpleParts(l.poly); if (ps.length === 1) l.poly = ps[0]; else if (ps.length > 1 && l.kind === 'green') { l.poly = ps[0]; lots.push(...ps.slice(1).map((poly) => ({ ...l, poly }))) } } // a green that pinches on itself (two paths ending on one point) is its parts

  const details: Pt[][] = []
  if (pitchR && pitchLine) details.push(pitchR, pitchLine) // the outline and the halfway line
  let pav: Pt[] | undefined
  if (o.pavilion) {
    const square = rng.next() < 0.5, k0 = rng.int(0, PAV_SPOTS - 1), R = 4.25 / Math.cos(Math.PI / 8), half = square ? 3.5 : 4.25
    const shape = (mx: number, my: number): Pt[] => world(square ? rect(mx - 3.5, my - 3.5, mx + 3.5, my + 3.5) : Array.from({ length: 8 }, (_, j) => ({ x: mx + R * Math.cos((Math.PI / 8) * (2 * j + 1)), y: my + R * Math.sin((Math.PI / 8) * (2 * j + 1)) })))
    const e = half + 1 + 0.3 * RHO // the outer band: eight points (side midpoints, corners) this far in from the box edge
    const band: [number, number][] = [[e, cy], [box.w - e, cy], [cx, e], [cx, box.d - e], [e, e], [box.w - e, e], [e, box.d - e], [box.w - e, box.d - e]]
    const order = Array.from({ length: PAV_SPOTS }, (_, i) => (k0 + i) % PAV_SPOTS)
    if (formal && !pond) order.unshift(4) // the ring centre is free: the first spot
    for (const k of order) {
      const p = shape(...(k < SPOTS ? spot(k) : band[k - SPOTS]))
      if (clear(p) && !(pond && intersection(geom(p), geom(pond)).length)) { details.push(p); pav = p; break }
    }
  }
  const blocked = [...paths, ...(pond ? [pond] : []), ...(pav ? [pav] : []), ...(pitchR ? [pitchR] : [])], centres: Pt[] = []
  const T = TREES[kind]
  const ok = (c: Pt) => pointInRings(c, [area]) && distToRing(c, area) >= CLEAR && !blocked.some((r) => near(c, r)) && centres.every((t) => Math.hypot(t.x - c.x, t.y - c.y) >= TREE_SPACE)
  const plant = (draw: () => Pt, lim = Infinity): boolean => {
    for (let i = 0; i < TRIES && centres.length < T.cap; i++) {
      const c = draw()
      if (ok(c) && distToRing(c, area) <= lim) { centres.push(c); details.push(Array.from({ length: 6 }, (_, j) => ({ x: c.x + Math.cos(box.angle + (Math.PI * j) / 3), y: c.y + Math.sin(box.angle + (Math.PI * j) / 3) }))); return true }
    }
    return false
  }
  const anywhere = () => at(x0 + rng.next() * (x1 - x0), y0 + rng.next() * (y1 - y0))
  for (let k = rng.int(...T.c); k > 0; k--) {
    let c: Pt | null = null
    for (let i = 0; i < TRIES && !c; i++) { const p = anywhere(); if (pointInRings(p, [area]) && distToRing(p, area) >= CLEAR && (T.edge === undefined || distToRing(p, area) <= T.edge) && !blocked.some((r) => near(p, r))) c = p }
    const radius = T.r[0] + rng.next() * (T.r[1] - T.r[0])
    if (c) for (let n = Math.round(radius); n > 0; n--) plant(() => { const a = rng.next() * 2 * Math.PI, d = radius * Math.sqrt(rng.next()); return { x: c!.x + d * Math.cos(a), y: c!.y + d * Math.sin(a) } })
  }
  if (T.scatter) for (let n = Math.floor(green.reduce((t, r) => t + Math.abs(ringArea(r)), 0) / T.scatter); n > 0; n--) plant(anywhere, T.edge)
  return { lots, details, kind }
}
