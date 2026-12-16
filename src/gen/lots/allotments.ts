import { difference } from '../clip'
import { pointInRings, ringArea, ringCentroid, type Pt } from '../geometry'
import type { Rng } from '../rng'
import type { Furniture, BlockStyle, ZoneType } from '../types'
import { longestEdgeAngle } from '../streets/lots'

const ring = (r: Pt[]) => r.map((q) => [q.x, q.y] as [number, number])
const PATH_W = 2

/** the odds of a block becoming an allotment (2-6 %) or an overgrown derelict lot (3-8 %), both scaling with greenery 0..1 */
export function greenStyleFor(zone: ZoneType, touchesParkOrEdge: boolean, greenery: number, rng: Rng): Extract<BlockStyle, 'allotment' | 'derelict'> | null {
  const g = Math.max(0, Math.min(1, greenery)), r = rng.next()
  if ((zone === 'residential' || zone === 'slum') && touchesParkOrEdge && r < 0.02 + 0.04 * g) return 'allotment'
  if ((zone === 'slum' || zone === 'industrial') && r < 0.03 + 0.05 * g) return 'derelict'
  return null
}

/** fenced plots of 200-400 m2, each with a 4-8 m2 shed, in rows with 2 m paths between them; the plots lie wholly inside the piece */
export function allotments(piece: Pt[], rng: Rng): Furniture[] {
  const a = longestEdgeAngle(piece), c = ringCentroid(piece), cos = Math.cos(a), sin = Math.sin(a)
  const to = (p: Pt): Pt => ({ x: (p.x - c.x) * cos + (p.y - c.y) * sin, y: -(p.x - c.x) * sin + (p.y - c.y) * cos })
  const from = (p: Pt): Pt => ({ x: p.x * cos - p.y * sin + c.x, y: p.x * sin + p.y * cos + c.y })
  const loc = piece.map(to)
  const x0 = Math.min(...loc.map((p) => p.x)), x1 = Math.max(...loc.map((p) => p.x)), y0 = Math.min(...loc.map((p) => p.y)), y1 = Math.max(...loc.map((p) => p.y))
  const d = 16 + rng.next() * 4, w = (230 + rng.next() * 140) / d // 230-370 m2
  const shedW = 2, shedD = (4 + rng.next() * 4) / shedW
  const pieceGeom = [ring(loc)] as [number, number][][]
  const out: Furniture[] = [], rows: Array<{ lo: number; hi: number; y: number }> = []
  for (let y = y0; y + d <= y1; y += d + PATH_W) {
    let lo = Infinity, hi = -Infinity
    for (let x = x0; x + w <= x1; x += w) {
      const cell = [[x, y], [x + w, y], [x + w, y + d], [x, y + d]] as [number, number][]
      if (difference([cell], pieceGeom).length) continue
      const f = (px: number, py: number) => from({ x: px, y: py })
      out.push({ kind: 'plot', ring: cell.map(([px, py]) => f(px, py)) })
      out.push({ kind: 'shed', ring: [[x + 1, y + 1], [x + 1 + shedW, y + 1], [x + 1 + shedW, y + 1 + shedD], [x + 1, y + 1 + shedD]].map(([px, py]) => f(px, py)) })
      lo = Math.min(lo, x); hi = Math.max(hi, x + w)
    }
    if (lo < hi) rows.push({ lo, hi, y })
  }
  // a path between two adjacent rows, over the stretch both span
  for (let i = 0; i + 1 < rows.length; i++) {
    const r = rows[i], n = rows[i + 1], lo = Math.max(r.lo, n.lo), hi = Math.min(r.hi, n.hi), y = r.y + d + PATH_W / 2
    if (n.y - r.y > d + PATH_W + 1e-6 || hi - lo < 4) continue
    const line = [{ x: lo, y }, { x: hi, y }]
    if (line.every((p) => pointInRings(p, [loc]))) out.push({ kind: 'path', ring: line.map(from), open: true, width: PATH_W })
  }
  return out
}

/** the plots of a piece, or `fallback()` (open green) when none fits: an allotment lot is never left blank */
export function allotmentsOr(piece: Pt[], rng: Rng, fallback: () => Furniture[]): Furniture[] {
  const plots = allotments(piece, rng)
  return plots.length ? plots : fallback()
}

/** broken fence-and-wall fragments just inside a derelict lot's ring (ccw): path items 0.5 m wide */
export function derelictFragments(piece: Pt[], rng: Rng): Furniture[] {
  if (Math.abs(ringArea(piece)) < 200) return []
  const out: Furniture[] = []
  piece.forEach((p, i) => {
    const q = piece[(i + 1) % piece.length], len = Math.hypot(q.x - p.x, q.y - p.y)
    if (len < 12 || rng.next() < 0.3) return
    const t0 = rng.next() * 0.4, t1 = t0 + 0.2 + rng.next() * 0.3, nx = -(q.y - p.y) / len * 1.5, ny = (q.x - p.x) / len * 1.5
    const line = [t0, t1].map((t) => ({ x: p.x + (q.x - p.x) * t + nx, y: p.y + (q.y - p.y) * t + ny }))
    if (line.every((s) => pointInRings(s, [piece]))) out.push({ kind: 'path', ring: line, open: true, width: 0.5 })
  })
  return out
}
