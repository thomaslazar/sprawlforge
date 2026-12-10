import { difference, intersection, stroke, union, type Polygon, type Ring } from '../gen/clip'
import { polylineLength, ringArea, slicePolyline, type Pt } from '../gen/geometry'
import * as trig from '../gen/math'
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
  const shores = t.shores ?? [], out: Band[] = []
  for (const [id, ps] of byId) {
    const lines = shores.filter((s) => s.bodyId === id && s.line.length > 1).map((s) => s.line.map((p): [number, number] => [p.x, p.y]))
    if (!lines.length) continue
    // ponytail: shores are simplified to 4 m before they are stroked (the stroke of a 1 m-spaced river bank is minutes of clipping); bands are drawn at 10 m anyway
    const coarse = lines.map((l) => simplifyLine(l, 4))
    for (const d of BAND_INSETS) {
      const [s0, ...sr] = coarse.map((l) => stroke(l, d)), near = union(s0, ...sr)
      const band = difference(ps, near).filter((p) => area(p) > 1).map((p) => p.map((r) => simplifyRing(r, SIMPLIFY_M)))
      if (band.length) out.push({ id, inset: d, d: polyD(band) })
    }
  }
  bandMemo.set(t, out)
  return out
}

/** bank strokes by shore type (one path per type, drawn over land) and streams (strokes, under the roads that follow) */
export function renderBanks(model: SectorModel, theme: Theme, out: string[]): void {
  const by = new Map<string, string[]>()
  for (const s of model.terrain.shores ?? []) if (s.line.length > 1) by.set(s.type, [...(by.get(s.type) ?? []), lineD(s.line)])
  // sizes are px at the fit-to-screen zoom (about 900 px per map), written in metres, so every style reads the same at 2, 4 and 6 km
  const k = model.meta.sizeM / 900, m = (px: number) => n(Math.max(1, px * k))
  const dash = (...px: number[]) => px.map(m).join(' ')
  const b = theme.bank
  const style: Record<string, string> = {
    quay: `stroke="${b.quay}" stroke-width="${m(1.6)}"`,
    basin: `stroke="${b.quay}" stroke-width="${m(1.6)}"`,
    beach: `stroke="${b.beach}" stroke-width="${m(12)}" stroke-opacity="0.9" stroke-linejoin="round" clip-path="url(#land-clip)"`,
    marsh: `stroke="${b.marsh}" stroke-width="${m(2.6)}" stroke-dasharray="0 ${dash(5)}" stroke-linecap="round" clip-path="url(#land-clip)"`,
    rock: `stroke="${b.rock}" stroke-width="${m(2.4)}" stroke-dasharray="${dash(9, 4.5)}"`,
  }
  for (const [t, ds] of by) {
    if (t === 'cliff') {
      // ticks across a thin line: the dash length is the tick's thickness, the stroke width its length
      out.push(`<path data-shore="cliff" d="${ds.join(' ')}" fill="none" stroke="${b.cliff}" stroke-width="${m(6)}" stroke-dasharray="${dash(1.4, 3.6)}"/>`)
      out.push(`<path data-shore-edge="cliff" d="${ds.join(' ')}" fill="none" stroke="${b.cliff}" stroke-width="${m(1.2)}"/>`)
    } else out.push(`<path data-shore="${t}" d="${ds.join(' ')}" fill="none" ${style[t]}/>`)
  }
  const widths = new Map<number, string[]>()
  for (const s of model.terrain.streams ?? []) {
    if (s.centre.length < 2) continue
    const w = Math.max(1.5, Math.round((s.widthM.reduce((a, b) => a + b, 0) / s.widthM.length) * 2) / 2)
    widths.set(w, [...(widths.get(w) ?? []), lineD(s.centre)])
  }
  for (const [w, ds] of widths) out.push(`<path data-water-kind="stream" d="${ds.join(' ')}" fill="none" stroke="${theme.waterRiver}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`)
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
