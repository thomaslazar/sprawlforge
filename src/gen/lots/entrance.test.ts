import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../rng'
import { ringArea, type Pt } from '../geometry'
import { axisOf, ccwEntrance, detourViolations, driveLot, drivePoly, entranceEdge, entranceFacades, estateDrives, frontLots, pairFacing, rayHit, toAisle, cutAtLot, unionDrives, type Facade } from './entrance'
import { intersection } from '../clip'
import type { Bld, LotOut } from './layout'
import { connected, detourFaults, distToRing, extensionFaults, insideRing, legAngle, pairOverlapMax, rectPoly, ringGap } from './fixtures'
import { onStreet } from './parking'
import { distToPolyline } from '../geometry'
import { sidesOf } from './setback'
import { parkLot } from './layout'

const A3 = (x: number, y: number, w: number, d: number): Bld => ({ shape: 'A3', footprint: rectPoly(x, y, w, d), details: [] })
const piece = rectPoly(-30, -30, 160, 110), sides = sidesOf(piece, piece.map(() => 7.5))
const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y)
const angleDeg = (a: Pt, b: Pt, c: Pt, d: Pt): number => { const u = { x: b.x - a.x, y: b.y - a.y }, v = { x: d.x - c.x, y: d.y - c.y }; return (Math.acos(Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y) / (Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y))))) * 180) / Math.PI }
const xs = (l: LotOut): [number, number] => [Math.min(...l.poly.map((p) => p.x)), Math.max(...l.poly.map((p) => p.x))]
const off = (l: LotOut, f: Facade): [number, number] => {
  const len = Math.hypot(f.b.x - f.a.x, f.b.y - f.a.y), d = l.poly.map((p) => Math.abs(((p.x - f.a.x) * (f.b.y - f.a.y) - (p.y - f.a.y) * (f.b.x - f.a.x)) / len))
  return [Math.min(...d), Math.max(...d)]
}

