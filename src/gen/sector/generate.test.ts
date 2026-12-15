import { wideReaches } from '../hydro/reaches'
import { REF, sector } from '../../test/sector.mjs'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { pointInRings, polylineLength, ringArea, ringCentroid, type Pt } from '../geometry'
import { GENERATOR_VERSION, type Block, type District, type Road, type SectorParams } from '../types'
import { distToPolyline } from '../geometry'
import { RoadIndex } from '../streets/trace'
import { traceRoads } from './streets'
import { RING_ID_PREFIX, ringRoad } from '../landmarks/place'
import { inWater } from './bridges'
import { bodyAt } from '../hydro/clip'
import { closeRuns } from '../streets/cleanup'
import { cutNestedBlocks, deriveDistricts, frontageOf, generateSector, toBlocks, touchesCore } from './generate'
import { intersection } from '../clip'
import { SYMBOL_LAND_M } from '../hydro/symbols'
import { SHORE_GAP_M } from './shoreclear'

// full pipeline is ~3-10 s per 4 km generation (tracing + land clipping dominate)
vi.setConfig({ testTimeout: 90000 })

const base: SectorParams = {
  seed: 42, size: 4, density: 0.5, corpDominance: 0.5, poiDensity: 0.5, irregularity: 0.5,
  landform: 'inland', river: false, lakes: false, islands: false, piers: false, arcology: false, megablock: false, pack: 'generic', theme: 'neon',
}

describe('generateSector', () => {
  it('meta carries seed, version and size in meters', () => {
    const m = sector(base)
    expect(m.meta).toMatchObject({ seed: 42, generatorVersion: GENERATOR_VERSION, sizeM: 4000 })
    expect(m.meta.params).toEqual(base)
    expect(typeof m.meta.metroSeed).toBe('number')
  })
  it('samples terrain and exposes its landform', () => {
    const m = sector(base)
    expect(m.terrain.landform).toBe('inland')
    expect(m.meta.metroSeed).toBe(m.terrain.metroSeed)
  })
  it('shadowrunish pack changes names but not geometry', () => {
    const a = sector(REF.small)
    const b = sector({ ...REF.small, pack: 'shadowrunish' })
    expect(a.blocks).toEqual(b.blocks)
    expect(a.buildings).toEqual(b.buildings)
    expect(a.districts.map((d) => d.bounds)).toEqual(b.districts.map((d) => d.bounds))
  })
  it('every in-window reach centre point lies in the water (within 1 m)', () => {
    for (const p of [REF.river, REF.water]) {
      const m = sector(p), sizeM = p.size * 1000, rings = m.terrain.water.flatMap((poly) => poly.map((r) => r.map(([x, y]) => ({ x, y }))))
      const pts = wideReaches(m.terrain).flatMap((r) => r.centre).filter((q) => q.x >= 0 && q.x <= sizeM && q.y >= 0 && q.y <= sizeM)
      const dry = pts.filter((q) => !m.terrain.water.some((poly) => pointInRings(q, poly.map((r) => r.map(([x, y]) => ({ x, y }))))) && rings.every((r) => distToPolyline(q, [...r, r[0]]) > 1))
      expect(dry).toEqual([])
    }
  })
})

const block = (id: string, districtId: string, rect: { x: number; y: number; w: number; h: number }): Block => {
  const poly = [
    { x: rect.x, y: rect.y }, { x: rect.x + rect.w, y: rect.y },
    { x: rect.x + rect.w, y: rect.y + rect.h }, { x: rect.x, y: rect.y + rect.h },
  ]
  return { id, districtId, poly, footprint: poly, style: 'rows', alleys: [], flags: {} }
}
const district = (id: string, bounds: { x: number; y: number; w: number; h: number }): District => ({
  id, zone: 'corp', name: 'X', bounds,
  poly: [
    { x: bounds.x, y: bounds.y }, { x: bounds.x + bounds.w, y: bounds.y },
    { x: bounds.x + bounds.w, y: bounds.y + bounds.h }, { x: bounds.x, y: bounds.y + bounds.h },
  ],
  irregularity: 0.5, shore: false,
  labelAt: { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 },
  flags: {},
})


describe('toBlocks', () => {
  const sq = (x0: number, y0: number, x1: number, y1: number): Pt[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]
  it('a block touching a district only along an edge midpoint goes to that district', () => {
    const d = (id: string, poly: Pt[]) => ({ id, poly }) as unknown as District
    const districts = [d('D01', sq(200, 200, 300, 300)), d('D02', sq(40, -10, 60, 10))]
    const ring = sq(0, 0, 100, 100) // centroid and all four corners outside every district; the top edge midpoint (50, 0) is inside D02
    const blocks = toBlocks([{ poly: ring, footprint: ring }] as unknown as Parameters<typeof toBlocks>[0], districts)
    expect(blocks.map((b) => b.districtId)).toEqual(['D02'])
  })
})

