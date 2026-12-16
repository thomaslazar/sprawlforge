import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../rng'
import type { District, ParkRegion, Road, ZoneType } from '../types'
import { treeRoads } from './streettrees'

const sq = (x: number, s: number) => [{ x, y: 0 }, { x: x + s, y: 0 }, { x: x + s, y: s }, { x, y: s }]
const dist = (id: string, zone: ZoneType, x: number): District => ({ id, zone, poly: sq(x, 1000) } as unknown as District)
const road = (id: string, cls: Road['class'], x: number, y = 500): Road => ({ id, class: cls, points: [{ x: x + 100, y }, { x: x + 400, y }], width: 10, name: null })
// residential at x 0, industrial at x 1000, corp at x 2000
const ds = [dist('D1', 'residential', 0), dist('D2', 'industrial', 1000), dist('D3', 'corp', 2000)]
const many = (cls: Road['class'], x: number) => Array.from({ length: 40 }, (_, i) => road(`${cls}${x}_${i}`, cls, x, 20 + i * 20))
const run = (rs: Road[], g: number, parks: ParkRegion[] = [], corp = 0) => treeRoads(rs, ds, parks, g, mulberry32(1), corp)

describe('treeRoads', () => {
  it('rolls once for the pieces a wet span splits a road into', () => {
    const rs = Array.from({ length: 40 }, (_, i) => [road(`A${i}-0`, 'arterial', 0, 20 + i * 20), road(`A${i}-1`, 'arterial', 0, 20 + i * 20)]).flat()
    const got = run(rs, 0.5)
    expect(got.size).toBeGreaterThan(0)
    for (let i = 0; i < 40; i++) expect(got.has(`A${i}-0`)).toBe(got.has(`A${i}-1`))
  })
  it('never chooses industrial roads, even at full greenery', () => {
    expect(run([...many('arterial', 1000), ...many('street', 1000)], 1).size).toBe(0)
  })
  it('chooses residential arterials at full greenery', () => {
    expect(run(many('arterial', 0), 1).size).toBeGreaterThan(0)
  })
  it('keeps corp districts bare when corp dominates, not otherwise', () => {
    const rs = many('street', 2000), park = [{ id: 'P', ring: sq(2100, 50), size: 'pocket' } as ParkRegion]
    expect(run(rs, 1, park, 0.9).size).toBe(0)
    expect(run(rs, 1, park, 0.2).size).toBeGreaterThan(0)
  })
  it('chooses every street near a park (a corp street otherwise bare), not far ones', () => {
    const rs = [road('near', 'street', 2000, 500), road('far', 'street', 2000, 900)]
    const park = [{ id: 'P', ring: [{ x: 2150, y: 520 }, { x: 2250, y: 520 }, { x: 2250, y: 560 }, { x: 2150, y: 560 }], size: 'pocket' } as ParkRegion]
    const got = run(rs, 0, park, 0.2)
    expect(got.has('near')).toBe(true)
    expect(got.has('far')).toBe(false)
  })
  it('is deterministic', () => expect([...run(many('street', 0), 0.5)]).toEqual([...run(many('street', 0), 0.5)]))
})
