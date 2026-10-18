import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../rng'
import { ZONE_TYPES, type ZoneType } from '../types'
import { CAP_SHARE, K_OF_USE, STRATEGY, demandOf, landValue, planFor, strategyFor, strategyRow, type ParkForm, useK, PARK_ODDS, edgeOf, layoutBox, layoutParking, opposite, parkPlan, parkingMode, poolGarages, type PoolBlock } from './parking'
import { ringArea, type Pt } from '../geometry'
import type { ParkingLayout } from '../types'
import type { DensityClass } from './shapes'
import type { Rng } from '../rng'
import type { BlockStyle } from '../types'
import { insideRing, rectPoly } from './fixtures'

describe('parking budget', () => {
  it('budget table rows sum to 100', () => { for (const z of ZONE_TYPES) for (const d of ['sparse', 'dense', 'packed'] as const) expect(PARK_ODDS[z][d].reduce((a, b) => a + b, 0), `${z} ${d}`).toBe(100) }) // T1
  it('skipped styles draw nothing', () => {
    for (const f of ['plaza', 'megablock', 'compound', 'garage'] as const) { const r = mulberry32(5); expect(parkingMode('industrial', 'dense', f, false, r)).toBe('none'); expect(r.next()).toBe(mulberry32(5).next()) }
    expect(parkingMode('industrial', 'dense', 'bigbox', true, mulberry32(5))).toBe('none')
  })
  it('residential sparse never parks underground, slum mostly not at all', () => {
    const draw = (z: ZoneType, d: DensityClass) => Array.from({ length: 1000 }, (_, s) => parkingMode(z, d, 'rows', false, mulberry32(s)))
    expect(draw('residential', 'sparse')).not.toContain('underground')
    expect(draw('slum', 'dense').filter((m) => m === 'none').length).toBeGreaterThan(800)
  })
  it('cap share', () => { expect(CAP_SHARE.slum).toBe(0.15) })
  it('a small hall gets two modules behind its lane (507 m2), one (299 m2) when the cap allows only that; a 5-stall block one module; the cap still wins', () => {
    expect(parkPlan(500, 10000, 'bigbox', 'industrial', mulberry32(1))!.area).toBe(507) // 8 stalls = 200 m2
    expect(parkPlan(500, 10000, 'sheds', 'industrial', mulberry32(1))!.area).toBe(507)
    expect(parkPlan(500, 800, 'bigbox', 'industrial', mulberry32(1))!.area).toBe(299) // cap 400 m2
    expect(parkPlan(2000, 10000, 'bigbox', 'industrial', mulberry32(1))!.area).toBe(750) // k 1.5: 30 stalls
    expect(parkPlan(1000, 10000, 'rows', 'residential', mulberry32(1))!.area).toBe(208) // 5 stalls = 125 m2, lifted to a module
    expect(parkPlan(1000, 1000, 'rows', 'residential', mulberry32(1))).toBeNull() // cap 200 m2 < one module
    expect(parkPlan(2000, 500, 'bigbox', 'industrial', mulberry32(1))!.area).toBe(250) // cap 250 m2 < 299: the cap wins, no lane floor
  })
  it('demand, cap and minimum', () => {
    expect(parkPlan(4000, 10000, 'bigbox', 'industrial', mulberry32(1))!.area).toBe(1500)
    const p = parkPlan(20000, 2000, 'shophouse', 'residential', mulberry32(1))!
    expect(p.area).toBe(400); expect(p.capArea).toBe(400); expect(p.street).toBe(false)
    expect(parkPlan(400, 10000, 'rows', 'residential', mulberry32(1))).toBeNull() // 2 stalls
    expect(parkPlan(1000, 1000, 'villas', 'residential', mulberry32(1))).not.toBeNull()
    expect(parkPlan(4000, 10000, 'shophouse', 'entertainment', mulberry32(1))!.street).toBe(true)
  })
})

