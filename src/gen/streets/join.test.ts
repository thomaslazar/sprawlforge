import { describe, expect, it, vi } from 'vitest'
import { FULL, REF } from '../../test/sector.mjs'
import { sampleTerrain } from '../hydro/sample'
import { OVERSCAN } from '../sector/overscan'
import { traceRoads } from '../sector/streets'
import type { SectorParams } from '../types'
import type { Pt } from '../geometry'
import { distToPolyline } from '../geometry'
import { crossingGuard, joinCurve, joinFreeEnds } from './join'
import { maxBendDeg } from './testutil'
import { MAJOR, RoadIndex } from './trace'
import type { Road, Terrain } from '../types'
import type { ShoreType } from '../hydro/types'
import { shorePromenade } from './promenade'

// a transparent spy: the tracer's promenade call keeps its result, the merges are counted
const merged = vi.hoisted(() => [] as number[])
vi.mock('./promenade', async (orig) => {
  const m = await orig<typeof import('./promenade')>()
  return { ...m, shorePromenade: (...a: Parameters<typeof m.shorePromenade>) => { const out = m.shorePromenade(...a); merged.push(a[0].length - out.length); return out } }
})

describe('joinCurve', () => {
  it('leaves along dir and ends on target', () => {
    const c = joinCurve({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 200, y: 100 }, { x: 1, y: 0 }, () => false)!
    expect(c.at(-1)).toEqual({ x: 200, y: 100 })
    expect(Math.abs(c[0].y / c[0].x)).toBeLessThan(0.2)
    expect(maxBendDeg([{ x: 0, y: 0 }, ...c])).toBeLessThan(15)
  })
  it.each([150, -150])('arrives at 60° to the target road (target y %d)', (y) => {
    const c = joinCurve({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 300, y }, { x: 1, y: 0 }, () => false)!
    const a = c.at(-2)!, b = c.at(-1)!
    expect(Math.abs((Math.atan2(Math.abs(b.y - a.y), b.x - a.x) * 180) / Math.PI - 60)).toBeLessThan(2)
  })
  it('a walker heading into the road more steeply than 60° keeps its heading (a grid T is straight)', () => {
    const c = joinCurve({ x: 0, y: 0 }, { x: 0, y: 1 }, { x: 0, y: 200 }, { x: 1, y: 0 }, () => false)!
    for (const q of c) expect(Math.abs(q.x)).toBeLessThan(1e-9)
  })
  it('a steep heading with the target offset along the road ends on target and bends gently', () => {
    const target = { x: 30, y: 200 }
    const c = joinCurve({ x: 0, y: 0 }, { x: 0, y: 1 }, target, { x: 1, y: 0 }, () => false)!
    expect(c.at(-1)!.x).toBeCloseTo(target.x, 6)
    expect(c.at(-1)!.y).toBeCloseTo(target.y, 6)
    const pts = [{ x: 0, y: 0 }, ...c].filter((q, i, all) => i === 0 || Math.hypot(q.x - all[i - 1].x, q.y - all[i - 1].y) >= 1)
    expect(maxBendDeg(pts)).toBeLessThanOrEqual(15)
  })
  it('a straight connector is sampled along the chord: a 5 m strip rejects a 40 m join', () => {
    const strip = (q: Pt) => q.x > 8 && q.x < 13
    expect(joinCurve({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 40, y: 0 }, { x: 0, y: 1 }, strip)).toBeNull()
    expect(joinCurve({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 40, y: 0 }, { x: 0, y: 1 }, () => false)).toEqual([{ x: 40, y: 0 }])
  })
  it('is null when a sample is rejected', () => {
    expect(joinCurve({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 200, y: 100 }, { x: 1, y: 0 }, (q) => q.x > 100)).toBeNull()
  })
})

