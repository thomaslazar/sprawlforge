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
// R58: spots for the pond (first SPOTS) and the pavilion (PAV_SPOTS: those, four corners off the centre, four loop inner corners)
const SPOTS = 9, PAV_SPOTS = 17, LOOP_INSET = 0.25, OFFSET = 0.15, MIN_SIDE = 40, POND_BOX = 60, SHRINK = [1, 0.75, 0.5]

/** R57: parks per district by area in ha and sparseness (at most 3) */
export const parkCount = (ha: number, sparse: boolean): number => Math.min(3, (ha >= 40 ? 2 : ha >= 12 ? 1 : 0) + (sparse && ha >= 12 ? 1 : 0))

/**
 * R58: the contents of a park area in its fit-box frame (the fit box of the area against its longest edge): 4 m `plaza` paths in one of four layouts (cross, diagonals, tee, loop; a box with a short side under 40 m: one strip along its long axis), a `pool` pond (box 60 x 60 or more), `green` for the rest, and in `details` the pavilion (when asked) and the Ø 2 m hexagon trees.
 * Draws in order: the layout (short side >= 40 m), its offsets / sides (cross: two shifts; tee: shift, side; loop: spoke side; diagonals: none), the pond start 0..8 (once, only when a
 * pond fits), the pavilion shape and start 0..16 (only with a pavilion), one tree chance per grid cell.
 */