describe('parking layout box', () => {
  const B = (w: number, d: number) => ({ origin: { x: 0, y: 0 }, angle: 0, w, d })
  const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y)
  const boxOf = (p: Pt[]) => ({ x0: Math.min(...p.map((q) => q.x)), x1: Math.max(...p.map((q) => q.x)), y0: Math.min(...p.map((q) => q.y)), y1: Math.max(...p.map((q) => q.y)) })
  const long = (p: Pt[]) => { const b = boxOf(p); return b.x1 - b.x0 > b.y1 - b.y0 ? 'x' : 'y' }
  it('every front: all rings inside the box, lane against the served edge, entries on the street edge', () => {
    const box = B(40, 30), near = (p: Pt, [a, b]: [Pt, Pt]) => { const dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))); return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) }
    for (const front of ['front', 'back', 'start', 'end'] as const) {
      const street = opposite(front), l = layoutBox(box, front, street, 'fire', mulberry32(1)), srv = edgeOf(box, front), st = edgeOf(box, street)
      expect(l.stalls, front).toBeGreaterThan(0)
      for (const r of [...l.bays, ...l.aisles, ...l.lanes, ...l.walkways, ...l.islands, ...l.entries]) for (const p of r) expect(p.x >= -1e-6 && p.x <= 40 + 1e-6 && p.y >= -1e-6 && p.y <= 30 + 1e-6, `${front} ${p.x},${p.y}`).toBe(true)
      expect(l.lanes[0].filter((p) => near(p, srv) < 1e-6).length, front).toBeGreaterThanOrEqual(2)
      for (const e of l.entries) expect(e.filter((p) => near(p, st) < 1e-6).length, front).toBe(2)
    }
  })
  it('60 x 40, front on the long side: rows parallel', () => {
    const l = layoutBox(B(60, 40), 'front', 'back', 'fire', mulberry32(1))
    expect(l.aisles.map(long)).toEqual(['x', 'x']); expect(l.lanes).toHaveLength(1); expect(boxOf(l.lanes[0]).y1).toBeCloseTo(7, 6)
    expect(l.walkways).toHaveLength(1); expect(l.islands).toHaveLength(8); expect(l.entries).toHaveLength(2); expect(l.stalls).toBe(72)
  })
  it('30 x 60, front on the short side: rows perpendicular', () => {
    const l = layoutBox(B(30, 60), 'front', 'back', 'fire', mulberry32(1))
    expect(l.aisles.map(long)).toEqual(['y']); expect(l.stalls).toBe(40); expect(l.entries).toHaveLength(1); expect(l.islands).toHaveLength(2)
  })
  it('20 x 16 without a lane: the single aisle', () => {
    const l = layoutBox(B(20, 16), 'front', 'back', 'none', mulberry32(1))
    expect(l.aisles.map(long)).toEqual(['x']); expect(l.walkways).toHaveLength(0); expect(l.islands).toHaveLength(0); expect(l.stalls).toBe(12)
  })
  it('bays are whole stalls, 5 m deep; stalls = drawn stalls; entries on the street edge', () => {
    for (const [w, d] of [[60, 40], [30, 60], [20, 16], [47, 83], [90, 35]]) for (const lane of ['fire', 'walk', 'none'] as const) {
      const l = layoutBox(B(w, d), 'front', 'back', lane, mulberry32(w))
      for (const b of l.bays) { const s = dist(b[0], b[1]) / 2.5; expect(Math.abs(s - Math.round(s))).toBeLessThan(1e-6); expect(dist(b[1], b[2])).toBeCloseTo(5, 6) }
      for (const g of [l.bays, l.aisles, l.lanes, l.walkways, l.islands, l.entries]) for (const p of g) expect(ringArea(p)).toBeGreaterThan(0)
      expect(l.stalls).toBe(l.bays.reduce((t, b) => t + Math.round(dist(b[0], b[1]) / 2.5), 0))
      for (const e of l.entries) for (const p of e) expect(p.y).toBeGreaterThanOrEqual(d - 1 - 1e-6)
    }
  })
  it('side lot: lane on the served edge, entries on the street edge', () => {
    const l = layoutBox(B(40, 30), 'start', 'front', 'fire', mulberry32(2))
    for (const p of l.lanes[0]) expect(p.x).toBeLessThanOrEqual(7 + 1e-6)
    for (const e of l.entries) for (const p of e) expect(p.y).toBeLessThanOrEqual(1 + 1e-6)
  })
  it('fixed metres come from the geometry', () => {
    const l = layoutBox(B(60, 40), 'front', 'back', 'fire', mulberry32(1))
    const sz = (p: Pt[]) => { const b = boxOf(p); return [b.x1 - b.x0, b.y1 - b.y0].sort((x, y) => x - y) }
    for (const a of l.aisles) expect(sz(a)[0]).toBeCloseTo(6, 6)
    expect(sz(l.walkways[0])[0]).toBeCloseTo(3, 6)
    for (const i of l.islands) { const [a, b] = sz(i); expect(a).toBeCloseTo(2, 6); expect(b).toBeCloseTo(5, 6) }
    for (const e of l.entries) { const [a, b] = sz(e); expect(a).toBeCloseTo(1, 6); expect(b).toBeCloseTo(8, 6) }
    const b = boxOf(l.lanes[0]); expect(b.y1 - b.y0).toBeCloseTo(7, 6)
  })
  it('lane none and walk fill the right lists', () => {
    const n = layoutBox(B(20, 16), 'front', 'back', 'none', mulberry32(1))
    expect(n.lanes).toHaveLength(0); expect(n.walkways).toHaveLength(0)
    const w = layoutBox(B(20, 16 + 3), 'front', 'back', 'walk', mulberry32(1))
    expect(w.lanes).toHaveLength(0); expect(w.walkways).toHaveLength(1)
    const b = boxOf(w.walkways[0]); expect(b.y1 - b.y0).toBeCloseTo(3, 6)
  })
  it('under one module: nothing', () => { expect(layoutBox(B(12, 40), 'front', 'back', 'none', mulberry32(1)).stalls).toBe(0) })
  it('single bay (user ruling 2026-10-17): aisle 6 + bay 5, >= 4 stalls, entry on the aisle at the street edge', () => {
    const sz = (p: Pt[]) => { const b = boxOf(p); return [b.x1 - b.x0, b.y1 - b.y0].sort((x, y) => x - y) }
    // [w, d, street]: rows along the long side; the aisle flush on a long street edge, or its end on a short one
    for (const [w, d, street] of [[20, 11, 'back'], [11, 20, 'back'], [30, 12, 'end'], [10, 11, 'back'], [11, 10, 'start']] as const) {
      const l = layoutBox(B(w, d), 'front', street, 'none', mulberry32(w), true), tag = `${w} x ${d} ${street}`
      expect(l.bays, tag).toHaveLength(1); expect(l.aisles).toHaveLength(1); expect(l.islands).toHaveLength(0); expect(l.walkways).toHaveLength(0); expect(l.entries).toHaveLength(1)
      expect(sz(l.aisles[0])[0]).toBeCloseTo(6, 6); expect(dist(l.bays[0][1], l.bays[0][2])).toBeCloseTo(5, 6); expect(ringArea(l.bays[0])).toBeGreaterThan(0)
      expect(l.stalls).toBe(Math.round(dist(l.bays[0][0], l.bays[0][1]) / 2.5)); expect(l.stalls).toBe(Math.floor(Math.max(w, d) / 2.5))
      expect(l.stalls).toBeGreaterThanOrEqual(4)
      const bx = boxOf(l.bays[0]), ax = boxOf(l.aisles[0]), ov = Math.max(0, Math.min(bx.x1, ax.x1) - Math.max(bx.x0, ax.x0)) * Math.max(0, Math.min(bx.y1, ax.y1) - Math.max(bx.y0, ax.y0))
      expect(ov).toBeLessThan(1e-6) // the bay beside the aisle
      for (const r of [...l.bays, ...l.aisles, ...l.entries]) for (const p of r) expect(p.x >= -1e-6 && p.x <= w + 1e-6 && p.y >= -1e-6 && p.y <= d + 1e-6, tag).toBe(true)
      const e = boxOf(l.entries[0]), onEdge = street === 'back' ? e.y1 > d - 1e-6 : street === 'end' ? e.x1 > w - 1e-6 : e.x0 < 1e-6
      expect(onEdge, tag).toBe(true)
      expect(Math.max(0, Math.min(e.x1, ax.x1) - Math.max(e.x0, ax.x0)) * Math.max(0, Math.min(e.y1, ax.y1) - Math.max(e.y0, ax.y0)), tag).toBeGreaterThan(0) // the entry opens on the aisle
    }
    expect(layoutBox(B(20, 11), 'front', 'back', 'none', mulberry32(1)).stalls).toBe(0) // only when asked
    expect(layoutBox(B(9, 11), 'front', 'back', 'none', mulberry32(1), true).stalls).toBe(0) // under 4 stalls
    expect(layoutBox(B(20, 16), 'front', 'back', 'none', mulberry32(1), true).bays.length).toBeGreaterThanOrEqual(2) // a double module still wins
  })
})

