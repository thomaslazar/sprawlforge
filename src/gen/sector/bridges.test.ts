import { describe, expect, it } from 'vitest'
import type { Road, Terrain } from '../types'
import { RoadIndex } from '../streets/trace'
import { streetWaterAnchor } from './streets'
import { bodyAt } from '../hydro/clip'
import type { Polygon } from '../clip'
import { dryStreetPieces, inWater, joinRiverStubs, markWetSpans, truncateUnlandableRoads, waterIntervals } from './bridges'

// hand terrain: vertical river band x∈[450,550] in a 1000² window
const banded: Terrain = {
  landform: 'inland', river: true, lakes: false, islands: false, metroSeed: 1,
  water: [[[[450, 0], [550, 0], [550, 1000], [450, 1000]]]],
  land: [
    [[[0, 0], [450, 0], [450, 1000], [0, 1000]]],
    [[[550, 0], [1000, 0], [1000, 1000], [550, 1000]]],
  ],
  bodies: [{ id: 'R1', kind: 'river', name: 'R', poly: [[[450, 0], [550, 0], [550, 1000], [450, 1000], [450, 0]]] }],
  reaches: [{ id: 'R1', kind: 'river', order: 1, centre: [{ x: 500, y: -100 }, { x: 500, y: 1100 }], widthM: [100, 100], bank: 'marsh' }],
  shores: [], streams: [],
}
const road = (id: string, cls: Road['class'], y: number): Road => ({
  id, class: cls, points: [{ x: 0, y }, { x: 1000, y }], width: cls === 'street' ? 9 : 18, name: null,
})

describe('inWater / waterIntervals', () => {
  it('inWater tests the water rings', () => {
    expect(inWater(banded, { x: 500, y: 10 })).toBe(true)
    expect(inWater(banded, { x: 100, y: 10 })).toBe(false)
  })
  it('waterIntervals brackets the river with dry-sample bounds', () => {
    const iv = waterIntervals(banded, road('A01', 'arterial', 300).points)
    expect(iv).toHaveLength(1)
    const [t0, t1] = iv[0]
    expect(t0 * 1000).toBeLessThanOrEqual(450)
    expect(t0 * 1000).toBeGreaterThan(430)
    expect(t1 * 1000).toBeGreaterThanOrEqual(550)
    expect(t1 * 1000).toBeLessThan(570)
  })
})

describe('a thin wet span between two probes', () => {
  // 8.5 m wide, a 1000 m road: a 10 m probe grid (…500, 510…) steps over it
  const thin: Terrain = { ...banded, water: [[[[501, 0], [509.5, 0], [509.5, 1000], [501, 1000]]]] }
  it('waterIntervals finds it', () => expect(waterIntervals(thin, road('A01', 'arterial', 300).points)).toHaveLength(1))
  it('a street is cut at the waterline, not left wet', () => {
    const out = dryStreetPieces([road('S1', 'street', 300)], thin)
    expect(out).toHaveLength(2)
    for (const r of out) for (const q of r.points) expect(inWater(thin, q)).toBe(false)
    expect(out[0].points.at(-1)!.x).toBeGreaterThan(498)
    expect(out[0].points).toHaveLength(2) // vertices kept, none doubled
  })
})

describe('markWetSpans', () => {
  it('splits a river-crossing road into dry-wet-dry with the wet piece bridged', () => {
    const out = markWetSpans([road('A01', 'arterial', 300)], banded)
    expect(out.map((r) => r.id)).toEqual(['A01-1', 'A01-b1', 'A01-2'])
    expect(out.map((r) => !!r.bridge)).toEqual([false, true, false])
    const wet = out[1]
    const xs = wet.points.map((p) => p.x)
    expect(Math.min(...xs)).toBeLessThan(450)
    expect(Math.max(...xs)).toBeGreaterThan(550)
    // landings stay on dry land
    expect(inWater(banded, wet.points[0])).toBe(false)
    expect(inWater(banded, wet.points[wet.points.length - 1])).toBe(false)
  })
  it('a fully dry road is returned unchanged (same object)', () => {
    const r = road('A02', 'arterial', 300)
    const dry: Terrain = { ...banded, water: [[[[700, 0], [750, 0], [750, 100], [700, 100]]]] }
    expect(markWetSpans([r], dry)[0]).toBe(r)
    expect(markWetSpans([r], { ...banded, water: [] })[0]).toBe(r)
  })
  it('a road ending in water gets a wet piece reaching its end', () => {
    const out = markWetSpans([road('H1', 'highway', 300)], edgeWater)
    expect(out.map((r) => !!r.bridge)).toEqual([false, true])
    const wet = out[1]
    expect(wet.points[wet.points.length - 1]).toEqual({ x: 1000, y: 300 })
  })
})