export function parkContents(area: Pt[], rng: Rng, o: { pavilion: boolean }): { lots: LotOut[]; details: Pt[][] } {
  const [ea, eb] = area.map((p, i): [Pt, Pt] => [p, area[(i + 1) % area.length]]).reduce((x, y) => (Math.hypot(y[1].x - y[0].x, y[1].y - y[0].y) > Math.hypot(x[1].x - x[0].x, x[1].y - x[0].y) ? y : x))
  const box = fitBox(area, [ea, eb]), at = (x: number, y: number) => subBox(box, x, y, 0, 0).origin, world = (r: Pt[]) => r.map((p) => at(p.x, p.y))
  const u = { x: Math.cos(box.angle), y: Math.sin(box.angle) }
  const q = area.map((p) => ({ x: (p.x - box.origin.x) * u.x + (p.y - box.origin.y) * u.y, y: -(p.x - box.origin.x) * u.y + (p.y - box.origin.y) * u.x }))
  const x0 = Math.min(...q.map((p) => p.x)) - 1, x1 = Math.max(...q.map((p) => p.x)) + 1, y0 = Math.min(...q.map((p) => p.y)) - 1, y1 = Math.max(...q.map((p) => p.y)) + 1
  const cx = box.w / 2, cy = box.d / 2, h = PATH / 2
  const rect = (ax: number, ay: number, bx: number, by: number): Pt[] => [{ x: ax, y: ay }, { x: bx, y: ay }, { x: bx, y: by }, { x: ax, y: by }]
  const G = (r: Pt[]): Geom => geom(world(r))
  const hs = (y: number) => rect(x0, y - h, x1, y + h), vs = (x: number) => rect(x - h, y0, x + h, y1) // strips along x at y, along y at x
  const diag = (ax: number, ay: number, bx: number, by: number): Pt[] => { // 4 m strip on the line a-b, 1 m longer each end
    const l = Math.hypot(bx - ax, by - ay), t = Math.atan2(by - ay, bx - ax), mx = (ax + bx) / 2, my = (ay + by) / 2, c = Math.cos(t), s = Math.sin(t), hl = l / 2 + 1
    return [[-hl, -h], [hl, -h], [hl, h], [-hl, h]].map(([a, b]) => ({ x: mx + a * c - b * s, y: my + a * s + b * c }))
  }
  const alongX = box.w >= box.d
  let strips: Geom[]
  if (Math.min(box.w, box.d) < MIN_SIDE) strips = [G(alongX ? hs(cy) : vs(cx))]
  else {
    const r = rng.next(), off = () => (rng.next() * 2 - 1) * OFFSET
    const layout = r < 0.35 ? 'cross' : r < 0.55 ? 'diagonals' : r < 0.75 ? 'tee' : 'loop'
    if (layout === 'cross') { const oy = off() * box.d, ox = off() * box.w; strips = [G(hs(cy + oy)), G(vs(cx + ox))] }
    else if (layout === 'diagonals') strips = [G(diag(0, 0, box.w, box.d)), G(diag(box.w, 0, 0, box.d))]
    else if (layout === 'tee') {
      const o = off() * (alongX ? box.d : box.w), far = rng.int(0, 1) === 1
      strips = alongX ? [G(hs(cy + o)), G(rect(cx - h, far ? y1 : y0, cx + h, cy + o))] : [G(vs(cx + o)), G(rect(far ? x1 : x0, cy - h, cx + o, cy + h))]
    } else {
      const ix = LOOP_INSET * box.w, iy = LOOP_INSET * box.d, side = rng.int(0, 3)
      const ringG = difference(G(rect(ix - h, iy - h, box.w - ix + h, box.d - iy + h)), G(rect(ix + h, iy + h, box.w - ix - h, box.d - iy - h)))
      const spoke = [rect(cx - h, y0, cx + h, iy), rect(cx - h, box.d - iy, cx + h, y1), rect(x0, cy - h, ix, cy + h), rect(box.w - ix, cy - h, x1, cy + h)][side]
      strips = [ringG, G(spoke)]
    }
  }
  const pathGeom = strips.reduce((a, b) => union(a, b))
  const keep = (r: Pt[]) => Math.abs(ringArea(r)) >= MIN_AREA
  const paths = solids(intersection(pathGeom, geom(area))).filter(keep)
  const lots: LotOut[] = paths.map((poly) => ({ poly, kind: 'plaza', role: 'path', buildings: [] }))
  const green = solids(difference(geom(area), pathGeom)).filter(keep)
  const near = (p: Pt, r: Pt[]) => pointInRings(p, [r]) || distToRing(p, r) < CLEAR

  const pathU = paths.length ? paths.map(geom).reduce((x, y) => union(x, y)) : []
  const clear = (r: Pt[]) => r.every((p) => pointInRings(p, [area]) && !paths.some((q) => near(p, q))) && !(pathU.length && intersection(geom(r), pathU).length)
  // the nine pond / pavilion spots: four quarter centres, the box centre, four points midway to an edge
  const spot = (k: number): [number, number] => k < 4 ? [(k % 2 ? 3 : 1) * (box.w / 4), (k < 2 ? 1 : 3) * (box.d / 4)] : k === 4 ? [cx, cy] : [[cx, box.d / 4], [cx, 3 * box.d / 4], [box.w / 4, cy], [3 * box.w / 4, cy]][k - 5] as [number, number]
  let pond: Pt[] | null = null
  if (box.w >= POND_BOX && box.d >= POND_BOX) {
    const k0 = rng.int(0, SPOTS - 1) // drawn once, reused by the three passes: full ellipse, then half axes x 0.75, then x 0.5
    for (const f of SHRINK) for (let i = 0; i < SPOTS && !pond; i++) {
      const [mx, my] = spot((k0 + i) % SPOTS)
      const e = world(Array.from({ length: 24 }, (_, j) => ({ x: mx + f * 0.15 * box.w * Math.cos((Math.PI * j) / 12), y: my + f * 0.12 * box.d * Math.sin((Math.PI * j) / 12) })))
      if (clear(e)) pond = e
    }
  }
  if (pond) lots.push({ poly: pond, kind: 'pool', buildings: [] })
  lots.push(...green.map((poly) => ({ poly, kind: 'green' as const, buildings: [] })))

  const details: Pt[][] = []
  if (o.pavilion) {
    const square = rng.next() < 0.5, k0 = rng.int(0, PAV_SPOTS - 1), R = 4.25 / Math.cos(Math.PI / 8), half = square ? 3.5 : 4.25
    const shape = (mx: number, my: number): Pt[] => world(square ? rect(mx - 3.5, my - 3.5, mx + 3.5, my + 3.5) : Array.from({ length: 8 }, (_, j) => ({ x: mx + R * Math.cos((Math.PI / 8) * (2 * j + 1)), y: my + R * Math.sin((Math.PI / 8) * (2 * j + 1)) })))
    // the nine spots, the four corners 3 m off the centre crossing, the four inner corners of the loop ring 3 m off it (fixed points for every layout; clear() decides)
    const ix = LOOP_INSET * box.w + h + CLEAR + half, iy = LOOP_INSET * box.d + h + CLEAR + half
    for (let i = 0; i < PAV_SPOTS; i++) {
      const k = (k0 + i) % PAV_SPOTS, s = (k - SPOTS) % 4, sx = s % 2 ? 1 : -1, sy = s < 2 ? -1 : 1
      const p = shape(...(k < SPOTS ? spot(k) : k < SPOTS + 4 ? [cx + sx * (h + CLEAR + half), cy + sy * (h + CLEAR + half)] : [sx < 0 ? ix : box.w - ix, sy < 0 ? iy : box.d - iy]) as [number, number])
      if (clear(p) && !(pond && intersection(geom(p), geom(pond)).length)) { details.push(p); break }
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