describe('parking layout polygon', () => {
  const inside = (l: ParkingLayout, area: Pt[], tol = 0.05) => [...l.bays, ...l.aisles, ...l.lanes, ...l.walkways, ...l.islands, ...l.entries].every((r) => insideRing(r, area, tol))
  it('rotated front keeps everything inside and aligned', () => {
    const a = 0.6, R = (x: number, y: number) => ({ x: 100 + x * Math.cos(a) - y * Math.sin(a), y: 50 + x * Math.sin(a) + y * Math.cos(a) })
    const area = [R(0, 0), R(60, 0), R(60, 40), R(0, 40)], l = layoutParking(area, [R(0, 0), R(60, 0)], mulberry32(3))!
    expect(inside(l, area, 1e-6)).toBe(true); expect(Math.abs(Math.sin(l.angle - a))).toBeLessThan(1e-6); expect(l.stalls).toBe(72)
  })
  it('trapezoid and L areas', () => {
    const P = (...a: number[][]) => a.map(([x, y]) => ({ x, y }))
    for (const area of [P([0, 0], [80, 0], [60, 50], [0, 50]), P([0, 0], [90, 0], [90, 30], [40, 30], [40, 70], [0, 70])]) {
      const l = layoutParking(area, [area[0], area[1]], mulberry32(4))!
      expect(inside(l, area)).toBe(true); expect(l.stalls).toBeGreaterThan(0)
    }
  })
  it('one module is the minimum (T4)', () => {
    const sq = (w: number, d: number) => rectPoly(0, 0, w, d), far = [{ x: 0, y: -10 }, { x: 1, y: -10 }]
    expect(layoutParking(sq(12, 40), far, mulberry32(1), { lane: 'none' })).toBeNull()
    const l = layoutParking(sq(13, 16), far, mulberry32(1), { lane: 'none' })!
    expect(l.bays).toHaveLength(2); expect(l.stalls).toBe(6) // 5 + 5 stalls less the 4-stall entry cut
  })
  it('a street on the served front throws (M3)', () => {
    expect(() => layoutParking(rectPoly(0, 0, 40, 30), [{ x: 0, y: 0 }, { x: 40, y: 0 }], mulberry32(2), { street: [{ x: 0, y: 0 }, { x: 40, y: 0 }] })).toThrow()
  })
  it('street edge from opts', () => {
    const area = rectPoly(0, 0, 40, 30), l = layoutParking(area, [{ x: 0, y: 0 }, { x: 0, y: 30 }], mulberry32(2), { street: [{ x: 0, y: 30 }, { x: 40, y: 30 }] })!
    for (const e of l.entries) for (const p of e) expect(p.y).toBeGreaterThanOrEqual(29 - 1e-6)
  })
})

