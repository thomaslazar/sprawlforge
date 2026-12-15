import { describe, expect, it } from 'vitest'
import { type Pt } from '../geometry'
import { buildRoadField } from '../streets/field'
import { traceHighway } from '../streets/highway'
import { distToPolyline } from '../geometry'
import { sampleTerrain } from '../hydro/sample'
import { inWater } from '../sector/bridges'
import type { SectorParams, Terrain } from '../types'
import { placeLandmarks, ringRoad, shoreClearM } from './place'

const mk = (o: Partial<SectorParams> = {}): SectorParams => ({
  seed: 42, size: 4, density: 0.5, corpDominance: 0.5, poiDensity: 0.5, irregularity: 0.5,
  landform: 'inland', river: false, lakes: false, islands: false, piers: false, arcology: false, megablock: false, pack: 'generic', theme: 'neon', ...o,
})
const run = (p: SectorParams, withHighway = true) => {
  const sizeM = p.size * 1000
  const terrain = sampleTerrain(p)
  const hw = traceHighway(p, terrain, sizeM).road
  const field = buildRoadField(p, terrain, sizeM)
  return { terrain, hw, sizeM, out: placeLandmarks(p, terrain, sizeM, withHighway ? hw : undefined, field) }
}
const d = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y)

describe('placeLandmarks', () => {
  it('is deterministic', () => {
    expect(run(mk()).out).toEqual(run(mk()).out)
  })
  it('designs do not repeat within a sector', () => {
    for (const o of [{ seed: 42, corpDominance: 0.85 }, { seed: 7, corpDominance: 0.9, size: 6 }, { seed: 11, corpDominance: 0.9, size: 6 }]) {
      const ds = run(mk(o)).out.arcologies.map((a) => a.design)
      expect(new Set(ds).size).toBe(ds.length)
    }
  })
  it('toggles guarantee a landmark', () => {
    for (const [seed, size] of [[42, 2], [7, 4], [99, 6]]) {
      const { out } = run(mk({ seed, size, corpDominance: 0.15, arcology: true, megablock: true }))
      expect(out.arcologies.length, `arcology ${seed}/${size}`).toBeGreaterThanOrEqual(1)
      expect(out.megablocks.length, `megablock ${seed}/${size}`).toBeGreaterThanOrEqual(1)
    }
  }, 600_000)
  it('a 2 km sector has at most one of each', () => {
    for (const c of [0.85, 0.5, 0.15]) {
      const { out } = run(mk({ size: 2, corpDominance: c }))
      expect(out.arcologies.length).toBeLessThanOrEqual(1)
      expect(out.megablocks.length).toBeLessThanOrEqual(1)
    }
  })
  it('landmarks keep their distances', () => {
    for (const seed of [42, 7, 99]) {
      const p = mk({ seed, landform: 'coastal', river: true, corpDominance: 0.5, arcology: true, megablock: true })
      const { out, terrain, hw } = run(p)
      const water = terrain.water.flatMap((poly) => poly.flatMap((r) => {
        const l = r.map(([x, y]) => ({ x, y })); return [[...l, l[0]]]
      }))
      const centres = [...out.arcologies, ...out.megablocks].map((l) => l.center)
      for (const c of centres) {
        for (const line of water) expect(distToPolyline(c, line)).toBeGreaterThanOrEqual(200)
        if (hw.points.length > 1) expect(distToPolyline(c, hw.points)).toBeGreaterThanOrEqual(250)
      }
      for (const a of out.arcologies) {
        for (const b of out.arcologies) if (a !== b) expect(d(a.center, b.center)).toBeGreaterThanOrEqual(900)
        for (const m of out.megablocks) expect(d(a.center, m.center)).toBeGreaterThanOrEqual(700)
      }
      for (const a of out.megablocks) for (const b of out.megablocks) if (a !== b) expect(d(a.center, b.center)).toBeGreaterThanOrEqual(700)
    }
  })
  it('ring roads and cores stay on land and off the highway', () => {
    for (const seed of [42, 7, 99]) for (const corpDominance of [0.85, 0.5, 0.15]) {
      const { out, terrain, hw } = run(mk({ seed, landform: 'coastal', river: true, corpDominance }))
      const pts = [...out.arcologies.flatMap((a) => ringRoad(a)?.points ?? []), ...out.megablocks.flatMap((m) => m.core)]
      for (const p of pts) {
        expect(inWater(terrain, p)).toBe(false)
        if (hw && hw.points.length > 1) expect(distToPolyline(p, hw.points)).toBeGreaterThanOrEqual(100)
      }
    }
  }, 90000)
  it('works without a highway', () => {
    expect(() => run(mk(), false)).not.toThrow()
  })
  it('no candidate -> zero landmarks, no throw', () => {
    const p = mk({ corpDominance: 0.5 })
    const terrain: Terrain = {
      landform: 'coastal', river: false, lakes: false, islands: false, bodies: [], reaches: [], shores: [], streams: [], metroSeed: 1,
      land: [[[[0, 0], [200, 0], [200, 200], [0, 200]]]],
      water: [[[[0, 0], [4000, 0], [4000, 4000], [0, 4000]]]],
    }
    const field = buildRoadField(p, terrain, 4000)
    expect(placeLandmarks(p, terrain, 4000, undefined, field)).toEqual({ arcologies: [], megablocks: [] })
  })
})

