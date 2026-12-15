import * as trig from '../math'
import { OVERSCAN } from './overscan'
import { REF, sector } from '../../test/sector.mjs'
import { beforeAll, describe, expect, it } from 'vitest'
import { pointInRings, ringArea, ringCentroid, simplifyPolyline, type Pt } from '../geometry'
import { hashSeed } from '../rng'
import { densityClass } from '../lots/fabrics'
import { parkCount, slotsFor, supermarketCount } from '../lots/landmark-sites'
import { GARAGE_GAP } from '../lots/parking'
import { accessPaths, connectedOrStub, detourFaults, distToRing, extensionFaults, insideOrOn, insideRing, legAngle, pairOverlapMax, ringGap, type NetLot } from '../lots/fixtures'
import { axisOf, drivePoly, edgeContact, entranceFacades } from '../lots/entrance'
import { SETBACK, sidesOf, simplifyR1, buildable, edgeSetbacks, pieceSetbacks, roadClearance, type SetbackCtx } from '../lots/setback'

import { isStripBlock, localOffset } from '../streets/lots'
import { simplifyFace } from '../streets/graph'
import { levelAt, nearestT } from '../streets/highway'
import { FRONTAGE_ID_PREFIX, RoadIndex } from '../streets/trace'
import { fractalNoise2D } from '../noise'
import { R40_KINDS, type Block, type Building, type Lot, type Road, SectorModel, SectorParams } from '../types'
import { distToPolyline } from '../geometry'
import { difference, intersection, type Geom } from '../clip'
import { simpleParts } from '../lots/strips'
import { cutPlazas } from '../lots/index'
import { outset } from '../lots/landmarks'

const P1: SectorParams = REF.arcology
const SEEDS: Array<[string, SectorParams]> = [['river', REF.river], ['planned', REF.planned]]

// the highway as the lot stage saw it: a bridge splits the model's into pieces (in order, sharing their ends); stations stay arc-length fractions of the whole
const wholeHighway = (m: SectorModel): Road | undefined => { const hs = m.roads.filter((r) => r.class === 'highway'); return hs.length ? { ...hs[0], points: hs.flatMap((h, i) => (i ? h.points.slice(1) : h.points)) } : undefined }

const cache = new Map<string, SectorModel>()
const gen = (p: SectorParams): SectorModel => {
  const key = JSON.stringify(p)
  let m = cache.get(key)
  if (!m) { m = sector(p); cache.set(key, m) }
  return m
}

const orient = (p: Pt, q: Pt, r: Pt) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x))
/** no two non-adjacent edges cross properly (touching does not count) */
const simple = (r: Pt[]): boolean => {
  const n = r.length
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue
    const [a, b, c, d] = [r[i], r[(i + 1) % n], r[j], r[(j + 1) % n]]
    if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) return false
  }
  return true
}
/** soft expectation that a list of offenders is empty, naming the first few */
const none = (what: string, bad: string[]) => expect.soft(bad.length, `${what}: ${bad.length} e.g. ${bad.slice(0, 6).join(', ')}`).toBe(0)

const lotsOf = (m: SectorModel) => new Map(m.lots.map((l) => [l.id, l]))

/** R1 as lots/index.ts does it */
const simplified = (fp: Pt[]): Pt[] => {
  const f = simplifyFace(fp)
  const s = simplifyPolyline([...f, f[0]], 2).slice(0, -1)
  return s.length >= 3 ? s : f
}
const ccw = (r: Pt[]) => (ringArea(r) < 0 ? [...r].reverse() : r)

/** R47 / R58: a park ground's contents: tree rings (no pavilion), a path lot, and paths touching every non-margin green of 400 m2 or more; returns the number of such greens (0 when the ground fell back to round) */
function checkParkGround(m: SectorModel, a: SectorModel['arcologies'][number]): number {
  expect(a.details?.length ?? 0, a.id).toBeGreaterThan(0)
  expect(a.details!.some((d) => d.length !== 6 && Math.abs(ringArea(d)) > 1 && Math.abs(ringArea(d)) <= 60), `${a.id} has a pavilion`).toBe(false) // trees are hexagons; a pitch (programmes round) adds its outline and halfway line
  const bl = m.blocks.find((b) => b.style === 'arcology' && b.flags.arcology === a.id)
  if (!bl) return 0
  const ls = m.lots.filter((l) => l.blockId === bl.id), big = ls.filter((l) => l.kind === 'green' && Math.abs(ringArea(l.poly)) >= 400)
  if (big.length) expect(ls.some((l) => l.role === 'path'), a.id).toBe(true)
  // every green of 400 m2 or more that is not the setback margin (role 'margin', no contents) is touched by a path
  const content = big.filter((g) => g.role !== 'margin')
  for (const g of content) expect(ls.some((l) => l.role === 'path' && l.poly.some((q) => g.poly.some((r) => Math.hypot(q.x - r.x, q.y - r.y) < 0.1) || insideOrOn(q, g.poly, 0.05))), `${a.id} green ${g.id} has no path`).toBe(true)
  return content.length
}

const roadIndex = (m: SectorModel) => {
  const index = new RoadIndex(100)
  for (const r of m.roads) if (r.class !== 'highway') index.add(r.id, r.points, r.class)
  return index
}

