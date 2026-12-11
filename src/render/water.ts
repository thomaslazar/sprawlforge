import { difference, intersection, stroke, union, type Polygon, type Ring } from '../gen/clip'
import { polylineLength, ringArea, ringsContainsFn, slicePolyline, type Pt } from '../gen/geometry'
import * as trig from '../gen/math'
import { quayReturns } from '../gen/hydro/returns'
import { SHORE_STROKE_M } from '../gen/hydro/symbols'
import type { SectorModel, Terrain } from '../gen/types'
import type { Theme } from './theme'

const n = (v: number) => String(Math.round(v * 100) / 100)
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const polyD = (ps: Polygon[]) => ps.map((p) => p.map((r) => `M${r.map(([x, y]) => `${n(x)},${n(y)}`).join('L')}Z`).join(' ')).join(' ')
const lineD = (l: Pt[]) => `M${l.map((p) => `${n(p.x)},${n(p.y)}`).join('L')}`
const area = (p: Polygon) => Math.abs(ringArea(p[0].map(([x, y]) => ({ x, y })))) - p.slice(1).reduce((s, r) => s + Math.abs(ringArea(r.map(([x, y]) => ({ x, y })))), 0)

/** depth bands: the water farther than these distances (m) from any shore; a band is absent where the body is narrower than twice its inset */
export const BAND_INSETS = [25, 80, 250]

type Kind = NonNullable<SectorModel['terrain']['bodies']>[number]['kind']
const fillOf = (theme: Theme, k: Kind) => (k === 'sea' || k === 'estuary' ? theme.water : k === 'lake' ? theme.waterLake : theme.waterRiver)

/** per-kind fills (one path per kind) and depth bands (one path per band per body), over the legacy merged water fill */
export function renderWaterKinds(model: SectorModel, theme: Theme, out: string[]): void {
  const bodies = model.terrain.bodies
  const byKind = new Map<Kind, Polygon[]>()
  for (const b of bodies) byKind.set(b.kind, [...(byKind.get(b.kind) ?? []), b.poly])
  for (const [k, ps] of byKind) out.push(`<path data-water-kind="${k}" d="${polyD(ps)}" fill="${fillOf(theme, k)}" fill-rule="evenodd"/>`)
  for (const bd of bandsOf(model.terrain)) out.push(`<path data-band="${bd.id}" data-inset="${bd.inset}" d="${bd.d}" fill="${theme.shoreGlow}" fill-opacity="${BAND_OPACITY}" fill-rule="evenodd"/>`)
}

const BAND_OPACITY = 0.2
const SIMPLIFY_M = 10

/** Douglas-Peucker on a closed ring (first point repeated) to `tol` metres; at least a triangle stays */
export function simplifyRing(r: Ring, tol: number): Ring {
  const pts = r.slice(0, -1)
  if (pts.length <= 3) return r
  const keep = new Array(pts.length).fill(false)
  keep[0] = true
  const far = Math.floor(pts.length / 2) // the ring has no ends: split it at the first point and the middle one
  keep[far] = true
  const dp = (i0: number, i1: number) => {
    const [ax, ay] = pts[i0], [bx, by] = pts[i1 % pts.length], dx = bx - ax, dy = by - ay, l = trig.hypot(dx, dy)
    let best = -1, at = -1
    for (let i = i0 + 1; i < i1; i++) {
      const [px, py] = pts[i], d = l ? Math.abs((px - ax) * dy - (py - ay) * dx) / l : trig.hypot(px - ax, py - ay)
      if (d > best) { best = d; at = i }
    }
    if (best > tol) { keep[at] = true; dp(i0, at); dp(at, i1) }
  }
  dp(0, far); dp(far, pts.length)
  const out = pts.filter((_, i) => keep[i])
  return out.length < 3 ? r : [...out, out[0]]
}

/** Douglas-Peucker on an open polyline */
function simplifyLine(pts: Array<[number, number]>, tol: number): Array<[number, number]> {
  if (pts.length < 3) return pts
  const keep = new Array(pts.length).fill(false)
  keep[0] = keep[pts.length - 1] = true
  const stack: Array<[number, number]> = [[0, pts.length - 1]]
  while (stack.length) {
    const [i0, i1] = stack.pop()!
    const [ax, ay] = pts[i0], [bx, by] = pts[i1], dx = bx - ax, dy = by - ay, l = trig.hypot(dx, dy)
    let best = -1, at = -1
    for (let i = i0 + 1; i < i1; i++) {
      const d = l ? Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / l : trig.hypot(pts[i][0] - ax, pts[i][1] - ay)
      if (d > best) { best = d; at = i }
    }
    if (best > tol) { keep[at] = true; stack.push([i0, at], [at, i1]) }
  }
  return pts.filter((_, i) => keep[i])
}