const dry = { landform: 'inland', river: false, lakes: false, islands: false, bodies: [], reaches: [], shores: [], streams: [], metroSeed: 1, water: [], land: [] } as Terrain
const lake = { ...dry, water: [[[[600, -100], [700, -100], [700, 600], [600, 600]]]] } as Terrain
const road = (id: string, pts: Pt[]): Road => ({ id, class: 'arterial', points: pts, width: 18, name: null })
const idx = (rs: Road[]) => { const i = new RoadIndex(200); rs.forEach((r) => i.add(r.id, r.points, 'arterial')); return i }
const run = (rs: Road[], t: Terrain = dry) => joinFreeEnds(rs, t, 2000, idx(rs), [], MAJOR.separation)
const line = (x0: number, y0: number, x1: number, y1: number): Pt[] => {
  const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 10)
  return Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / n, y: y0 + ((y1 - y0) * i) / n }))
}
const near = (p: Pt, pts: Pt[]) => Math.min(...pts.map((q) => Math.hypot(p.x - q.x, p.y - q.y)))

describe('crossingGuard', () => {
  // a join from (0,0) heading east to (300,100) on road T; the cubic passes (200,25)
  const guarded = (T: Pt[], R?: Pt[]) => {
    const index = new RoadIndex(200)
    index.add('T', T, 'arterial')
    if (R) index.add('R', R, 'arterial')
    const crosses = crossingGuard(index, { x: 0, y: 0 }, { x: 300, y: 100 }, null, 'T')
    return joinCurve({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 300, y: 100 }, { x: 1, y: 0 }, (q) => crosses(q)) ?? crosses.cut?.pts ?? null
  }
  const straightT = [{ x: 0, y: 100 }, { x: 600, y: 100 }]
  it('a curve crossing a third road steeply (~70°) ends on that road', () => {
    const c = guarded(straightT, [{ x: 200, y: -50 }, { x: 200, y: 80 }])!
    expect(c.at(-1)!.x).toBeCloseTo(200, 6)
    expect(c.at(-1)!.y).toBeGreaterThan(0)
    for (const q of c) expect(q.x).toBeLessThanOrEqual(200 + 1e-9)
  })
  it('a curve crossing a third road at 15° is refused', () => {
    // the curve heads ~20° at (200,25); R runs at 35° through that point
    const a = (35 * Math.PI) / 180
    expect(guarded(straightT, [{ x: 200 - 40 * Math.cos(a), y: 25 - 40 * Math.sin(a) }, { x: 200 + 40 * Math.cos(a), y: 25 + 40 * Math.sin(a) }])).toBeNull()
  })
  it('refuses a curve that crosses its target road before landing on it (the target bends across its path)', () => {
    expect(guarded([{ x: 0, y: 100 }, { x: 150, y: 100 }, { x: 200, y: 20 }, { x: 260, y: 100 }, { x: 600, y: 100 }])).toBeNull()
  })
  it('a straight target still joins', () => {
    expect(guarded([{ x: 0, y: 100 }, { x: 600, y: 100 }])?.at(-1)).toEqual({ x: 300, y: 100 })
  })
})

