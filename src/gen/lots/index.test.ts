import { describe, expect, it, vi } from 'vitest'
import type { Pt } from '../geometry'
import type { Arcology, Block, BlockStyle, District, Road, SectorParams } from '../types'
import { buildable } from './setback'
import { dryTerrain, pairOverlapMax, rectPoly, circleRing, distToRing } from './fixtures'
import { ringArea, pointInRings } from '../geometry'
import { difference, intersection, type Geom } from '../clip'
import { cutGround, fillLots, holdsFootprint, inPiece } from './index'
import { REF, sector } from '../../test/sector.mjs'
import { hashSeed, mulberry32 } from '../rng'
import type { ParkForm } from './parking'

// the parking form can be forced per test (undefined = the real draw), so a block is laid out with and without the pass
const force: { form?: ParkForm } = {}
vi.mock('./parking', async (orig) => {
  const m = await orig<typeof import('./parking')>()
  return { ...m, strategyFor: (...a: Parameters<typeof m.strategyFor>) => { const f = m.strategyFor(...a); return force.form ?? f } }
})

const base: SectorParams = {
  seed: 42, size: 4, density: 0.5, corpDominance: 0.5, poiDensity: 0.5, irregularity: 0.5,
  landform: 'inland', river: false, lakes: false, islands: false, piers: false, arcology: false, megablock: false, pack: 'generic', theme: 'neon',
}
const resDistrict: District = {
  id: 'D04', zone: 'residential', name: '', bounds: { x: 0, y: 0, w: 400, h: 400 },
  poly: rectPoly(0, 0, 400, 400), shore: false, irregularity: 0.5, labelAt: { x: 200, y: 200 }, flags: {},
}
const bigBlock = (id: string, x = 500, y = 500): Block => ({ id, districtId: 'D04', poly: rectPoly(x, y, 200, 200), footprint: rectPoly(x, y, 200, 200), style: 'rows', alleys: [], flags: {} })
const street = (x0: number, y0: number, x1: number, y1: number): Road => ({ id: `S${x0}`, class: 'street', points: [{ x: x0, y: y0 }, { x: x1, y: y1 }], width: 9, name: null })
// first seed whose arcology-rim draw for `arcId` lands on the wanted side of the 0.08 threshold
const rimSeed = (arcId: string, rim = true) => { for (let seed = 1; seed <= 1000; seed++) if ((mulberry32(hashSeed(seed, 'arcology-rim', arcId)).next() < 0.08) === rim) return seed; throw new Error('no seed') }
const FABRICS: BlockStyle[] = ['perimeter', 'terrace', 'shophouse', 'rows', 'zeilen', 'detached', 'villas', 'tower-park', 'podium', 'bigbox', 'sheds', 'plaza', 'garage', 'blockfill', 'officepark']

