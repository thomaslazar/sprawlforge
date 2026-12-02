import { describe, expect, it } from 'vitest'
import { generateSector } from '../gen/sector/generate'
import type { SectorParams } from '../gen/types'
import { drawDetail } from './canvas'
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
    setTransform: noop, clearRect: noop, beginPath: noop, moveTo: noop, lineTo: noop, closePath: noop,
    fill() { c.fills.push(c.fillStyle) },
    stroke() { c.strokes++ },
  })
}

describe('raster detail', () => {
  const model = generateSector({ ...base, size: 2 })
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
    expect(a.lots).toBe(model.lots.filter((l) => ['yard', 'plaza', 'green', 'pool', 'parking'].includes(l.kind)).length)
    expect(a.buildings).toBe(model.buildings.filter((b) => !skip.has(b.id)).length)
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
})