describe('joinFreeEnds', () => {
  it('a free end curves into the nearest arterial ahead', () => {
    const A = road('A', line(100, 500, 500, 500)), B = road('B', line(800, 300, 800, 900))
    const r = run([A, B])
    expect(r.joined).toBeGreaterThanOrEqual(1)
    const a = r.roads[0].points
    expect(near(a.at(-1)!, B.points)).toBeLessThan(1)
    expect(maxBendDeg(a)).toBeLessThan(15 + 1e-6)
  })
  it('never joins its own road, and never across water', () => {
    // a spiral: the free end (450,450) heads west at its own first leg, 150 m ahead and >30 m from both road ends (the seg.id exclusion and the hairpin check each stop it; the test fails only without both)
    const own = road('A', [...line(300, 300, 300, 700), ...line(300, 700, 700, 700).slice(1), ...line(700, 700, 700, 450).slice(1), ...line(700, 450, 450, 450).slice(1)])
    expect(run([own]).joined).toBe(0)
    const r = run([road('A', line(100, 500, 500, 500)), road('B', line(800, 300, 800, 900))], lake)
    expect(r.joined).toBe(0)
  })
  it('refuses a connector that would turn more than 90°', () => {
    // B along y = 800 from x = 800; A's end (700,600) heads 60° away from B: arriving at 60° the connector turns 120°
    const B = road('B', line(800, 800, 1600, 800))
    // (B's own free west end may join A: only A's end is asserted)
    const away = line(600, 773.2, 700, 600)
    expect(run([road('A', away), B]).roads[0].points).toEqual(away)
    // heading straight at B's line but 330 m short of B's nearest point: arrival = heading, yet the S-bend via the chord turns ~146°
    const short = line(500, 500, 500, 700)
    expect(run([road('A', short), B]).roads[0].points).toEqual(short)
    // heading along B: the connector turns 60°
    const r = run([road('A', line(500, 600, 700, 600)), B])
    expect(near(r.roads[0].points.at(-1)!, B.points)).toBeLessThan(1)
  })
  it('ignores targets outside the heading cone', () => {
    const r = run([road('A', line(800, 500, 1200, 500)), road('B', line(800, 300, 800, 900))])
    expect(r.joined).toBe(0)
    expect(r.roads[0].points).toEqual(line(800, 500, 1200, 500))
  })
  it('a road ending on A stays anchored after A is re-smoothed', () => {
    const A = road('A', [...line(100, 800, 400, 800), ...line(400, 800, 500, 700), ...line(500, 700, 600, 700)])
    const C = road('C', line(400, 800, 400, 2000)) // ends on the window edge
    const B = road('B', line(900, 500, 900, 900))
    const r = run([A, C, B])
    expect(r.joined).toBeGreaterThanOrEqual(1) // B's own free ends may join too once passes repeat
    expect(near(r.roads[0].points.at(-1)!, B.points)).toBeLessThan(1)
    expect(near(C.points[0], r.roads[0].points)).toBeLessThan(6)
  })
  it('a road ending on the fillet leg of A stays anchored after A is re-smoothed', () => {
    const A = road('A', [{ x: 100, y: 800 }, { x: 500, y: 800 }, { x: 500, y: 600 }]) // 90° corner, fillet starts 60 m before it
    const C = road('C', line(480, 800, 480, 1900)) // ends on A's leg, 20 m from the corner
    const B = road('B', line(300, 300, 700, 300))
    const r = run([A, C, B])
    expect(r.joined).toBeGreaterThanOrEqual(1)
    expect(near(r.roads[0].points.at(-1)!, B.points)).toBeLessThan(1)
    expect(distToPolyline(C.points[0], r.roads[0].points)).toBeLessThan(1)
  })
  it('a corner whose fillet moves an end by under 2 m is still smoothed', () => {
    const A = road('A', [{ x: 100, y: 800 }, { x: 500, y: 800 }, { x: 500, y: 600 }])
    const C = road('C', line(450, 800, 450, 1900)) // 50 m before the corner: the 60 m fillet shifts it by ~0.8 m
    const r = run([A, C, road('B', line(300, 300, 700, 300))])
    expect(r.joined).toBeGreaterThanOrEqual(1)
    expect(r.roads[0].points.some((q) => q.x === 500 && q.y === 800)).toBe(false)
    expect(maxBendDeg(r.roads[0].points)).toBeLessThan(15 + 1e-6)
    expect(distToPolyline(C.points[0], r.roads[0].points)).toBeLessThan(6)
  })
})