type Band = { id: string; inset: number; d: string }
const bandMemo = new WeakMap<Terrain, Band[]>()

/** depth bands of every body, computed once per terrain (the map) and simplified to SIMPLIFY_M; one band per inset per body id */
function bandsOf(t: Terrain): Band[] {
  const hit = bandMemo.get(t)
  if (hit) return hit
  const byId = new Map<string, Polygon[]>()
  for (const b of t.bodies) byId.set(b.id, [...(byId.get(b.id) ?? []), b.poly])
  // depth runs from every shore, not only the body's own: a basin overlaps the sea body it opens onto, and the sea's bands must stop at the basin walls
  // ponytail: shores are simplified to 4 m before they are stroked (the stroke of a 1 m-spaced river bank is minutes of clipping); bands are drawn at 10 m anyway
  const coarse = (t.shores ?? []).filter((s) => s.line.length > 1).map((s) => simplifyLine(s.line.map((p): [number, number] => [p.x, p.y]), 4)), out: Band[] = []
  if (!coarse.length) { bandMemo.set(t, out); return out }
  for (const d of BAND_INSETS) {
    const [s0, ...sr] = coarse.map((l) => stroke(l, d)), near = union(s0, ...sr)
    // one band per inset over all bodies: a basin and the sea it opens onto overlap, and two bands drawn apart double the tint and leave a seam along the basin mouth
    const parts = [...byId].map(([id, ps]) => ({ id, band: difference(ps, near).filter((p) => area(p) > 1) })).filter((x) => x.band.length)
    if (!parts.length) continue
    const [b0, ...br] = parts.map((x) => x.band), merged = union(b0, ...br).map((p) => p.map((r) => simplifyRing(r, SIMPLIFY_M)))
    out.push({ id: parts[0].id, inset: d, d: polyD(merged) })
  }
  bandMemo.set(t, out)
  return out
}

/** shore symbols after the real-map convention, sized in metres (a symbol is the same on the ground at 2 km and at 6 km) */
const SYMBOL = {
  quayM: SHORE_STROKE_M.quay,                   // firm dark line on the water edge: thinner than a street
  ripM: [SHORE_STROKE_M.riprap, 6.5, 2.2, 9] as const, // rock armour: big blobs every 6.5 m, small ones every 9 m, offset against them
  cliffTickM: SHORE_STROKE_M.cliff, cliffDash: '2 5.5', cliffEdgeM: 1.4, // ticks 10 m long on the land (the stroke is clipped to land), 2 m thick, every 7.5 m
  marshTuftM: SHORE_STROKE_M.marsh, marshTuft: '0.9 1.1 0.9 1.1 0.9 9.8', marshDash: '4 3', marshDashM: 1.2, // grass tufts of three strokes 7 m long on the land, and dashes on the edge
  beachM: SHORE_STROKE_M.beach, beachDots: '0 3.2', beachDotM: 1.4,
  rockM: SHORE_STROKE_M.rock, rockDash: '9 4.5',
  culvertM: 1.2, culvertDash: '6 3',
} as const

