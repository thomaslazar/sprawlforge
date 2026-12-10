// Water shape metrics, ported from the 2026-12-09 audit (temp/water-audit/lib.mts). Pure geometry, metres.
import * as clip from '../clip'
import type { MultiPolygon } from '../clip'
import { polylineLength, ringArea, ringCentroid, type Pt } from '../geometry'
import * as trig from '../math'

const hyp = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length
const wrap = (d: number) => { while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d }

/** least-squares slope of ys over xs */
export const slope = (xs: number[], ys: number[]) => { const mx = mean(xs), my = mean(ys); return xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / xs.reduce((s, x) => s + (x - mx) ** 2, 0) }
/** p-quantile (0..1) of a list, NaN when empty */
export const q = (a: number[], p: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }

/** convex hull (monotone chain) */
export function hull(pts: Pt[]): Pt[] {
  const s = [...pts].sort((a, b) => a.x - b.x || a.y - b.y), cr = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const lo: Pt[] = [], up: Pt[] = []
  for (const p of s) { while (lo.length >= 2 && cr(lo.at(-2)!, lo.at(-1)!, p) <= 0) lo.pop(); lo.push(p) }
  for (const p of s.reverse()) { while (up.length >= 2 && cr(up.at(-2)!, up.at(-1)!, p) <= 0) up.pop(); up.push(p) }
  return lo.slice(0, -1).concat(up.slice(0, -1))
}

/** shape metrics of a closed ring. iq = 4πA/P² (circle 1); sdi = P/(2√(πA)) (circle 1); convexity = A / hull A;
 *  star = length fraction of the ring that advances in the dominant angular direction around the centroid (1 = star-shaped) */
export function shape(r: Pt[]) {
  const areaM2 = Math.abs(ringArea(r)), c = ringCentroid(r), n = r.length
  let perimM = 0
  for (let i = 0; i < n; i++) perimM += hyp(r[i], r[(i + 1) % n])
  const ang = r.map((p) => trig.atan2(p.y - c.y, p.x - c.x)), step = (i: number) => wrap(ang[(i + 1) % n] - ang[i])
  const sgn = Math.sign(ang.reduce((s, _, i) => s + step(i), 0))
  let rev = 0
  ang.forEach((_, i) => { if (Math.sign(step(i)) === -sgn) rev += hyp(r[i], r[(i + 1) % n]) })
  const radii = r.map((p) => hyp(p, c)), rm = mean(radii)
  return {
    areaM2, perimM, iq: (4 * Math.PI * areaM2) / (perimM * perimM), sdi: perimM / (2 * Math.sqrt(Math.PI * areaM2)),
    convexity: areaM2 / Math.abs(ringArea(hull(r))), star: 1 - rev / perimM, radialCV: Math.sqrt(mean(radii.map((x) => (x - rm) ** 2))) / rm,
  }
}

/** resample a polyline at a fixed arc step */
export function resample(l: Pt[], stepM: number): Pt[] {
  const out: Pt[] = [l[0]]; let need = stepM
  for (let i = 1; i < l.length; i++) {
    let a = l[i - 1]; const b = l[i]; let d = hyp(a, b)
    while (d >= need) { const t = need / d; a = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }; out.push(a); d -= need; need = stepM }
    need -= d
  }
  return out
}

/** divider ("ruler") length of a polyline: walk with a fixed chord */
export function divider(l: Pt[], rulerM: number): number {
  let cur = l[0], n = 0, i = 1
  while (i < l.length) {
    if (hyp(cur, l[i]) < rulerM) { i++; continue }
    let lo = l[i - 1], hi = l[i]
    if (hyp(cur, lo) > rulerM) lo = cur
    for (let k = 0; k < 30; k++) { const m = { x: (lo.x + hi.x) / 2, y: (lo.y + hi.y) / 2 }; if (hyp(cur, m) < rulerM) lo = m; else hi = m }
    cur = hi; n++
  }
  return n * rulerM + hyp(cur, l.at(-1)!)
}

/** fractal dimension from the divider lengths: D = 1 - slope(log L over log ruler) */
export function dividerDimension(l: Pt[], rulers = [50, 100, 200, 400, 800]): number {
  return 1 - slope(rulers.map(Math.log), rulers.map((r) => Math.log(divider(l, r))))
}

/** path length / end-to-end chord */
export const sinuosity = (l: Pt[]) => polylineLength(l) / hyp(l[0], l.at(-1)!)