describe('T ends on the highway', () => {
  const H = { id: 'H', class: 'highway', points: line(1000, 0, 1000, 2000), width: 32, name: null } as Road
  const runH = (rs: Road[]) => { const i = idx(rs); i.add(H.id, H.points, 'highway'); return joinFreeEnds(rs, dry, 2000, i, [], MAJOR.separation) }
  it('a free end past a square crossing is cut at the highway', () => {
    const r = runH([road('A', line(100, 500, 1150, 500))]).roads[0].points // starts 100 m inside the window: the start end is free too, but has no crossing
    expect(r.at(-1)!.x).toBeCloseTo(1000, 6); expect(r[0]).toEqual({ x: 100, y: 500 })
  })
  it('the cut works from the start end too', () => {
    expect(runH([road('A', line(1150, 500, 100, 500))]).roads[0].points[0].x).toBeCloseTo(1000, 6)
  })
  it('a crossing under 45° is not cut', () => {
    const r = runH([road('A', line(500, 100, 1150, 1028))]).roads[0] // 35° to the (vertical) highway; kept part 872 m
    expect(r.points.at(-1)).toEqual({ x: 1150, y: 1028 })
  })
  it('a kept road under 300 m is not cut', () => {
    expect(runH([road('A', line(750, 500, 1150, 500))]).roads[0].points.at(-1)!.x).toBe(1150)
  })
  it('cut at the crossing nearest the end', () => {
    // crosses at y 200 heading east, U-turns east of the highway, crosses back west at y 600, ends at x 850
    const u = road('A', [...line(100, 200, 1300, 200), ...line(1300, 200, 1300, 600).slice(1), ...line(1300, 600, 850, 600).slice(1)])
    const r = runH([u]).roads[0].points
    expect(r.at(-1)!).toMatchObject({ y: 600 }); expect(r.at(-1)!.x).toBeCloseTo(1000, 6)
  })
  it('a tail that meets another arterial is not cut', () => {
    const A = road('A', line(100, 500, 1400, 500)), B = road('B', line(1300, 300, 1300, 700)) // B crosses A's tail past the highway
    expect(runH([A, B]).roads[0].points.at(-1)!.x).toBe(1400)
  })
  it('an end that can join does not become a T', () => {
    const A = road('A', line(100, 500, 1150, 500)), B = road('B', line(1400, 100, 1400, 1900))
    const r = runH([A, B])
    expect(r.joined).toBeGreaterThanOrEqual(1); expect(near(r.roads[0].points.at(-1)!, B.points)).toBeLessThan(1)
  })
})