// hand terrain: water fills the map's right edge and keeps going past it —
// a road that enters here never re-emerges onto land before the map bound,
// so any "landing" beyond the water's start is still in open water (the
// coastal/diagonal-corner case from the bug report, simplified to a band).
const edgeWater: Terrain = {
  landform: 'coastal', river: false, lakes: false, islands: false, bodies: [], reaches: [], shores: [], streams: [],
  metroSeed: 1,
  water: [[[[805, 0], [1500, 0], [1500, 1000], [805, 1000]]]],
  land: [[[[0, 0], [805, 0], [805, 1000], [0, 1000]]]],
}

// hand terrain: a diagonal water "finger" whose shoreline (long edges) runs
// at 60° to the x-axis. A road crossing nearly parallel to that shoreline
// travels a long diagonal path through the water (not an honest crossing);
// one crossing it near-perpendicular makes a short, honest crossing.
const shoreAngle = (60 * Math.PI) / 180
const shoreDir = { x: Math.cos(shoreAngle), y: Math.sin(shoreAngle) }
const shoreNormal = { x: -shoreDir.y, y: shoreDir.x }
const fingerCenter = { x: 500, y: 500 }
const fingerHalfWidth = 20
const fingerHalfLen = 1000
const fingerCorner = (alongSign: number, acrossSign: number): [number, number] => [
  fingerCenter.x + shoreDir.x * fingerHalfLen * alongSign + shoreNormal.x * fingerHalfWidth * acrossSign,
  fingerCenter.y + shoreDir.y * fingerHalfLen * alongSign + shoreNormal.y * fingerHalfWidth * acrossSign,
]
const diagonalFinger: Terrain = {
  landform: 'coastal', river: false, lakes: false, islands: false, bodies: [], reaches: [], shores: [], streams: [], metroSeed: 1,
  water: [[[fingerCorner(1, 1), fingerCorner(1, -1), fingerCorner(-1, -1), fingerCorner(-1, 1)]]],
  land: [[[[0, 0], [1000, 0], [1000, 1000], [0, 1000]]]], // placeholder — bridges.ts never reads terrain.land
}
const diagRoad = (id: string, angleDeg: number): Road => {
  const rad = (angleDeg * Math.PI) / 180
  const dir = { x: Math.cos(rad), y: Math.sin(rad) }
  return {
    id,
    class: 'arterial',
    points: [
      { x: fingerCenter.x - dir.x * 700, y: fingerCenter.y - dir.y * 700 },
      { x: fingerCenter.x + dir.x * 700, y: fingerCenter.y + dir.y * 700 },
    ],
    width: 18,
    name: null,
  }
}

describe('truncateUnlandableRoads', () => {
  it('rejects a crossing nearly parallel to the coast (15° off shoreline): road truncated', () => {
    const truncated = truncateUnlandableRoads([diagRoad('A01', 45)], diagonalFinger)
    expect(truncated.length).toBe(2)
    for (const r of truncated) for (const p of r.points) expect(inWater(diagonalFinger, p)).toBe(false)
  })
  it('keeps a crossing perpendicular to the coast (90° off shoreline) untouched', () => {
    const r = diagRoad('A02', -30)
    expect(truncateUnlandableRoads([r], diagonalFinger)).toEqual([r])
  })
  it('cuts a host whose landing is still in open water at the waterline', () => {
    const truncated = truncateUnlandableRoads([road('A01', 'arterial', 300)], edgeWater)
    expect(truncated.length).toBe(1)
    for (const r of truncated) for (const p of r.points) expect(inWater(edgeWater, p)).toBe(false)
  })
  it('leaves a bridgeable river crossing untouched', () => {
    const r = road('A01', 'arterial', 300)
    expect(truncateUnlandableRoads([r], banded)).toEqual([r])
  })
})