/** bank strokes by shore type (one or two paths per type, drawn over land) and open streams; returns the culvert path element ('' when none) */
export function renderBanks(model: SectorModel, theme: Theme, out: string[]): string {
  const by = new Map<string, string[]>()
  for (const s of model.terrain.shores ?? []) if (s.line.length > 1) by.set(s.type, [...(by.get(s.type) ?? []), lineD(s.line)])
  const b = theme.bank, S = SYMBOL, land = 'clip-path="url(#land-clip)"'
  for (const [t, ds] of by) {
    const d = ds.join(' '), path = (attr: string, extra: string) => out.push(`<path ${attr}="${t}" d="${d}" fill="none" ${extra}/>`)
    if (t === 'quay' || t === 'basin') path('data-shore', `stroke="${b.quay}" stroke-width="${S.quayM}" stroke-linejoin="round"`)
    else if (t === 'riprap') {
      path('data-shore', `stroke="${b.riprap}" stroke-width="${S.ripM[0]}" stroke-dasharray="0 ${S.ripM[1]}" stroke-linecap="round"`)
      path('data-shore-edge', `stroke="${b.riprap}" stroke-width="${S.ripM[2]}" stroke-dasharray="0 ${S.ripM[3]}" stroke-dashoffset="3.3" stroke-linecap="round"`)
    } else if (t === 'cliff') {
      // ticks across a thin line: the dash length is the tick's thickness, the stroke width its length (half of it is on the land)
      path('data-shore', `stroke="${b.cliff}" stroke-width="${S.cliffTickM}" stroke-dasharray="${S.cliffDash}" ${land}`)
      path('data-shore-edge', `stroke="${b.cliff}" stroke-width="${S.cliffEdgeM}"`)
    } else if (t === 'marsh') {
      path('data-shore', `stroke="${b.marsh}" stroke-width="${S.marshTuftM}" stroke-dasharray="${S.marshTuft}" ${land}`)
      path('data-shore-edge', `stroke="${b.marsh}" stroke-width="${S.marshDashM}" stroke-dasharray="${S.marshDash}"`)
    } else if (t === 'beach') {
      path('data-shore', `stroke="${b.beach}" stroke-width="${S.beachM}" stroke-opacity="0.6" stroke-linejoin="round" ${land}`)
      path('data-shore-edge', `stroke="${b.beach}" stroke-width="${S.beachDotM}" stroke-dasharray="${S.beachDots}" stroke-linecap="round" ${land}`)
    } else path('data-shore', `stroke="${b.rock}" stroke-width="${S.rockM}" stroke-dasharray="${S.rockDash}"`)
  }
  const ret = quayReturns(model.terrain.shores ?? [], model.terrain.land)
  if (ret.length) out.push(`<path data-shore-return="quay" d="${ret.map(lineD).join(' ')}" fill="none" stroke="${b.quay}" stroke-width="${S.quayM}" stroke-linecap="round"/>`)
  const built = !(model.terrain.streams ?? []).length ? () => false : ringsContainsFn(model.lots.filter((l) => l.kind === 'building' || l.kind === 'yard' || l.kind === 'parking').map((l) => l.poly.map((p) => [p.x, p.y] as [number, number])))
  const open = !(model.terrain.streams ?? []).length ? () => false : ringsContainsFn(model.lots.filter((l) => l.kind === 'green' || l.kind === 'plaza' || l.kind === 'pool').map((l) => l.poly.map((p) => [p.x, p.y] as [number, number])))
  const widths = new Map<number, string[]>(), buried: string[] = []
  for (const s of model.terrain.streams ?? []) {
    if (s.centre.length < 2) continue
    const w = Math.max(1.5, Math.round((s.widthM.reduce((a, b) => a + b, 0) / s.widthM.length) * 2) / 2)
    for (const run of culverts(s.centre, built, open)) (run.buried ? buried : widths.get(w) ?? widths.set(w, []).get(w)!).push(lineD(run.pts))
  }
  for (const [w, ds] of widths) out.push(`<path data-water-kind="stream" d="${ds.join(' ')}" fill="none" stroke="${theme.waterRiver}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`)
  // returned, not drawn: the caller puts it after the lots and before the roads (visible over yards and parking, hidden by streets)
  return buried.length ? `<path data-water-kind="culvert" d="${buried.join(' ')}" fill="none" stroke="${b.quay}" stroke-width="${S.culvertM}" stroke-dasharray="${S.culvertDash}"/>` : ''
}

/** a stream cut into runs that are culverted (under built lots: building, yard, parking; a gap such as a street between two buried stretches is buried too) or open (green, plaza, unbuilt land) */
export function culverts(centre: Pt[], built: (p: Pt) => boolean, open: (p: Pt) => boolean): { pts: Pt[]; buried: boolean }[] {
  const pts: Pt[] = [centre[0]]
  for (let i = 1; i < centre.length; i++) {
    const a = centre[i - 1], b = centre[i], k = Math.max(1, Math.ceil(trig.hypot(b.x - a.x, b.y - a.y) / 3))
    for (let j = 1; j <= k; j++) pts.push({ x: a.x + ((b.x - a.x) * j) / k, y: a.y + ((b.y - a.y) * j) / k })
  }
  const state = pts.map((p) => (built(p) ? 1 : open(p) ? 0 : -1))
  for (let i = 0, from = -1; i <= state.length; i++) {
    if (i < state.length && state[i] === -1) { if (from < 0) from = i; continue }
    if (from >= 0) {
      const before = from > 0 ? state[from - 1] : -1, after = i < state.length ? state[i] : -1
      const v = before === 1 && after === 1 ? 1 : 0
      for (let k = from; k < i; k++) state[k] = v
      from = -1
    }
  }
  const runs: { pts: Pt[]; buried: boolean }[] = []
  for (let i = 0; i < pts.length; i++) {
    const cur = runs[runs.length - 1], b = state[i] === 1
    if (cur && cur.buried === b) cur.pts.push(pts[i])
    else { runs.push({ pts: cur ? [cur.pts[cur.pts.length - 1], pts[i]] : [pts[i]], buried: b }) }
  }
  return runs.filter((r) => r.pts.length > 1)
}

