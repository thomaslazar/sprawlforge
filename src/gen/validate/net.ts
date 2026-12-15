import { bboxOf, distToPolyline, type Pt } from '../geometry'
import { SYMBOL_LAND_M } from '../hydro/symbols'
import { SHORE_GAP_M } from '../sector/shoreclear'
import type { Road, SectorModel } from '../types'
import { GridIndex } from './grid'
import { segDist } from './poly'

export interface Hit { road: Road; dist: number }
interface Seg { road: Road; a: Pt; b: Pt }

/** road segments in a grid: one entry per segment, a long diagonal road has a huge bbox */
export class Net {
  private grid = new GridIndex(64)
  private segs: Seg[] = []
  constructor(roads: Road[]) {
    for (const road of roads) road.points.slice(1).forEach((b, i) => {
      const a = road.points[i]
      this.grid.add(`s:${this.segs.push({ road, a, b }) - 1}`, { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) })
    })
  }
  /** the nearest road within r m of p that passes ok, or null */
  near(p: Pt, r: number, ok: (road: Road) => boolean = () => true): Hit | null {
    let best: Hit | null = null
    for (const id of this.grid.query({ x: p.x - r, y: p.y - r, w: 2 * r, h: 2 * r })) {
      const s = this.segs[+id.slice(2)]
      if (!ok(s.road)) continue
      const dist = segDist(p, s.a, s.b)
      if (dist <= r && (!best || dist < best.dist)) best = { road: s.road, dist }
    }
    return best
  }
}

const nets = new WeakMap<Road[], Net>()
/** one Net per model, shared by the rules that look for roads near a point */
export const netOf = (m: SectorModel): Net => { let n = nets.get(m.roads); if (!n) nets.set(m.roads, (n = new Net(m.roads))); return n }

/** the highway as one polyline (a bridge splits it into pieces that share their ends) and its first piece, which carries segments and crossings */
export function highway(m: SectorModel): { pts: Pt[]; head: Road } | null {
  const pieces = m.roads.filter((r) => r.class === 'highway')
  return pieces.length ? { pts: pieces.flatMap((r, i) => (i ? r.points.slice(1) : r.points)), head: pieces[0] } : null
}

/** a road end this near a shore line was cut back to clear the symbol (shoreclear.ts: half the road + the symbol's land side + SHORE_GAP_M, 2.5 m of slack for the cut's step and bends) */
const CUT_SLACK_M = 2.5
export function shoreCutter(m: SectorModel): (p: Pt, width: number) => boolean {
  const maxW = Math.max(0, ...m.roads.map((r) => r.width))
  // shore lines with their bbox grown by the widest reach: most road ends are nowhere near one
  const shores = m.terrain.shores.filter((s) => s.line.length > 1).map((s) => {
    const b = bboxOf(s.line), pad = maxW / 2 + SYMBOL_LAND_M[s.type] + SHORE_GAP_M + CUT_SLACK_M
    return { s, x0: b.x - pad, y0: b.y - pad, x1: b.x + b.w + pad, y1: b.y + b.h + pad }
  })
  return (p, w) => shores.some((q) => p.x >= q.x0 && p.x <= q.x1 && p.y >= q.y0 && p.y <= q.y1 && distToPolyline(p, q.s.line) <= w / 2 + SYMBOL_LAND_M[q.s.type] + SHORE_GAP_M + CUT_SLACK_M)
}
