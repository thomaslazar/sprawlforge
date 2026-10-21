import { difference, intersection, union, type Geom } from '../clip'
import { pointInRings, ringArea, type Pt } from '../geometry'
import type { Rng } from '../rng'
import { distToPolyline } from '../terrain/rivers'
import { fitBox, subBox } from './fitbox'
import { solids, type LotOut } from './layout'

const ring = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
const geom = (p: Pt[]): Geom => [ring(p)]
const distToRing = (p: Pt, r: Pt[]) => distToPolyline(p, [...r, r[0]])
const MIN_AREA = 0.5, PATH = 4, CLEAR = 3, GRID = 12, MAX_TREES = 200

/** R57: parks per district by area in ha and sparseness (at most 3) */
export const parkCount = (ha: number, sparse: boolean): number => Math.min(3, (ha >= 40 ? 2 : ha >= 12 ? 1 : 0) + (sparse && ha >= 12 ? 1 : 0))

/**
 * R58: the contents of a park area in its fit-box frame (the fit box of the area against its longest edge): two 4 m `plaza` paths through the
 * box centre, a `pool` pond (box 60 x 60 or more), `green` for the rest, and in `details` the pavilion (when asked) and the Ø 2 m hexagon trees.
 * Draws in order: the pond quarter (only when a pond fits), the pavilion shape and corner (only with a pavilion), one tree chance per grid cell.
 */
export function parkContents(area: Pt[], rng: Rng, o: { pavilion: boolean }): { lots: LotOut[]; details: Pt[][] } {
  const [a, b] = area.map((p, i): [Pt, Pt] => [p, area[(i + 1) % area.length]]).reduce((x, y) => (Math.hypot(y[1].x - y[0].x, y[1].y - y[0].y) > Math.hypot(x[1].x - x[0].x, x[1].y - x[0].y) ? y : x))
  const box = fitBox(area, [a, b]), at = (x: number, y: number) => subBox(box, x, y, 0, 0).origin, world = (r: Pt[]) => r.map((p) => at(p.x, p.y))
  const u = { x: Math.cos(box.angle), y: Math.sin(box.angle) }
  const q = area.map((p) => ({ x: (p.x - box.origin.x) * u.x + (p.y - box.origin.y) * u.y, y: -(p.x - box.origin.x) * u.y + (p.y - box.origin.y) * u.x }))
  const x0 = Math.min(...q.map((p) => p.x)) - 1, x1 = Math.max(...q.map((p) => p.x)) + 1, y0 = Math.min(...q.map((p) => p.y)) - 1, y1 = Math.max(...q.map((p) => p.y)) + 1
  const cx = box.w / 2, cy = box.d / 2, h = PATH / 2
  const rect = (ax: number, ay: number, bx: number, by: number): Pt[] => [{ x: ax, y: ay }, { x: bx, y: ay }, { x: bx, y: by }, { x: ax, y: by }]
  const cross = union(geom(world(rect(x0, cy - h, x1, cy + h))), geom(world(rect(cx - h, y0, cx + h, y1))))
  const keep = (r: Pt[]) => Math.abs(ringArea(r)) >= MIN_AREA
  const paths = solids(intersection(cross, geom(area))).filter(keep)
  const lots: LotOut[] = paths.map((poly) => ({ poly, kind: 'plaza', role: 'path', buildings: [] }))
  const green = solids(difference(geom(area), cross)).filter(keep)
  const near = (p: Pt, r: Pt[]) => pointInRings(p, [r]) || distToRing(p, r) < CLEAR

  let pond: Pt[] | null = null
  if (box.w >= 60 && box.d >= 60) {
    const k0 = rng.int(0, 3)
    for (let i = 0; i < 4 && !pond; i++) {
      const k = (k0 + i) % 4, mx = (k % 2 ? 3 : 1) * (box.w / 4), my = (k < 2 ? 1 : 3) * (box.d / 4)
      const e = world(Array.from({ length: 24 }, (_, j) => ({ x: mx + 0.15 * box.w * Math.cos((Math.PI * j) / 12), y: my + 0.12 * box.d * Math.sin((Math.PI * j) / 12) })))
      if (e.every((p) => pointInRings(p, [area]) && !paths.some((r) => near(p, r)))) pond = e
    }
  }
  if (pond) lots.push({ poly: pond, kind: 'pool', buildings: [] })
  lots.push(...green.map((poly) => ({ poly, kind: 'green' as const, buildings: [] })))

  const details: Pt[][] = []
  if (o.pavilion) {
    const square = rng.next() < 0.5, k0 = rng.int(0, 3), R = 4.25 / Math.cos(Math.PI / 8), half = square ? 3.5 : 4.25
    const shape = (mx: number, my: number): Pt[] => world(square ? rect(mx - 3.5, my - 3.5, mx + 3.5, my + 3.5) : Array.from({ length: 8 }, (_, j) => ({ x: mx + R * Math.cos((Math.PI / 8) * (2 * j + 1)), y: my + R * Math.sin((Math.PI / 8) * (2 * j + 1)) })))
    // 3 m off both 4 m paths; the next corner when the pond lies there or the ring leaves the area (none fits: no pavilion)
    for (let i = 0; i < 4; i++) {
      const k = (k0 + i) % 4, p = shape(cx + (k % 2 ? 1 : -1) * (h + CLEAR + half), cy + (k < 2 ? -1 : 1) * (h + CLEAR + half))
      if (p.every((v) => pointInRings(v, [area])) && !(pond && intersection(geom(p), geom(pond)).length)) { details.push(p); break }
    }
  }
  const pav = details[0] // the pavilion, when drawn: trees keep 3 m off it too
  for (let gx = x0 + 1 + GRID / 2; gx < x1; gx += GRID) for (let gy = y0 + 1 + GRID / 2; gy < y1; gy += GRID) {
    const keepIt = rng.next() < 0.5, c = at(gx, gy)
    if (!keepIt || details.filter((d) => d.length === 6).length >= MAX_TREES || !pointInRings(c, [area]) || distToRing(c, area) < CLEAR || [...paths, ...(pond ? [pond] : []), ...(pav ? [pav] : [])].some((r) => near(c, r))) continue
    details.push(Array.from({ length: 6 }, (_, j) => ({ x: c.x + Math.cos(box.angle + (Math.PI * j) / 3), y: c.y + Math.sin(box.angle + (Math.PI * j) / 3) })))
  }
  return { lots, details }
}
