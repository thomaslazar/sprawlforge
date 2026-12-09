import { describe, expect, it } from 'vitest'
import { ringCentroid, type Pt, type Rect } from '../geometry'
import { ZONE_TYPES, type SectorParams, type Terrain } from '../types'
import type { ShoreType } from '../hydro/types'
import { insideMeander, meanderLoops } from '../hydro/reaches'
import { assignZones, effectiveIrregularity, isShore, zoneWeights } from './zoning'

const rectPoly = (r: Rect): Pt[] => [
  { x: r.x, y: r.y }, { x: r.x + r.w, y: r.y },
  { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h },
]

const params: SectorParams = {
  seed: 42, size: 4, density: 0.5, corpDominance: 0.5, poiDensity: 0.5, irregularity: 0.5,
  landform: 'inland', river: false, lakes: false, islands: false, piers: false, arcology: false, megablock: false, pack: 'generic', theme: 'neon',
}
const rects: Rect[] = Array.from({ length: 12 }, (_, i) => ({
  x: (i % 4) * 1000, y: Math.floor(i / 4) * 1000, w: 900, h: 900,
}))
const polys = rects.map(rectPoly)

const dryTerrain: Terrain = {
  landform: 'inland', river: false, lakes: false, islands: false, bodies: [], reaches: [], shores: [], streams: [],
  metroSeed: 1,
  water: [],
  land: [[[[0, 0], [4000, 0], [4000, 4000], [0, 4000]]]],
}
const eastRing = [[[3000, 0], [4000, 0], [4000, 4000], [3000, 4000], [3000, 0]]] as [number, number][][]
const eastOf = (kind: 'sea' | 'lake', type: ShoreType): Terrain => ({
  landform: kind === 'sea' ? 'coastal' : 'inland', river: false, lakes: kind === 'lake', islands: false, reaches: [], streams: [],
  metroSeed: 1,
  water: [[[[3000, 0], [4000, 0], [4000, 4000], [3000, 4000]]]],
  land: [[[[0, 0], [3000, 0], [3000, 4000], [0, 4000]]]],
  bodies: [{ id: kind === 'sea' ? 'sea' : 'L1', kind, name: 'W', poly: eastRing }],
  shores: [{ id: 'S1', bodyId: kind === 'sea' ? 'sea' : 'L1', line: [{ x: 3000, y: 0 }, { x: 3000, y: 4000 }], type }],
})
const eastWater = eastOf('sea', 'quay')