describe('land value', () => {
  it('zone base, centre and edge, density', () => {
    const S = 4000, C = { x: 2000, y: 2000 }, mid = { x: 2000, y: 700 }, edge = { x: 2000, y: 300 }
    expect(landValue('corp', C, S, 'dense')).toBe(4); expect(landValue('corp', mid, S, 'dense')).toBe(3); expect(landValue('corp', edge, S, 'dense')).toBe(2)
    expect(landValue('residential', mid, S, 'packed')).toBe(3); expect(landValue('residential', mid, S, 'sparse')).toBe(1)
    expect(landValue('industrial', mid, S, 'dense')).toBe(1); expect(landValue('docks', edge, S, 'dense')).toBe(0)
  })
  it('land value clamps to 0-4', () => {
    expect(landValue('corp', { x: 2000, y: 2000 }, 4000, 'packed')).toBe(4)
    expect(landValue('slum', { x: 100, y: 100 }, 4000, 'sparse')).toBe(0)
  })
})

describe('parking strategy', () => {
  const share = (f: (r: Rng) => boolean) => Array.from({ length: 2000 }, (_, s) => f(mulberry32(s))).filter(Boolean).length / 2000
  it('k table', () => {
    expect(K_OF_USE['mall']).toBe(2.5); expect(K_OF_USE['office tower']).toBe(1.5); expect(K_OF_USE['factory hall']).toBe(1); expect(K_OF_USE['apartment slabs']).toBe(1)
    expect(K_OF_USE['hive cell']).toBe(0); expect(K_OF_USE['parking garage']).toBe(0)
    expect(useK('terrace', 'residential')).toBeCloseTo(0.7, 9); expect(useK('rows', 'residential')).toBe(1); expect(useK('podium', 'corp')).toBeCloseTo(2, 9)
  })
  it('demand per block', () => {
    expect(demandOf(1000, 1, 'bigbox', 'entertainment')).toBe(25); expect(demandOf(1000, 1, 'bigbox', 'industrial')).toBe(10)
    expect(demandOf(1000, 4, 'terrace', 'residential')).toBe(7); expect(demandOf(900, 3, 'villas', 'residential')).toBe(6)
  })
  it('rows of the table', () => {
    expect(strategyRow('bigbox', 'docks')).toBe('industrial'); expect(strategyRow('bigbox', 'corp')).toBe('retail'); expect(strategyRow('sheds', 'slum')).toBe('industrial')
    expect(strategyRow('strip', 'residential')).toBe('retail'); expect(strategyRow('blockfill', 'corp')).toBe('courtyard'); expect(strategyRow('garage', 'corp')).toBe('none')
    for (const r of Object.values(STRATEGY)) expect(r).toHaveLength(5)
  })
  it('fixed cells draw nothing', () => {
    for (const [f, z, v, k] of [['podium', 'corp', 2, 'hidden'], ['villas', 'residential', 0, 'driveway'], ['plaza', 'corp', 4, 'none'], ['rows', 'residential', 3, 'street'], ['rows', 'residential', 4, 'hidden'], ['tower-park', 'corp', 3, 'hidden'], ['shophouse', 'corp', 4, 'hidden']] as const) {
      const r = mulberry32(9); expect(strategyFor({ fabric: f, zone: z }, v, r).kind, `${f} ${v}`).toBe(k); expect(r.next()).toBe(mulberry32(9).next())
    }
  })
  it('sometimes odds', () => {
    const kind = (f: BlockStyle, z: ZoneType, v: number, k: string) => share((r) => strategyFor({ fabric: f, zone: z }, v, r).kind === k)
    expect(kind('sheds', 'industrial', 2, 'industrial')).toBeCloseTo(0.9, 1); expect(kind('bigbox', 'corp', 4, 'deck')).toBeCloseTo(0.3, 1)
    expect(kind('tower-park', 'residential', 2, 'deck')).toBeCloseTo(0.5, 1); expect(kind('terrace', 'residential', 1, 'garageRow')).toBeCloseTo(0.4, 1)
    expect(kind('rows', 'residential', 2, 'garageRow')).toBeCloseTo(0.2, 1)
    expect(share((r) => (strategyFor({ fabric: 'perimeter', zone: 'residential' }, 0, r) as { court: boolean }).court)).toBeCloseTo(0.3, 1)
  })
  it('retail multiplier ranges', () => {
    for (let s = 0; s < 200; s++) {
      const a = strategyFor({ fabric: 'bigbox', zone: 'entertainment' }, 1, mulberry32(s)) as { mult: number }, b = strategyFor({ fabric: 'strip', zone: 'residential' }, 2, mulberry32(s)) as { mult: number }
      expect(a.mult).toBeGreaterThanOrEqual(1); expect(a.mult).toBeLessThanOrEqual(3); expect(b.mult).toBeLessThanOrEqual(2)
    }
  })
  it('every cell of the table is reachable and well-formed', () => {
    const rep: Record<string, [BlockStyle, ZoneType]> = { retail: ['strip', 'corp'], industrial: ['sheds', 'industrial'], zeilen: ['zeilen', 'residential'], 'tower-park': ['tower-park', 'corp'], rows: ['rows', 'residential'], courtyard: ['perimeter', 'residential'], houses: ['villas', 'residential'], podium: ['podium', 'corp'], none: ['plaza', 'corp'] }
    for (const [row, cells] of Object.entries(STRATEGY)) for (let v = 0; v < 5; v++) {
      const cell = cells[v], [f, z] = rep[row]
      expect(strategyRow(f, z), row).toBe(row)
      const N = 400, draws = Array.from({ length: N }, (_, i) => strategyFor({ fabric: f, zone: z }, v, mulberry32(i)))
      const freq = (k: string) => draws.filter((d) => d.kind === k).length / N
      const want = cell.p !== undefined ? new Set([cell.form.kind, cell.alt!.kind]) : new Set([cell.form.kind])
      expect(new Set(draws.map((d) => d.kind)), `${row} ${v}`).toEqual(want)
      if (cell.p !== undefined) expect(Math.abs(freq(cell.form.kind) - cell.p), `${row} ${v} odds`).toBeLessThanOrEqual(0.08)
      for (const d of draws) {
        if (d.kind === 'retail') {
          const [lo, hi] = cell.mult ?? [(cell.form as { mult: number }).mult, (cell.form as { mult: number }).mult]
          expect(d.mult, `${row} ${v} mult`).toBeGreaterThanOrEqual(lo); expect(d.mult, `${row} ${v} mult`).toBeLessThanOrEqual(hi)
        }
        if (d.kind === 'zeilen') { const zf = cell.form as { share: number; garageRow: boolean }; expect(d.share).toBe(zf.share); expect(d.garageRow).toBe(zf.garageRow) }
      }
      if (cell.mult && cell.mult[0] < cell.mult[1]) { const m = draws.map((d) => (d as { mult: number }).mult); expect(Math.min(...m), `${row} ${v} lo`).toBeLessThan(cell.mult[0] + 0.2); expect(Math.max(...m), `${row} ${v} hi`).toBeGreaterThan(cell.mult[1] - 0.2) }
      const courts = draws.filter((d) => d.kind === 'gap' && d.court).length / N
      expect(Math.abs(courts - (cell.courtP ?? 0)), `${row} ${v} court`).toBeLessThanOrEqual(0.08)
    }
  })
  it('plan area by form', () => {
    const p = (f: ParkForm, d = 20, F = 1000, mx = 600, o = 1e5) => planFor(f, d, F, mx, o, mulberry32(1))
    expect(p({ kind: 'retail', mult: 2 })!.area).toBe(2000); expect(p({ kind: 'retail', mult: 2 }, 20, 1000, 600, 1500)!.area).toBe(1500)
    expect(p({ kind: 'industrial' }, 10)!.area).toBe(507); expect(p({ kind: 'industrial' }, 40)!.area).toBe(1000)
    expect(p({ kind: 'zeilen', share: 0.5, garageRow: false })!.area).toBe(500); expect(p({ kind: 'tower' }, 100)!.area).toBe(1200)
    expect(p({ kind: 'garageRow' }, 2)).toBeNull(); expect(p({ kind: 'garageRow' }, 20)!.area).toBe(576); expect(p({ kind: 'gap', court: false })!.area).toBe(500)
    expect(p({ kind: 'driveway' }, 0)!.area).toBe(0)
    for (const k of ['hidden', 'street', 'none'] as const) expect(p({ kind: k })).toBeNull()
  })
})