describe('shorePromenade', () => {
  // two arterials run down x = 1470, 30 m off a shore at x = 1500, 400 m apart along it
  const shoreTerrain = (kind: 'lake' | 'sea' | 'river', type: ShoreType): Terrain => ({
    ...dry, landform: 'inland',
    water: [[[[1500, -10], [2100, -10], [2100, 2010], [1500, 2010], [1500, -10]]]],
    bodies: [{ id: 'B1', kind, name: 'W', poly: [[[1500, -10], [2100, -10], [2100, 2010], [1500, 2010], [1500, -10]]] }],
    shores: [{ id: 'S1', bodyId: 'B1', line: [{ x: 1500, y: -10 }, { x: 1500, y: 2010 }], type }],
  })
  const pair = () => [road('A', line(1470, 0, 1470, 800)), road('B', line(1470, 1200, 1470, 2000))]
  it('an inland map with a lake on a quay stretch gets a promenade between the coast roads', () => {
    const out = shorePromenade(pair(), shoreTerrain('lake', 'quay'), 2000, [])
    expect(out).toHaveLength(1)
    const pts = out[0].points
    expect(pts[0].y).toBeLessThan(100); expect(pts.at(-1)!.y).toBeGreaterThan(1900) // both roads in one
    for (const p of pts) expect(1500 - p.x).toBeGreaterThanOrEqual(14.9)
    for (const p of pts.filter((q) => q.y > 740 && q.y < 1260)) expect(1500 - p.x).toBeLessThanOrEqual(40.1)
  })
  it('a promenade is pulled in to 40 m off the water from roads further out', () => {
    const far = [road('A', line(1430, 0, 1430, 800)), road('B', line(1430, 1200, 1430, 2000))], out = shorePromenade(far, shoreTerrain('lake', 'quay'), 2000, [])
    expect(out).toHaveLength(1)
    const pts = out[0].points, i = pts.findIndex((q, k) => k > 0 && pts[k - 1].y <= 1000 && q.y >= 1000), t = (1000 - pts[i - 1].y) / (pts[i].y - pts[i - 1].y)
    expect(1500 - (pts[i - 1].x + t * (pts[i].x - pts[i - 1].x))).toBeLessThanOrEqual(40.1) // the road runs 70 m off; the walk is drawn in
  })
  it('a beach gets one too, a river quay as well', () => {
    expect(shorePromenade(pair(), shoreTerrain('lake', 'beach'), 2000, [])).toHaveLength(1)
    expect(shorePromenade(pair(), shoreTerrain('river', 'quay'), 2000, [])).toHaveLength(1)
  })
  it('none on a marsh, cliff or rock shore', () => {
    for (const type of ['marsh', 'cliff', 'rock'] as const) expect(shorePromenade(pair(), shoreTerrain('lake', type), 2000, []), type).toHaveLength(2)
  })
  it('a coast-road end 110 m off the shore still joins (the offset tapers in)', () => {
    const far = [road('A', line(1390, 0, 1390, 800)), road('B', line(1390, 1200, 1390, 2000))]
    const out = shorePromenade(far, shoreTerrain('lake', 'quay'), 2000, [])
    expect(out).toHaveLength(1)
    const pts = out[0].points, i = pts.findIndex((q, k) => k > 0 && pts[k - 1].y <= 1000 && q.y >= 1000), t = (1000 - pts[i - 1].y) / (pts[i].y - pts[i - 1].y)
    expect(1500 - (pts[i - 1].x + t * (pts[i].x - pts[i - 1].x))).toBeLessThanOrEqual(40.1)
  })
  // the shore in three contiguous slices (as the hydrography splits it at a type change); the two roads end on the outer ones, 400 m apart
  const sliced = (mid: ShoreType): Terrain => {
    const t = shoreTerrain('sea', 'quay'), at = (y0: number, y1: number, type: ShoreType) => ({ id: `S${y0}`, bodyId: 'B1', line: [{ x: 1500, y: y0 }, { x: 1500, y: y1 }], type })
    return { ...t, shores: [at(-10, 700, 'quay'), at(700, 900, mid), at(900, 2010, 'quay')] }
  }
  const split = () => [road('A', line(1470, 0, 1470, 640)), road('B', line(1470, 960, 1470, 2000))]
  it('a promenade bridges a quay-beach-quay change as one stretch', () => {
    expect(shorePromenade(split(), sliced('beach'), 2000, [])).toHaveLength(1)
  })
  it('but never across a marsh or a cliff', () => {
    for (const m of ['marsh', 'cliff'] as const) expect(shorePromenade(split(), sliced(m), 2000, []), m).toHaveLength(2)
  })
  // generated lakes are mostly marsh shore (a quay or beach lake is rare); a quay-banked river reach (canalised) is the generated case that qualifies
  it.skipIf(!FULL)('a generated map: a quay-banked river gets a promenade (REF.river at seed 2, 3 km)', () => {
    const p = { ...REF.river, seed: 2, size: 3 } as SectorParams, terrain = sampleTerrain(p, OVERSCAN)
    expect(terrain.shores!.some((s) => s.type === 'quay' && terrain.bodies!.some((b) => b.id === s.bodyId && (b.kind === 'river' || b.kind === 'canal' || b.kind === 'lake')))).toBe(true)
    merged.length = 0
    traceRoads(p, terrain, p.size * 1000 + 2 * OVERSCAN)
    expect(merged.reduce((t, n) => t + n, 0)).toBeGreaterThan(0)
  }, 120000)
})
