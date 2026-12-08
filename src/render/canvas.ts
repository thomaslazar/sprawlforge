import type { Pt, Rect } from '../gen/geometry'
import type { SectorModel } from '../gen/types'
import type { Theme } from './theme'
import { hiveBuildingIds, stripBuildingIds, isTower } from './landmarks'

/** the ring's bounding box meets the box (same rule as inWindow in svg.ts) */
export function meets(r: Pt[], b: Rect): boolean {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const p of r) {
    if (p.x < x0) x0 = p.x
    if (p.x > x1) x1 = p.x
    if (p.y < y0) y0 = p.y
    if (p.y > y1) y1 = p.y
  }
  return x1 >= b.x && x0 <= b.x + b.w && y1 >= b.y && y0 <= b.y + b.h
}

function trace(ctx: CanvasRenderingContext2D, rings: Pt[][]): void {
  ctx.beginPath()
  for (const r of rings) {
    r.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
    ctx.closePath()
  }
}

/** draws the detail groups (lots by kind, then generic buildings, then podiums) of `model` inside `box` (metres) onto `ctx`, whose canvas is `w` x `h` device px covering `box` */
export function drawDetail(ctx: CanvasRenderingContext2D, model: SectorModel, theme: Theme, box: Rect, w: number, h: number): { lots: number; buildings: number; details: number } {
  const k = w / box.w // device px are rounded, so the aspect check is loose
  if (Math.abs(h / box.h / k - 1) > 1e-2) throw new Error('canvas and box aspect differ')
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, w, h)
  ctx.setTransform(k, 0, 0, k, -box.x * k, -box.y * k)
  ctx.save()
  // edge lots and buildings reach into the overscan margin; the frame cuts them like the svg's frame clip
  ctx.beginPath()
  ctx.rect(0, 0, model.meta.sizeM, model.meta.sizeM)
  ctx.clip()
  let lots = 0
  for (const kind of ['yard', 'plaza', 'green', 'pool', 'parking'] as const) {
    const ls = model.lots.filter((l) => l.kind === kind && meets(l.poly, box))
    if (!ls.length) continue
    lots += ls.length
    trace(ctx, ls.map((l) => l.poly))
    ctx.fillStyle = theme.lot[kind]
    ctx.fill()
  }
  const hive = hiveBuildingIds(model)
  const strip = stripBuildingIds(model)
  const bs = model.buildings.filter((b) => !hive.has(b.id) && !strip.has(b.id) && meets(b.footprint, box))
  ctx.lineWidth = 1 / k // one device px; below 0.5 px/m strokes would swamp the fill
  ctx.strokeStyle = theme.building.stroke
  for (const [podium, fill] of [[false, theme.building.fill], [true, theme.building.podium]] as const) {
    const g = bs.filter((b) => (b.shape === 'A19') === podium)
    if (!g.length) continue
    trace(ctx, g.map((b) => b.footprint))
    ctx.fillStyle = fill
    ctx.fill()
    if (k >= 0.5) ctx.stroke()
  }
  // detail rings (trees, landmark and building details), as the svg's data-towers / data-details groups
  let details = 0
  if (k >= 0.5) {
    const rings = (bb: { details?: Pt[][] }[]) => bb.flatMap((b) => b.details ?? []).filter((r) => meets(r, box))
    const towers = rings(model.buildings.filter(isTower))
    const others = [...rings(model.buildings.filter((b) => !isTower(b))), ...rings(model.landmarks), ...rings(model.arcologies)]
    details = towers.length + others.length
    if (towers.length) {
      trace(ctx, towers)
      ctx.fillStyle = theme.building.fill
      ctx.fill()
      ctx.stroke()
    }
    if (others.length) {
      trace(ctx, others)
      ctx.stroke()
    }
  }
  ctx.restore()
  return { lots, buildings: bs.length, details }
}
