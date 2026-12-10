import { describe, expect, it } from 'vitest'
import { FULL } from '../../test/sector.mjs'
import type { SectorParams } from '../types'
import { buildElevation } from './elevation'
import { resolveTerrain, waterParamsFor } from './tags'
import { N, type CoastClass, type MetroWaterParams } from './types'

const SEA: MetroWaterParams = { sea: true, inflows: 1, lakeBias: 0.15, islandBias: 0.1 }
const DRY: MetroWaterParams = { ...SEA, sea: false }
const auto = (seed: number) => ({ seed, landform: 'auto', river: false, lakes: false, islands: false }) as SectorParams

describe('resolveTerrain (pinned from the v18 function before the move)', () => {
  it.each([
    [0, { landform: 'coastal', river: true, lakes: false, islands: true }],
    [1, { landform: 'coastal', river: false, lakes: false, islands: true }],
    [42, { landform: 'coastal', river: true, lakes: false, islands: true }],
    [4294967295, { landform: 'bay', river: false, lakes: true, islands: true }],
  ])('seed %i', (seed, want) => expect(resolveTerrain(auto(seed))).toEqual(want))
})

describe('waterParamsFor', () => {
  it('maps tags per spec 3.5', () => {
    expect(waterParamsFor({ landform: 'inland', river: false, lakes: false, islands: false }, 1)).toEqual({ sea: false, inflows: 0, lakeBias: 0.15, islandBias: 0.1 })
    const w = waterParamsFor({ landform: 'bay', river: true, lakes: true, islands: true }, 1)
    expect(w).toMatchObject({ sea: true, lakeBias: 0.7, islandBias: 0.6 })
    expect([1, 2, 3]).toContain(w.inflows)
  })
})

const border = (h: Float64Array, side: 'x0' | 'x1' | 'y0' | 'y1') =>
  Array.from({ length: N }, (_, k) => (side === 'x0' ? h[k * N] : side === 'x1' ? h[k * N + N - 1] : side === 'y0' ? h[k] : h[(N - 1) * N + k]))

describe('buildElevation', () => {
  it('is deterministic', () => {
    const strip = ({ coveAtPt: _c, natural: _n, ...e }: ReturnType<typeof buildElevation>) => e // closures compare by identity
    expect(strip(buildElevation(1, SEA))).toEqual(strip(buildElevation(1, SEA)))
    const a = buildElevation(2, { ...SEA, cove: 2000 }), b = buildElevation(2, { ...SEA, cove: 2000 }), pt = { x: 15000, y: 15000 }
    expect(strip(a)).toEqual(strip(b)); expect(a.coveAtPt!(pt)).toEqual(b.coveAtPt!(pt))
  })
  it('sea side below 0, opposite side above 0', () => {
    for (const seed of FULL ? Array.from({ length: 30 }, (_, i) => i + 1) : Array.from({ length: 20 }, (_, i) => i + 1)) {
      const { h, seaDir } = buildElevation(seed, SEA)
      const [d, o] = seaDir!.x ? (seaDir!.x > 0 ? ['x1', 'x0'] : ['x0', 'x1']) : seaDir!.y > 0 ? ['y1', 'y0'] : ['y0', 'y1']
      expect(Math.max(...border(h, d as 'x0'))).toBeLessThan(0)
      expect(Math.min(...border(h, o as 'x0'))).toBeGreaterThan(0)
    }
  })
  it('without sea no border cell is below 0', () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const { h, coastClass, seaDir } = buildElevation(seed, DRY)
      expect(coastClass).toBe('none'); expect(seaDir).toBeNull()
      for (const s of ['x0', 'x1', 'y0', 'y1'] as const) expect(Math.min(...border(h, s))).toBeGreaterThanOrEqual(0)
    }
  })
  it.skipIf(!FULL)('every coast class appears >= 10 times over seeds 1..100', () => {
    const n: Partial<Record<CoastClass, number>> = {}
    for (let s = 1; s <= 100; s++) { const c = buildElevation(s, SEA).coastClass; n[c] = (n[c] ?? 0) + 1 }
    for (const c of ['shelf', 'bight', 'headland', 'estuary', 'sound'] as const) expect(n[c] ?? 0).toBeGreaterThanOrEqual(10)
  })
  it.skipIf(!FULL)('every bay type of spec 9.4 appears >= 3 times over seeds 1..100', () => {
    const n: Record<string, number> = {}
    for (let s = 1; s <= 100; s++) { const t = buildElevation(s, { ...SEA, cove: 2000 }).bayType!; n[t] = (n[t] ?? 0) + 1 }
    for (const t of ['ria', 'funnel', 'bight', 'harbour', 'lagoon']) expect(n[t] ?? 0, t).toBeGreaterThanOrEqual(3)
  })
})
