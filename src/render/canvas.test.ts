import { FULL, REF, sector } from '../test/sector.mjs'
import { describe, expect, it } from 'vitest'
import type { SectorParams } from '../gen/types'
import type { Pt } from '../gen/geometry'
import { drawDetail, meets } from './canvas'
import { hiveBuildingIds, stripBuildingIds } from './landmarks'
import { getTheme } from './theme'

const base: SectorParams = {
  seed: 42, size: 4, density: 0.5, corpDominance: 0.5, poiDensity: 0.5, irregularity: 0.5,
  landform: 'coastal', river: false, lakes: false, islands: false, piers: false, arcology: false, megablock: false, pack: 'generic', theme: 'neon',
}

function fakeCtx() {
  const c = { fills: [] as string[], strokes: 0, fillStyle: '' as string, strokeStyle: '' as string, lineWidth: 0 }
  const noop = () => {}
  return Object.assign(c, {
    setTransform: noop, clearRect: noop, save: noop, restore: noop, rect: noop, clip: noop, beginPath: noop, moveTo: noop, lineTo: noop, closePath: noop,
    fill() { c.fills.push(c.fillStyle) },
    stroke() { c.strokes++ },
  })
}

describe('raster detail', () => {
  const model = sector(FULL ? { ...base, size: 2 } : REF.river)
  const theme = getTheme('neon')
  const S = model.meta.sizeM
  const draw = (box: { x: number; y: number; w: number; h: number }, w: number) => {
    const ctx = fakeCtx()
    const r = drawDetail(ctx as unknown as CanvasRenderingContext2D, model, theme, box, w, (w * box.h) / box.w)
    return { ctx, ...r }
  }
  it('draws every lot and generic building of the full box; strokes only from 0.5 px per metre', () => {
    const skip = new Set([...hiveBuildingIds(model), ...stripBuildingIds(model)])
    const full = { x: 0, y: 0, w: S, h: S }
    const a = draw(full, S * 0.4)
    // the model holds the overscan: what reaches into the window is drawn
    const shows = (r: Pt[]) => meets(r, full)
    expect(a.lots).toBe(model.lots.filter((l) => ['yard', 'plaza', 'green', 'pool', 'parking'].includes(l.kind) && shows(l.poly)).length)
    expect(a.buildings).toBe(model.buildings.filter((b) => !skip.has(b.id) && shows(b.footprint)).length)
    expect(a.ctx.fills).toContain(theme.lot.yard)
    expect(a.ctx.fills).toContain(theme.building.fill)
    expect(a.ctx.strokes).toBe(0)
    expect(draw(full, S).ctx.strokes).toBeGreaterThan(0)
  })
  it('a quarter box culls', () => {
    const full = draw({ x: 0, y: 0, w: S, h: S }, 800)
    const q = draw({ x: 0, y: S / 2, w: S / 2, h: S / 2 }, 400)
    expect(q.lots + q.buildings).toBeGreaterThan(0)
    expect(q.lots + q.buildings).toBeLessThan(full.lots + full.buildings)
  })
  it('draws detail rings from 0.5 px per metre, none below', () => {
    const hex = (cx: number, cy: number) => Array.from({ length: 6 }, (_, i) => ({ x: cx + 3 * Math.cos((i * Math.PI) / 3), y: cy + 3 * Math.sin((i * Math.PI) / 3) }))
    const tower = { ...model.buildings[0], id: 'T', shape: 'E3', footprint: hex(30, 30), details: [hex(30, 30)] }
    const m = { ...model, lots: [], buildings: [tower], landmarks: [], arcologies: [{ details: [hex(10, 10), hex(20, 10), hex(40, 10)] }] } as unknown as typeof model
    const run = (w: number, mm: typeof model) => {
      const ctx = fakeCtx()
      const box = { x: 0, y: 0, w: 60, h: 60 }
      return { ctx, ...drawDetail(ctx as unknown as CanvasRenderingContext2D, mm, theme, box, w, w) }
    }
    const a = run(60, m)
    expect(a.details).toBe(4)
    expect(a.ctx.strokes).toBeGreaterThanOrEqual(3) // building, tower rings, tree outlines
    expect(a.ctx.strokes).toBeGreaterThan(run(60, { ...m, arcologies: [] } as typeof model).ctx.strokes)
    expect(run(15, m).details).toBe(0)
  })
})