describe('arcology grounds', () => {
  const arcRuns = new Map<number, ReturnType<typeof run>>() // the next two tests share one placement per seed
  const arcRun = (seed: number) => arcRuns.get(seed) ?? arcRuns.set(seed, run(mk({ seed, arcology: true }))).get(seed)!
  it('a sector never repeats a (design, ground) pair', () => {      // T18; runs on placeLandmarks (before any claim), so no fallback arcology appears here
    for (let seed = 1; seed <= 8; seed++) {
      const pairs = arcRun(seed).out.arcologies.map((a) => `${a.design}/${a.ground}`); expect(new Set(pairs).size, `seed ${seed}`).toBe(pairs.length)
    }
  }, 600_000)
  it('arcologyGround forces every ground', () => {
    for (let seed = 1; seed <= 4; seed++) for (const a of run(mk({ seed, arcology: true, arcologyGround: 'park' })).out.arcologies) expect(a.ground, `seed ${seed}`).toBe('park')
  })
  it('access follows the ground', () => {
    for (let seed = 1; seed <= 8; seed++) for (const a of arcRun(seed).out.arcologies) {
      if (a.ground === 'square') {
        expect(a.access).toBe('ring'); expect(a.ringShape).toBe('square'); expect(a.side).toBeUndefined()
        const sh = Math.min(0.25 * a.radius, 30), dx = a.towerAt.x - a.center.x, dy = a.towerAt.y - a.center.y
        expect(Math.abs(Math.abs(dx * Math.cos(a.angle) + dy * Math.sin(a.angle)) - sh)).toBeLessThan(0.01); expect(Math.abs(-dx * Math.sin(a.angle) + dy * Math.cos(a.angle))).toBeLessThan(0.01)
        expect(a.plaza).toHaveLength(4); for (const p of a.plaza) expect(Math.abs(d(p, a.center) - (a.radius + 40) * Math.SQRT2)).toBeLessThan(0.01)
      } else expect(a.towerAt).toEqual(a.center)
      if (a.ground === 'district' || a.ground === 'park') { expect(a.access).toBe('embedded'); expect(a.ringShape).toBeUndefined() }
      if (a.ground === 'round' && a.access === 'ring') expect(['circle', 'octagon']).toContain(a.ringShape)
    }
  }, 1_800_000)
})

describe('typed shores', () => {
  it('landmarks keep more room from a marsh than from a quay', () => {
    expect(shoreClearM('quay')).toBeLessThan(shoreClearM('cliff'))
    expect(shoreClearM('marsh')).toBeGreaterThan(shoreClearM('cliff'))
    expect(shoreClearM(undefined)).toBe(shoreClearM('cliff'))
  })
  it('the river slice shim is gone from the source', () => {
    const name = 'river' + 'Slice', files = import.meta.glob('/src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
    expect(Object.keys(files).length).toBeGreaterThan(100)
    const hits = Object.keys(files).filter((f) => files[f].includes(name))
    expect(hits).toEqual([])
  })
})