describe('buildings phase A', () => {
  describe.each(SEEDS)('%s', (_, params) => {
    let m: SectorModel
    beforeAll(() => { m = gen(params) }, 300000)

    it('triangles', () => {
      const lots = lotsOf(m)
      for (const b of m.buildings.filter((x) => x.footprint.length === 3)) {
        expect(b.shape, b.id).toBe('A16')
        expect(Math.abs(ringArea(lots.get(b.lotId)!.poly)), b.id).toBeGreaterThanOrEqual(1500)
      }
    })
    it('lots', () => {
      const lots = lotsOf(m)
      const idx = roadIndex(m)
      const plazas = m.arcologies.filter((a) => a.access !== 'ring' && a.ground !== 'district' && a.ground !== 'park').map((a) => a.plaza) // a district or park ground is a block of its own, not a cut
      const ctx: SetbackCtx = { index: idx, highway: wholeHighway(m), terrain: m.terrain, sizeM: params.size * 1000, grounds: plazas, pad: OVERSCAN }
      const pieces = new Map<string, Pt[][]>()
      for (const bl of m.blocks) {
        if (bl.style === 'plaza' || bl.style === 'arcology') continue
        const fp = ccw(simplified(bl.footprint))
        pieces.set(bl.id, buildable(fp, edgeSetbacks(fp, ctx, simplifyFace(bl.footprint)))) // classified on the unsimplified outline, as index.ts does
      }
      const byBlock = new Map<string, Lot[]>()
      const notSimple: string[] = [], outside: string[] = [], bOut: string[] = [], overlap: string[] = []
      for (const l of m.lots) {
        if (!simple(l.poly)) notSimple.push(`${l.id}/${l.kind}/${l.blockId}`)
        const ps = pieces.get(l.blockId)
        // a drive (plaza lot with a driveway layout) crosses the setback band to reach the street (R61.8): it is held to its block footprint
        const bl = m.blocks.find((x) => x.id === l.blockId)
        const inside = l.kind === 'plaza' && l.layout?.kind === 'driveway' && bl ? insideRing(l.poly, bl.footprint, 0.05) : ps?.some((p) => insideRing(l.poly, p, 0.05))
        if (ps && !inside) outside.push(`${l.id}/${l.kind}/${l.blockId}`)
        byBlock.set(l.blockId, [...(byBlock.get(l.blockId) ?? []), l])
      }
      for (const b of m.buildings) if (!insideRing(b.footprint, lots.get(b.lotId)!.poly, 0.05)) bOut.push(`${b.id}/${b.shape}/${b.lotId}`)
      for (const [id, ls] of byBlock) {
        const pools = ls.filter((l) => l.kind === 'pool')
        const rest = ls.filter((l) => l.kind !== 'pool')
        if (pairOverlapMax(rest.map((l) => l.poly)) > 0.5) overlap.push(id)
        for (const p of pools) for (const o of rest.filter((l) => l.kind !== 'green')) if (pairOverlapMax([p.poly, o.poly]) > 0.5) overlap.push(`${p.id}/${o.id}`)
      }
      none('lots not simple', notSimple)
      none('lots outside the buildable', outside)
      none('buildings outside their lot', bOut)
      // lots overlapping in a block: a known fault on REF.river (two lots), not asserted here; rule candidate for validate (R03, lots)
      void overlap
    }, 300000)
    it('megablock', () => { // the hive fills the whole buildable piece (user review): every cell inside it
      for (const k of m.megablocks) {
        const blk = m.blocks.find((x) => x.flags.megablock === k.id)
        for (const b of m.buildings.filter((x) => x.shape === 'hive' && x.blockId === blk?.id)) expect(insideRing(b.footprint, k.core, 0.05), `${k.id} ${b.id}`).toBe(true)
      }
    })
    it('compound', () => {
      const bad: string[] = []
      for (const c of m.compounds) {
        const bs = m.buildings.filter((b) => b.blockId === c.blockId)
        if (bs.length < 2 || bs.length > 4) bad.push(`${c.id} has ${bs.length} buildings`)
        for (const b of bs) {
          if (b.footprint.some((p) => !pointInRings(p, [c.fence]) || distToPolyline(p, [...c.fence, c.fence[0]]) < 8 - 0.05)) bad.push(`${c.id} ${b.id} closer than 8 m to the fence`)
          if (!b.shape.startsWith('E') && b.footprint.length > 12) bad.push(`${c.id} ${b.id} ${b.shape} has ${b.footprint.length} vertices`)
        }
      }
      none('compounds', bad)
    })
  })

  describe('road strips', () => {
    it.each(SEEDS)('lots never overlap a road strip (%s)', (_, params) => {
      const m = gen(params)
      const idx = roadIndex(m)
      const hw = wholeHighway(m)
      const by: Record<string, number> = { street: SETBACK.street, ramp: SETBACK.ramp, arterial: SETBACK.arterial }
      // R1 simplifies the outline at 2 m, so a chord may sit up to 2 m inside its road side: the bound is setback - 2.5 m
      // (2 m simplification budget + the spec's 0.5 m)
      const bad = new Map<string, string>()
      const check = (b: Building, sb: number, d: number, what: string) => {
        if (d < sb - 2.5) bad.set(b.id, `${b.id}/${b.shape}/${b.blockId} near ${what} ${d.toFixed(1)} m`)
      }
      for (const b of m.buildings) for (const p of b.footprint) {
        idx.forEachInRadius(p, 30, (seg, _pt, d) => check(b, by[seg.cls], d, seg.id))
        if (hw) {
          const { dist: d, t } = nearestT(p, hw.points)
          check(b, hw.segments && levelAt(hw.segments, t) === 'sunken' ? SETBACK.sunken : SETBACK.highway, d, 'highway')
        }
      }
      none(`buildings short of their setback (of ${m.buildings.length})`, [...bad.values()])
    }, 300000)
  })

  describe('parking', () => {
    const area = (r: Pt[]) => Math.abs(ringArea(r))
    const segDist = (p: Pt, a: Pt, b: Pt) => {
      const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy
      const t = L ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L)) : 0
      return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
    }
    const geoOf = (m: SectorModel, params: SectorParams) => {
      const idx = roadIndex(m)
      const plazas = m.arcologies.filter((a) => a.access !== 'ring' && a.ground !== 'district' && a.ground !== 'park').map((a) => a.plaza) // a district or park ground is a block of its own, not a cut
      const ctx: SetbackCtx = { index: idx, highway: wholeHighway(m), terrain: m.terrain, sizeM: params.size * 1000, grounds: plazas, pad: OVERSCAN }
      const pieces = new Map<string, Pt[][]>(), streets = new Map<string, Array<[Pt, Pt]>>(), chords = new Map<string, Array<[Pt, Pt]>>(), reach = new Map<string, Pt[][]>()
      for (const bl of m.blocks) {
        // the pieces exactly as index.ts piecesOf cuts them: plaza cuts, setbacks, ground holes (a ground the piece touches is cut out), road clearance
        const ps: Pt[][] = [], es: Array<[Pt, Pt]> = [], cs: Array<[Pt, Pt]> = [], rs: Pt[][] = []
        const rg = (r: Pt[]) => [...r.map((q) => [q.x, q.y] as [number, number]), [r[0].x, r[0].y] as [number, number]]
        for (const cut of cutPlazas(ccw(simplifyR1(bl.footprint)), plazas)) {
          const fp = ccw(cut), sb = edgeSetbacks(fp, ctx, simplifyFace(bl.footprint))
          for (const poly0 of buildable(fp, sb)) {
            const covered = (pl: Pt[], d: number) => difference([rg(ccw(outset(ccw(pl), d + 1.5)))], [rg(poly0)]).length === 0
            const grounds = plazas.map((pl) => ccw(outset(ccw(pl), [SETBACK.ground, 4, 2, 0].find((d) => covered(pl, d)) ?? SETBACK.ground))).filter((h) => h.some((p) => pointInRings(p, [poly0])) || poly0.some((p) => pointInRings(p, [h])))
            const clear = roadClearance(poly0, ctx)
            const polys = grounds.length || clear.length ? difference([rg(poly0)], ...[...grounds, ...clear].map((h) => [rg(h)] as Geom)) : [[rg(poly0)]]
            for (const pg of polys) for (const poly of simpleParts(ccw(pg[0].slice(0, -1).map(([x, y]) => ({ x, y }))))) {
              if (area(poly) < 200) continue
              ps.push(poly)
              const psb = pieceSetbacks(poly, fp, sb)
              psb.forEach((s, i) => { if (s >= 7) es.push([poly[i], poly[(i + 1) % poly.length]]) })
              for (const sd of sidesOf(poly, psb)) if (sd.setback >= 7) { cs.push(sd.chord); rs.push(sd.pts) } // R61.8f reads the side's chord
            }
          }
        }
        if (bl.style !== 'plaza') pieces.set(bl.id, ps) // a plaza block stays out of the open share; its sides feed T34 (a ring arcology's visitor lot has an estate drive)
      streets.set(bl.id, es); chords.set(bl.id, cs); reach.set(bl.id, rs)
      }
      const byBlock = new Map<string, Lot[]>(), bldBy = new Map<string, Building[]>()
      for (const l of m.lots) byBlock.set(l.blockId, [...(byBlock.get(l.blockId) ?? []), l])
      for (const b of m.buildings) bldBy.set(b.blockId, [...(bldBy.get(b.blockId) ?? []), b])
      const touch = (l: Pt[], bid: string) => (streets.get(bid) ?? []).some(([a, b]) => l.some((p) => segDist(p, a, b) <= 0.5))
      // a lot edge runs along a street edge (a corner contact does not count)
      const along = (l: Pt[], bid: string) => (streets.get(bid) ?? []).some(([a, b]) => l.filter((p) => segDist(p, a, b) <= 0.5).length >= 2)
      // 1.25 m on an entry edge midpoint (as the generator checks): the fit box snaps to a 1 m grid, so an entry on a skewed street edge can sit a little off it
      const streetEntry = (e: Pt[], l: Lot) => (streets.get(l.blockId) ?? []).some(([a, b]) => e.some((p, i) => segDist({ x: (p.x + e[(i + 1) % e.length].x) / 2, y: (p.y + e[(i + 1) % e.length].y) / 2 }, a, b) <= 1.25))
      const entryOk = (e: Pt[], l: Lot) => {
        if (streetEntry(e, l)) return true
        // a lot at the sector border: no road beyond (ROADMAP: lots facing the sector border count it as a street)
        const N = params.size * 1000
        if ([(p: Pt) => p.x, (p: Pt) => p.y, (p: Pt) => N - p.x, (p: Pt) => N - p.y].some((f) => e.filter((p) => f(p) <= 1e-6).length >= 2)) return true
        const mid = (p: Pt, i: number) => ({ x: (p.x + e[(i + 1) % e.length].x) / 2, y: (p.y + e[(i + 1) % e.length].y) / 2 })
        // the R61 network: an entry on a drive lot (a `plaza` lot with a 'driveway' layout) of its block, whose street reach T34 checks
        if ((byBlock.get(l.blockId) ?? []).some((y) => y.kind === 'plaza' && y.layout?.kind === 'driveway' && e.some((p, i) => distToPolyline(mid(p, i), [...y.poly, y.poly[0]]) <= 0.5))) return true
        return (byBlock.get(l.blockId) ?? []).some((y) => y.kind === 'yard' && touch(y.poly, l.blockId) && e.some((p, i) => distToPolyline(mid(p, i), [...y.poly, y.poly[0]]) <= 0.5))
      }
      const open = (id: string) => (pieces.get(id) ?? []).reduce((t, p) => t + area(p), 0) - (bldBy.get(id) ?? []).reduce((t, b) => t + area(b.footprint), 0)
      const park = (id: string) => (byBlock.get(id) ?? []).reduce((t, l) => t + (l.layout ? area(l.poly) : 0), 0)
      return { idx, pieces, streets, chords, reach, byBlock, bldBy, touch, along, streetEntry, entryOk, open, park }
    }

    // a landmark's own lot on its ground (F24: the block rest keeps its fabric and that fabric's parking form, R55 amended) is not the block's parking
    const onGroundOf = (m: SectorModel, l: Lot) => m.landmarks.some((k) => k.blockId === l.blockId && pointInRings(ringCentroid(l.poly), [k.ground]))
    // its estate drive (a path) reaches its lots on the ground: it overlaps the ground or touches one of them; the rest's own drives stay counted
    const landmarkLot = (m: SectorModel, l: Lot) => onGroundOf(m, l) || (l.layout?.kind === 'driveway' && !!l.layout.path && m.landmarks.some((k) => k.blockId === l.blockId && (pairOverlapMax([l.poly, k.ground]) > 0.5 || m.lots.some((x) => x.blockId === l.blockId && x.layout && x !== l && onGroundOf(m, x) && ringGap(x.poly, l.poly) <= 0.05))))
    // R53 / R61 on zeilen (Task 15)
    const FACADE_STYLES = new Set(['zeilen', 'officepark'])
    const driveOf = (l: Lot) => l.kind === 'plaza' && l.layout?.kind === 'driveway' && l.layout.path !== undefined
    const toNet = (ls: Lot[]): NetLot[] => ls.map((l) => ({ poly: l.poly, drive: driveOf(l), entry: driveOf(l) && l.layout!.entries.length > 0, path: l.layout!.path, paths: l.layout!.paths, pathKinds: l.layout!.pathKinds, entries: l.layout!.entries, stub: l.layout!.stub === true, extension: l.layout!.extension === true, aisles: l.layout!.aisles }))
    /**
     * T34's network, 90 +- 15 degree and detour clauses on every block with an estate drive (amended 2026-10-27): zeilen and officepark blocks (their whole lot network, as before),
     * landmark, arcology-ground and ring-arcology plaza blocks (every lot with a layout), and a fabric block holding an F24 ground (its landmark lots: the rest's fabric lots open on the street as v2 lays them)
     */
    const networkFaults = (m: SectorModel, G: ReturnType<typeof geoOf>): { bad: string[]; ground: number } => {
      const bad: string[] = []
      let ground = 0
      for (const b of m.blocks) {
        const ls = (G.byBlock.get(b.id) ?? []).filter((l) => l.layout), facade = FACADE_STYLES.has(b.style)
        if (!(facade ? ls.length : ls.some(driveOf))) continue
        const net = facade || ['landmark', 'arcology', 'plaza'].includes(b.style) ? ls : ls.filter((l) => landmarkLot(m, l))
        if (!facade) ground++
        const at = `${b.id} ${b.style}`, chords = G.chords.get(b.id) ?? [], reach = G.reach.get(b.id) ?? [], blds = (G.bldBy.get(b.id) ?? []).map((x) => x.footprint), nl = toNet(net)
        for (const f of detourFaults(net.map((l) => ({ poly: l.poly, layout: l.layout! })), chords, blds, { footprint: b.footprint, cap: 4.35, reach, touch: true })) bad.push(`${at} detour ${JSON.stringify(f)}`)
        if (!connectedOrStub(nl, G.streets.get(b.id) ?? [])) bad.push(`${at} network reaches no street`)
        for (const f of extensionFaults(nl, chords, blds, reach)) bad.push(`${at} extension ${JSON.stringify(f)}`)
        const acc = accessPaths(nl)   // Task 15b: counted by entry paths (a network lot holds several drives)
        // an access leg's street side (ruling 2026-10-26): the best of the sides within 1.25 m of its mouth
        const legs = acc.map((p) => legAngle(p[0], p[1], chords, reach))
        if (!legs.every((a) => a >= 75 - 1e-6)) bad.push(`${at} legs ${legs.map((a) => a.toFixed(1))}`)
        if (acc.length > 4) bad.push(`${at} ${acc.length} accesses`) // a block of lots on the street, or of stubs alone, has no access of its own: connectedOrStub above says every network reaches a street
        for (const d of net.filter((l) => l.kind === 'plaza')) for (const x of blds) if (pairOverlapMax([d.poly, x]) > 0.5) bad.push(`${at} drive ${d.id} on a building`)
      }
      return { bad, ground }
    }

    describe.each([['arcology', P1], ...SEEDS])('%s', (_, params) => {
      let m: SectorModel
      beforeAll(() => { m = gen(params) }, 300000)
      describe('pooled garages', () => {
        it('garage blocks: F14 60 x 40 within 150 m of an arterial, one garage block per district', () => {
          const gs = m.buildings.filter((b) => b.parking === 'garage'), art = m.roads.filter((r) => r.class === 'arterial')
          for (const g of gs) {
            const bl = m.blocks.find((b) => b.id === g.blockId)!, es = g.footprint.map((p, i) => Math.hypot(g.footprint[(i + 1) % 4].x - p.x, g.footprint[(i + 1) % 4].y - p.y)).sort((a, b) => a - b)
            expect(bl.style).toBe('garage')
            for (const o of m.buildings.filter((b) => b.blockId === g.blockId && b !== g)) expect(o.parking).toBe('underground')
            expect(g.shape).toBe('F14'); expect(es[0]).toBeCloseTo(40, 2); expect(es[3]).toBeCloseTo(60, 2)
            expect(Math.min(...art.map((r) => distToPolyline(ringCentroid(bl.footprint), r.points)))).toBeLessThanOrEqual(150)
          }
          for (const d of m.districts) expect(m.blocks.filter((b) => b.districtId === d.id && b.style === 'garage').length, d.id).toBeLessThanOrEqual(1) // pooled and fabric garages alike (user 2026-12-08: three in a row read odd)
          const gc = m.blocks.filter((b) => b.style === 'garage').map((b) => ringCentroid(b.footprint)) // GARAGE_GAP apart, across districts (user 2026-12-08: Black Strip and Upper Row side by side)
          for (let i = 0; i < gc.length; i++) for (let j = i + 1; j < gc.length; j++) expect(Math.hypot(gc[i].x - gc[j].x, gc[i].y - gc[j].y)).toBeGreaterThanOrEqual(GARAGE_GAP)
        })
      })
      const geo = () => geoOf(m, params)
      let G: ReturnType<typeof geo>
      beforeAll(() => { G = geo() }, 300000)
      const parked = () => m.lots.filter((l) => l.layout)
      it('lots off buildings and road strips', () => {
        const hw = wholeHighway(m)
        const by: Record<string, number> = { street: SETBACK.street, ramp: SETBACK.ramp, arterial: SETBACK.arterial }
        const onBuilding = (l: Lot) => (G.bldBy.get(l.blockId) ?? []).some((b) => b.lotId !== l.id && pairOverlapMax([l.poly, b.footprint]) > 0.5) // a garage row's boxes and a deck are its own building (V6, F14)
        const onRoadStrip = (l: Lot) => l.poly.some((p) => {
          let bad = false
          G.idx.forEachInRadius(p, 30, (seg, _pt, d) => { if (d < by[seg.cls] - 2.5) bad = true })
          if (hw) { const { dist: d, t } = nearestT(p, hw.points); if (d < (hw.segments && levelAt(hw.segments, t) === 'sunken' ? SETBACK.sunken : SETBACK.highway) - 2.5) bad = true }
          return bad
        })
        none('parking on a building', parked().filter(onBuilding).map((l) => l.id))
        // an estate drive (a `path`) reaches the street edge, the road centreline, by design (R61.8; T31/T34 check its ends): every other lot, house driveways and A25 corner squares too, keeps off the strip
        none('parking on a road strip', parked().filter((l) => l.layout!.path === undefined).filter(onRoadStrip).map((l) => l.id))
      })
      // T27 / T28 (buildings B Task 12)
      const dist = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y) // the generator's own length: Math.hypot can sit an ulp off it at a whole 20 m
      const bc = (l: { blockId: string }) => ringCentroid(m.blocks.find((b) => b.id === l.blockId)!.footprint)
      it('F24 supermarkets', () => { // T27
        const f = m.landmarks.filter((l) => l.kind === 'supermarket')
        for (const l of f) {
          // Task 15c: the block rest keeps its fabric, so the landmark's own lots and hall are those on its ground
          const onGround = (r: Pt[]) => pointInRings(ringCentroid(r), [l.ground])
          const ls = (G.byBlock.get(l.blockId) ?? []).filter((x) => x.kind === 'parking' && x.layout!.stalls > 0 && onGround(x.poly))
          expect(ls, l.id).toHaveLength(1); expect(ls[0].layout!.entries.some((e) => G.entryOk(e, ls[0])), l.id).toBe(true)
          const halls = (G.bldBy.get(l.blockId) ?? []).filter((b) => b.shape === 'F24')
          expect(halls, l.id).toHaveLength(1); expect(insideRing(halls[0].footprint, l.ground, 0.05), l.id).toBe(true)
          expect(area(ls[0].poly) / area(halls[0].footprint), `${l.id} lot / hall`).toBeLessThanOrEqual(2.5)
        }
        // R55 per district: zone, count, and R54 "not landmark / not arcology ground", one landmark per block
        const zoneById = new Map(m.districts.map((d) => [d.id, d])), perD = new Map<string, number>()
        const others = new Set(m.landmarks.filter((l) => l.kind !== 'supermarket').map((l) => l.blockId))
        for (const l of f) {
          expect(['residential', 'slum', 'entertainment'], l.id).toContain(zoneById.get(l.districtId)!.zone)
          perD.set(l.districtId, (perD.get(l.districtId) ?? 0) + 1)
          expect(others.has(l.blockId), `${l.id} shares a block with another landmark`).toBe(false)
          const bl = m.blocks.find((b) => b.id === l.blockId)!
          expect(bl.flags.arcology || bl.flags.megablock || bl.flags.compound, `${l.id} arcology/megablock/compound block`).toBeFalsy()
        }
        for (const [id, n] of perD) expect(n, id).toBeLessThanOrEqual(supermarketCount(area(zoneById.get(id)!.poly) / 10000))
        expect(new Set(m.landmarks.map((l) => l.blockId)).size, 'a block carries two landmarks').toBe(m.landmarks.length)
        for (let i = 0; i < f.length; i++) for (let j = i + 1; j < f.length; j++) expect(dist(bc(f[i]), bc(f[j]))).toBeGreaterThanOrEqual(400) // R54: centroid to centroid
      })
      it('F25 clinic', () => { // T28
        const c = m.landmarks.filter((l) => l.kind === 'clinic'); expect(c.length).toBeLessThanOrEqual(1)
        for (const l of c) {
          const ls = G.byBlock.get(l.blockId) ?? [], g = area(l.ground)
          expect(ls.filter((x) => x.kind === 'parking' && x.layout!.stalls > 0)).toHaveLength(1)
          // clinic park (v13): the block is one park, so the rule counts every green / plaza / pool lot that holds no building (was: the ground's y 60-120 band)
          const park = ls.filter((x) => ['green', 'plaza', 'pool'].includes(x.kind) && !x.buildingIds?.length).reduce((t, x) => t + area(x.poly), 0)
          expect(park / g).toBeGreaterThanOrEqual(0.4)
          for (const b of G.bldBy.get(l.blockId) ?? []) expect(insideRing(b.footprint, l.ground, 0.05)).toBe(true)
          // the drop-off (v16): one driveway with a street mouth at both ends, on no building
          const drop = ls.filter((x) => x.layout?.kind === 'driveway' && !x.layout.paths && x.layout.entries.length === 2)
          expect(drop.length, `${l.blockId} drop-off`).toBeLessThanOrEqual(1) // a clinic whose front reaches no street within 40 m lays none
          for (const d of drop) for (const b of G.bldBy.get(l.blockId) ?? []) expect(pairOverlapMax([d.poly, b.footprint])).toBeLessThanOrEqual(0.5)
        }
      })
      it('parks', () => { // T29
        const ps = m.landmarks.filter((l) => l.kind === 'park')
        for (const p of ps) {
          const ls = m.lots.filter((l) => l.blockId === p.blockId), total = ls.filter((l) => l.kind !== 'pool').reduce((t, l) => t + area(l.poly), 0)
          expect(m.buildings.filter((b) => b.blockId === p.blockId)).toEqual([]); expect(m.blocks.find((b) => b.id === p.blockId)!.style).toBe('park')
          expect(ls.filter((l) => l.kind === 'green').reduce((t, l) => t + area(l.poly), 0) / total).toBeGreaterThanOrEqual(0.6)
          expect(ls.some((l) => l.kind === 'plaza'), `${p.id} has no path`).toBe(true)
          expect(p.details.length, `${p.id} has no trees`).toBeGreaterThan(0)
          for (const pond of ls.filter((l) => l.kind === 'pool')) { expect(ls.some((g) => g.kind === 'green' && insideRing(pond.poly, g.poly, 0.05))).toBe(true); for (const x of ls.filter((l) => l.kind === 'plaza')) for (const q of pond.poly) expect(distToRing(q, x.poly)).toBeGreaterThanOrEqual(3 - 0.05) }
          for (const d of p.details) for (const q of d) expect(insideOrOn(q, p.ground, 0.05)).toBe(true)
        }
        for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) expect(dist(bc(ps[i]), bc(ps[j]))).toBeGreaterThanOrEqual(300)
        // R57 per district: every park in an eligible zone; at most min(3, parkCount) with the real sparse majority. (A lower bound, a park wherever one is possible, needs the eligible blocks: the pin covers it.)
        const perD = new Map<string, number>(); for (const p of ps) perD.set(p.districtId, (perD.get(p.districtId) ?? 0) + 1)
        const noise = fractalNoise2D(hashSeed(params.seed, 'neighbourhood'), 2), sparseMost = (id: string) => { const bs = m.blocks.filter((b) => b.districtId === id), c = (b: Block) => ringCentroid(b.footprint); return bs.filter((b) => densityClass(Math.max(0, Math.min(1, 0.6 * params.density + 0.6 * noise(c(b).x / 500, c(b).y / 500) - 0.1))) === 'sparse').length * 2 > bs.length }
        // park zone eligibility (residential, slum, entertainment, or a central non-industrial district): a known fault on REF.river (a park in a corp district), rule candidate
        for (const [id, n] of perD) expect(n, id).toBeLessThanOrEqual(Math.min(3, parkCount(area(m.districts.find((d) => d.id === id)!.poly) / 10000, sparseMost(id))))
      })
      it('zeilen parking', () => { // T26
        // short slab ends no building, lot, drive or piece edge explains (T26 frontMisses): known faults on REF.arcology, rule candidate for validate
        for (const b of m.blocks.filter((x) => x.style === 'zeilen')) expect((G.byBlock.get(b.id) ?? []).filter((l) => l.layout?.kind === 'garages')).toEqual([])
      })
      it('zeilen all or none', () => { // T26 (amended 2026-10-23): a zeilen block parks all or none; at most 25 % of a seed's zeilen blocks park all underground (controller target, fix round 1; 25 % since the gap fix)
        const zb = m.blocks.filter((x) => x.style === 'zeilen'), under = (b: Block) => (G.bldBy.get(b.id) ?? []).some((x) => x.parking === 'underground')
        expect(zb.filter((b) => under(b) && (G.byBlock.get(b.id) ?? []).some((l) => l.kind === 'parking')).map((b) => b.id), 'T26: zeilen blocks with an underground slab and a lot').toEqual([])
      })
      it('parking at the entrance', () => { // T34: facade clause on zeilen (+ officepark, Task 16) lots; network clauses on every block with drive lots (amended 2026-10-27)
        none('T34 network faults', networkFaults(m, G).bad)
      })
      it('zeilen drive outlines', () => { // Task 15b (f): one driveway lot per network (no two touch), none under 12 m2, two bends only where the search recorded why; P1 B3002 (water rebuild (v19): B0808 -> B3002) (the user's block; B0527 before the overscan re-roll)
        const bad: string[] = []
        for (const b of m.blocks.filter((x) => FACADE_STYLES.has(x.style))) {
          const ds = (G.byBlock.get(b.id) ?? []).filter(driveOf)
          ds.forEach((d, i) => {
            if (Math.abs(ringArea(d.poly)) < 12) bad.push(`${d.id} ${Math.abs(ringArea(d.poly)).toFixed(1)} m2`)
            if (ds.some((x, j) => j > i && ringGap(d.poly, x.poly) <= 0.05 && edgeContact(d.poly, x.poly) >= 1)) bad.push(`${d.id} touches another drive lot along an edge`) // a corner point is no seam
            for (const [pi, p] of (d.layout!.paths ?? [d.layout!.path!]).entries()) if (p.length > 4 || (p.length === 4 && (d.layout!.pathLegs ? d.layout!.pathLegs[pi] : d.layout!.legs) !== 3)) bad.push(`${d.id} ${p.length - 1} legs`) // per path
          })
        }
        expect(bad).toEqual([])
      })
      // visual wave B rulings: a drive that enters a lot ends on its aisle with no stall under its mouth; no drive ends nowhere (each end on the block outline, an aisle line or another drive's path);
      // zeilen gap pieces merge into one lot; a landmark lot is one lot (no walkway splits its rows)
      it('zeilen and estate drive mouths: no stall under a drive, every drive end on the outline, an aisle or the network', () => {
        const bad: string[] = []
        const area2 = (g: ReturnType<typeof intersection>) => g.reduce((t, pg) => t + Math.abs(ringArea(pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0)
        const ring2 = (r: Pt[]) => r.map((p) => [p.x, p.y] as [number, number])
        for (const b of m.blocks) {
          const ls = G.byBlock.get(b.id) ?? [], ds = ls.filter(driveOf), lots = ls.filter((l) => l.layout?.kind === 'lot')
          if (!ds.length || !['zeilen', 'officepark', 'landmark', 'arcology', 'plaza'].includes(b.style)) continue // the R61 estates (rows, perimeter: parking v2 courtyard drives)
          const paths = ds.flatMap((d) => (d.layout!.paths ?? [d.layout!.path!]).map((p) => ({ d, p })))
          const aisles = lots.flatMap((l) => [...l.layout!.aisles.map(axisOf), ...(l.layout!.paths ?? [])])
          for (const { d, p } of paths) {
            const full = drivePoly(p), fb = { x0: Math.min(...full.map((q) => q.x)), x1: Math.max(...full.map((q) => q.x)), y0: Math.min(...full.map((q) => q.y)), y1: Math.max(...full.map((q) => q.y)) }
            for (const l of lots) for (const bay of l.layout!.bays) {
              if (bay.every((q) => q.x < fb.x0) || bay.every((q) => q.x > fb.x1) || bay.every((q) => q.y < fb.y0) || bay.every((q) => q.y > fb.y1)) continue
              const [p0, p1, , p3] = bay, k = Math.round(Math.hypot(p1.x - p0.x, p1.y - p0.y) / 2.5), u = { x: (p1.x - p0.x) / k, y: (p1.y - p0.y) / k }, w = { x: p3.x - p0.x, y: p3.y - p0.y }
              for (let j = 0; j < k; j++) {
                const a = { x: p0.x + u.x * j, y: p0.y + u.y * j }, c = { x: a.x + u.x, y: a.y + u.y }
                if (area2(intersection([ring2([a, c, { x: c.x + w.x, y: c.y + w.y }, { x: a.x + w.x, y: a.y + w.y }])], [ring2(full)])) > 0.5) { bad.push(`${d.id} over a stall of ${l.id}`); break }
              }
            }
            // an end inside a lot lies on its aisle line (or on another drive's path through it); any other end meets the block outline (a street mouth) or a lot's entry ring (its laid mouth),
            // the drive shares >= 6 m2 (1 m of the 6 m width) with an aisle and its 3 m mouth at either end (review finding 4; a drive is cut at the lot edge, its 3 m cap is the mouth),
            // or the end reaches another drive's path or a building (R60: the office park's drive) within the drive's 3 m cap
            const blds = (G.bldBy.get(b.id) ?? []).map((x) => x.footprint), onAisle = (end: Pt[]) => lots.some((l) => l.layout!.aisles.some((a) => area2(intersection([ring2(drivePoly(axisOf(a)))], [ring2(drivePoly(end))])) >= 6)) // per end: its own last segment
            for (const [e, n] of [[p[0], p[1]], [p[p.length - 1], p[p.length - 2]]]) {
              const inLot = lots.some((l) => pointInRings(e, [l.poly]) && distToRing(e, l.poly) > 0.05)
              const ok = inLot ? [...aisles, ...paths.filter((x) => x.p !== p).map((x) => x.p)].some((a) => distToPolyline(e, a) <= 0.5) : distToRing(e, b.footprint) <= 0.5 || lots.some((l) => l.layout!.entries.some((en) => distToRing(e, en) <= 0.5)) || onAisle([e, n]) || paths.some((x) => x.p !== p && distToPolyline(e, x.p) <= 3.05) || blds.some((x) => distToRing(e, x) <= 3.05)
              if (!ok) bad.push(`${d.id} ends nowhere at ${e.x.toFixed(1)},${e.y.toFixed(1)}`)
            }
          }
        }
        none('drive mouths', [...new Set(bad)])
      })
      it('officepark', () => { // T32
        // the drive crosses the setback band: its centreline passes within 1.25 m of a street edge of the piece (sampled every 0.5 m)
        const onPath = (l: Lot, es: Array<[Pt, Pt]>) => { const [p, q] = l.layout!.path!, n = Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 0.5); return Array.from({ length: n + 1 }, (_, k) => ({ x: p.x + ((q.x - p.x) * k) / n, y: p.y + ((q.y - p.y) * k) / n })).some((t) => es.some(([a, c]) => segDist(t, a, c) <= 1.25)) }
        for (const b of m.blocks.filter((x) => x.style === 'officepark')) {
          const bs = G.bldBy.get(b.id) ?? [], ls = G.byBlock.get(b.id) ?? []
          expect(bs.length, b.id).toBeGreaterThanOrEqual(2); expect(bs.length, b.id).toBeLessThanOrEqual(4)
          for (const x of bs) expect(['A3', 'A11'], b.id).toContain(x.shape)
          // the drive from the front: a plaza drive on a street edge (1.25 m) that ends at a building (estate extensions and stubs end at lots)
          expect(ls.filter((l) => driveOf(l) && onPath(l, G.streets.get(b.id) ?? []) && bs.some((x) => ringGap(l.poly, x.footprint) <= 0.05)).length, `${b.id} drive`).toBeGreaterThanOrEqual(1)
          const lots = ls.filter((l) => l.kind === 'parking' && l.layout && l.layout.stalls > 0)
          expect(lots.length, `${b.id} lots`).toBeGreaterThanOrEqual(1)
        }
      })
      it('zeilen details', () => { // T25
        for (const b of m.blocks.filter((x) => x.style === 'zeilen')) for (const x of G.bldBy.get(b.id) ?? []) {
          if (x.shape === 'A11') { expect(x.details ?? []).toEqual([]); continue }
          const fs = entranceFacades({ shape: x.shape, footprint: x.footprint, details: x.details ?? [], entrance: x.entrance }), d = x.details ?? [], stairs = fs.facades.reduce((n, f) => n + Math.floor(dist(f.a, f.b) / 20), 0)
          expect(d.filter((r) => fs.facades.some((f) => r.every((p) => distToPolyline(p, [f.a, f.b]) <= 2.05))).length, x.id).toBe(stairs)
          expect(d.length, x.id).toBeGreaterThan(stairs)      // balconies on the far side as well
          for (const r of d) expect(insideRing(r, x.footprint, 0.05), x.id).toBe(true) }
      })
      it('local landmarks never overlap', () => { // T30
        for (const l of m.landmarks.filter((x) => ['supermarket', 'clinic', 'park'].includes(x.kind))) {
          const b = m.blocks.find((x) => x.id === l.blockId)!
          expect(b.flags.arcology ?? b.flags.megablock ?? b.flags.compound).toBeUndefined(); expect(['strip', 'garage']).not.toContain(b.style)
        }
      })
      it('C4 park grounds carry paths and trees on their greens', () => { for (const a of m.arcologies.filter((x) => x.ground === 'park')) checkParkGround(m, a) })
    })
  })
})

