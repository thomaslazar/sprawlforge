import { difference, inflate, intersection, stroke, union, type Geom } from '../clip'
import { pointInRings, ringArea, type Pt } from '../geometry'
import type { Rng } from '../rng'
import { distToPolyline } from '../terrain/rivers'
import { fitBox, subBox } from './fitbox'
import { solids, type LotOut } from './layout'
import { simpleParts } from './strips'

const ring = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
const geom = (p: Pt[]): Geom => [ring(p)]
const distToRing = (p: Pt, r: Pt[]) => distToPolyline(p, [...r, r[0]])
const MIN_AREA = 0.5, CLEAR = 3, MAX_TREES = 200, TREE_SPACE = 3, TRIES = 30, SCATTER_AREA = 600
// R58: spots for the pond (first SPOTS) and the pavilion (PAV_SPOTS: those, then the four side midpoints and four corners of the outer band, half + 1 m + 0.3 x 6 m in from the box edge)
const SPOTS = 9, PAV_SPOTS = 17, LOOP_INSET = 0.25, MIN_SIDE = 40, POND_BOX = 60, SHRINK = [1, 0.75, 0.5], RHO = 6, LANDSCAPE = 0.6, TOL = 0.4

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
 * R58: the contents of a park area in its fit-box frame (the fit box of the area against its longest edge). Each park draws a style first: `landscape` (60 %: a lobed pond or invisible meadow, a shore path round it, 3-5 edge
 * entrances with bent spokes to the shore, 3 m paths) or `formal` (40 %: a 4 m ring inset 0.25 w x 0.25 d with rounded corners, one spoke from a ring side to the edge, the lobed pond inside the ring). A box with a short
 * side under 40 m gets one bent 3 m path between two opposite entrances in either style. Lots: `plaza` strips (the shore loop, then each spoke less what is before it), `pool` pond (box 60 x 60 or more), `green` rest,
 * `details`: the pavilion (when asked) and the Ø 2 m hexagon trees.
 * Draws in order: the style; small box: the bend (sign, size); formal: the spoke side, then the lobes (box >= 60 x 60 only); landscape: the start spot 0..8, the lobes, the shore offset 5..9 m, the entrance count 3..5, per
 * entrance up to 20 perimeter fractions, per entrance the bend (sign, size). Lobes: the count 2..4 and per lobe length, width, sign and angle (four draws; once, reused by every shrink pass). Then the pavilion shape
 * and start 0..16 (the nine spots, then the eight outer-band points; only with a pavilion), the trees: the cluster count 3..6, per cluster its centre (up to 30 tries), radius 8..20 m and per tree up to 30 tries
 * (angle, radius), then the scattered trees (one per 600 m² of green, up to 30 tries each: x, y).
 */