describe('pooled garages', () => {
  const pb = (id: string, o: Partial<PoolBlock> = {}): PoolBlock => ({ id, districtId: 'D1', zone: 'corp', landValue: 3, hidden: true, demand: 300, arterialDist: 50, fits: true, ...o })
  it('one garage per 600 hidden stalls, at most 3, nearest the arterial first', () => {
    expect(poolGarages([pb('a'), pb('b', { arterialDist: 20 })])).toEqual(new Set(['b']))
    expect(poolGarages(Array.from({ length: 12 }, (_, i) => pb(`k${i}`, { arterialDist: i })))).toEqual(new Set(['k0', 'k1', 'k2']))
    expect(poolGarages([pb('a', { demand: 599 })]).size).toBe(0)
  })
  it('districts pool independently; a distance tie goes to array order', () => {
    expect(poolGarages([pb('a'), pb('b', { districtId: 'D2' })]).size).toBe(0)
    expect(poolGarages([pb('a', { demand: 600, arterialDist: 10 }), pb('b', { demand: 600, arterialDist: 10 })])).toEqual(new Set(['a', 'b']))
    expect(poolGarages([pb('x', { demand: 300, arterialDist: 10 }), pb('y', { demand: 300, arterialDist: 10 })])).toEqual(new Set(['x']))
  })
  it('no candidate, no garage', () => {
    expect(poolGarages([pb('a', { arterialDist: 151 }), pb('b', { fits: false })]).size).toBe(0)
    expect(poolGarages([pb('a', { zone: 'residential', demand: 2000 })]).size).toBe(0)
    expect(poolGarages([pb('a', { landValue: 2, demand: 2000 })]).size).toBe(0)
    expect(poolGarages([pb('a', { hidden: false, demand: 2000 })]).size).toBe(0)
  })
})