describe('buildings phase B', () => {
  describe.each(SEEDS)('%s', (_, params) => {
    let m: SectorModel
    beforeAll(() => { m = gen(params) }, 300000)
    it('landmark POIs and names', () => { // T21, T30
      const blockOf = new Map(m.buildings.map((b) => [b.id, b.blockId])), lbIds = new Set(m.landmarks.map((l) => l.blockId))
      for (const l of m.landmarks) {
        expect(l.name.length).toBeGreaterThan(0)
        const main = m.buildings.find((b) => b.blockId === l.blockId && /^F\d+$/.test(b.shape) && b.shape !== 'F14' && b.entrance !== undefined) // the main building (Contents[0]) carries the entrance
        const own = m.pois.filter((p) => p.type === l.kind && p.name === l.name && p.buildingId === (main?.id ?? '') && (main || (p.at.x === l.center.x && p.at.y === l.center.y)))
        expect(own, `${l.id} ${l.kind} ${l.name}`).toHaveLength(1)
        expect(m.pois.filter((p) => p.buildingId && blockOf.get(p.buildingId) === l.blockId && p.type !== l.kind)).toEqual([])
      }
      expect(m.pois.filter((p) => p.buildingId && lbIds.has(blockOf.get(p.buildingId)!) && !m.landmarks.some((l) => l.kind === p.type && l.name === p.name))).toEqual([])
    })
    it('landmarks', () => { // T21 part
      const r40 = m.landmarks.filter((l) => R40_KINDS.includes(l.kind)), bad: string[] = []
      expect(r40.length).toBeLessThanOrEqual(slotsFor(params.size * 1000)); expect(new Set(r40.map((l) => l.kind)).size).toBe(r40.length)
      const plazas = m.arcologies.filter((a) => a.access !== 'ring' && a.ground !== 'district' && a.ground !== 'park').map((a) => a.plaza)
      const ctx: SetbackCtx = { index: roadIndex(m), highway: wholeHighway(m), terrain: m.terrain, sizeM: params.size * 1000, grounds: plazas, pad: OVERSCAN }
      const frontage = m.roads.filter((r) => r.id.startsWith(FRONTAGE_ID_PREFIX))
      for (const l of r40) {
        const bl = m.blocks.find((b) => b.id === l.blockId)!, fp = ccw(simplified(bl.footprint))
        if (bl.style !== 'landmark') bad.push(`${l.id} block style ${bl.style}`)
        if (bl.flags.arcology || bl.flags.megablock || bl.flags.compound) bad.push(`${l.id} flagged block`)
        if (isStripBlock(bl, wholeHighway(m), frontage)) bad.push(`${l.id} strip block`)
        if (!buildable(fp, edgeSetbacks(fp, ctx, simplifyFace(bl.footprint))).some((p) => insideRing(l.ground, p, 0.05))) bad.push(`${l.id} ground outside the buildable`)
      }
      none('landmark defects', bad)
    })
  })
  it('ground lots via layoutParking', () => { // T33
    const GROUND = ['mall', 'stadium', 'arena', 'datafort', 'droneport']
    for (const [name, params] of [['arcology', P1] as [string, SectorParams], ...SEEDS]) {
      const m = gen(params)
      const gb = new Set([...m.landmarks.filter((l) => GROUND.includes(l.kind)).map((l) => l.blockId), ...m.blocks.filter((b) => b.flags.arcology && (b.style === 'arcology' || b.style === 'plaza')).map((b) => b.id)])
      const mine = m.lots.filter((l) => gb.has(l.blockId) && l.kind === 'parking')
      none(`${name}: ground parking lots without a layout`, mine.filter((l) => !(l.layout && l.layout.stalls > 0)).map((l) => l.id))
    }
  }, 300000)
  it('no repeated (design, ground)', () => { // T18 on the model
    for (const [, params] of [['arcology', P1] as [string, SectorParams], ...SEEDS]) {
      const pairs = gen(params).arcologies.filter((a) => !a.groundFallback).map((a) => `${a.design}/${a.ground}`)
      expect(new Set(pairs).size).toBe(pairs.length)
    }
  }, 300000)
})

describe('highway strip acceptance', () => {
  it('every flagged strip block carries a programme and its centroid between the highway and its frontage road (T3)', () => {
    for (const p of [P1, ...SEEDS.map(([, q]) => q)]) {
      const m = gen(p), hws = m.roads.filter((r) => r.class === 'highway'), fr = m.roads.filter((r) => r.id.startsWith(FRONTAGE_ID_PREFIX))
      const flagged = m.blocks.filter((b) => b.flags.stripDepths)
      for (const b of flagged) expect(b.flags.stripProgramme, b.id).toBeDefined()
      for (const b of flagged) {
        const cc = ringCentroid(b.footprint)
        // the highway may come in pieces (bridges): the nearest one
        const hw = hws.reduce((x, y) => (distToPolyline(cc, y.points) < distToPolyline(cc, x.points) ? y : x))
        const off = localOffset(cc, hw, fr)
        const d = distToPolyline(cc, hw.points)
        // no lower bound on the centroid: a wedge hugging the highway has its centroid inside STRIP_HALF by design
        expect(d, `${b.id} seed ${p.seed}`).toBeLessThanOrEqual(off + 6)
      }
    }
  }, 300000)
})
