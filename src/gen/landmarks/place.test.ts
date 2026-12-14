import { describe, expect, it } from 'vitest'
import { pointInRings, type Pt } from '../geometry'
import { buildRoadField } from '../streets/field'
import { traceHighway } from '../streets/highway'
import { distToPolyline } from '../geometry'
import { sampleTerrain } from '../hydro/sample'
import { inWater } from '../sector/bridges'
import type { Arcology, SectorParams, Terrain } from '../types'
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
    // ponytail: seed 42 inland 4 km corp 0.85 yields 2 arcologies; 3+ needs a larger sector, asserted on whatever count the seeds give
    for (const o of [{ seed: 42, corpDominance: 0.85 }, { seed: 7, corpDominance: 0.9, size: 6 }, { seed: 11, corpDominance: 0.9, size: 6 }]) {
      const ds = run(mk(o)).out.arcologies.map((a) => a.design)
      expect(new Set(ds).size).toBe(ds.length)
    }
  })
  const cells = () => [42, 7, 1443928265].flatMap((seed) => [2, 4, 6].flatMap((size, c) => [0.85, 0.5, 0.15].map((corp, r) => ({ seed, size, corp, r, c }))))
  it('toggles guarantee a landmark', () => {
    // find an untoggled cell whose count is 0, then the toggle must give exactly 1
    const zero = cells().find(({ seed, size, corp }) => {
      const { out } = run(mk({ seed, size, corpDominance: corp }))
      return out.arcologies.length === 0
    })
    if (zero) {
    const { out } = run(mk({ seed: zero.seed, size: zero.size, corpDominance: zero.corp, arcology: true }))
    expect(out.arcologies.length).toBe(1)
    }
    const zeroM = cells().find(({ seed, size, corp }) => run(mk({ seed, size, corpDominance: corp })).out.megablocks.length === 0)
    if (zeroM) expect(run(mk({ seed: zeroM.seed, size: zeroM.size, corpDominance: zeroM.corp, megablock: true })).out.megablocks.length).toBe(1)
  }, 1_800_000)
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
  it('a sector never repeats a (design, ground) pair', () => {      // T18; runs on placeLandmarks (before any claim), so no fallback arcology appears here
    for (let seed = 1; seed <= 20; seed++) {
      const pairs = run(mk({ seed, arcology: true })).out.arcologies.map((a) => `${a.design}/${a.ground}`); expect(new Set(pairs).size, `seed ${seed}`).toBe(pairs.length)
    }
  }, 600_000)
  it('arcologyGround forces every ground', () => {
    for (let seed = 1; seed <= 10; seed++) for (const a of run(mk({ seed, arcology: true, arcologyGround: 'park' })).out.arcologies) expect(a.ground, `seed ${seed}`).toBe('park')
  })
  it('access follows the ground', () => {
    for (let seed = 1; seed <= 20; seed++) for (const a of run(mk({ seed, arcology: true })).out.arcologies) {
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
  it('square ring has 30 m corners and holds the ground', () => {
    let a: Arcology | undefined
    for (let seed = 1; seed <= 20 && !a; seed++) a = run(mk({ seed, arcology: true })).out.arcologies.find((x) => x.ground === 'square')
    if (!a) return
    const ring = ringRoad(a!)!.points, r = a!.radius
    // the 12-point corner arc has no vertex on the diagonal (11 steps), so the max sits 0.07 m short: tolerance 0.1 m
    expect(Math.abs(Math.max(...ring.map((p) => d(p, a!.center))) - ((r + 30) * Math.SQRT2 + 30))).toBeLessThan(0.1)
    for (const p of a!.plaza) expect(pointInRings(p, [ring])).toBe(true)
  })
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