/** Kasa least-squares circle through the points: radius, rms residual / radius, angular extent covered (largest gap removed) */
export function circleFit(l: Pt[]): { r: number; rmsRel: number; arcDeg: number } {
  const n = l.length, mx = mean(l.map((p) => p.x)), my = mean(l.map((p) => p.y))
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0
  for (const p of l) { const u = p.x - mx, v = p.y - my; suu += u * u; svv += v * v; suv += u * v; suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u }
  const det = suu * svv - suv * suv, a = 0.5 * (suuu + suvv), b = 0.5 * (svvv + svuu)
  const uc = (a * svv - b * suv) / det, vc = (b * suu - a * suv) / det, r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n)
  const c = { x: uc + mx, y: vc + my }, res = Math.sqrt(mean(l.map((p) => (hyp(p, c) - r) ** 2)))
  const ang = l.map((p) => trig.atan2(p.y - c.y, p.x - c.x)).sort((x, y) => x - y)
  let gap = ang[0] + 2 * Math.PI - ang.at(-1)!
  for (let i = 1; i < ang.length; i++) gap = Math.max(gap, ang[i] - ang[i - 1])
  return { r, rmsRel: res / r, arcDeg: ((2 * Math.PI - gap) * 180) / Math.PI }
}

/** rms deviation of the normalised radius from 1 around the moment ellipse of the 10 m resampled outline (0 = a perfect ellipse) */
export function ellipseResidual(ring: Pt[]): number {
  const r = resample([...ring, ring[0]], 10), n = r.length
  const mx = r.reduce((s, p) => s + p.x, 0) / n, my = r.reduce((s, p) => s + p.y, 0) / n
  let sxx = 0, syy = 0, sxy = 0
  for (const p of r) { sxx += (p.x - mx) ** 2; syy += (p.y - my) ** 2; sxy += (p.x - mx) * (p.y - my) }
  sxx /= n; syy /= n; sxy /= n
  const th = 0.5 * trig.atan2(2 * sxy, sxx - syy), c = trig.cos(th), s = trig.sin(th)
  let l1 = 0, l2 = 0
  for (const p of r) { const u = (p.x - mx) * c + (p.y - my) * s, v = -(p.x - mx) * s + (p.y - my) * c; l1 += u * u; l2 += v * v }
  const a = Math.sqrt(2 * l1 / n), b = Math.sqrt(2 * l2 / n)
  let res = 0
  for (const p of r) { const u = (p.x - mx) * c + (p.y - my) * s, v = -(p.x - mx) * s + (p.y - my) * c; res += (Math.sqrt((u / a) ** 2 + (v / b) ** 2) - 1) ** 2 }
  return Math.sqrt(res / n)
}

/** meander wavelength: 50 m resample, a bend counts once its heading has turned >= minBendDeg before the sign flips (turns under 1 degree are float noise and ignored); chord / half the bends. NaN under 2 bends */
export function meanderWavelength(l: Pt[], minBendDeg = 15): number {
  const r = resample(l, 50), head = r.slice(1).map((p, i) => trig.atan2(p.y - r[i].y, p.x - r[i].x))
  const turn = head.slice(1).map((h, i) => (wrap(h - head[i]) * 180) / Math.PI)
  let bends = 0, acc = 0
  for (const d of turn) { if (Math.abs(d) < 1) continue; if (acc !== 0 && Math.sign(d) !== Math.sign(acc)) { if (Math.abs(acc) >= minBendDeg) bends++; acc = 0 } acc += d }
  if (Math.abs(acc) >= minBendDeg) bends++
  return bends >= 2 ? (2 * hyp(l[0], l.at(-1)!)) / bends : NaN
}

/** tightest bend: smallest circumradius of consecutive points on a 25 m resample (Infinity for a straight line) */
export function minBendRadius(l: Pt[]): number {
  const r = resample(l, 25); let best = Infinity
  for (let i = 1; i + 1 < r.length; i++) {
    const a = hyp(r[i - 1], r[i]), b = hyp(r[i], r[i + 1]), c = hyp(r[i - 1], r[i + 1])
    const cross = Math.abs((r[i].x - r[i - 1].x) * (r[i + 1].y - r[i - 1].y) - (r[i].y - r[i - 1].y) * (r[i + 1].x - r[i - 1].x))
    if (cross > 1e-9) best = Math.min(best, (a * b * c) / (2 * cross))
  }
  return best
}

/** closest approach between points of the line that are at least minApartM apart along it (100 m resample) */
export function selfApproach(l: Pt[], minApartM: number): number {
  const r = resample(l, 100), k = Math.max(1, Math.round(minApartM / 100)); let best = Infinity
  for (let i = 0; i < r.length; i++) for (let j = i + k; j < r.length; j++) best = Math.min(best, hyp(r[i], r[j]))
  return best
}

const areaOf = (m: MultiPolygon) => m.reduce((s, poly) => s + poly.reduce((a, ring, i) => a + (i === 0 ? 1 : -1) * Math.abs(ringArea(ring.map(([x, y]) => ({ x, y })))), 0), 0)
/** intersection over union of two multipolygons (0 when both are empty) */
export function iou(a: MultiPolygon, b: MultiPolygon): number {
  const u = areaOf(clip.union(a, b))
  return u > 0 ? areaOf(clip.intersection(a, b)) / u : 0
}