describe('fillLots', () => {
  it('every building has a lot and every lot its block', () => {
    const out = fillLots([resDistrict], [bigBlock('D04')], base, dryTerrain, [street(0, 500, 900, 500)])
    const ids = new Set(out.lots.map((l) => l.id))
    expect(out.buildings.length).toBeGreaterThan(0)
    for (const b of out.buildings) { expect(ids.has(b.lotId)).toBe(true); expect(out.lots.find((l) => l.id === b.lotId)!.buildingIds).toContain(b.id) }
    for (const l of out.lots) expect(l.blockId).toBe('D04')
    expect(out.lots[0].id).toBe('LOT00001'); expect(out.buildings[0].id).toBe('BLD0001')
    expect(out.buildings.every((b) => b.shape.length > 0)).toBe(true)
  })
  it('forceStyle drives every fabric through the pass', () => {
    for (const f of FABRICS) expect(fillLots([resDistrict], [bigBlock('D04')], base, dryTerrain, [], undefined, undefined, [], [], f).blocks[0].style).toBe(f)
  })
  it('alleys only on megablocks', () => {
    const out = fillLots([resDistrict], [bigBlock('D04'), bigBlock('D05', 900, 500)].map((b, i) => ({ ...b, id: `B${i}` })), base, dryTerrain, [])
    for (const b of out.blocks) expect(b.alleys).toEqual([])
    const mega = { id: 'M01', name: '', center: { x: 600, y: 600 } as Pt, core: [], footprint: [] }
    const m = fillLots([resDistrict], [bigBlock('B0')], base, dryTerrain, [], { arcologies: [], megablocks: [mega] })
    expect(m.blocks[0].style).toBe('megablock')
    expect(m.megablockCores.get('M01')!.length).toBeGreaterThanOrEqual(3)
  })
  it('is deterministic', () => {
    const run = () => fillLots([resDistrict], [bigBlock('D04')], base, dryTerrain, [street(0, 500, 900, 500)])
    expect(run()).toEqual(run())
  })
  it('a non-ring arcology plaza is a hole the lots face', () => {
    const block: Block = { ...bigBlock('B0', 100, 100), poly: rectPoly(100, 100, 300, 300), footprint: rectPoly(100, 100, 300, 300) }
    const plaza = circleRing({ x: 250, y: 250 }, 30, 8)
    const arc = { id: 'A01', name: '', design: 'rings', angle: 0, center: { x: 250, y: 250 }, radius: 20, footprint: [], plaza, ringRoadId: '', access: 'boulevard', detail: { count: 0, twist: 0 } } as never
    const sts = [street(100, 100, 400, 100), street(400, 100, 400, 400), street(400, 400, 100, 400), street(100, 400, 100, 100)]
    const out = fillLots([resDistrict], [block], { ...base, seed: rimSeed('A01') }, dryTerrain, sts, { arcologies: [arc], megablocks: [] })
    expect(out.buildings.length).toBeGreaterThan(0)
    for (const b of out.buildings) for (const p of b.footprint) expect(distToRing(p, plaza)).toBeGreaterThanOrEqual(5.5)
    for (const b of out.buildings) for (const p of b.footprint) expect(pointInRings(p, [plaza])).toBe(false)
    const polys = out.lots.map((l) => l.poly)
    const over = (r: Pt[]) => intersection([r.map((p) => [p.x, p.y] as [number, number])], [plaza.map((p) => [p.x, p.y] as [number, number])]).reduce((t, pg) => t + Math.abs(ringArea(pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0)
    for (const r of [...polys, ...out.buildings.map((b) => b.footprint)]) expect(over(r)).toBeLessThanOrEqual(0.5)
    expect(out.lots.some((l) => l.poly.some((p) => distToRing(p, plaza) < 7))).toBe(true)
    for (const [x, y] of [[250, 110], [250, 390], [110, 250], [390, 250]]) expect(out.lots.some((l) => pointInRings({ x, y }, [l.poly]) || l.poly.some((p) => Math.hypot(p.x - x, p.y - y) < 40))).toBe(true)
    expect(pairOverlapMax(polys)).toBeLessThanOrEqual(0.5)
    const area = (g: [number, number][][][]) => g.reduce((t, pg) => t + Math.abs(ringArea(pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0)
    const ring = (r: Pt[]) => r.map((p) => [p.x, p.y] as [number, number])
    const free = difference([ring(buildable(block.footprint, [7.5, 7.5, 7.5, 7.5])[0])], [ring(plaza)])
    const covered = area(polys.flatMap((p) => intersection(free, [ring(p)])))
    expect(covered / area(free)).toBeGreaterThanOrEqual(0.9)
  })
  it('an arcology without the rim draw gets open grounds', () => {
    const block: Block = { ...bigBlock('B0', 100, 100), poly: rectPoly(100, 100, 300, 300), footprint: rectPoly(100, 100, 300, 300) }
    const plaza = circleRing({ x: 250, y: 250 }, 30, 8)
    const arc = { id: 'A01', name: '', design: 'rings', angle: 0, center: { x: 250, y: 250 }, radius: 20, footprint: [], plaza, ringRoadId: '', access: 'boulevard', detail: { count: 0, twist: 0 } } as never
    const sts = [street(100, 100, 400, 100), street(400, 100, 400, 400), street(400, 400, 100, 400), street(100, 400, 100, 100)]
    const out = fillLots([resDistrict], [block], { ...base, seed: rimSeed('A01', false) }, dryTerrain, sts, { arcologies: [arc], megablocks: [] })
    expect(out.blocks[0].style).toBe('plaza')
    expect(out.buildings.length).toBe(0)
    expect(out.lots.length).toBeGreaterThan(0)
    expect(out.lots.every((l) => l.kind === 'plaza')).toBe(true)
    // the plaza lot is the whole piece, grounds included: it holds the plaza and nothing is built on it
    expect(out.lots.some((l) => pointInRings({ x: 250, y: 250 }, [l.poly]))).toBe(true)
  })
  it('a tight piece takes a smaller plaza clearance and the lots still face it', () => {
    const block: Block = { ...bigBlock('B0', 100, 100), poly: rectPoly(100, 100, 140, 140), footprint: rectPoly(100, 100, 140, 140) }
    const plaza = circleRing({ x: 170, y: 170 }, 30, 8)
    const arc = { id: 'A01', name: '', design: 'rings', angle: 0, center: { x: 170, y: 170 }, radius: 20, footprint: [], plaza, ringRoadId: '', access: 'boulevard', detail: { count: 0, twist: 0 } } as never
    const sts = [street(100, 100, 240, 100), street(240, 100, 240, 240), street(240, 240, 100, 240), street(100, 240, 100, 100)]
    const out = fillLots([resDistrict], [block], { ...base, seed: rimSeed('A01') }, dryTerrain, sts, { arcologies: [arc], megablocks: [] })
    expect(out.buildings.length).toBeGreaterThan(0)
    // the plaza's octagon reaches 30 m out; the 125 m buildable leaves room for only 2 or 4 m of clearance, never 6
    const clear = Math.min(...out.buildings.flatMap((b) => b.footprint.map((p) => distToRing(p, plaza))))
    expect(clear).toBeGreaterThanOrEqual(2 - 0.5)
    expect(clear).toBeLessThan(6 + 0.5 + 20)
    expect(out.lots.some((l) => l.poly.some((p) => distToRing(p, plaza) < 7))).toBe(true)
    for (const b of out.buildings) for (const p of b.footprint) expect(pointInRings(p, [plaza])).toBe(false)
  })
})

describe('fillLots arcology ground edge', () => {
  it('a block cut by an arcology ground takes perimeter, not a whole-block fabric', () => {
    // corp district, a 300 x 200 block whose east part an embedded round plaza (octagon r 160) covers
    const corpDistrict: District = { ...resDistrict, id: 'D05', zone: 'corp' }
    const blockBeside: Block = { ...bigBlock('B0', 100, 100), districtId: 'D05', poly: rectPoly(100, 100, 300, 200), footprint: rectPoly(100, 100, 300, 200) }
    const plaza = circleRing({ x: 460, y: 200 }, 160, 8)
    const embeddedRound = { id: 'A01', name: '', design: 'rings', angle: 0, center: { x: 460, y: 200 }, radius: 120, footprint: [], plaza, ringRoadId: '', access: 'embedded', ground: 'round', detail: { count: 0, twist: 0 } } as never
    for (let seed = 1; seed <= 20; seed++) {
      const st = fillLots([corpDistrict], [blockBeside], { ...base, seed }, dryTerrain, [], { arcologies: [embeddedRound], megablocks: [] }).blocks[0].style
      expect(['zeilen', 'tower-park', 'podium', 'bigbox', 'sheds', 'plaza', 'garage', 'blockfill', 'terrace', 'officepark']).not.toContain(st) // officepark joins WHOLE in Task 16
    }
  })
})

describe('fillLots parking pass', () => {
  const ring4 = (x: number, y: number, w: number) => [street(x, y, x + w, y), street(x + w, y, x + w, y + w), street(x + w, y + w, x, y + w), street(x, y + w, x, y)]
  const run = (form: ParkForm, seed: number, fabric: BlockStyle, w = 160) => {
    force.form = form
    try { return fillLots([resDistrict], [{ ...bigBlock('B0', 100, 100), poly: rectPoly(100, 100, w, w), footprint: rectPoly(100, 100, w, w) }], { ...base, seed }, dryTerrain, ring4(100, 100, w), undefined, undefined, [], [], fabric) }
    finally { delete force.form }
  }
  const shape = (o: ReturnType<typeof fillLots>) => ({ lots: o.lots.map((l) => [l.kind, l.poly]), blds: o.buildings.map((b) => [b.shape, b.footprint]) })
  it('a hidden or street block is laid out as without the pass (M7)', () => {
    for (const k of ['hidden', 'street'] as const) for (const f of ['perimeter', 'bigbox', 'villas'] as const) for (let seed = 1; seed <= 4; seed++) expect(shape(run({ kind: k }, seed, f)), `${k} ${f} ${seed}`).toEqual(shape(run({ kind: 'none' }, seed, f)))
  })
  it('Building.parking follows the form (V11)', () => {
    for (const f of ['perimeter', 'bigbox'] as const) for (let seed = 1; seed <= 3; seed++) {
      const st = run({ kind: 'street' }, seed, f), hi = run({ kind: 'hidden' }, seed, f), no = run({ kind: 'none' }, seed, f)
      expect(st.buildings.length).toBeGreaterThan(0)
      expect(st.buildings.every((b) => b.parking === 'street'), `${f} ${seed}`).toBe(true)
      expect(hi.buildings.every((b) => b.parking === 'underground'), `${f} ${seed}`).toBe(true)
      expect(no.buildings.every((b) => b.parking === undefined), `${f} ${seed}`).toBe(true)
    }
    // parked: served buildings are 'surface', the rest on the street; zeilen (entrance form): the rest underground
    let served = 0, zrest = 0
    for (let seed = 1; seed <= 6; seed++) for (const [form, f, rest] of [[{ kind: 'retail', mult: 2 }, 'bigbox', 'street'], [{ kind: 'entrance' }, 'zeilen', 'underground']] as const) {
      const o = run(form, seed, f), ids = new Set(o.lots.flatMap((l) => l.layout?.servesIds ?? []))
      for (const b of o.buildings) expect(b.parking, `${f} ${seed} ${b.id}`).toBe(ids.has(b.id) ? 'surface' : rest)
      if (f === 'bigbox') served += ids.size; else zrest += o.buildings.length - ids.size
    }
    expect(served).toBeGreaterThan(0); expect(zrest).toBeGreaterThan(0) // the 160 m block lays no zeilen lot: the zeilen case checks the unserved rest
    // an F14 deck and a G1 garage row stand on their own lot: `parking` stays unset (the lot says how they park), never 'street'
    const own = new Set<string>()
    for (let seed = 1; seed <= 12; seed++) for (const [form, f] of [[{ kind: 'deck' }, 'bigbox'], [{ kind: 'garageRow' }, 'rows'], [{ kind: 'garageRow' }, 'terrace']] as const) {
      const o = run(form, seed, f), mine = new Map(o.lots.filter((l) => l.layout?.kind === 'deck' || l.layout?.kind === 'garages').map((l) => [l.id, l.layout!.kind]))
      for (const b of o.buildings.filter((x) => mine.has(x.lotId))) { own.add(mine.get(b.lotId)!); expect(b.parking, `${f} ${seed} ${b.id}`).toBeUndefined() }
    }
    expect([...own].sort()).toEqual(['deck', 'garages'])
  })
  it('a deck form that fits no deck parks nothing on the surface; its buildings go underground', () => {
    let bare = 0, decked = 0
    for (const w of [80, 160]) for (let seed = 1; seed <= 4; seed++) { // 80 m fits no deck beside the hall, 160 m does
      const o = run({ kind: 'deck' }, seed, 'bigbox', w), parked = o.lots.filter((l) => l.layout)
      for (const l of parked) expect(l.layout!.kind).toBe('deck')
      if (parked.length) { decked++; continue }
      bare++
      expect(o.buildings.every((b) => b.parking === 'underground'), `${seed}`).toBe(true)
    }
    expect(bare).toBeGreaterThan(0); expect(decked).toBeGreaterThan(0)
  })
  it('a planned block whose pass 1 draws no lot keeps the buildings of pass 0 (I1)', () => {
    let same = 0, parked = 0
    for (const f of ['perimeter', 'terrace', 'rows'] as const) for (let seed = 1; seed <= 12; seed++) {
      const s = run(f === 'perimeter' ? { kind: 'gap', court: true } : { kind: 'garageRow' }, seed, f)
      if (s.lots.some((l) => l.layout)) { parked++; continue }
      expect(shape(s), `${f} ${seed}`).toEqual(shape(run({ kind: 'none' }, seed, f))); same++
    }
    expect(same).toBeGreaterThan(3); expect(parked).toBeGreaterThan(3)
  })
  it('a villas block with a pool keeps its driveways (I2)', () => {
    let n = 0
    for (let seed = 1; seed <= 12; seed++) {
      const o = run({ kind: 'driveway' }, seed, 'villas')
      if (o.lots.some((l) => l.kind === 'pool') && o.lots.some((l) => l.layout?.kind === 'driveway')) n++
    }
    expect(n).toBeGreaterThan(2)
  })
  it('officepark (entrance form): served buildings park on the surface, the rest on the street; a failed office park becomes rows (R60)', () => {
    let parks = 0, rows = 0
    for (const w of [100, 130, 160]) for (let seed = 1; seed <= 25; seed++) {
      const o = run({ kind: 'entrance' }, seed, 'officepark', w), ids = new Set(o.lots.flatMap((l) => l.layout?.servesIds ?? []))
      if (o.blocks[0].style === 'rows') { rows++; continue }
      expect(o.blocks[0].style).toBe('officepark'); parks++
      expect(o.lots.some((l) => l.layout?.kind === 'driveway' && l.layout.path), `${w} ${seed}`).toBe(true)
      for (const b of o.buildings) expect(b.parking, `${w} ${seed} ${b.id}`).toBe(ids.has(b.id) ? 'surface' : 'street')
    }
    expect(parks).toBeGreaterThan(0); expect(rows).toBeGreaterThan(0)
  })
})


describe('cutGround (R55 amended: the F24 ground leaves the block pieces)', () => {
  const ground = rectPoly(40, 40, 70, 70)
  const area = (r: Pt[]) => Math.abs(ringArea(r))
  const overlap = (p: { poly: Pt[]; holes: Pt[][] }) => intersection([p.poly, ...p.holes].map((r) => r.map((q) => [q.x, q.y] as [number, number])) as Geom, [ground.map((q) => [q.x, q.y] as [number, number])] as Geom).reduce((t, pg) => t + Math.abs(ringArea(pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0)
  it('a plain piece is cut', () => {
    const r = cutGround({ poly: rectPoly(0, 0, 200, 200), setbacks: [7.5, 7.5, 7.5, 7.5], holes: [] }, ground)
    expect(r.length).toBeGreaterThan(0); for (const p of r) expect(overlap(p)).toBeLessThanOrEqual(0.5)
  })
  it('a holed piece is cut too: no fabric piece overlaps the ground, its hole stays', () => {
    const hole = rectPoly(140, 140, 30, 30)
    const r = cutGround({ poly: rectPoly(0, 0, 200, 200), setbacks: [7.5, 7.5, 7.5, 7.5], holes: [hole] }, ground)
    expect(r.length).toBeGreaterThan(0)
    for (const p of r) expect(overlap(p)).toBeLessThanOrEqual(0.5)
    expect(r.reduce((t, p) => t + area(p.poly) - p.holes.reduce((u, h) => u + area(h), 0), 0)).toBeCloseTo(200 * 200 - 900 - 4900, 0)
    expect(r.some((p) => p.holes.length > 0)).toBe(true)
  }, 180_000)
})

describe('F24 block rest (R55 amended): the ground drive and the fabric', () => {
  it('the rest fabric is laid round the drive: no lot over another, no building on a drive', () => {
    const road = (id: string, cls: Road['class'], a: Pt, b: Pt): Road => ({ id, class: cls, points: [a, b], width: cls === 'arterial' ? 20 : 9, name: null })
    // four 200 x 200 blocks along an arterial (the clinic and the R40 pass may claim some; a supermarket takes another)
    const roads = [road('A1', 'arterial', { x: 0, y: 100 }, { x: 1000, y: 100 }), road('S1', 'street', { x: 0, y: 300 }, { x: 1000, y: 300 }), ...[100, 300, 500, 700, 900].map((x) => road(`S${x}`, 'street', { x, y: 0 }, { x, y: 400 }))]
    let seen = 0
    for (let seed = 1; seed <= 6; seed++) {
      const blks: Block[] = [100, 300, 500, 700].map((x, i) => ({ id: `B000${i + 1}`, districtId: 'D04', poly: rectPoly(x, 100, 200, 200), footprint: rectPoly(x, 100, 200, 200), style: 'rows', alleys: [], flags: {} }))
      const out = fillLots([resDistrict], blks, { ...base, seed }, dryTerrain, roads)
      for (const f of out.landmarks.filter((l) => l.kind === 'supermarket')) {
        seen++
        const ls = out.lots.filter((l) => l.blockId === f.blockId && l.kind !== 'pool'), drives = ls.filter((l) => l.layout?.kind === 'driveway')
        for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) expect(pairOverlapMax([ls[i].poly, ls[j].poly]), `seed ${seed} ${ls[i].id}/${ls[j].id}`).toBeLessThanOrEqual(0.5)
        for (const d of drives) for (const b of out.buildings.filter((x) => x.blockId === f.blockId)) expect(pairOverlapMax([d.poly, b.footprint]), `seed ${seed} ${d.id}/${b.id}`).toBeLessThanOrEqual(0.5)
      }
    }
    expect(seen, 'no supermarket drawn: the case is untested').toBeGreaterThan(0)
  })
})

describe('inPiece (gap-fix class 6, review I3)', () => {
  // a piece with a 10 m slot from its top edge (the clearance of a dead-end street, S782 B14104)
  const pc: Pt[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 55, y: 60 }, { x: 55, y: 20 }, { x: 45, y: 20 }, { x: 45, y: 60 }, { x: 0, y: 60 }]
  const bld = (x: number, y: number, w: number, d: number) => ({ shape: 'A1', footprint: rectPoly(x, y, w, d), details: [] })
  it('a fabric lot across the slot is cut to its piece; a building inside a part stays, one across the cut goes', () => {
    const lot = { poly: rectPoly(30, 30, 40, 20), kind: 'yard' as const, buildings: [bld(32, 32, 10, 15), bld(40, 32, 20, 15)] }
    const out = inPiece([lot], pc)
    expect(out).toHaveLength(2)
    for (const l of out) expect(l.poly.every((v) => pointInRings(v, [pc]) || distToRing(v, pc) <= 0.05)).toBe(true)
    expect(out.flatMap((l) => l.buildings).map((b) => b.footprint[0].x)).toEqual([32])
  })
  it('a lot inside its piece, a pool and a parking lot stay as they are', () => {
    const inside = { poly: rectPoly(5, 5, 30, 30), kind: 'yard' as const, buildings: [] }, pool = { poly: rectPoly(30, 30, 40, 20), kind: 'pool' as const, buildings: [] }
    const park = { poly: rectPoly(30, 30, 40, 20), kind: 'parking' as const, buildings: [], parking: { layout: { stalls: 0, angle: 0, bays: [], aisles: [], lanes: [], walkways: [], islands: [], entries: [], servesIds: [], kind: 'lot' as const }, serves: [] } }
    expect(inPiece([inside, pool, park], pc)).toEqual([inside, pool, park])
  })
})

describe('sparse guard perimeter step (gap-fix class 6, review I3)', () => {
  // S782 B10411 as generated: a slum triangle between two arterials and two streets the rows fallback leaves at one building
  const sh = (pts: number[][]) => pts.map(([x, y]) => ({ x: x + 3500, y: y + 2750 }))
  const road = (id: string, cls: Road['class'], pts: number[][]): Road => ({ id, class: cls, width: cls === 'arterial' ? 18 : 9, points: sh(pts), name: null })
  const fp = sh([[88.2, 61.4], [9.2, 149.4], [14.6, 85.5], [21.5, 28.3], [25.7, 2.8]])
  const roads = [road('A007', 'arterial', [[148.8, 118.2], [-4.4, -25.5], [-12.2, -31.8]]), road('B017', 'arterial', [[47.8, -45.1], [-20.8, 27.7], [-53.4, 65.6]]), road('S100', 'street', [[9.2, 149.4], [155.1, -13]]), road('F1R', 'street', [[21.5, 28.3], [14.6, 85.5], [4.5, 206.6]])]
  const slum: District = { ...resDistrict, id: 'D1', zone: 'slum', poly: rectPoly(3000, 2000, 1000, 1000), bounds: { x: 3000, y: 2000, w: 1000, h: 1000 } }
  const land = { ...dryTerrain, land: [[[[0, 0], [6000, 0], [6000, 6000], [0, 6000]]]] } as typeof dryTerrain
  const p: SectorParams = { ...base, seed: 782008753, size: 6, density: 0.6, river: true, lakes: true, islands: true, piers: true, theme: 'print' }
  const block: Block = { id: 'B10411', districtId: 'D1', poly: fp, footprint: fp, style: 'rows', alleys: [], flags: {} }
  it('a triangle block the rows fallback leaves under 10 % built takes a perimeter', () => {
    const out = fillLots([slum], [block], p, land, roads, undefined, undefined, [], [], undefined, false), cover = out.buildings.reduce((t, b) => t + Math.abs(ringArea(b.footprint)), 0) / Math.abs(ringArea(fp))
    expect(out.blocks[0].style).toBe('perimeter'); expect(cover).toBeGreaterThanOrEqual(0.1)
  })
  it('an arcology block does not (R39: its ground stays open)', () => {
    const arc = { id: 'ARC1', name: '', design: 'spire', angle: 0, center: { x: 3530, y: 2830 }, radius: 5, footprint: [], plaza: rectPoly(3000, 2000, 1, 1), ringRoadId: '', access: 'half', ground: 'round', towerAt: { x: 3530, y: 2830 } } as unknown as Arcology
    expect(fillLots([slum], [block], p, land, roads, { arcologies: [arc], megablocks: [] }, undefined, [], [], undefined, false).blocks[0].style).not.toBe('perimeter')
  })
  it('a pond inside the face is no lot ground', () => {
    const pond = [[[ [560, 560], [640, 560], [640, 640], [560, 640], [560, 560] ]]]
    const out = fillLots([resDistrict], [bigBlock('D04')], base, { ...dryTerrain, water: pond } as typeof dryTerrain, [street(0, 500, 900, 500)])
    expect(out.lots.length).toBeGreaterThan(0)
    for (const l of out.lots) expect(intersection([l.poly.map((q) => [q.x, q.y] as [number, number])], pond[0] as never).length).toBe(0)
  })
  it('a building across an inlet of its lot is not held by it, though every corner lies on the ring', () => {
    // a 20 x 20 lot with a 4 m wedge bitten out of its south edge; the 10 x 10 building stands on that edge, wedge inside it
    const lot = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 10, y: 5 }, { x: 12, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }]
    expect(holdsFootprint(lot, rectPoly(5, 0, 10, 10))).toBe(false)
    expect(holdsFootprint(lot, rectPoly(5, 8, 10, 10))).toBe(true)
  }, 180_000)
})


describe('a beach keeps a no-build strip (user 2026-12-10)', () => {
  const P = (a: number[][]) => a.map(([x, y]) => ({ x, y }))
  const ind: District = { ...resDistrict, id: 'D1', zone: 'industrial', poly: rectPoly(0, 0, 1000, 1000), bounds: { x: 0, y: 0, w: 1000, h: 1000 } }
  const block: Block = { id: 'B1', districtId: 'D1', poly: rectPoly(103, 100, 500, 400), footprint: rectPoly(103, 100, 500, 400), style: 'rows', alleys: [], flags: {} }
  // the sea lies west of x = 100; the shore line runs down x = 100
  const lay = (type: 'beach' | 'quay') => {
    const terrain = { ...dryTerrain, landform: 'coastal', water: [[[[-300, 0], [100, 0], [100, 600], [-300, 600], [-300, 0]]]], shores: [{ id: 'C1', bodyId: 'sea', type, line: P([[100, 90], [100, 510]]) }] } as unknown as typeof dryTerrain
    return fillLots([ind], [block], { ...base, landform: 'coastal' }, terrain, [], undefined, undefined, [], [], undefined, false).buildings
  }
  const nearest = (bs: ReturnType<typeof lay>) => Math.min(...bs.flatMap((b) => b.footprint.map((v) => v.x - 100)))
  it('no building stands within 15 m of the sand; on a quay they do come close', () => {
    const quay = lay('quay'), beach = lay('beach')
    expect(quay.length).toBeGreaterThan(0); expect(beach.length).toBeGreaterThan(0)
    expect(nearest(quay)).toBeLessThan(15)
    expect(nearest(beach)).toBeGreaterThanOrEqual(15)
  })
})

describe('arcology ground beside a road that crosses it', () => {
  // a ramp is no block edge: it runs through a face, so the ground pieces must be cut by its strip (district and park grounds)
  it('no annex stands on the paved width of a ramp through the block', () => {
    for (const ground of ['district', 'park'] as const) for (let seed = 1; seed <= 8; seed++) {
      const c = { x: 300, y: 300 }, arc = { id: 'ARC1', name: '', design: 'rings', angle: 0, center: c, radius: 100, ground, access: 'ring', ringShape: 'square', towerAt: c, footprint: circleRing(c, 50, 16), plaza: rectPoly(200, 200, 200, 200), ringRoadId: 'K1', detail: { count: 0, twist: 0 } } as unknown as Arcology
      const block: Block = { ...bigBlock('B1', 0, 0), poly: rectPoly(0, 0, 600, 600), footprint: rectPoly(0, 0, 600, 600), style: 'arcology', flags: { arcology: 'ARC1' } }
      const ramp: Road = { id: 'R001', class: 'ramp', points: [{ x: 120, y: 0 }, { x: 150, y: 600 }], width: 8, name: null }
      const out = fillLots([resDistrict], [block], { ...base, seed }, dryTerrain, [ramp], { arcologies: [arc], megablocks: [] })
      for (const b of out.buildings) for (const p of b.footprint) {
        const t = Math.max(0, Math.min(1, (p.y - 0) / 600)), x = 120 + 30 * t
        expect(Math.abs(p.x - x)).toBeGreaterThanOrEqual(4)
      }
    }
  })
})

describe('green context', () => {
  it('every green lot has one, and each stage shows up over the REF maps', () => {
    const seen = new Set<string>()
    let clinics = 0, parkGrounds = 0
    for (const id of Object.keys(REF)) {
     const m = sector(REF[id as keyof typeof REF]), clinicBlocks = new Set<string>(m.landmarks.filter((x: { kind: string }) => x.kind === 'clinic').map((x: { blockId: string }) => x.blockId)), styleOf = new Map(m.blocks.map((b: { id: string; style: string }) => [b.id, b.style]))
     clinics += clinicBlocks.size
     for (const l of m.lots) {
      if (l.kind !== 'green') continue
      // a market or temple lawn, or a landmark's filler, is not a park; only a park block and the clinic's park ground are
      if (styleOf.get(l.blockId) === 'landmark' && l.green === 'park') { expect(clinicBlocks.has(l.blockId), `REF.${id} ${l.id}`).toBe(true); expect(Math.abs(ringArea(l.poly))).toBeGreaterThanOrEqual(400); parkGrounds++ }
      expect(l.green, `REF.${id} ${l.id}`).toBeDefined()
      seen.add(l.green!)
     }
    }
    for (const c of ['park', 'slab', 'arcology', 'open']) expect(seen.has(c), c).toBe(true)
    if (clinics) expect(parkGrounds, 'a clinic park ground is park').toBeGreaterThan(0)
  }, 180_000)
})
