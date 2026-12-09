import { difference, stroke, union, type Polygon } from '../gen/clip'
import { polylineLength, ringArea, slicePolyline, type Pt } from '../gen/geometry'
import * as trig from '../gen/math'
import { waterName } from '../gen/names/water'
import type { SectorModel } from '../gen/types'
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
  const bodies = model.terrain.bodies ?? []
  const byKind = new Map<Kind, Polygon[]>(), byId = new Map<string, Polygon[]>()
  for (const b of bodies) {
    byKind.set(b.kind, [...(byKind.get(b.kind) ?? []), b.poly])
    byId.set(b.id, [...(byId.get(b.id) ?? []), b.poly])
  }
  for (const [k, ps] of byKind) out.push(`<path data-water-kind="${k}" d="${polyD(ps)}" fill="${fillOf(theme, k)}" fill-rule="evenodd"/>`)
  const shores = model.terrain.shores ?? []
  for (const [id, ps] of byId) {
    const lines = shores.filter((s) => s.bodyId === id && s.line.length > 1).map((s) => s.line.map((p): [number, number] => [p.x, p.y]))
    if (!lines.length) continue
    for (const d of BAND_INSETS) {
      const [s0, ...sr] = lines.map((l) => stroke(l, d)), near = union(s0, ...sr)
      const band = difference(ps, near).filter((p) => area(p) > 1)
      if (band.length) out.push(`<path data-band="${id}" data-inset="${d}" d="${polyD(band)}" fill="${theme.shoreGlow}" fill-opacity="0.1" fill-rule="evenodd"/>`)
    }
  }
}

/** bank strokes by shore type (one path per type, drawn over land) and streams (strokes, under the roads that follow) */
export function renderBanks(model: SectorModel, theme: Theme, out: string[]): void {
  const by = new Map<string, string[]>()
  for (const s of model.terrain.shores ?? []) if (s.line.length > 1) by.set(s.type, [...(by.get(s.type) ?? []), lineD(s.line)])
  const style: Record<string, string> = {
    quay: `stroke="${theme.bank.quay}" stroke-width="1.2"`,
    basin: `stroke="${theme.bank.quay}" stroke-width="1.2"`,
    beach: `stroke="${theme.bank.beach}" stroke-width="14" stroke-opacity="0.75" stroke-linecap="round" clip-path="url(#land-clip)"`,
    marsh: `stroke="${theme.bank.marsh}" stroke-width="3" stroke-dasharray="1.5 3" stroke-linecap="round"`,
    cliff: `stroke="${theme.bank.cliff}" stroke-width="3.5" stroke-dasharray="0.8 2.2"`,
    rock: `stroke="${theme.bank.rock}" stroke-width="1.6" stroke-dasharray="7 3"`,
  }
  for (const [t, ds] of by) out.push(`<path data-shore="${t}" d="${ds.join(' ')}" fill="none" ${style[t]}/>`)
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

interface Box { x: number; y: number; w: number; h: number }
const hit = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

/** river names along the centreline about every 2 km, lake / bay / basin names at the pole of inaccessibility; `placed` is the label contest (boxes are added) */
export function renderWaterLabels(model: SectorModel, theme: Theme, fontP: number, placed: Box[], out: string[]): void {
  const S = model.meta.sizeM, t = model.terrain, pack = model.meta.params.pack
  const kindOf = new Map((t.bodies ?? []).map((b) => [b.id, b.kind]))
  const style = `fill="${theme.districtLabel}" fill-opacity="0.65" font-style="italic"`
  const inFrame = (b: Box) => b.x >= 0 && b.y >= 0 && b.x + b.w <= S && b.y + b.h <= S
  let uid = 0
  for (const r of t.reaches ?? []) {
    if (r.kind === 'stream') continue
    const kind = kindOf.get(r.id) ?? r.kind, text = waterName(kind, t.metroSeed, r.id, pack)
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
  const pieces = new Map<string, Polygon>()
  for (const b of t.bodies ?? []) if (b.kind !== 'river' && b.kind !== 'canal' && (!pieces.has(b.id) || area(b.poly) > area(pieces.get(b.id)!))) pieces.set(b.id, b.poly)
  for (const [id, poly] of pieces) {
    const kind = kindOf.get(id)!, text = waterName(kind, t.metroSeed, id, pack), p = pole(poly)
    const fs = Math.min(fontP * 1.2, (2 * p.r * 0.85) / (text.length * 0.55))
    if (fs < fontP * 0.55) continue
    const w = text.length * fs * 0.55, box = { x: p.x - w / 2, y: p.y - fs * 0.7, w, h: fs }
    if (!inFrame(box) || placed.some((q) => hit(box, q))) continue
    placed.push(box)
    out.push(`<text data-water-label="${kind}" x="${n(p.x)}" y="${n(p.y + fs * 0.33)}" font-size="${n(fs)}" letter-spacing="${n(fs * 0.15)}" text-anchor="middle" ${style}>${esc(text)}</text>`)
  }
}
