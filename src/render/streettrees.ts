import { inWater } from '../gen/sector/bridges'
import type { Pt } from '../gen/geometry'
import type { SectorModel } from '../gen/types'

/** dots sit this far outside the carriageway edge (m) */
const SETBACK_M = 2.5
/** no dot within this of a road end (a junction) */
const JUNCTION_M = 14
const CELL = 32
const n = (v: number) => String(Math.round(v * 100) / 100)

/** subpaths a tree road adds to the detail budget: its dots count 1 per 8, like furniture dots (two sides, ~10 m apart) */
export const treeRowCost = (len: number) => 1 + Math.floor(len / 40)

/** one path d-string per road: a dot on each side every 8-12 m, none in water or at a junction; linear in road length (junction grid, indexed water test) */
export function streetTreePaths(model: SectorModel, keep: (r: Pt[]) => boolean): Array<{ id: string; d: string }> {
  const rows = model.roads.filter((r) => r.trees && !r.bridge && keep(r.points))
  if (!rows.length) return []
  const grid = new Map<number, Pt[]>()
  const cell = (x: number, y: number) => Math.floor(x / CELL) * 100003 + Math.floor(y / CELL)
  for (const r of model.roads) for (const p of [r.points[0], r.points[r.points.length - 1]]) { const k = cell(p.x, p.y), a = grid.get(k); if (a) a.push(p); else grid.set(k, [p]) }
  const atJunction = (x: number, y: number) => {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
      for (const j of grid.get(cell(x + dx * CELL, y + dy * CELL)) ?? []) if ((j.x - x) ** 2 + (j.y - y) ** 2 < JUNCTION_M ** 2) return true
    return false
  }
  const wet = model.terrain.water.length > 0
  return rows.map((r) => {
    const gap = 8 + (r.id.length + (r.id.charCodeAt(r.id.length - 1) || 0)) % 5, off = r.width / 2 + SETBACK_M
    let d = '', acc = 0, next = gap / 2
    for (let i = 1; i < r.points.length; i++) {
      const a = r.points[i - 1], b = r.points[i], len = Math.hypot(b.x - a.x, b.y - a.y)
      if (len < 1e-6) continue
      const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len
      for (; next <= acc + len; next += gap) {
        const cx = a.x + ux * (next - acc), cy = a.y + uy * (next - acc)
        for (const side of [off, -off]) {
          const x = cx - uy * side, y = cy + ux * side
          if (!atJunction(x, y) && !(wet && inWater(model.terrain, { x, y }))) d += `M${n(x)},${n(y)}h0`
        }
      }
      acc += len
    }
    return { id: r.id, d }
  }).filter((p) => p.d)
}