describe('entrance and full-front lots', () => {
  it('the entrance faces the access point', () => {
    const fp = rectPoly(0, 0, 40, 20)
    expect(entranceEdge(fp, { x: 20, y: -50 })).toBe(0); expect(entranceEdge(fp, { x: 100, y: 10 })).toBe(1); expect(entranceEdge(fp, { x: 20, y: 80 })).toBe(2)
  })
  it('ccwEntrance keeps the edge of a reversed ring', () => {
    const cw = [...rectPoly(0, 0, 40, 20)].reverse()                     // compared by end points, not by index
    for (let e = 0; e < 4; e++) { const r = ccwEntrance(cw, e), a = cw[e], b = cw[(e + 1) % 4], c = r.fp[r.e], d = r.fp[(r.e + 1) % 4]
      expect(ringArea(r.fp)).toBeGreaterThan(0); expect(new Set([`${a.x},${a.y}`, `${b.x},${b.y}`])).toEqual(new Set([`${c.x},${c.y}`, `${d.x},${d.y}`])) }
    expect(ccwEntrance(rectPoly(0, 0, 40, 20), 2)).toEqual({ fp: rectPoly(0, 0, 40, 20), e: 2 })
  })
  it('a facing pair shares one 16 m lot over the full front', () => {   // T34 unit: 60 x 12 slabs 30 m apart, 18 m clear
    const a = { ...A3(0, 0, 60, 12), entrance: 2 }, b = { ...A3(0, 30, 60, 12), entrance: 0 }, fs = [a, b].map(entranceFacades)
    expect(pairFacing(fs)).toEqual([[0, 1]])
    const lots = frontLots(fs, [[0, 1]], piece, sides, mulberry32(1))
    expect(lots).toHaveLength(1); expect(lots[0].parking!.layout.stalls).toBeGreaterThan(0)
    expect(xs(lots[0])).toEqual([0, 60]); expect(off(lots[0], fs[0].facades[0])).toEqual([expect.closeTo(1, 3), expect.closeTo(17, 3)])
  })
  it('a staggered pair gets one lot over its whole gap: one double row, one aisle', () => { // visual wave B ruling: the double row and both single rows merge (was 330 + 330 + 480 m2)
    const fs = [{ ...A3(0, 0, 60, 12), entrance: 2 }, { ...A3(30, 30, 60, 12), entrance: 0 }].map(entranceFacades)
    const lots = frontLots(fs, pairFacing(fs), piece, sides, mulberry32(1))
    expect(lots).toHaveLength(1); expect(xs(lots[0])).toEqual([0, 90]); expect(off(lots[0], fs[0].facades[0])).toEqual([expect.closeTo(1, 3), expect.closeTo(17, 3)])
    const L = lots[0].parking!.layout
    expect(L.aisles).toHaveLength(1); expect(L.walkways).toEqual([]); expect(new Set(lots[0].parking!.serves)).toEqual(new Set(fs.map((f) => f.b)))
  })
  it('pieces split by a building in the gap stay separate', () => {
    const fs = [{ ...A3(0, 0, 60, 12), entrance: 2 }, { ...A3(30, 30, 60, 12), entrance: 0 }].map(entranceFacades)
    const lots = frontLots(fs, pairFacing(fs), piece, sides, mulberry32(1), [rectPoly(70, 13.5, 6, 4)]) // a kiosk in the far half of the gap, beside the lower slab's single row
    expect(lots.length).toBeGreaterThan(1); expect(pairOverlapMax(lots.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
  })
  it('a lone slab gets one 11 m lot along its entrance side, a lone tower a 16 m double row', () => {
    const slab = entranceFacades({ ...A3(0, 0, 61, 12), entrance: 2 }), l = frontLots([slab], [], piece, sides, mulberry32(1))
    expect(l).toHaveLength(1); expect(xs(l[0])).toEqual([0.5, 60.5]); expect(off(l[0], slab.facades[0])).toEqual([expect.closeTo(1, 3), expect.closeTo(12, 3)])
    const tw = entranceFacades({ shape: 'A11', footprint: rectPoly(0, 0, 20, 20), details: [], entrance: 2 }), t = frontLots([tw], [], piece, sides, mulberry32(1))
    expect(off(t[0], tw.facades[0])[1]).toBeCloseTo(17, 3)
  })
  it('a stepped facade gets one lot rectangle per segment', () => {      // hand-made A24: two 30 m segments 12 deep, the second 3 m further north
    const fp = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 3 }, { x: 60, y: 3 }, { x: 60, y: 15 }, { x: 30, y: 15 }, { x: 30, y: 12 }, { x: 0, y: 12 }]
    const f = entranceFacades({ shape: 'A24', footprint: fp, details: [], entrance: 4 }), lots = frontLots([f], [], piece, sides, mulberry32(1))
    expect(f.facades).toHaveLength(2); expect(lots).toHaveLength(2)
    lots.forEach((l, i) => expect(off(l, f.facades[i])[0]).toBeLessThanOrEqual(2))
  })
  it('NARROW reads the whole entrance side: a lone A24 of two 20 m segments (40 m) gets 11 m single rows', () => { // R61.5, M1
    const fp = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 3 }, { x: 40, y: 3 }, { x: 40, y: 15 }, { x: 20, y: 15 }, { x: 20, y: 12 }, { x: 0, y: 12 }]
    const f = entranceFacades({ shape: 'A24', footprint: fp, details: [], entrance: 4 }), lots = frontLots([f], [], piece, sides, mulberry32(1))
    expect(f.facades).toHaveLength(2); expect(lots).toHaveLength(2)
    lots.forEach((l, i) => expect(off(l, f.facades[i])[1]).toBeCloseTo(12, 3))
  })
  it('an L slab parks along both inner legs, the corner paved', () => {
    const fp: Pt[] = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 12 }, { x: 12, y: 12 }, { x: 12, y: 40 }, { x: 0, y: 40 }]   // A25: bar 60 x 12, wing 12 x 40; inner legs = edges 2 and 3
    const f = entranceFacades({ shape: 'A25', footprint: fp, details: [], entrance: 2 }), out = frontLots([f], [], piece, sides, mulberry32(1))
    expect(f.facades).toHaveLength(2)
    const lots = out.filter((l) => l.kind === 'parking'), corner = out.filter((l) => l.kind === 'plaza' && l.parking?.layout.kind === 'driveway')
    expect(lots).toHaveLength(2); for (const l of lots) expect(l.parking!.layout.stalls).toBeGreaterThan(0)
    expect(corner).toHaveLength(1); expect(Math.abs(ringArea(corner[0].poly))).toBeCloseTo(121, 0); expect(corner[0].parking!.layout.stalls).toBe(0)
    expect(lots.map((l) => Math.min(off(l, f.facades[0])[0], off(l, f.facades[1])[0])).every((d) => d <= 2)).toBe(true)
    expect(pairOverlapMax(out.map((l) => l.poly))).toBeLessThanOrEqual(0.5); for (const l of out) expect(pairOverlapMax([l.poly, fp])).toBeLessThanOrEqual(0.5)
  })
  it('a lot whose corner leaves the piece by a sliver under 0.5 m2 is shortened too', () => { // the piece's chamfer x + y = 91.3 clips the lot corner (60, 32) by 0.49 m, 0.25 m2
    const pc: Pt[] = [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 11.3 }, { x: 41.3, y: 50 }, { x: 0, y: 50 }]
    const l = frontLots([entranceFacades({ ...A3(10, 8, 50, 12), entrance: 2 })], [], pc, sidesOf(pc, pc.map(() => 7.5)), mulberry32(1))
    expect(l).toHaveLength(1); expect(insideRing(l[0].poly, pc, 0.05)).toBe(true)
  })
  it('a lot that hits a building is shortened in 2.5 m steps, then dropped', () => {
    const s = entranceFacades({ ...A3(0, 0, 60, 12), entrance: 2 })
    expect(xs(frontLots([s], [], piece, sides, mulberry32(1), [rectPoly(55, 13, 20, 20)])[0])).toEqual([0, 55])
    expect(frontLots([s], [], piece, sides, mulberry32(1), [rectPoly(5, 13, 50, 20)])).toEqual([])
  })
})