describe('assignZones', () => {
  it('zone weights follow the style', () => {
    const base = zoneWeights(params, null, 0.5)
    expect(zoneWeights(params, null, 0.2).corp).toBeCloseTo(2 * base.corp)
    expect(zoneWeights(params, null, 0.2).industrial).toBeCloseTo(1.5 * base.industrial)
    for (const i of [0.6, 0.7]) {
      expect(zoneWeights(params, null, i).slum).toBeCloseTo(2 * base.slum)
      expect(zoneWeights(params, null, i).residential).toBeCloseTo(1.5 * base.residential)
    }
  })

  it('is deterministic and assigns valid zones', () => {
    const a = assignZones(polys, params, dryTerrain)
    expect(a).toEqual(assignZones(polys, params, dryTerrain))
    for (const d of a) expect(ZONE_TYPES).toContain(d.zone)
  })
  it('ids follow geometric (y,x) order', () => {
    const shuffled = [...polys].reverse()
    const districts = assignZones(shuffled, params, dryTerrain)
    expect(districts.map((d) => d.id)).toEqual(
      Array.from({ length: 12 }, (_, i) => `D${String(i + 1).padStart(2, '0')}`),
    )
    expect(districts[0].bounds).toEqual(rects[0])
  })
  it('no docks without coast', () => {
    for (const d of assignZones(polys, { ...params, corpDominance: 0 }, dryTerrain)) {
      expect(d.zone).not.toBe('docks')
    }
  })
  it('corp dominance shifts weights', () => {
    expect(zoneWeights({ ...params, corpDominance: 1 }, null, 0.5).corp)
      .toBeGreaterThan(zoneWeights({ ...params, corpDominance: 0 }, null, 0.5).corp)
    expect(zoneWeights({ ...params, corpDominance: 1 }, null, 0.5).slum)
      .toBeLessThan(zoneWeights({ ...params, corpDominance: 0 }, null, 0.5).slum)
  })
  it('no docks anywhere on dry terrain', () => {
    for (const d of assignZones(polys, params, dryTerrain)) expect(d.zone).not.toBe('docks')
  })
  it('docks only appear on shore districts; shore flag set', () => {
    const districts = assignZones(polys, { ...params, corpDominance: 0 }, eastWater)
    for (const d of districts) {
      if (d.zone === 'docks') expect(d.shore).toBe(true)
      const nearWater = d.bounds.x + d.bounds.w > 3000 - 150
      expect(d.shore).toBe(nearWater)
    }
  })

  it('assigns a deterministic irregularity in [0.05, 0.95] biased by zone', () => {
    const polys = Array.from({ length: 30 }, (_, i) =>
      rectPoly({ x: (i % 6) * 700, y: Math.floor(i / 6) * 700, w: 650, h: 650 }))
    const a = assignZones(polys, params, dryTerrain)
    const b = assignZones(polys, params, dryTerrain)
    expect(a).toEqual(b)
    for (const d of a) {
      expect(d.irregularity).toBeGreaterThanOrEqual(0.05)
      expect(d.irregularity).toBeLessThanOrEqual(0.95)
    }
    // field-primary now: irregularity should track the effective field at
    // each district's centroid (zone bias is secondary), not the zone alone —
    // assert correlation instead of a per-zone mean (that's noise-prone once
    // the field dominates)
    const effective = effectiveIrregularity(params)
    const xs = a.map((d) => effective(ringCentroid(d.poly)))
    const ys = a.map((d) => d.irregularity)
    const n = xs.length
    const meanX = xs.reduce((s, v) => s + v, 0) / n
    const meanY = ys.reduce((s, v) => s + v, 0) / n
    let cov = 0, varX = 0, varY = 0
    for (let i = 0; i < n; i++) {
      cov += (xs[i] - meanX) * (ys[i] - meanY)
      varX += (xs[i] - meanX) ** 2
      varY += (ys[i] - meanY) ** 2
    }
    const r = cov / Math.sqrt(varX * varY)
    expect(r).toBeGreaterThan(0.5)
  })

  it('shifts irregularity with the params bias', () => {
    const polys = [rectPoly({ x: 0, y: 0, w: 800, h: 800 })]
    const low = assignZones(polys, { ...params, irregularity: 0 }, dryTerrain)[0]
    const high = assignZones(polys, { ...params, irregularity: 1 }, dryTerrain)[0]
    expect(high.irregularity).toBeGreaterThan(low.irregularity)
  })

  it('keeps bounds as the bbox of poly', () => {
    const poly = [{ x: 10, y: 20 }, { x: 110, y: 20 }, { x: 60, y: 120 }]
    const [d] = assignZones([poly], params, dryTerrain)
    expect(d.poly).toEqual(poly)
    expect(d.bounds).toEqual({ x: 10, y: 20, w: 100, h: 100 })
  })
  it('forced zones win the lottery', () => {
    const base = assignZones(polys, params, dryTerrain)
    const at = (i: number): Pt => ringCentroid(polys[i])
    const forced = assignZones(polys, params, dryTerrain, [
      { at: at(0), zone: 'corp', flag: { arcology: 'A1' } },
      { at: at(5), zone: 'slum', flag: { megablock: 'M1' } },
    ])
    const idOf = (i: number) => base.find((d) => d.poly === polys[i])!.id
    const get = (ds: typeof forced, i: number) => ds.find((d) => d.id === idOf(i))!
    expect(get(forced, 0)).toMatchObject({ zone: 'corp', flags: { arcology: 'A1' } })
    expect(get(forced, 5)).toMatchObject({ zone: 'slum', flags: { megablock: 'M1' } })
    for (const i of [1, 2, 3, 4, 6, 7, 8, 9, 10, 11]) {
      expect(get(forced, i).zone).toBe(get(base, i).zone)
      expect(get(forced, i).flags).toEqual({})
    }
  })

  it('isShore reports the body kind and the shore type; null away from water', () => {
    expect(isShore(polys[3], eastWater)).toEqual({ kind: 'sea', type: 'quay' })
    expect(isShore(polys[0], eastWater)).toBeNull()
    expect(isShore(polys[3], eastOf('lake', 'marsh'))).toEqual({ kind: 'lake', type: 'marsh' })
  })
  it('no docks district faces a lake, whatever its shore type', () => {
    for (const type of ['quay', 'beach', 'marsh'] as const)
      for (let seed = 1; seed <= 25; seed++)
        for (const d of assignZones(polys, { ...params, seed, corpDominance: 0 }, eastOf('lake', type))) expect(d.zone).not.toBe('docks')
  })
  it('docks need a sea or estuary quay: a beach or a marsh gets none, a quay does', () => {
    const docks = (t: Terrain) => [...Array(25).keys()].flatMap((i) => assignZones(polys, { ...params, seed: i + 1, corpDominance: 0 }, t)).filter((d) => d.zone === 'docks').length
    expect(docks(eastOf('sea', 'quay'))).toBeGreaterThan(0)
    expect(docks(eastOf('sea', 'beach'))).toBe(0)
    expect(docks(eastOf('sea', 'marsh'))).toBe(0)
  })
  it('lakeshore leans to residential and corp, marsh keeps the built zones down, the character field shifts the rest', () => {
    const lake = zoneWeights(params, { kind: 'lake', type: 'beach' }, 0.5), plain = zoneWeights(params, null, 0.5)
    expect(lake.residential).toBeGreaterThan(plain.residential)
    expect(lake.corp).toBeGreaterThan(plain.corp)
    expect(lake.industrial).toBeLessThan(plain.industrial)
    const marsh = zoneWeights(params, { kind: 'lake', type: 'marsh' }, 0.5)
    expect(marsh.corp).toBeLessThan(plain.corp)
    expect(marsh.industrial).toBeLessThan(plain.industrial)
    const sea = { kind: 'sea', type: 'quay' } as const
    expect(zoneWeights(params, sea, 0.5, 0.9).corp).toBeGreaterThan(zoneWeights(params, sea, 0.5, 0.1).corp)
    expect(zoneWeights(params, sea, 0.5, 0.9).residential).toBeLessThan(zoneWeights(params, sea, 0.5, 0.1).residential)
  })
  it('a district inside a tight meander leans to green (residential)', () => {
    const w = zoneWeights(params, null, 0.5, 0.5, true), plain = zoneWeights(params, null, 0.5)
    expect(w.residential).toBeGreaterThan(plain.residential)
    expect(w.industrial).toBeLessThan(plain.industrial)
    expect(w.corp).toBeLessThan(plain.corp)
  })
  it('reads the character at the district centroid', () => {
    const t = (c: number): Terrain => ({ ...eastWater, characterAt: () => c })
    const corp = (c: number) => [...Array(40).keys()].flatMap((i) => assignZones(polys, { ...params, seed: i + 1 }, t(c))).filter((d) => d.shore && d.zone === 'corp').length
    expect(corp(1)).toBeGreaterThan(corp(0))
  })
  it('meander loops: a hairpin with a neck under 3 W is a loop, a straight reach is none', () => {
    const out = [...Array(41).keys()].map((i) => ({ x: i * 10, y: 0 })), back = [...out].reverse().map((p) => ({ x: p.x, y: 120 }))
    const turn = [{ x: 400, y: 0 }, { x: 440, y: 60 }, { x: 400, y: 120 }], slice = (centre: Pt[]) => ({ id: 'R1', kind: 'river' as const, order: 1, centre, widthM: centre.map(() => 50), bank: 'marsh' as const })
    const hairpin: Terrain = { ...dryTerrain, reaches: [slice([...out, turn[1], ...back])] }
    expect(meanderLoops(hairpin).length).toBe(1)
    expect(insideMeander(hairpin, { x: 200, y: 60 })).toBe(true)
    expect(insideMeander(hairpin, { x: 200, y: 300 })).toBe(false)
    expect(meanderLoops({ ...dryTerrain, reaches: [slice(out)] })).toEqual([])
    // a district in the loop leans to green: its zone weights are the meander ones
    expect(zoneWeights(params, null, 0.5, 0.5, true).residential).toBeGreaterThan(zoneWeights(params, null, 0.5).residential)
  })
})