describe('nested blocks', () => {
  const sq = (x0: number, y0: number, x1: number, y1: number): Pt[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]
  const blk = (id: string, fp: Pt[]) => ({ id, districtId: 'D01', poly: fp, footprint: fp, style: 'rows', alleys: [], flags: {} }) as Block
  const lap = (a: Pt[], b: Pt[]) => intersection([a.map((p) => [p.x, p.y] as [number, number])], [b.map((p) => [p.x, p.y] as [number, number])]).reduce((t, pg) => t + Math.abs(ringArea(pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0)
  it('blocks: a face covering other faces loses them; one made of them all goes', () => {
    const out = cutNestedBlocks([blk('B1', sq(0, 0, 200, 100)), blk('B2', sq(0, 0, 100, 100)), blk('B3', sq(100, 0, 200, 100))])
    expect(out.map((b) => b.id)).toEqual(['B2', 'B3'])
    const half = cutNestedBlocks([blk('B1', sq(0, 0, 200, 100)), blk('B2', sq(0, 0, 100, 100))])
    expect(half.map((b) => b.id)).toEqual(['B1', 'B2']); expect(Math.abs(ringArea(half[0].footprint))).toBeCloseTo(10000, 0); expect(lap(half[0].footprint, half[1].footprint)).toBeLessThan(1)
  })
  it('blocks: a block wholly inside another (a hole) goes, the outer keeps its ring', () => {
    const out = cutNestedBlocks([blk('B1', sq(0, 0, 200, 200)), blk('B2', sq(50, 50, 100, 100))])
    expect(out.map((b) => b.id)).toEqual(['B1']); expect(Math.abs(ringArea(out[0].footprint))).toBeCloseTo(40000, 0)
  })
  it('blocks: a partial overlap over 50 m2 is cut out of the earlier block; 50 m2 or less stays', () => {
    const out = cutNestedBlocks([blk('B1', sq(0, 0, 100, 100)), blk('B2', sq(80, 0, 180, 100))])
    expect(Math.abs(ringArea(out[0].footprint))).toBeCloseTo(8000, 0); expect(Math.abs(ringArea(out[1].footprint))).toBeCloseTo(10000, 0)
    const small = cutNestedBlocks([blk('B1', sq(0, 0, 100, 100)), blk('B2', sq(99.5, 0, 199.5, 100))])
    expect(Math.abs(ringArea(small[0].footprint))).toBeCloseTo(10000, 0)
  })
})

describe('deriveDistricts', () => {
  it('drops a district whose blocks all drowned', () => {
    const drowned = district('D01', { x: 0, y: 0, w: 600, h: 600 })
    const survivor = district('D02', { x: 700, y: 0, w: 600, h: 600 })
    const blocks = [block('B0201', 'D02', { x: 710, y: 10, w: 280, h: 280 })]
    const out = deriveDistricts([drowned, survivor], blocks)
    expect(out.map((d) => d.id)).toEqual(['D02'])
  })
  it('anchors a partially-wet district over its surviving (dry-side) blocks, not the bounds center', () => {
    const partial = district('D03', { x: 0, y: 0, w: 1000, h: 600 })
    // only the dry left edge survived waterline clipping
    const blocks = [
      block('B0301', 'D03', { x: 0, y: 0, w: 200, h: 200 }),
      block('B0302', 'D03', { x: 0, y: 200, w: 200, h: 200 }),
    ]
    const [d] = deriveDistricts([partial], blocks)
    // union bbox of surviving blocks is x:[0,200], y:[0,400]
    expect(d.labelAt.x).toBeGreaterThanOrEqual(0)
    expect(d.labelAt.x).toBeLessThanOrEqual(200)
    expect(d.labelAt.y).toBeGreaterThanOrEqual(0)
    expect(d.labelAt.y).toBeLessThanOrEqual(400)
    // bounds center (500, 300) sits in the drowned water side — must not land there
    expect(d.labelAt.x).not.toBeCloseTo(500)
  })
  it('anchors a fully-dry district at ~ its bounds center', () => {
    const dry = district('D04', { x: 0, y: 0, w: 600, h: 600 })
    const blocks = [
      block('B0401', 'D04', { x: 0, y: 0, w: 300, h: 300 }),
      block('B0402', 'D04', { x: 300, y: 0, w: 300, h: 300 }),
      block('B0403', 'D04', { x: 0, y: 300, w: 300, h: 300 }),
      block('B0404', 'D04', { x: 300, y: 300, w: 300, h: 300 }),
    ]
    const [d] = deriveDistricts([dry], blocks)
    expect(d.labelAt.x).toBeCloseTo(300)
    expect(d.labelAt.y).toBeCloseTo(300)
  })
})

describe('landmarks in road tracing', () => {
  for (const [label, params] of [['REF.arcology', REF.arcology], ['REF.water', REF.water]] as const) {
    describe(label, () => {
      const m = sector(params)
      // m.roads includes infill: ring/megablock faces are not infilled, and no infill cut runs through a non-ring plaza
      it('landmark districts are zoned corp and slum', () => {
        for (const a of m.arcologies) {
          const d = m.districts.find((x) => pointInRings(a.center, [x.poly]))!
          expect(d.zone).toBe('corp')
          expect(d.flags.arcology).toBe(a.id)
        }
        for (const k of m.megablocks) {
          const d = m.districts.find((x) => pointInRings(k.center, [x.poly]))!
          expect(d.zone).toBe('slum')
          // two megablocks can share one district; the flag holds one of their ids
          expect(m.megablocks.filter((o) => pointInRings(o.center, [d.poly])).map((o) => o.id)).toContain(d.flags.megablock)
        }
      })
      it('ring roads are block boundaries', () => {
        for (const a of m.arcologies.filter((x) => x.access === 'ring')) {
          const ring = m.roads.filter((r) => r.id === a.ringRoadId || r.id.startsWith(`${a.ringRoadId}-`))
          const closed = ring.flatMap((r) => r.points)
          for (const b of m.blocks) {
            const edge = [...b.footprint, b.footprint[0]]
            const deep = closed.filter((p) => pointInRings(p, [b.footprint]) && distToPolyline(p, edge) > ring[0].width / 2 + 1)
            expect(deep.length, `${b.id} holds ring ${a.ringRoadId}`).toBe(0)
          }
          const plaza = m.blocks.filter((b) => pointInRings(a.center, [b.footprint]))
          expect(plaza.length).toBe(1)
          for (const p of plaza[0].footprint) // 8 m: a spoke stub may stay inside its ring
          expect(distToPolyline(p, [...closed, closed[0]])).toBeLessThanOrEqual(8)
        }
      })
      it('half rings are open and spoked', () => {
        for (const a of m.arcologies.filter((x) => x.access === 'half')) {
          const ring = m.roads.filter((r) => r.id === a.ringRoadId || r.id.startsWith(`${a.ringRoadId}-`))
          expect(ring.length).toBeGreaterThan(0)
          const pts = ring.flatMap((r) => r.points)
          const ends = [ringRoad(a)!.points[0], ringRoad(a)!.points.at(-1)!]
          expect(pts[0]).not.toEqual(pts.at(-1))
          const spokeEnds = m.roads.filter((r) => r.class === 'arterial' && !ring.includes(r)).flatMap((r) => [r.points[0], r.points.at(-1)!])
          for (const e of ends) expect(spokeEnds.some((q) => Math.hypot(q.x - e.x, q.y - e.y) <= 6), 'end spoke').toBe(true)
        }
      })
      it('boulevards pass the plaza; boulevard and embedded have no K road', () => {
        for (const a of m.arcologies.filter((x) => x.access === 'boulevard' || x.access === 'embedded')) {
          expect(m.roads.filter((r) => r.id.startsWith(a.ringRoadId + '-') || r.id === a.ringRoadId)).toEqual([])
          if (a.access === 'boulevard') {
            const near = m.roads.filter((r) => r.class === 'arterial' && distToPolyline(a.center, r.points) <= a.radius + 80)
            expect(near.length, a.id).toBeGreaterThan(0)
          }
        }
      })
      it('non-ring arcology blocks keep lots outside the plaza', () => {
        // phase B: square, district and park grounds hold annexes (R37, R38, R47); the rule holds for round grounds (T22)
        for (const a of m.arcologies.filter((x) => x.access !== 'ring' && x.ground === 'round')) {
          const b = m.blocks.find((x) => pointInRings(a.center, [x.footprint]))!
          expect(b.flags.arcology).toBe(a.id)
          // buildings re-roll (v10): the block may be open grounds (user ruling: a non-ring arcology keeps a built ring only 8 %): style 'plaza', a `plaza` lot and no buildings (ARC1, ARC2 measured 0)
          if (b.style === 'plaza') expect(m.lots.some((l) => l.blockId === b.id && l.kind === 'plaza'), a.id).toBe(true)
          else expect(m.buildings.filter((x) => x.blockId === b.id).length, a.id).toBeGreaterThan(0)
        }
        // 0.98: a lot clipped to the plaza edge has vertices on it, which the boundary test may call inside
        // phase B: square, district and park grounds hold annexes (R37, R38, R47); the rule holds for round grounds (T22)
        for (const a of m.arcologies.filter((x) => x.ground === 'round')) {
          const inner = a.plaza.map((p) => ({ x: a.center.x + 0.98 * (p.x - a.center.x), y: a.center.y + 0.98 * (p.y - a.center.y) }))
          for (const bl of m.buildings) expect(bl.footprint.some((p) => pointInRings(p, [inner])), `${bl.id} in ${a.id}`).toBe(false)
        }
      })
    })
  }
})

// lake-shore street ends of the traced streets: not joined to another road, on a water ring
function shoreEnds(m: ReturnType<typeof generateSector>, params: SectorParams): Pt[] {
  const sizeM = params.size * 1000
  const nearRing = (e: Pt) => m.terrain.water.some((poly) => poly.some((ring) => distToPolyline(e, [...ring, ring[0]].map(([x, y]) => ({ x, y }))) < 6))
  // infill chords end on the lake ring on purpose (it is the block edge); only traced streets are checked. Exact: infill ids continue the traced counter
  const traced = new Set(traceRoads(params, m.terrain, sizeM).streets.map((r) => r.id))
  // an end welded to another road is a junction, not a stub (clipper2 re-roll (v8): S1196 ends on an arterial that hugs a lake)
  const joined = (e: Pt, self: Road) => m.roads.some((o) => o.id !== self.id && distToPolyline(e, o.points) <= 6)
  return m.roads.filter((r) => r.class === 'street' && traced.has(r.id.split('-')[0])).flatMap((r) => [r.points[0], r.points.at(-1)!].filter((e) => !joined(e, r))).filter(nearRing)
}

describe('lakes bound blocks', () => {
  for (const [label, params] of [['REF.water', REF.water], ['REF.corp', REF.corp], ['REF.bay', REF.bay]] as const) describe(label, () => {
    let m: ReturnType<typeof generateSector>
    beforeAll(() => { m = sector(params) }, 90000)
    it(`no alley point lies in water `, () => {
      const bad = m.blocks.filter((b) => b.alleys.some(([p, q]) => [p, q, { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }].some((s) => inWater(m.terrain, s)))).map((b) => b.id)
      expect(bad).toEqual([])
    })
    it(`no street point lies in water, no street end sits on a lake shore `, () => {
      const streets = m.roads.filter((r) => r.class === 'street')
      // a street end welded to the shore lies on it, and the crop's shift into window coordinates (overscan) flips
      // which side of the shore an exact point tests: wet is wet by more than 1 cm
      const wet = (p: Pt) => [[0, 0], [0.01, 0], [-0.01, 0], [0, 0.01], [0, -0.01]].every(([dx, dy]) => inWater(m.terrain, { x: p.x + dx, y: p.y + dy }))
      expect(streets.filter((r) => r.points.some(wet)).map((r) => r.id)).toEqual([])
      if (!params.lakes) return
      const ends = shoreEnds(m, params)
      expect(ends.filter((e) => bodyAt(m.terrain, e, 6)?.kind === 'lake')).toEqual([])
    })
    it(`no big block has its centroid in a lake `, () => {
      const bad = m.blocks.filter((b) => {
        if (!inWater(m.terrain, ringCentroid(b.footprint))) return false
        const xs = b.footprint.map((p) => p.x), ys = b.footprint.map((p) => p.y)
        let land = 0
        for (let x = Math.min(...xs); x < Math.max(...xs); x += 20) for (let y = Math.min(...ys); y < Math.max(...ys); y += 20) {
          const s = { x: x + 10, y: y + 10 }
          if (pointInRings(s, [b.footprint]) && !inWater(m.terrain, s)) land += 400
        }
        return land > 60000
      }).map((b) => b.id)
      expect(bad).toEqual([])
    })
  })
})

describe('frontageOf', () => {
  const inOrOn = (p: Pt, ring: Pt[]) => pointInRings(p, [ring]) || distToPolyline(p, [...ring, ring[0]]) < 0.5
  const HW: Road = { id: 'H1', class: 'highway', points: [], width: 20, name: null }
  // the highway runs along y = 0 and curves: the face lies south of it (y > 0)
  it('one polyline per face side along a curved highway', () => {
    const hw: Pt[] = []
    let a = 0, x = 0, y = 0
    for (let i = 0; i <= 3; i++) { hw.push({ x, y }); x += 80 * Math.cos(a); y += 80 * Math.sin(a); a += (20 * Math.PI) / 180 }
    // face ring: the highway chain along the top, then closed far to the south
    const ring: Pt[] = [...hw, { x: hw[3].x, y: hw[3].y + 400 }, { x: hw[0].x, y: hw[0].y + 400 }]
    const out = frontageOf({ footprint: ring }, { ...HW, points: hw })
    expect(out.length).toBe(1)
    const line = out[0]
    for (const p of line) {
      expect(inOrOn(p, ring)).toBe(true)
      expect(distToPolyline(p, hw)).toBeGreaterThanOrEqual(20)
    }
    // strictly advancing along the highway: no overlapping chords
    for (let i = 1; i < line.length; i++) expect(line[i].x - line[i - 1].x).toBeGreaterThan(0)
  })
  it('a 60 degree corner between two highway-side edges stays inside the ring', () => {
    const hw: Pt[] = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 300, y: 173 }]
    const ring: Pt[] = [...hw, { x: 150, y: 400 }, { x: -50, y: 300 }]
    const out = frontageOf({ footprint: ring }, { ...HW, points: hw })
    expect(out.length).toBeGreaterThan(0)
    for (const line of out) for (const p of line) expect(inOrOn(p, ring)).toBe(true)
  })
})