export function parkContents(area: Pt[], rng: Rng, o: { pavilion: boolean }): { lots: LotOut[]; details: Pt[][] } {
  const landscape = rng.next() < LANDSCAPE
  const [ea, eb] = area.map((p, i): [Pt, Pt] => [p, area[(i + 1) % area.length]]).reduce((x, y) => (Math.hypot(y[1].x - y[0].x, y[1].y - y[0].y) > Math.hypot(x[1].x - x[0].x, x[1].y - x[0].y) ? y : x))
  const box = fitBox(area, [ea, eb]), at = (x: number, y: number) => subBox(box, x, y, 0, 0).origin, world = (r: Pt[]) => r.map((p) => at(p.x, p.y))
  const u = { x: Math.cos(box.angle), y: Math.sin(box.angle) }
  const q = area.map((p) => ({ x: (p.x - box.origin.x) * u.x + (p.y - box.origin.y) * u.y, y: -(p.x - box.origin.x) * u.y + (p.y - box.origin.y) * u.x }))
  const x0 = Math.min(...q.map((p) => p.x)) - 1, x1 = Math.max(...q.map((p) => p.x)) + 1, y0 = Math.min(...q.map((p) => p.y)) - 1, y1 = Math.max(...q.map((p) => p.y)) + 1
  const cx = box.w / 2, cy = box.d / 2, small = Math.min(box.w, box.d) < MIN_SIDE, h = (landscape || small ? 3 : 4) / 2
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

  let strips: Geom[] = [], pond: Pt[] | null = null
  const hasPondBox = box.w >= POND_BOX && box.d >= POND_BOX
  const along = (a: Pt, b: Pt) => { const bd = bendDraw(); strips.push(strokeG(bend(a, b, bd.sg, bd.mag))) }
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
  let kPond = 0
  if (small) { const o2 = opposite(); if (o2) along(o2[0], o2[1]) }
  else if (!landscape) {
    const ix = LOOP_INSET * box.w, iy = LOOP_INSET * box.d, side = rng.int(0, 3), rho = RHO
    const ringG = difference(G(rrect(ix - h, iy - h, box.w - ix + h, box.d - iy + h, rho + h)), G(rrect(ix + h, iy + h, box.w - ix - h, box.d - iy - h, rho - h)))
    const spoke = [rect(cx - h, y0, cx + h, iy), rect(cx - h, box.d - iy, cx + h, y1), rect(x0, cy - h, ix, cy + h), rect(box.w - ix, cy - h, x1, cy + h)][side]
    strips = [ringG, G(spoke)]
    if (hasPondBox) drawLobes()
  } else {
    kPond = rng.int(0, SPOTS - 1); drawLobes()
  }
  const place = (margin: number): Pt[] | null => { for (const f of SHRINK) for (let i = 0; i < SPOTS; i++) { const r = lobed(f, ...spot((kPond + i) % SPOTS)); if (r && edgeOk(r, margin)) return r } return null }
  if (!small && landscape) {
    const d = 5 + rng.next() * 4 // the shore offset; the pond keeps the whole loop (offset + path + 3 m) inside the area, else 8 m off the edge (the edge then cuts the loop)
    pond = hasPondBox ? place(d + h + CLEAR) ?? place(8) : null
    const meadow = pond ?? place(3)
    if (meadow) {
      const cm = simplify(meadow, TOL) // offsets by d + TOL: the simplified ring is off the shore by at most TOL, so the loop keeps its distance
      const centre = solids(inflate(ring(cm), d + TOL) as Array<[number, number][][]>)[0]
      const outer = inflate(ring(cm), d + TOL + h), inner = inflate(ring(cm), d + TOL - h), edgeBand = stroke(ring([...area, area[0]]), CLEAR)
      strips.push(intersection(difference(outer, inner), difference(areaG, edgeBand)))
      const samples: Pt[] = []
      for (let i = 0; i < centre.length; i++) { const a = centre[i], b = centre[(i + 1) % centre.length], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2)); for (let j = 0; j < n; j++) samples.push({ x: a.x + ((b.x - a.x) * j) / n, y: a.y + ((b.y - a.y) * j) / n }) }
      const usable = samples.filter((p) => pointInRings(p, [area]) && distToRing(p, area) >= CLEAR)
      const perim = area.map((p, i) => Math.hypot(area[(i + 1) % area.length].x - p.x, area[(i + 1) % area.length].y - p.y)), total = perim.reduce((t, v) => t + v, 0)
      const pointAt = (t: number): Pt => { let r = t * total, i = 0; while (r > perim[i] && i < perim.length - 1) r -= perim[i++]; const a = area[i], b = area[(i + 1) % area.length], f = r / perim[i]; return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f } }
      const ents: Pt[] = []
      for (let n = rng.int(3, 5); n > 0; n--) for (let tr = 0; tr < 20; tr++) {
        const p = pointAt(rng.next())
        if (ents.every((e) => Math.hypot(e.x - p.x, e.y - p.y) >= 25) && area.every((v) => Math.hypot(v.x - p.x, v.y - p.y) >= 10)) { ents.push(p); break }
      }
      for (const e of ents) {
        const bd = bendDraw(); if (!usable.length) continue
        const t = usable.reduce((a, b) => (Math.hypot(b.x - e.x, b.y - e.y) < Math.hypot(a.x - e.x, a.y - e.y) ? b : a))
        strips.push(strokeG(bend(e, t, bd.sg, bd.mag)))
      }
    } else { const o2 = opposite(); if (o2) along(o2[0], o2[1]) } // nothing fits: one bent path
  }
  // lots: each strip clipped to the area and less the strips before it, so the plaza lots do not overlap
  const keep = (r: Pt[]) => Math.abs(ringArea(r)) >= MIN_AREA
  const pathGeom = strips.reduce((a, b) => union(a, b))
  const paths: Pt[][] = [], seen: Geom[] = []
  for (const g of strips) {
    const cut = intersection(difference(g, ...seen), areaG)
    paths.push(...solids(cut).filter(keep)); seen.push(g)
  }
  const green = solids(difference(areaG, pathGeom)).filter(keep)
  const lots: LotOut[] = paths.map((poly) => ({ poly, kind: 'plaza', role: 'path', buildings: [] }))
  const near = (p: Pt, r: Pt[]) => pointInRings(p, [r]) || distToRing(p, r) < CLEAR
  const pathU = paths.length ? paths.map(geom).reduce((x, y) => union(x, y)) : []
  const clear = (r: Pt[]) => r.every((p) => pointInRings(p, [area]) && !paths.some((qq) => near(p, qq))) && outside(r) < 1 && !(pathU.length && intersection(geom(r), pathU).length)
  if (!small && !landscape && hasPondBox) for (const f of SHRINK) { if (pond) break; const r = lobed(f, cx, cy); if (r && clear(r)) pond = r }
  if (pond) lots.push({ poly: pond, kind: 'pool', buildings: [] })
  lots.push(...green.map((poly) => ({ poly, kind: 'green' as const, buildings: [] })))
  // the clipper's round-offs leave repeated points and spikes; emit() would then split a lot and take its overlap with the pond away, so every ring is made simple here
  for (const l of lots) { const ps = simpleParts(l.poly); if (ps.length === 1) l.poly = ps[0] }

  const details: Pt[][] = []
  if (o.pavilion) {
    const square = rng.next() < 0.5, k0 = rng.int(0, PAV_SPOTS - 1), R = 4.25 / Math.cos(Math.PI / 8), half = square ? 3.5 : 4.25
    const shape = (mx: number, my: number): Pt[] => world(square ? rect(mx - 3.5, my - 3.5, mx + 3.5, my + 3.5) : Array.from({ length: 8 }, (_, j) => ({ x: mx + R * Math.cos((Math.PI / 8) * (2 * j + 1)), y: my + R * Math.sin((Math.PI / 8) * (2 * j + 1)) })))
    const e = half + 1 + 0.3 * RHO // the outer band: eight points (side midpoints, corners) this far in from the box edge
    const band: [number, number][] = [[e, cy], [box.w - e, cy], [cx, e], [cx, box.d - e], [e, e], [box.w - e, e], [e, box.d - e], [box.w - e, box.d - e]]
    for (let i = 0; i < PAV_SPOTS; i++) {
      const k = (k0 + i) % PAV_SPOTS, p = shape(...(k < SPOTS ? spot(k) : band[k - SPOTS]))
      if (clear(p) && !(pond && intersection(geom(p), geom(pond)).length)) { details.push(p); break }
    }
  }
  const pav = details[0] // the pavilion, when drawn: trees keep 3 m off it too
  const blocked = [...paths, ...(pond ? [pond] : []), ...(pav ? [pav] : [])], centres: Pt[] = []
  const ok = (c: Pt) => pointInRings(c, [area]) && distToRing(c, area) >= CLEAR && !blocked.some((r) => near(c, r)) && centres.every((t) => Math.hypot(t.x - c.x, t.y - c.y) >= TREE_SPACE)
  const plant = (draw: () => Pt): boolean => {
    for (let i = 0; i < TRIES && centres.length < MAX_TREES; i++) {
      const c = draw()
      if (ok(c)) { centres.push(c); details.push(Array.from({ length: 6 }, (_, j) => ({ x: c.x + Math.cos(box.angle + (Math.PI * j) / 3), y: c.y + Math.sin(box.angle + (Math.PI * j) / 3) }))); return true }
    }
    return false
  }
  const anywhere = () => at(x0 + rng.next() * (x1 - x0), y0 + rng.next() * (y1 - y0))
  for (let k = rng.int(3, 6); k > 0; k--) {
    let c: Pt | null = null
    for (let i = 0; i < TRIES && !c; i++) { const p = anywhere(); if (pointInRings(p, [area]) && distToRing(p, area) >= CLEAR && !blocked.some((r) => near(p, r))) c = p }
    const radius = 8 + rng.next() * 12
    if (c) for (let n = Math.round(radius); n > 0; n--) plant(() => { const a = rng.next() * 2 * Math.PI, d = radius * Math.sqrt(rng.next()); return { x: c!.x + d * Math.cos(a), y: c!.y + d * Math.sin(a) } })
  }
  for (let n = Math.floor(green.reduce((t, r) => t + Math.abs(ringArea(r)), 0) / SCATTER_AREA); n > 0; n--) plant(anywhere)
  return { lots, details }
}
