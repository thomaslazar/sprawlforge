// Shared helpers for the water-sheet tools (the hydrography pipeline). Shape metrics live in src/gen/hydro/metrics.
import { ringArea, ringCentroid, polylineLength } from '../../src/gen/geometry'
import { sectorWater } from '../../src/gen/hydro/clip'
import { resolveTerrain } from '../../src/gen/hydro/tags'
import { hydrographyFor } from '../../src/gen/hydro/window'
import * as trig from '../../src/gen/math'
import { q, shape } from '../../src/gen/hydro/metrics'

export type P = { x: number; y: number }
export type Ring = [number, number][]
export const G = { density: 0.5, corpDominance: 0.5, poiDensity: 0.5, irregularity: 0.5, landform: 'inland', river: false, lakes: false, islands: false, piers: false, arcology: false, megablock: false, pack: 'generic', theme: 'print' }

export const hyp = (a: P, b: P) => trig.hypot(a.x - b.x, a.y - b.y)
export const plen = polylineLength
export const ringPts = (r: Ring): P[] => r.map(([x, y]) => ({ x, y }))
export const area = (r: P[]) => Math.abs(ringArea(r))
export const inRing = (p: P, r: P[]) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i].y > p.y !== r[j].y > p.y && p.x < ((r[j].x - r[i].x) * (p.y - r[i].y)) / (r[j].y - r[i].y) + r[i].x) c = !c; return c }
export const inPolys = (p: P, polys: Ring[][]) => polys.some((poly) => inRing(p, ringPts(poly[0])) && !poly.slice(1).some((h) => inRing(p, ringPts(h))))
export const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN)
export const f = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '-')
export const stats = (a: number[], d = 2) => `min ${f(q(a, 0), d)} / med ${f(q(a, 0.5), d)} / mean ${f(mean(a), d)} / max ${f(q(a, 0.9999), d)}`
/** shape() plus the audit's extra fields: A, rEq, n, c */
export const shapeEx = (r: P[]) => { const s = shape(r); return { ...s, A: s.areaM2, rEq: Math.sqrt(s.areaM2 / Math.PI), n: r.length, c: ringCentroid(r) } }

/** the water of one standalone sector as generateSector gets it: the window the tags pick in the virtual metro (hydrographyFor), clipped with pad 0; polys are window-local */
export function hydroOf(seed: number, landform: string, water: { river?: boolean; lakes?: boolean; islands?: boolean }, sizeKm: number) {
  const S = sizeKm * 1000, params = { ...G, seed, size: sizeKm, landform, river: !!water.river, lakes: !!water.lakes, islands: !!water.islands } as never
  const { h, rect, met } = hydrographyFor(params)
  const t = sectorWater(h, rect, 0, resolveTerrain(params))
  return { S, h, rect, met, t, polys: t.water as Ring[][] }
}
const EDGE = 1e-3
export const onEdge = (p: [number, number], S: number) => p[0] < EDGE || p[1] < EDGE || p[0] > S - EDGE || p[1] > S - EDGE
const sameEdge = (a: [number, number], b: [number, number], S: number) => (a[0] < EDGE && b[0] < EDGE) || (a[1] < EDGE && b[1] < EDGE) || (a[0] > S - EDGE && b[0] > S - EDGE) || (a[1] > S - EDGE && b[1] > S - EDGE)
/** the shoreline runs of a water ring (window-border segments removed) and the length of border it occupies (its "mouth") */
export function shoreRuns(ring: Ring, S: number): { runs: P[][]; mouth: number } {
  const n = ring.length, isB = (i: number) => sameEdge(ring[i], ring[(i + 1) % n], S)
  let mouth = 0
  for (let i = 0; i < n; i++) if (isB(i)) mouth += trig.hypot(ring[i][0] - ring[(i + 1) % n][0], ring[i][1] - ring[(i + 1) % n][1])
  const start = [...Array(n).keys()].find((i) => isB(i))
  if (start === undefined) return { runs: [ringPts([...ring, ring[0]])], mouth: 0 }
  const runs: P[][] = []; let cur: P[] = []
  for (let k = 1; k <= n; k++) { const i = (start + k) % n; if (isB(i)) { if (cur.length > 1) runs.push(cur); cur = [] } else { if (!cur.length) cur.push({ x: ring[i][0], y: ring[i][1] }); cur.push({ x: ring[(i + 1) % n][0], y: ring[(i + 1) % n][1] }) } }
  if (cur.length > 1) runs.push(cur)
  return { runs, mouth }
}