describe('no doubled streets', () => {
  const refs = [['arcology', REF.arcology], ['river', REF.river], ['planned', REF.planned]] as const
  for (const [label, params] of refs) it(label, () => {
    const roads = sector(params).roads
    const streets = roads.filter((r) => r.class === 'street')
    const ids = new Set(streets.map((r) => r.id))
    const idx = new RoadIndex(200)
    for (const r of roads) idx.add(r.id, r.points, r.class)
    const bad: string[] = []
    // the weld's own run finder: a crossing is not a double
    for (const r of streets) for (const c of closeRuns(r.points, idx, 6, r.id).runs) {
      if (ids.has(c.id) && c.arc > 20 && !c.crosses) bad.push(`${r.id}~${c.id} ${Math.round(c.arc)}m`)
    }
    console.log(`doubled pairs ${label}: ${bad.length}`, bad.join(' '))
    expect(bad).toEqual([])
  })
})


describe('arterials and the shore', () => {
  // a road runs along a shore when a 10 m stretch of it heads within ~40 degrees of the shore line next to it
  for (const [name, p] of Object.entries(REF)) {
    it(`${name}: an arterial running along a shore keeps its flank off the shore symbol`, () => {
      const m = sector(p), bad: string[] = [], decks = m.roads.filter((r) => r.bridge).map((r) => r.points)
      for (const r of m.roads) {
        if (r.class !== 'arterial' || r.bridge || r.id.startsWith(RING_ID_PREFIX) || polylineLength(r.points) < 150) continue // a piece under 150 m is a deck's landing or an islet's stub, not a road along a shore
        for (let i = 1; i < r.points.length; i++) {
          const a = r.points[i - 1], b = r.points[i], l = Math.hypot(b.x - a.x, b.y - a.y)
          if (l < 1) continue
          const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
          for (const s of m.terrain.shores ?? []) {
            for (let k = 1; k < s.line.length; k++) {
              const c = s.line[k - 1], d = s.line[k], sl = Math.hypot(d.x - c.x, d.y - c.y) || 1
              if (Math.abs(((b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y)) / (l * sl)) < 0.75) continue
              // the road's mid-point against this shore edge: 3 m of slack for junction snaps and tapers; the landing of a deck rests on the bank by design
              if (distToPolyline(mid, [c, d]) < r.width / 2 + SYMBOL_LAND_M[s.type] + SHORE_GAP_M - 3 && !inWater(m.terrain, mid) && distToPolyline(a, [c, d]) > 0.5 && !decks.some((q) => distToPolyline(mid, q) < 30)) bad.push(`${r.id}@${mid.x.toFixed(0)},${mid.y.toFixed(0)} ${s.type}`)
            }
          }
        }
      }
      expect(bad, 'arterial stretches over a shore symbol').toEqual([])
    })
  }
})

describe('touchesCore', () => {
  const plaza = [{ x: 90, y: -20 }, { x: 130, y: -20 }, { x: 130, y: 20 }, { x: 90, y: 20 }]
  it('sees a small core between two far-apart vertices', () => {
    expect(touchesCore([{ x: 0, y: 0 }, { x: 300, y: 0 }], [plaza])).toBe(true)
  })
  it('passes a road that misses the core', () => {
    expect(touchesCore([{ x: 0, y: 60 }, { x: 300, y: 60 }], [plaza])).toBe(false)
  })
})
