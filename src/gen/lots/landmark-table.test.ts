import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../rng'
import { pointInRings, ringArea, type Pt } from '../geometry'
import { LANDMARK_KINDS, R40_KINDS, type LandmarkKind } from '../types'
import { CONTENTS, LANDMARK_DEFS, dropoffLot, landmarkLots, type Contents } from './landmark-table'
import { insideOrOn, insideRing, pairOverlapMax, rectPoly, ringGap } from './fixtures'
import { accepted } from './fitbox'
import { axisOf } from './entrance'

const ccw = (r: { x: number; y: number }[]) => (ringArea(r) < 0 ? [...r].reverse() : r)

describe('landmark table', () => {
  it('landmark table', () => {
    expect(LANDMARK_KINDS).toHaveLength(25); expect(R40_KINDS).toHaveLength(22); expect(LANDMARK_KINDS.map((k) => LANDMARK_DEFS[k].id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'F13', 'F15', 'F16', 'F17', 'F18', 'F19', 'F20', 'F21', 'F22', 'F23', 'F24', 'F25', 'F26'])
    expect(LANDMARK_DEFS.stadium).toMatchObject({ ground: [160, 150], zones: ['fringe'], rarity: 0.08 }); expect(LANDMARK_DEFS.arena.ground).toEqual([110, 140]); expect(LANDMARK_DEFS.fortress.rarity).toBe(0.02); expect(LANDMARK_DEFS.church.zones).toEqual(['mixed', 'residential'])
  })
  it('landmark contents stay in their ground', () => { // every kind in CONTENTS; later tasks extend it for free
    for (const [k, fn] of Object.entries(CONTENTS)) for (let s = 0; s < 20; s++) {
      const [gw, gd] = LANDMARK_DEFS[k as LandmarkKind].ground, c = fn!(gw, gd, mulberry32(s)), g = rectPoly(0, 0, gw, gd)
      const boxes = (c.lots ?? []).map(({ box: [x0, y0, x1, y1] }) => rectPoly(x0, y0, x1 - x0, y1 - y0))
      for (const p of [...c.buildings.flatMap((b) => [...b.footprint, ...b.details.flat()]), ...c.details.flat(), ...c.subs.flatMap((x) => x.poly), ...(c.greens ?? []).flat(), ...boxes.flat()]) expect(insideOrOn(p, g, 0.05), k).toBe(true)
      for (const b of boxes) expect(pairOverlapMax([b, ...c.buildings.map((x) => x.footprint)]), `${k} lot`).toBeLessThanOrEqual(0.5)
      for (const b of c.buildings) expect(Math.abs(ringArea(b.footprint)) < 60 || accepted(ccw(b.footprint)), `${k} building`).toBe(true)
      expect(pairOverlapMax(c.buildings.map((b) => b.footprint)), k).toBeLessThanOrEqual(0.5)
    }
  })
  it('landmark lots tile the piece and keep buildings in the ground lot', () => {
    const piece = rectPoly(0, 0, 200, 160), ground = { origin: { x: 80, y: 60 }, angle: 0, w: 40, d: 40 }
    const c: Contents = { buildings: [{ footprint: rectPoly(0, 4, 30, 30), details: [] }], details: [], subs: [{ poly: rectPoly(0, 0, 40, 14), kind: 'plaza' }], filler: 'green' }
    const { lots } = landmarkLots('F1', c, ground, [piece], mulberry32(1))
    expect(pairOverlapMax(lots.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
    expect(Math.abs(lots.reduce((a, l) => a + Math.abs(ringArea(l.poly)), 0) - 200 * 160)).toBeLessThan(1)
    const home = lots.find((l) => l.buildings.length)!; expect(home.kind).toBe('green'); expect(insideRing(home.buildings[0].footprint, home.poly, 0.05)).toBe(true)
    expect(lots.filter((l) => l.kind === 'plaza')).toHaveLength(1); expect(lots.filter((l) => l.kind === 'yard').length).toBeGreaterThanOrEqual(1)
    expect(home.buildings[0].entrance).toBe(0) // its y = 0 edge faces the ground front
  })
  it('the first contents building is the main one: it takes the entrance (tvtower: the shaft, not the larger annex)', () => { // M3
    const piece = rectPoly(0, 0, 200, 160), ground = { origin: { x: 60, y: 50 }, angle: 0, w: 50, d: 50 }
    const blds = landmarkLots('F13', CONTENTS.tvtower!(50, 50, mulberry32(1)), ground, [piece], mulberry32(1)).lots.flatMap((l) => l.buildings)
    expect(blds).toHaveLength(2)
    const main = blds.filter((b) => b.entrance !== undefined)
    expect(main).toHaveLength(1); expect(Math.abs(ringArea(main[0].footprint))).toBeLessThan(100) // the shaft (Ø 9), not the 240 m2 annex
  })
  it('a landmark parking box becomes a laid-out lot serving the main building', () => { // R48, T33 unit
    const piece = rectPoly(0, 0, 200, 160), ground = { origin: { x: 30, y: 10 }, angle: 0, w: 130, d: 130 }
    const c: Contents = { buildings: [{ footprint: rectPoly(5, 45, 120, 80), details: [] }], details: [], subs: [], filler: 'yard', lots: [{ box: [20, 0, 110, 40], front: 'back', street: 'front' }] }
    const park = landmarkLots('F15', c, ground, [piece], mulberry32(1)).lots.filter((l) => l.parking)
    expect(park).toHaveLength(1); expect(park[0].parking!.layout.stalls).toBeGreaterThan(0); expect(park[0].parking!.serves).toHaveLength(1)
  })
  it('the clinic drop-off: a U drive from the street to the entrance round a green island, clear of the building and the lot', () => {
    const c = CONTENTS.clinic!(140, 120, mulberry32(1)), g = { origin: { x: 0, y: 0 }, angle: 0, w: 140, d: 120 }
    const out = landmarkLots('F25', c, g, [rectPoly(-5, -5, 150, 130)], mulberry32(1)), main = out.lots.flatMap((l) => l.buildings)[0], lot = out.lots.find((l) => l.parking)!
    const d = dropoffLot(c, g, rectPoly(-10, -12, 160, 140))!, path = d.parking!.layout.path!
    expect(d.parking!.layout.kind).toBe('driveway'); expect(d.parking!.layout.entries).toHaveLength(2)
    for (const p of [path[0], path.at(-1)!]) expect(Math.abs(p.y + 12)).toBeLessThan(1e-6) // both ends on the block outline
    expect(ringGap(d.poly, main.footprint)).toBeLessThanOrEqual(1); expect(pairOverlapMax([d.poly, main.footprint])).toBeLessThanOrEqual(0.5); expect(pairOverlapMax([d.poly, lot.poly])).toBeLessThanOrEqual(0.5)
    const island = out.lots.filter((l) => l.kind === 'green' && pointInRings({ x: 50, y: 15 }, [l.poly]))
    expect(island).toHaveLength(1); expect(Math.abs(ringArea(island[0].poly))).toBeGreaterThanOrEqual(250); expect(pairOverlapMax([d.poly, island[0].poly])).toBeLessThanOrEqual(0.5)
    expect(dropoffLot(c, g, rectPoly(-10, -60, 160, 190))).toBeNull() // the street 60 m off: no drop-off
  })
  it('the clinic drop-off keeps its legs within 15 degrees of the street normal, and is left out when the street side is slanted more', () => {
    const c = CONTENTS.clinic!(140, 120, mulberry32(1)), g = { origin: { x: 0, y: 0 }, angle: 0, w: 140, d: 120 }, fp = rectPoly(-10, -12, 160, 140)
    const side = (a: Pt, b: Pt) => ({ pts: [a, b], chord: [a, b] as [Pt, Pt] })
    const flat = [side({ x: -10, y: -12 }, { x: 150, y: -12 })], slanted = [side({ x: -10, y: -12 }, { x: 150, y: -12 + 160 * Math.tan((20 * Math.PI) / 180) })]
    expect(dropoffLot(c, g, fp, flat)).not.toBeNull()
    expect(dropoffLot(c, g, fp, slanted)).toBeNull()
  })
  it('a landmark ground lot is one lot: no walkway, rows continuous, modules with no gap between them', () => { // visual wave B ruling (P1 B4801: the clinic read as six lots)
    const piece = rectPoly(-20, -20, 200, 180)
    for (const [k, gw, gd] of [['clinic', 140, 120], ['supermarket', 70, 70]] as const) for (let s = 0; s < 6; s++) {
      const c = CONTENTS[k]!(gw, gd, mulberry32(s)), park = landmarkLots(k === 'clinic' ? 'F25' : 'F24', c, { origin: { x: 0, y: 0 }, angle: 0, w: gw, d: c.depth ?? gd }, [piece], mulberry32(s)).lots.filter((l) => l.parking)
      expect(park, k).toHaveLength(1)
      const L = park[0].parking!.layout
      expect(L.walkways, k).toEqual([])
      // every bay runs the lot's whole row: one bay per row side, so no gap opens between modules or along a row
      const rows = L.aisles.length * 2
      expect(L.bays.length, k).toBeLessThanOrEqual(rows)
      if (k === 'supermarket') expect(L.stalls).toBeLessThanOrEqual(120)
      // modules side by side (review finding 5): every bay far edge is a seam (another bay's far edge lies on it) or lies at the lot edge, at most half the grid rest in
      const poly = park[0].poly, ring = [...poly, poly[0]], mid = (b: { x: number; y: number }[]) => ({ x: (b[2].x + b[3].x) / 2, y: (b[2].y + b[3].y) / 2 })
      const [q0, q1] = axisOf(L.aisles[0]), ln = Math.hypot(q1.x - q0.x, q1.y - q0.y), across = (q: { x: number; y: number }) => ((q.x - q0.x) * -(q1.y - q0.y) + (q.y - q0.y) * (q1.x - q0.x)) / ln
      const D = Math.max(...poly.map(across)) - Math.min(...poly.map(across)), rest = (D - 16 * L.aisles.length) / 2
      for (const b of L.bays) {
        const m = mid(b), seam = L.bays.some((o) => o !== b && Math.hypot(mid(o).x - m.x, mid(o).y - m.y) <= 0.05 + Math.hypot(b[2].x - b[3].x, b[2].y - b[3].y) && Math.abs(across(mid(o)) - across(m)) <= 0.05)
        const edge = Math.min(...ring.slice(1).map((q, i) => { const p0 = ring[i], dx = q.x - p0.x, dy = q.y - p0.y, t = Math.max(0, Math.min(1, ((m.x - p0.x) * dx + (m.y - p0.y) * dy) / (dx * dx + dy * dy))); return Math.hypot(p0.x + t * dx - m.x, p0.y + t * dy - m.y) }))
        expect(seam || edge <= rest + 0.05, `${k} bay far edge ${edge.toFixed(2)} m in, rest ${rest}`).toBe(true)
      }
      if (k === 'clinic') expect(L.stalls).toBe(126)
    }
  })
  it('every kind has contents', () => { for (const k of R40_KINDS) expect(CONTENTS[k], k).toBeDefined() })
})