describe('joinRiverStubs', () => {
  const stub = (id: string, pts: Array<[number, number]>, cls: Road['class'] = 'arterial'): Road =>
    ({ id, class: cls, points: pts.map(([x, y]) => ({ x, y })), width: 18, name: null })
  const indexOf = (rs: Road[]) => { const i = new RoadIndex(200); rs.forEach((r) => i.add(r.id, r.points, r.class)); return i }
  const A = stub('A001', [[100, 500], [440, 500]])
  const B = stub('A002', [[560, 500], [900, 500]])

  it('joins two facing stubs across the river into one road', () => {
    const roads = [A, B]
    const out = joinRiverStubs(roads, banded, 1000, indexOf(roads))
    expect(out.map((r) => r.id)).toEqual(['A001'])
    expect(out[0].points).toEqual([...A.points, ...B.points])
  })
  it('joins across the river when the highway runs along the far bank, crossed square', () => {
    const hw = stub('H1', [[580, 0], [580, 1000]], 'highway')
    expect(joinRiverStubs([A, B], banded, 1000, indexOf([A, B, hw])).map((r) => r.id)).toEqual(['A001'])   // today: 2 roads
  })
  it('does not join when a highway runs along the water between them', () => {
    const hw = stub('H1', [[500, 0], [500, 1000]], 'highway')
    const roads = [A, B]
    const out = joinRiverStubs(roads, banded, 1000, indexOf([...roads, hw]))
    expect(out).toHaveLength(2)
  })
  it('does not join stubs whose heading is 70 degrees off the span', () => {
    const t = (70 * Math.PI) / 180
    const bent = stub('A003', [[440 - 100 * Math.cos(t), 500 - 100 * Math.sin(t)], [440, 500]])
    const roads = [bent, B]
    expect(joinRiverStubs(roads, banded, 1000, indexOf(roads))).toHaveLength(2)
  })
  it('does not join across more than 550 m', () => {
    const wide: Terrain = { ...banded, water: [[[[200, 0], [800, 0], [800, 1000], [200, 1000]]]] }
    const l = stub('A001', [[50, 500], [190, 500]]), r = stub('A002', [[810, 500], [950, 500]])
    expect(joinRiverStubs([l, r], wide, 1000, indexOf([l, r]))).toHaveLength(2)
  })
  it('joins a road given end-first (reversed orientation)', () => {
    const rev = stub('A002', [[900, 500], [560, 500]])
    const roads = [A, rev]
    const out = joinRiverStubs(roads, banded, 1000, indexOf(roads))
    expect(out.map((r) => r.id)).toEqual(['A001'])
    expect(out[0].points).toEqual([...A.points, ...rev.points.slice().reverse()])
  })
  it('chains A|river|B|river|C into one road when B joins on both ends', () => {
    const two: Terrain = {
      ...banded,
      water: [[[[450, 0], [550, 0], [550, 1000], [450, 1000]]], [[[950, 0], [1050, 0], [1050, 1000], [950, 1000]]]],
      reaches: [
        banded.reaches![0],
        { id: 'R2', kind: 'river', order: 1, centre: [{ x: 1000, y: -100 }, { x: 1000, y: 1100 }], widthM: [100, 100], bank: 'marsh' },
      ],
    }
    const b = stub('A002', [[560, 500], [940, 500]]), c = stub('A003', [[1060, 500], [1400, 500]])
    const roads = [A, b, c]
    const out = joinRiverStubs(roads, two, 2000, indexOf(roads))
    expect(out.map((r) => r.id)).toEqual(['A001'])
    expect(out[0].points).toEqual([...A.points, ...b.points, ...c.points])
  })
  it('joins only stubs at matching stations along the reach (|ds| <= width)', () => {
    const near = stub('A002', [[560, 560], [900, 560]]) // 60 m down the reach, width 100
    const far = stub('A003', [[560, 700], [900, 700]]) // 200 m down
    expect(joinRiverStubs([A, near], banded, 1000, indexOf([A, near]))).toHaveLength(1)
    expect(joinRiverStubs([A, far], banded, 1000, indexOf([A, far]))).toHaveLength(2)
  })
  it('lays no bridge within 2 widths of a confluence', () => {
    // a tributary ends on the main stem at y=500: stubs facing each other there stay apart, 300 m down they join
    const trib = { id: 'R3', kind: 'river' as const, order: 1, centre: [{ x: 500, y: 500 }, { x: 900, y: 500 }], widthM: [40, 40], bank: 'marsh' as const }
    const t: Terrain = { ...banded, reaches: [...banded.reaches!, trib] }
    const lo = (y: number) => [stub('A001', [[100, y], [440, y]]), stub('A002', [[560, y], [900, y]])]
    expect(joinRiverStubs(lo(560), t, 1000, indexOf(lo(560)))).toHaveLength(2)
    expect(joinRiverStubs(lo(800), t, 1000, indexOf(lo(800)))).toHaveLength(1)
  })
  it('returns the same array when there is no river', () => {
    const roads = [A, B]
    expect(joinRiverStubs(roads, { ...banded, reaches: [] }, 1000, indexOf(roads))).toBe(roads)
  })
})