/** every drive's centreline (a network lot holds several) */
const pathsOf = (ds: LotOut[]): Pt[][] => ds.flatMap((d) => d.parking!.layout.paths ?? [d.parking!.layout.path!])
const ringAreaOf = (g: ReturnType<typeof intersection>) => g.reduce((t, pg) => t + Math.abs(ringArea(pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0)
const overlap = (a: Pt[], b: Pt[]) => ringAreaOf(intersection([a.map((p) => [p.x, p.y] as [number, number])], [b.map((p) => [p.x, p.y] as [number, number])]))
/** the least width across a ring: from points every 0.5 m along each edge (0.2 m clear of its ends), the inward normal's run to the far side */
const leastWidth = (r: Pt[]): number => {
  const s = ringArea(r) >= 0 ? 1 : -1
  let w = Infinity
  r.forEach((a, i) => {
    const b = r[(i + 1) % r.length], l = dist(a, b), u = { x: (b.x - a.x) / l, y: (b.y - a.y) / l }, n = { x: -s * u.y, y: s * u.x }
    for (let t = 0.2; t <= l - 0.2; t += 0.5) { const p = { x: a.x + u.x * t + n.x * 1e-3, y: a.y + u.y * t + n.y * 1e-3 }, h = rayHit(p, n, r); if (h) w = Math.min(w, dist(p, h) + 1e-3) }
  })
  return w
}

describe('estate drives', () => {
  it('drives that touch become one outline: area = sum - overlaps, 6 m wide everywhere; a lone drive stays', () => { // Task 15b (a)
    const fp = rectPoly(-7.5, -7.5, 215, 165)
    const entry = driveLot([{ x: 100, y: -7.5 }, { x: 100, y: 30 }], fp, true), join = driveLot([{ x: 40, y: 30 }, { x: 100, y: 30 }], fp)
    const ell = driveLot([{ x: 100, y: 30 }, { x: 160, y: 30 }, { x: 160, y: 80 }], fp), lone = driveLot([{ x: 20, y: 120 }, { x: 60, y: 120 }], fp)
    const pieces = [entry, join, ell], out = unionDrives([entry, join, ell, lone])
    expect(out).toHaveLength(2); expect(out[1]).toBe(lone)
    const net = out[0], L = net.parking!.layout
    const tri = ringAreaOf(intersection([entry.poly.map((p) => [p.x, p.y] as [number, number])], [join.poly.map((p) => [p.x, p.y] as [number, number])], [ell.poly.map((p) => [p.x, p.y] as [number, number])]))
    const want = pieces.reduce((t, d) => t + Math.abs(ringArea(d.poly)), 0) - overlap(entry.poly, join.poly) - overlap(entry.poly, ell.poly) - overlap(join.poly, ell.poly) + tri
    expect(Math.abs(Math.abs(ringArea(net.poly)) - want)).toBeLessThanOrEqual(1)
    expect(leastWidth(net.poly)).toBeGreaterThanOrEqual(6 - 0.1)
    expect(net.kind).toBe('plaza'); expect(L.kind).toBe('driveway'); expect(L.paths).toEqual([entry, join, ell].map((d) => d.parking!.layout.path)); expect(L.path).toEqual(entry.parking!.layout.path)
    expect(L.entries).toEqual(entry.parking!.layout.entries); expect(L.stub).toBeUndefined(); expect(L.extension).toBeUndefined()
  })
  it('a lot that touches the network gets no join', () => {                 // Task 15b (c): its aisle end abuts the seed drive (x 57-63)
    const pc = rectPoly(0, 0, 120, 80), sd = sidesOf(pc, pc.map(() => 7.5))
    const B = parkLot({ origin: { x: 63, y: 20 }, angle: 0, w: 40, d: 16 }, 'back', 'front', 'none', [], mulberry32(1))!
    expect(B.parking!.layout.aisles.map(axisOf).flat().some((p) => Math.abs(p.x - 63) <= 1e-6)).toBe(true)
    const e = estateDrives(pc, sd, [B], [], mulberry32(1), { seed: [{ x: 60, y: 0 }, { x: 60, y: 40 }], strict: true })
    expect(e.lots).toEqual([B]); expect(e.drives).toEqual([]); expect(e.stubs).toBe(0)
  })
  it('a join takes two bends only when no straight or one-bend way passes, and leaves the aisle square', () => { // Task 15b (d)(e)
    const pc = rectPoly(0, 0, 120, 80), sd = sidesOf(pc, pc.map(() => 7.5)), seed = [{ x: 80, y: 0 }, { x: 80, y: 10 }]
    const lot = () => parkLot({ origin: { x: 20, y: 22 }, angle: 0, w: 20, d: 16 }, 'back', 'front', 'none', [], mulberry32(1))!
    const block = rectPoly(52, 24, 18, 12)                                          // stands in the aisle's line east of the lot
    const A = lot(), e = estateDrives(pc, sd, [A], [block], mulberry32(1), { seed })
    expect(e.lots).toEqual([A]); expect(e.stubs).toBe(0); expect(e.drives).toHaveLength(1)
    const L = e.drives[0].parking!.layout, path = L.path!, [m0, m1] = axisOf(A.parking!.layout.aisles[0]), mouth = dist(path[0], m0) <= 0.05 ? [m1, m0] : [m0, m1]
    expect(path).toHaveLength(4); expect(L.legs).toBe(3)
    expect(dist(path[0], mouth[1])).toBeLessThanOrEqual(0.05); expect(angleDeg(mouth[0], mouth[1], path[0], path[1])).toBeLessThanOrEqual(15)   // out of the aisle mouth, along the aisle
    const B = lot(), f = estateDrives(pc, sd, [B], [], mulberry32(1), { seed })      // no building: one bend does it
    expect(f.drives).toHaveLength(1); expect(f.drives[0].parking!.layout.path).toHaveLength(3); expect(f.drives[0].parking!.layout.legs).toBeUndefined()
  })
  it('three lots in an H layout get one access and one connected drive network', () => {   // T34 unit; R61.8f detours come on top only where a way is over the cap (ruling 2026-10-26)
    const pc = rectPoly(0, 0, 95, 100), sd = sidesOf(pc, pc.map(() => 7.5))                 // 0.95 ha: one access only
    const bs = [{ ...A3(10, 10, 12, 80), entrance: 1 }, { ...A3(73, 10, 12, 80), entrance: 3 }, { ...A3(38, 44, 20, 12), entrance: 2 }]
    for (let s = 0; s < 20; s++) { const fs = bs.map(entranceFacades), lots = frontLots(fs, pairFacing(fs), pc, sd, mulberry32(s))
      const fp = rectPoly(-7.5, -7.5, 110, 115), e = estateDrives(pc, sd, lots, bs.map((b) => b.footprint), mulberry32(s), { footprint: fp })
      expect(e.accesses.filter((a) => a.kind !== 'detour'), `seed ${s}`).toHaveLength(1); expect(e.lots).toHaveLength(lots.length); expect(connected([...e.lots, ...e.drives].map((l) => l.poly))).toBe(true)
      // R61.8f: every detour is justified (without it some lot's way is over 2 l + 60), and with all of them no lot's way is
      const net = [...e.lots, ...e.drives].map((l) => ({ poly: l.poly, layout: l.parking!.layout })), chords = sd.map((x) => x.chord), walls = bs.map((b) => b.footprint), opt = { footprint: fp, cap: 3.1 }
      expect(detourFaults(net, chords, walls, opt), `seed ${s}`).toEqual([])                                  // R61.8f as written: a way over the cap only once the 4 accesses are spent on larger overshoots
      for (const a of e.accesses.filter((x) => x.kind === 'detour')) {
        const without = net.flatMap((n) => {
          const ps = n.layout.paths ?? (n.layout.path ? [n.layout.path] : null)
          if (!ps || !ps.some((p) => dist(p[0], a.at) <= 0.05)) return [n]
          const i = ps.findIndex((p) => dist(p[0], a.at) <= 0.05), rest = ps.filter((_, k) => k !== i)
          return rest.length ? [{ poly: n.poly, layout: { ...n.layout, path: rest[0], paths: rest, pathKinds: n.layout.pathKinds?.filter((_, k) => k !== i) } }] : []
        })
        expect(detourViolations(without, chords, walls, opt).length, `seed ${s}: the detour at ${a.at.x.toFixed(1)},${a.at.y.toFixed(1)} serves no lot over the cap`).toBeGreaterThan(0)
      }
      expect(e.drives.some((d) => d.poly.some((p) => distToRing(p, fp) <= 0.05))).toBe(true)                    // the entry reaches the street edge
      for (const d of e.drives) { expect(insideRing(d.poly, fp, 0.05)).toBe(true); for (const b of bs) expect(pairOverlapMax([d.poly, b.footprint])).toBeLessThanOrEqual(0.5) } }
  })
  it('two lots that touch share their way: no detour for the lot whose aisle lies 6 m off the other', () => { // R61.8f measured as T34 (touching lots linked; gap-fix class 4)
    const pc = rectPoly(0, 0, 140, 80), sd = sidesOf(pc, pc.map(() => 7.5)), fp = rectPoly(-7.5, -7.5, 155, 95)
    const bs = [{ ...A3(40, 8, 60, 12), entrance: 2 }, { ...A3(40, 44, 60, 12), entrance: 0 }] // 40 m off the side streets (l = 40, cap 140); 24 m clear: two lone single rows whose aisle sides touch at y = 32
    let n = 0
    for (let s = 0; s < 20; s++) {
      const fs = bs.map(entranceFacades), lots = frontLots(fs, pairFacing(fs), pc, sd, mulberry32(s), bs.map((b) => b.footprint))
      expect(lots).toHaveLength(2); expect(ringGap(lots[0].poly, lots[1].poly)).toBeLessThanOrEqual(0.05)
      const e = estateDrives(pc, sd, lots, bs.map((b) => b.footprint), mulberry32(s), { footprint: fp, strict: true })
      if (e.lots.length === 2) n++
      expect(e.accesses.filter((a) => a.kind === 'detour'), `seed ${s}`).toEqual([])
    }
    expect(n).toBeGreaterThan(0)
  })
  it('legAngle measures a leg against the best street side within 1.25 m of its mouth (T34 ruling 2026-10-26)', () => {
    // two sides meet at (100, 0): the south side's chord runs east, the east side's bends (its chord slants 30 degrees); a leg leaves the corner northward across the south side
    const south: Pt[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }], east: Pt[] = [{ x: 100, y: 0 }, { x: 101, y: 0.5 }, { x: 100 + 60 * Math.sin(Math.PI / 6), y: 60 * Math.cos(Math.PI / 6) }]
    const chords: Array<[Pt, Pt]> = [[south[0], south[1]], [east[0], east[2]]], a = { x: 100.4, y: -7.5 }, b = { x: 100.4, y: 6 }
    expect(legAngle(a, b, chords, [south, east])).toBeCloseTo(90, 6)                                          // the south side, 0.4 m off its end, is in reach
    expect(legAngle({ x: 50, y: -7.5 }, { x: 60, y: 6 }, chords, [south, east])).toBeCloseTo((Math.atan2(13.5, 10) * 180) / Math.PI, 6)        // a slanted leg mid-side stays slanted
  })
  it('every access leaves its street at 90 +- 15 degrees', () => {
    const pc = rectPoly(0, 0, 200, 150), sd = sidesOf(pc, pc.map(() => 7.5)), fp = rectPoly(-7.5, -7.5, 215, 165)
    const bs = [{ ...A3(30, 20, 12, 110), entrance: 1 }, { ...A3(158, 20, 12, 110), entrance: 3 }, { ...A3(80, 60, 40, 12), entrance: 2 }]
    for (let s = 0; s < 40; s++) { const fs = bs.map(entranceFacades), e = estateDrives(pc, sd, frontLots(fs, pairFacing(fs), pc, sd, mulberry32(s)), bs.map((b) => b.footprint), mulberry32(s), { footprint: fp })
      expect(e.accesses.length).toBeGreaterThanOrEqual(1); expect(e.accesses.length).toBeLessThanOrEqual(4)
      for (const a of e.accesses) { const [p0, p1] = pathsOf(e.drives).find((p) => dist(p[0], a.at) <= 0.05)!
        const side = sd.reduce((b, x) => (distToPolyline(a.at, x.chord) < distToPolyline(a.at, b.chord) ? x : b)), ang = angleDeg(p0, p1, side.chord[0], side.chord[1])   // 0-180
        expect(ang, `seed ${s}`).toBeGreaterThanOrEqual(75); expect(ang, `seed ${s}`).toBeLessThanOrEqual(105) } }
  })
  it('access counts follow 0.3 and 0.1', () => {
    const pc = rectPoly(0, 0, 250, 100), sd = sidesOf(pc, pc.map(() => 7.5)), b = { ...A3(95, 44, 60, 12), entrance: 2 }   // 2.5 ha, one lot near the middle
    const n = [0, 0, 0, 0]                                                                   // drawn accesses: 1-3
    for (let s = 0; s < 1000; s++) { const lots = frontLots([entranceFacades(b)], [], pc, sd, mulberry32(s)); n[estateDrives(pc, sd, lots, [b.footprint], mulberry32(s)).accesses.filter((a) => a.kind === 'drawn').length]++ }
    expect(n[0]).toBe(0)
    expect(Math.abs((n[2] + n[3]) / 1000 - (0.3 + 0.1 - 0.03))).toBeLessThanOrEqual(0.05); expect(Math.abs(n[3] / 1000 - 0.03)).toBeLessThanOrEqual(0.02)
  })
  it('a lot on a street side needs no drive', () => {                     // R61.8d: its aisle end lies on the west side
    const pc = rectPoly(0, 0, 120, 80), sd = sidesOf(pc, pc.map(() => 7.5)), b = { ...A3(0, 20, 60, 12), entrance: 2 }
    const lots = frontLots([entranceFacades(b)], [], pc, sd, mulberry32(1)), e = estateDrives(pc, sd, lots, [b.footprint], mulberry32(1))
    expect(e.lots).toHaveLength(1); expect(e.stubs).toBe(0); expect(e.dropped).toEqual([])
    expect(e.lots[0].parking!.layout.entries.some((en) => onStreet(en, sd, 1.25))).toBe(true)
  })
  it('a detour access is added when the drive way is long', () => {   // R61.8f
    const pc = rectPoly(0, 0, 300, 30), sd = sidesOf(pc, pc.map(() => 7.5)), b = { ...A3(270, 2, 24, 12), entrance: 2 }   // 0.9 ha: no drawn extras
    const lots = frontLots([entranceFacades(b)], [], pc, sd, mulberry32(1))
    const e = estateDrives(pc, sd, lots, [b.footprint], mulberry32(1), { seed: [{ x: 3, y: 0 }, { x: 3, y: 15 }] })
    expect(e.accesses.map((a) => a.kind)).toEqual(['drawn', 'detour']); expect(connected([...e.lots, ...e.drives].map((l) => l.poly))).toBe(true)
    expect(detourViolations([...e.lots, ...e.drives].map((l) => ({ poly: l.poly, layout: l.parking!.layout })), sd.map((x) => x.chord), [b.footprint])).toEqual([])
  })
  it('a piece without a street side drops or stubs its lots', () => {
    const pc = rectPoly(0, 0, 120, 80), sd = sidesOf(pc, pc.map(() => 5)), b = { ...A3(30, 30, 60, 12), entrance: 2 }   // water on every side
    const e = estateDrives(pc, sd, frontLots([entranceFacades(b)], [], pc, sd, mulberry32(1)), [b.footprint], mulberry32(1))
    expect(e.accesses).toEqual([]); expect(e.drives).toEqual([]); expect(e.lots.length + e.dropped.length).toBe(1)
  })
  it('a lot the network cannot reach gets a stub or is dropped', () => {
    const pc = rectPoly(0, 0, 120, 80), sd = sidesOf(pc, pc.map(() => 7.5)), b = { ...A3(30, 30, 60, 12), entrance: 2 }            // lot x 30-90, y 43-54
    const walls = [rectPoly(20, 40, 9.5, 20), rectPoly(90.5, 40, 10, 20), rectPoly(25, 54.5, 70, 10)]                          // west, east, north, 0.5 m off the lot
    const e = estateDrives(pc, sd, frontLots([entranceFacades(b)], [], pc, sd, mulberry32(1), walls), [b.footprint, ...walls], mulberry32(1))
    expect(e.lots).toEqual([]); expect(e.dropped).toHaveLength(1); expect(e.stubs).toBe(0)
  })
  it('a lot with only an aisle extension to the street gets a stub', () => {
    const pc = rectPoly(0, 0, 120, 80), sd = sidesOf(pc, pc.map(() => 7.5)), b = { ...A3(30, 30, 60, 12), entrance: 2 }
    const walls = [rectPoly(20, 40, 9.5, 40), rectPoly(25, 55.5, 64, 24.5)]                                                       // west closed, north 1.5 m off (no 6 m drive fits); east open to the east side
    const e = estateDrives(pc, sd, frontLots([entranceFacades(b)], [], pc, sd, mulberry32(1), walls), [b.footprint, ...walls], mulberry32(5))
    expect(e.lots).toHaveLength(1); expect(e.stubs + e.drives.length).toBeGreaterThanOrEqual(1); expect(connected([...e.lots, ...e.drives].map((l) => l.poly))).toBe(true)
    for (const d of e.drives) for (const w of walls) expect(ringGap(d.poly, w)).toBeGreaterThanOrEqual(1 - 0.05)
  })
  it('an extension survives an entry that served nothing, and no ghost access stays', () => { // strict: lot A's aisle ends 5 m off the west side, lot B is walled in (dropped)
    const pc = rectPoly(0, 0, 200, 150), sd = sidesOf(pc, pc.map(() => 7.5)), fp = rectPoly(-7.5, -7.5, 215, 165)
    const walls = [rectPoly(90, 50, 9.5, 40), rectPoly(160.5, 50, 10, 40), rectPoly(95, 39.5, 70, 10), rectPoly(95, 77.5, 70, 10)]
    let pruned = 0
    for (let seed = 1; seed <= 10; seed++) {
      const A = parkLot({ origin: { x: 5, y: 60 }, angle: 0, w: 40, d: 16 }, 'back', 'front', 'none', [], mulberry32(seed))!, B = parkLot({ origin: { x: 100, y: 50 }, angle: 0, w: 60, d: 27 }, 'back', 'front', 'none', [], mulberry32(seed))!
      const e = estateDrives(pc, sd, [A, B], walls, mulberry32(seed), { footprint: fp, strict: true })
      expect(e.dropped, `seed ${seed}`).toEqual([B])
      const ext = e.accesses.filter((a) => a.kind === 'extension')
      expect(ext, `seed ${seed}`).toHaveLength(1); expect(pathsOf(e.drives).filter((p) => dist(p[0], ext[0].at) <= 0.05), `seed ${seed}`).toHaveLength(1) // its drive: on its own, or one path of the network a further access joined (Task 15b: one outline per network)
      for (const a of e.accesses) expect(pathsOf(e.drives).some((p) => dist(p[0], a.at) <= 0.05), `seed ${seed} ${a.kind}`).toBe(true) // every access has its drive
      expect(extensionFaults([...e.lots, ...e.drives].map((l) => ({ poly: l.poly, drive: !!l.parking!.layout.path, path: l.parking!.layout.path, paths: l.parking!.layout.paths, pathKinds: l.parking!.layout.pathKinds, extension: l.parking!.layout.extension })), sd.map((x) => x.chord), walls), `seed ${seed}`).toEqual([])
      if (e.drives.length === 1) pruned++
    }
    expect(pruned).toBeGreaterThan(0)                                                         // the case occurs: the drawn entry was pruned
  })
  it('a kept lot on a slanted street side is stubbed within 15 degrees of that street, not along its own frame', () => {
    // the south side runs 25 degrees off the lot's frame: the nearest edge point is reached on a slant unless the leg is squared
    const pc: Pt[] = [{ x: 0, y: 0 }, { x: 300, y: -140 }, { x: 300, y: 300 }, { x: 0, y: 300 }], sd = sidesOf(pc, pc.map(() => 7.5))
    const fp: Pt[] = [{ x: -7.5, y: -7.5 }, { x: 310, y: -158 }, { x: 310, y: 310 }, { x: -7.5, y: 310 }]
    const chords = sd.filter((x) => x.setback >= 7).map((x) => x.chord), reach = sd.filter((x) => x.setback >= 7).map((x) => x.pts)
    let seen = 0
    for (let seed = 1; seed <= 8; seed++) {
      const l = parkLot({ origin: { x: 100, y: 10 }, angle: 0, w: 60, d: 27 }, 'back', 'front', 'none', [], mulberry32(seed))!
      const e = estateDrives(pc, sd, [l], [], mulberry32(seed), { footprint: fp, keep: [l] })
      for (const d of e.drives) { const path = d.parking!.layout.path!; seen++; expect(legAngle(path[0], path[1], chords, reach), `seed ${seed}`).toBeGreaterThanOrEqual(75 - 1e-6) }
    }
    expect(seen).toBeGreaterThan(0)
  })
  it('a kept lot the network cannot reach gets a stub and stays', () => {
    const pc = rectPoly(0, 0, 300, 300), sd = sidesOf(pc, pc.map(() => 7.5)), fp = rectPoly(-7.5, -7.5, 315, 315)
    const walls = [rectPoly(0, 0, 117, 12), rectPoly(183, 0, 117, 12), rectPoly(0, 288, 300, 12), rectPoly(0, 14, 12, 272), rectPoly(288, 14, 12, 272)] // every street side walled but the lot's own gap
    for (let seed = 1; seed <= 5; seed++) {
      const lot = () => parkLot({ origin: { x: 120, y: 0 }, angle: 0, w: 60, d: 27 }, 'back', 'front', 'none', [], mulberry32(seed))!
      const l = lot(), e = estateDrives(pc, sd, [l], walls, mulberry32(seed), { footprint: fp, keep: [l] })
      expect(e.lots).toEqual([l]); expect(e.stubs).toBe(1); expect(connected([l.poly, ...e.drives.map((d) => d.poly)])).toBe(true)
      expect(estateDrives(pc, sd, [lot()], walls, mulberry32(seed), { footprint: fp }).lots).toEqual([]) // without keep it is dropped
    }
  })
  // visual wave B: a drive that enters a lot ends on its aisle, and no stall is drawn under its mouth
  const overStalls = (lot: LotOut, path: Pt[]): number => lot.parking!.layout.bays.reduce((t, b) => t + intersection([drivePoly(path).map((q) => [q.x, q.y] as [number, number])], [b.map((q) => [q.x, q.y] as [number, number])]).reduce((u, pg) => u + Math.abs(ringArea(pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0), 0)
  const drawn = (lot: LotOut) => lot.parking!.layout.bays.reduce((t, b) => t + Math.round(dist(b[0], b[1]) / 2.5), 0)
  it('a join that meets a lot across its bay row ends on its aisle with the stalls under its mouth cut', () => {
    const pc = rectPoly(0, 0, 200, 150), sd = sidesOf(pc, pc.map(() => 7.5))
    for (let seed = 1; seed <= 6; seed++) {
      // B: a 100 m double row whose aisle ends on the west side (served); A: a double row 10 m south of B, its aisle (x 48) pointing at B's bay row
      const B = parkLot({ origin: { x: 0, y: 60 }, angle: 0, w: 100, d: 16 }, 'back', 'start', 'none', [], mulberry32(seed))!, A = parkLot({ origin: { x: 40, y: 20 }, angle: 0, w: 16, d: 30 }, 'start', 'back', 'none', [], mulberry32(seed))!
      const e = estateDrives(pc, sd, [A, B], [], mulberry32(seed), { seed: [{ x: 200, y: 140 }, { x: 185, y: 140 }] })
      const b = e.lots.find((l) => l.poly[0].y === 60)!, axes = b.parking!.layout.aisles.map(axisOf), paths = e.drives.flatMap((d) => d.parking!.layout.paths ?? [d.parking!.layout.path!])
      const join = paths.find((p) => dist(p[0], { x: 48, y: 50 }) <= 0.05)
      expect(join, `seed ${seed}`).toBeDefined()
      expect(Math.min(...axes.map((a) => distToPolyline(join![join!.length - 1], a))), `seed ${seed}`).toBeLessThanOrEqual(0.5) // it ends on B's aisle
      for (const p of paths) expect(overStalls(b, p), `seed ${seed}`).toBeLessThanOrEqual(0.5)                                  // without clearMouths: ~25 m2 of B's bay row under the join
      expect(b.parking!.layout.stalls).toBe(drawn(b)); expect(b.parking!.layout.stalls).toBeLessThan(B.parking!.layout.stalls)
    }
  })
  it('a drive end inside a lot, off its aisle, runs on along its leg to the aisle line', () => {
    const lot = parkLot({ origin: { x: 0, y: 2 }, angle: 0, w: 60, d: 16 }, 'back', 'front', 'none', [], mulberry32(1))! // aisle y 7-13, axis y 10
    expect(toAisle([{ x: 30, y: -7.5 }, { x: 30, y: 6 }], [lot])).toEqual([{ x: 30, y: -7.5 }, { x: 30, y: 10 }])                // an entry pin 6 m in, in the bay row
    expect(toAisle([{ x: 30, y: -7.5 }, { x: 30, y: 10.3 }], [lot])[1]).toEqual({ x: 30, y: 10.3 })                            // already on the aisle line
    expect(toAisle([{ x: 30, y: -20 }, { x: 30, y: -10 }], [lot])[1]).toEqual({ x: 30, y: -10 })                                // outside every lot
  })
  it('a drive end inside a lot that no leg reaches an aisle from is cut back to the lot ring', () => {
    const lot = parkLot({ origin: { x: 0, y: 2 }, angle: 0, w: 60, d: 16 }, 'back', 'front', 'none', [], mulberry32(1))! // aisle y 7-13, axis y 10
    // the leg runs slantwise: its line meets the axis 8.1 m on, so toAisle leaves the end 0.2 m inside the lot's south edge (y 2)
    const slant = [{ x: 20, y: -10 }, { x: 23.66, y: 2.2 }]
    expect(toAisle(slant, [lot])).toEqual(slant)
    const cut = cutAtLot(slant, [lot], [])
    expect(cut[1].y).toBeCloseTo(2, 6); expect(cut[0]).toEqual(slant[0])
    expect(cutAtLot(slant, [lot], [[{ x: 23.66, y: 2 }, { x: 23.66, y: 5 }]])).toEqual(slant)       // another drive's path runs through the end: it stays
    expect(cutAtLot([{ x: 30, y: -7.5 }, { x: 30, y: 10.3 }], [lot], [])[1]).toEqual({ x: 30, y: 10.3 }) // on the aisle line already
  })
  it('a kept lot is stubbed first: its drive reaches the nearest edge, not the far side', () => {
    const pc = rectPoly(0, 0, 300, 300), sd = sidesOf(pc, pc.map(() => 7.5)), fp = rectPoly(-7.5, -7.5, 315, 315)
    for (let seed = 1; seed <= 8; seed++) {
      // 12 m off the south edge
      const l = parkLot({ origin: { x: 120, y: 12 }, angle: 0, w: 60, d: 27 }, 'back', 'front', 'none', [], mulberry32(seed))!
      const e = estateDrives(pc, sd, [l], [], mulberry32(seed), { footprint: fp, keep: [l] })
      expect(e.lots.map((x) => x.poly)).toEqual([l.poly]) // kept (a copy when its stub's mouth cuts stalls, visual wave B)
      expect(e.stubs).toBeGreaterThanOrEqual(1); expect(connected([l.poly, ...e.drives.map((d) => d.poly)])).toBe(true)
      // the stub is the first drive: it ends on the nearest edge (the network may add accesses of its own)
      const path = e.drives[0].parking!.layout.path!, len = path.slice(1).reduce((t, p, k) => t + Math.hypot(p.x - path[k].x, p.y - path[k].y), 0)
      expect(distToRing(path[0], fp), `seed ${seed}`).toBeLessThan(0.05); expect(len, `seed ${seed}`).toBeLessThanOrEqual(2 * 19.5 + 6)
    }
  })
})