/** pole of inaccessibility of a polygon (even-odd over all rings): the point farthest from every edge, found by a coarse grid and five refinements */
export function pole(poly: Polygon): { x: number; y: number; r: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const [x, y] of poly[0]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y) }
  const dist = (px: number, py: number): number => {
    let inside = false, best = Infinity
    for (const r of poly) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [ax, ay] = r[j], [bx, by] = r[i]
      if ((ay > py) !== (by > py) && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy, t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0
      best = Math.min(best, trig.hypot(px - (ax + t * dx), py - (ay + t * dy)))
    }
    return inside ? best : -best
  }
  let best = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, r: -Infinity }
  let bx0 = x0, by0 = y0, bw = x1 - x0, bh = y1 - y0, k = 20
  for (let lvl = 0; lvl < 6; lvl++) {
    for (let i = 0; i <= k; i++) for (let j = 0; j <= k; j++) {
      const px = bx0 + (bw * i) / k, py = by0 + (bh * j) / k, d = dist(px, py)
      if (d > best.r) best = { x: px, y: py, r: d }
    }
    bw = (bw / k) * 2; bh = (bh / k) * 2; bx0 = best.x - bw / 2; by0 = best.y - bh / 2; k = 8
  }
  return best
}

const LAKE_LABEL_M2 = 5e4 // 5 ha: a lake this big gets a small label

interface Box { x: number; y: number; w: number; h: number }
const hit = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

/** river names along the centreline about every 2 km, lake / bay / basin names at the pole of inaccessibility; `placed` is the label contest (boxes are added) */
export function renderWaterLabels(model: SectorModel, theme: Theme, fontP: number, placed: Box[], out: string[]): void {
  const S = model.meta.sizeM, t = model.terrain
  const named = new Map(t.bodies.map((b) => [b.id, b]))
  const style = `fill="${theme.districtLabel}" fill-opacity="0.65" font-style="italic"`
  const inFrame = (b: Box) => b.x >= 0 && b.y >= 0 && b.x + b.w <= S && b.y + b.h <= S
  let uid = 0
  for (const r of t.reaches ?? []) {
    if (r.kind === 'stream') continue
    const text = named.get(r.id)?.name
    if (!text) continue
    const L = polylineLength(r.centre), wmid = r.widthM.reduce((a, b) => a + b, 0) / r.widthM.length
    const fs = Math.max(fontP * 0.6, Math.min(fontP, wmid * 0.5)), tl = text.length * fs * 0.55 * 1.2
    const k = Math.max(1, Math.round(L / 2000))
    for (let i = 0; i < k; i++) {
      const c = ((i + 0.5) / k) * L, a = c - tl / 2, b = c + tl / 2
      if (a < 0 || b > L) continue
      let seg = slicePolyline(r.centre, a / L, b / L)
      if (seg[seg.length - 1].x < seg[0].x) seg = seg.reverse()
      const xs = seg.map((p) => p.x), ys = seg.map((p) => p.y)
      const box = { x: Math.min(...xs) - fs, y: Math.min(...ys) - fs, w: Math.max(...xs) - Math.min(...xs) + 2 * fs, h: Math.max(...ys) - Math.min(...ys) + 2 * fs }
      if (!inFrame(box) || placed.some((p) => hit(box, p))) continue
      placed.push(box)
      const id = `wl${uid++}`
      out.push(`<path id="${id}" d="${lineD(seg)}" fill="none" stroke="none"/><text data-water-label="${r.kind}" font-size="${n(fs)}" letter-spacing="${n(fs * 0.15)}" ${style}><textPath href="#${id}" startOffset="50%" text-anchor="middle" dy="${n(fs * 0.33)}">${esc(text)}</textPath></text>`)
    }
  }
  const frame: Polygon = [[[0, 0], [S, 0], [S, S], [0, S], [0, 0]]], pieces = new Map<string, { poly: Polygon; kind: string; name: string }>()
  for (const b of t.bodies) {
    if (b.kind === 'river' || b.kind === 'canal') continue
    for (const poly of intersection(b.poly, frame)) if (!pieces.has(b.id) || area(poly) > area(pieces.get(b.id)!.poly)) pieces.set(b.id, { poly, kind: b.kind, name: b.name })
  }
  for (const [, { poly, kind, name: text }] of pieces) {
    const p = pole(poly), fit = (2 * p.r * 0.85) / (text.length * 0.55), ha = area(poly)
    const fs = Math.min(kind === 'lake' ? fontP * 0.9 : fontP * 1.2, fit)
    if (fs < fontP * (kind === 'lake' && ha >= LAKE_LABEL_M2 ? 0.3 : 0.55)) continue
    const w = text.length * fs * 0.55, box = { x: p.x - w / 2, y: p.y - fs * 0.7, w, h: fs }
    if (!inFrame(box) || placed.some((q) => hit(box, q))) continue
    placed.push(box)
    out.push(`<text data-water-label="${kind}" x="${n(p.x)}" y="${n(p.y + fs * 0.33)}" font-size="${n(fs)}" letter-spacing="${n(fs * 0.15)}" text-anchor="middle" ${style}>${esc(text)}</text>`)
  }
}