describe('joinRiverStubs across two reaches', () => {
  const stub = (id: string, pts: Array<[number, number]>): Road => ({ id, class: 'arterial', points: pts.map(([x, y]) => ({ x, y })), width: 18, name: null })
  const indexOf = (rs: Road[]) => { const i = new RoadIndex(200); rs.forEach((r) => i.add(r.id, r.points, r.class)); return i }
  it('judges every crossed reach: a stream-kind slice never stands in for the river, a mismatched second reach refuses', () => {
    const stream = { id: 'S1', kind: 'stream' as const, order: 1, centre: [{ x: 300, y: 0 }, { x: 300, y: 1000 }], widthM: [4, 4], bank: 'marsh' as const }
    const skew = { id: 'R9', kind: 'river' as const, order: 1, centre: [{ x: 400, y: 400 }, { x: 600, y: 600 }], widthM: [20, 20], bank: 'marsh' as const }
    const A = stub('A001', [[100, 500], [440, 500]]), B = stub('A002', [[560, 500], [900, 500]])
    expect(joinRiverStubs([A, B], { ...banded, reaches: [stream, ...banded.reaches!] }, 1000, indexOf([A, B]))).toHaveLength(1)
    expect(joinRiverStubs([A, B], { ...banded, reaches: [...banded.reaches!, skew] }, 1000, indexOf([A, B]))).toHaveLength(2)
  })
})

describe('streetWaterAnchor', () => {
  it('refuses a lake touching the window edge (a cut lake is still a lake)', () => {
    const t: Terrain = { ...banded, bodies: [{ id: 'L1', kind: 'lake', name: 'L', poly: [[[800, 400], [1000, 400], [1000, 600], [800, 600], [800, 400]]] }], reaches: [] }
    expect(streetWaterAnchor(t)({ x: 795, y: 500 }, 300)).toBe(false)
    expect(streetWaterAnchor({ ...t, bodies: [{ ...t.bodies![0], kind: 'river' }] })({ x: 795, y: 500 }, 300)).toBe(true)
  })
})

describe('bodyAt', () => {
  const lakeT = (poly: Polygon): Terrain => ({ ...banded, bodies: [{ id: 'L1', kind: 'lake', name: 'L', poly }], reaches: [] })
  it('classes a point inside, and one on the shore, by the body kind', () => {
    const t = lakeT([[[400, 400], [600, 400], [600, 600], [400, 600], [400, 400]]])
    expect(bodyAt(t, { x: 500, y: 500 })?.kind).toBe('lake')
    expect(bodyAt(t, { x: 500, y: 399 })?.kind).toBe('lake') // 1 m outside
    expect(bodyAt(t, { x: 500, y: 390 })).toBeNull()
  })
  it('classes a lake cut by the window edge as lake', () => {
    const t = lakeT([[[800, 400], [1000, 400], [1000, 600], [800, 600], [800, 400]]]) // window ends at x=1000
    expect(bodyAt(t, { x: 1000, y: 500 })?.kind).toBe('lake')
    expect(bodyAt(t, { x: 799, y: 500 })?.kind).toBe('lake')
  })
  it('no bodies means no body', () => {
    expect(bodyAt({ ...banded, bodies: [] }, { x: 500, y: 500 })).toBeNull()
  })
})
