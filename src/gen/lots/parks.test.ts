import { ellipseResidual, q, shape } from '../hydro/metrics'
import { FULL } from '../../test/sector.mjs'
import { describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 120000 }) // landscape parks run 60-seed loops of clipper work
import { mulberry32, hashSeed } from '../rng'
import { ringArea, ringCentroid } from '../geometry'
import { CONTENTS, landmarkLots } from './landmark-table'
import { distToRing, insideOrOn, pairOverlapMax, rectPoly } from './fixtures'
import { parkContents } from './parks'
import { pointInRings } from '../geometry'
import { simpleParts } from './strips'
import { inflate, intersection, union, type Geom, type MultiPolygon } from '../clip'

const sq = rectPoly(0, 0, 120, 100)
const isPav = (d: { x: number; y: number }[]) => d.length !== 6 && Math.abs(ringArea(d)) > 1 && Math.abs(ringArea(d)) <= 60 // trees are hexagons, the pitch rings are 1000 m² or a 2-vertex line

describe('park contents', () => {
  it.skipIf(!FULL)('park contents: paths, pond off the paths, pavilion and trees', () => {
    let ponds = 0, trees = 0, pavs = 0
    for (let s = 0; s < 40; s++) {
      const { lots, details } = parkContents(sq, mulberry32(s), { pavilion: true }), paths = lots.filter((l) => l.kind === 'plaza'), pond = lots.filter((l) => l.kind === 'pool')
      expect(paths.length).toBeGreaterThan(0)
      expect(pond.length).toBeLessThanOrEqual(1); ponds += pond.length
      for (const p of pond) { expect(p.poly.length).toBeLessThanOrEqual(128); for (const q of p.poly) for (const x of paths) expect(distToRing(q, x.poly)).toBeGreaterThanOrEqual(3 - 0.05) }
      const pav = details.filter(isPav)
      expect(pav.length).toBeLessThanOrEqual(1); pavs += pav.length; for (const v of pav) expect(Math.abs(ringArea(v))).toBeLessThanOrEqual(60)
      const ts = details.filter((d) => d.length === 6); expect(ts.length).toBeLessThanOrEqual(200); trees += ts.length
      for (const t of ts) for (const q of t) { expect(insideOrOn(q, sq, 0)).toBe(true); for (const x of [...paths, ...pond]) expect(distToRing(q, x.poly)).toBeGreaterThanOrEqual(3 - 1 - 0.05) }
      expect(pairOverlapMax(lots.filter((l) => l.kind !== 'pool').map((l) => l.poly))).toBeLessThanOrEqual(0.5)
    }
    expect(ponds).toBeGreaterThan(5); expect(pavs).toBeGreaterThan(25); expect(trees / 40).toBeGreaterThan(20) // ponds only in lake and half the formal parks
  }, 60000)
  it('pins: the pond spot, the pavilion spot and the tree count follow the fixed draws', () => {
    const { lots, details } = parkContents(sq, mulberry32(1), { pavilion: true }), pond = lots.find((l) => l.kind === 'pool')!
    const c = ringCentroid(pond.poly)
    expect(Math.hypot(c.x - 60, c.y - 50)).toBeLessThan(8) // seed 1 draws the formal programme with a pond: the lobed pond at the box centre inside the ring
    const pav = details.find(isPav)!, pc = ringCentroid(pav)
    expect(pc.x).toBeCloseTo(6.3, 6); expect(pc.y).toBeCloseTo(50, 6) // the west outer-band midpoint (park ponds v19 round 2: the formal basin is one figure at the centre; was 7.05)
    const again = parkContents(sq, mulberry32(1), { pavilion: true }); expect(again.details).toEqual(details)
    expect(details.filter((d) => d.length === 6)).toHaveLength(78) // measured under mulberry32(1) after park ponds v19 round 2 (2-4 lobe draws, user ruling over the brief's 3-6) (five lobe draws per lobe shift the later draws); was 96, 90 under seed 5
    const bare = parkContents(sq, mulberry32(5), { pavilion: true }) // seed 5: formal without a pond, the ring centre is the first pavilion spot
    expect(bare.kind).toBe('formal'); expect(bare.lots.some((l) => l.kind === 'pool')).toBe(false)
    const bc = ringCentroid(bare.details.find(isPav)!); expect(Math.hypot(bc.x - 60, bc.y - 50)).toBeLessThan(0.01)
  })
  it('a small park has no pond and a C4 green no pavilion', () => {
    expect(parkContents(rectPoly(0, 0, 80, 50), mulberry32(1), { pavilion: true }).lots.some((l) => l.kind === 'pool')).toBe(false)
    expect(parkContents(sq, mulberry32(1), { pavilion: false }).details.every((d) => d.length === 6)).toBe(true)
  })
  it('a turned area keeps its contents inside it', () => {
    const a = 0.4, tilt = rectPoly(0, 0, 130, 90).map((p) => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) }))
    const { lots, details } = parkContents(tilt, mulberry32(3), { pavilion: true })
    for (const l of lots) for (const p of l.poly) expect(insideOrOn(p, tilt, 0.05)).toBe(true)
    for (const d of details) for (const p of d) expect(insideOrOn(p, tilt, 0.05)).toBe(true)
    expect(lots.some((l) => l.kind === 'plaza')).toBe(true)
  })
  it.skipIf(!FULL)('the clinic block (F25) is one park with one path network from the clinic out to the street edges', () => {
    const piece = rectPoly(0, 0, 200, 160), ground = { origin: { x: 30, y: 0 }, angle: 0, w: 140, d: 120 }, anchor = { x: 101, y: 78 } // the contents anchor (71, 78) on this ground (drop-off v16: was y 60)
    const run = (s: number) => { const r = mulberry32(s); return landmarkLots('F25', CONTENTS.clinic!(140, 120, r), ground, [piece], r) }
    let pavs = 0, ponds = 0
    for (let s = 1; s <= 12; s++) {
      const o = run(s), kinds = new Set(o.lots.map((l) => l.kind))
      expect(kinds.has('yard')).toBe(false); expect(o.lots.filter((l) => l.kind === 'pool').length).toBeLessThanOrEqual(1); ponds += o.lots.filter((l) => l.kind === 'pool').length
      pavs += o.details.filter(isPav).length
      expect(Math.abs(o.lots.filter((l) => l.kind !== 'pool').reduce((t, l) => t + Math.abs(ringArea(l.poly)), 0) - 200 * 160)).toBeLessThanOrEqual(2) // lots tile the piece (a pool lies over green, as in F26); park path slivers under 0.5 m2 drop (drop-off v16: up to 1.4 m2 on seed 11)
      expect(pairOverlapMax(o.lots.filter((l) => l.kind !== 'pool').map((l) => l.poly))).toBeLessThanOrEqual(1)
      const paths = o.lots.filter((l) => l.kind === 'plaza' && l.role === 'path').map((l) => l.poly)
      expect(paths.length).toBeGreaterThan(0)
      const edges = [(p: { x: number; y: number }) => p.x, (p: { x: number; y: number }) => 200 - p.x, (p: { x: number; y: number }) => p.y, (p: { x: number; y: number }) => 160 - p.y]
      expect(edges.filter((e) => paths.some((r) => r.some((p) => e(p) < 2.5))).length).toBeGreaterThanOrEqual(2)
      expect(Math.min(...paths.map((r) => distToRing(anchor, r)))).toBeLessThanOrEqual(6)
    }
    expect(pavs).toBeGreaterThanOrEqual(1)
  })
  it('anchors undefined draws exactly as before', () => {
    for (const s of [1, 2, 3]) expect(parkContents(sq, mulberry32(s), { pavilion: true, anchors: undefined })).toEqual(parkContents(sq, mulberry32(s), { pavilion: true }))
    expect(parkContents(sq, mulberry32(1), { pavilion: true, anchors: [{ x: 0, y: 50 }] }).entrances.some((e) => Math.hypot(e.x, e.y - 50) < 0.01)).toBe(true)
  })
})

const draw = (s: number) => { const r = parkContents(sq, mulberry32(s), { pavilion: true }); return { ...r, paths: r.lots.filter((l) => l.role === 'path').map((l) => l.poly) } }
const onEdge = (p: { x: number; y: number }) => Math.min(p.x, 120 - p.x, p.y, 100 - p.y) < 0.05
const ptsOf = (r: { x: number; y: number }[]) => r.map((p) => [p.x, p.y] as [number, number])
const poolOf = (lots: { kind: string; poly: { x: number; y: number }[] }[]) => lots.find((l) => l.kind === 'pool')?.poly
const minDist = (a: { x: number; y: number }[], rs: { x: number; y: number }[][]) => Math.min(...a.flatMap((p) => rs.map((r) => distToRing(p, r))))

describe('park programmes (R58)', () => {
  it.skipIf(!FULL)('lake: 3 m strips, spokes reach the area edge, every piece touches the edge or another, all paths one connected piece, the loop stays 3 m off the pond', () => {
    let n = 0
    for (let s = 1; s <= 100; s++) {
      if (draw(s).kind !== 'lake') continue
      const { lots, paths } = draw(s), pond = poolOf(lots)!; n++
      expect(paths.length).toBeGreaterThanOrEqual(3) // the loop and at least two spokes
      expect(paths.filter((p) => p.some(onEdge)).length).toBeGreaterThanOrEqual(2) // the spokes reach the edge (a spoke the loop or another spoke cuts into pieces leaves pieces inside)
      paths.forEach((p, i) => expect(p.some(onEdge) || paths.some((o, j) => j !== i && minDist(p, [o]) <= 0.5)).toBe(true))
      expect(pond).toBeDefined(); expect(minDist(pond, paths)).toBeGreaterThanOrEqual(3 - 0.05) // measured 3.45 over 38 landscape seeds: the shore offset 5..9 m less the 1.5 m half width
      const merged = paths.map((p) => inflate(ptsOf(p), 0.05)).reduce((a, b) => union(a, b)) // 5 cm so strips that only touch edge to edge merge
      expect(merged).toHaveLength(1)
    }
    expect(n).toBeGreaterThan(15)
  }, 120000)
  it('a path strip is 3 m wide: the spine of a 30 x 80 park has area 3 x its length', () => {
    for (let s = 1; s <= 10; s++) {
      const paths = parkContents(rectPoly(0, 0, 30, 80), mulberry32(s), { pavilion: false }).lots.filter((l) => l.role === 'path')
      const big = paths.reduce((a, b) => (Math.abs(ringArea(b.poly)) > Math.abs(ringArea(a.poly)) ? b : a)) // the spine is the first strip: whole; the ribs are cut by it
      const a = Math.abs(ringArea(big.poly)), ys = big.poly.map((p) => p.y)
      expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(40); expect(a).toBeGreaterThan(3 * 40); expect(a).toBeLessThan(3 * 80 * 1.12) // the ends are entrances (up to 30 m in from the ends of the axis), a bend adds up to 12 %
    }
  })
  it.skipIf(!FULL)('formal: the 4 m ring has rounded corners, ribs reach the edge, a pond (half the parks) sits inside the ring 3 m off it', () => {
    let n = 0, ponds = 0
    for (let s = 1; s <= 100; s++) {
      if (draw(s).kind !== 'formal') continue
      const { lots, paths, entrances } = draw(s), pond = poolOf(lots); n++; ponds += pond ? 1 : 0
      for (const e of entrances) expect([s, paths.some((p) => pointInRings(e, [p]) || distToRing(e, p) <= 2)]).toEqual([s, true]) // a path from every entrance
      expect(paths.length).toBeGreaterThanOrEqual(3); expect(paths.filter((p) => p.some(onEdge)).length).toBeGreaterThanOrEqual(2)
      for (const [cx, cy] of [[28, 23], [92, 23], [28, 77], [92, 77], [32, 27], [88, 27], [32, 73], [88, 73]]) for (const p of paths[0]) expect(Math.hypot(p.x - cx, p.y - cy)).toBeGreaterThan(0.01)
      if (pond) { expect(minDist(pond, paths)).toBeGreaterThanOrEqual(3 - 0.05); const c = ringCentroid(pond); expect(Math.hypot(c.x - 60, c.y - 50)).toBeLessThan(15) } // the basin starts at the centre and bends away (park ponds v19: was 6 m)
      const ring = paths[0], xs = ring.map((p) => p.x), ys = ring.map((p) => p.y); expect(Math.min(...xs)).toBeCloseTo(30 - 2, 0); expect(Math.max(...ys)).toBeCloseTo(75 + 2, 0)
    }
    expect(n).toBeGreaterThan(10); expect(ponds).toBeGreaterThan(n * 0.2); expect(ponds).toBeLessThan(n)
  })
  it('an 80 x 50 park gets no pond; a short side under 40 m gets the one bent path', () => {
    for (let s = 1; s <= 10; s++) {
      const r = parkContents(rectPoly(0, 0, 80, 50), mulberry32(s), { pavilion: false })
      expect(r.lots.some((l) => l.kind === 'pool')).toBe(false); expect(r.lots.some((l) => l.role === 'path')).toBe(true) // lake and formal need a bigger box
    }
  })
  it.skipIf(!FULL)('every pond and pavilion lies inside the area and 3 m off every path, over 40 seeds', () => {
    let ponds = 0, pavs = 0
    for (let s = 1; s <= 40; s++) {
      const { lots, details, paths } = draw(s), pond = lots.find((l) => l.kind === 'pool'), pav = details.find(isPav)
      for (const r of [pond?.poly, pav]) { if (!r) continue; for (const v of r) { expect(pointInRings(v, [sq])).toBe(true); for (const x of paths) { expect(pointInRings(v, [x])).toBe(false); expect(distToRing(v, x)).toBeGreaterThanOrEqual(3 - 0.05) } } }
      ponds += pond ? 1 : 0; pavs += pav ? 1 : 0
    }
    expect(ponds).toBeGreaterThan(5); expect(pavs).toBeGreaterThan(30)
  })
})

describe('park programmes (visual wave C)', () => {
  const run = (a: { x: number; y: number }[], s: number) => parkContents(a, mulberry32(s), { pavilion: true })
  const treeCentres = (details: { x: number; y: number }[][]) => details.filter((d) => d.length === 6).map(ringCentroid)
  it.skipIf(!FULL)('every programme occurs with a share of at least 5 % over 200 seeds on 120 x 100', () => {
    const n: Record<string, number> = {}
    for (let s = 0; s < 200; s++) { const k = run(sq, s).kind; n[k] = (n[k] ?? 0) + 1 }
    for (const k of ['lake', 'meadow', 'formal', 'grove', 'pitch']) expect([k, (n[k] ?? 0) / 200 >= 0.05]).toEqual([k, true])
  }, 120000)
  it.skipIf(!FULL)('lake never on a box under 80 x 80, pitch never under 70 x 50, formal never under 60 x 60', () => {
    for (let s = 0; s < 100; s++) {
      expect(run(rectPoly(0, 0, 70, 70), s).kind).not.toBe('lake')
      expect(run(rectPoly(0, 0, 65, 55), s).kind).not.toBe('pitch')
      expect(run(rectPoly(0, 0, 90, 45), s).kind).not.toBe('pitch')
      expect(run(rectPoly(0, 0, 100, 55), s).kind).not.toBe('formal')
    }
  }, 120000)
  it.skipIf(!FULL)('meadow and grove have no pool lot', () => {
    for (let s = 0; s < 200; s++) { const r = run(sq, s); if (r.kind === 'meadow' || r.kind === 'grove') expect(r.lots.some((l) => l.kind === 'pool')).toBe(false) }
  }, 120000)
  it.skipIf(!FULL)('pitch: the 60 x 40 outline and the halfway line in details, inside the area, 3 m clear of every path and every tree', () => {
    let n = 0, isoParks = 0
    for (let s = 0; s < 200; s++) {
      const { kind, lots, details } = run(sq, s); if (kind !== 'pitch') continue
      n++; expect(lots.some((l) => l.role === 'path')).toBe(true)
      const ts = treeCentres(details); if (ts.some((a) => !ts.some((b) => b !== a && Math.hypot(a.x - b.x, a.y - b.y) <= 6))) isoParks++
      const outline = details.find((d) => d.length === 4 && Math.abs(ringArea(d)) > 500)!, line = details.find((d) => d.length === 2)!
      expect(Math.abs(ringArea(outline))).toBeCloseTo(60 * 40, 3); expect(line).toBeDefined()
      for (const v of outline) expect(pointInRings(v, [sq]) || distToRing(v, sq) < 0.05).toBe(true)
      for (const l of lots.filter((x) => x.role === 'path')) for (const v of outline) expect(distToRing(v, l.poly)).toBeGreaterThanOrEqual(3 - 0.05)
      for (const l of lots.filter((x) => x.role === 'path')) for (const v of l.poly) expect(pointInRings(v, [outline])).toBe(false)
      for (const c of treeCentres(details)) expect(pointInRings(c, [outline]) || distToRing(c, outline) < 3 - 1e-6).toBe(false)
      for (const v of details.find(isPav) ?? []) expect(pointInRings(v, [outline]) || distToRing(v, outline) < 3 - 0.05).toBe(false)
      expect(lots.filter((l) => l.kind === 'green').length).toBeGreaterThan(0)
    }
    expect(n).toBeGreaterThan(10); expect(isoParks).toBe(n) // every pitch park has a scattered tree away from the clusters
    const small = run(rectPoly(0, 0, 80, 60), [...Array(60).keys()].find((s) => run(rectPoly(0, 0, 80, 60), s).kind === 'pitch')!)
    expect(Math.abs(ringArea(small.details.find((d) => d.length === 4 && Math.abs(ringArea(d)) > 500)!))).toBeCloseTo(40 * 25, 3) // a box under 90 x 60
  }, 120000)
  it.skipIf(!FULL)('lake: the loop is a half ring in at least 30 % of 100 seeds (it covers under 70 % of the circle round the pond), 3 m off the pond', () => {
    const big = rectPoly(0, 0, 200, 200); let lakes = 0, half = 0
    for (let s = 0; s < 100; s++) {
      const r = run(big, s); if (r.kind !== 'lake') continue
      lakes++
      const pond = poolOf(r.lots)!, c = ringCentroid(pond), loop = r.lots.find((l) => l.role === 'path')!.poly
      expect(minDist(pond, [loop])).toBeGreaterThanOrEqual(3 - 0.05)
      const angles = loop.map((p) => Math.atan2(p.y - c.y, p.x - c.x)).sort((a, b) => a - b)
      const gap = Math.max(...angles.map((a, i) => (i + 1 < angles.length ? angles[i + 1] - a : angles[0] + 2 * Math.PI - a))) // the widest empty angle seen from the pond centre
      if (gap > 0.3 * 2 * Math.PI) half++
    }
    expect(lakes).toBeGreaterThan(15); expect(half / lakes).toBeGreaterThanOrEqual(0.3); expect(half).toBeLessThan(lakes)
  }, 240000)
  it.skipIf(!FULL)('meadow: every path lot touches the area edge or another path, all paths one connected piece (lake too)', () => {
    let m = 0
    for (let s = 0; s < 200; s++) {
      const { kind, lots } = run(sq, s); if (kind !== 'meadow' && kind !== 'lake') continue
      const paths = lots.filter((l) => l.role === 'path').map((l) => l.poly); if (kind === 'meadow') m++
      expect(paths.length).toBeGreaterThan(0)
      paths.forEach((p, i) => expect(p.some(onEdge) || paths.some((o, j) => j !== i && minDist(p, [o]) <= 0.5)).toBe(true))
      expect(paths.map((p) => inflate(ptsOf(p), 0.05)).reduce((a, b) => union(a, b))).toHaveLength(1)
    }
    expect(m).toBeGreaterThan(20)
  }, 240000)
  it.skipIf(!FULL)('meadow: the middle stays open lawn, no tree farther from the edge than 25 m plus a cluster radius', () => {
    for (let s = 0; s < 200; s++) { const r = run(sq, s); if (r.kind === 'meadow') for (const c of treeCentres(r.details)) expect(distToRing(c, sq)).toBeLessThanOrEqual(25 + 20) }
  }, 120000)
  it.skipIf(!FULL)('grove holds up to 300 trees, every other programme at most 200', () => {
    const big = rectPoly(0, 0, 400, 400); let grove = 0
    let top = 0
    for (let s = 0; s < 40; s++) { const r = run(big, s), n = treeCentres(r.details).length; if (r.kind === 'grove') { grove++; top = Math.max(top, n); expect(n).toBeLessThanOrEqual(300) } else expect(n).toBeLessThanOrEqual(200) }
    expect(grove).toBeGreaterThan(0); expect(top).toBeGreaterThan(200) // the grove cap of 300 is reachable (measured 300 on 400 x 400)
  }, 120000)
})

describe('park looks (visual wave A)', () => {
  const crosses = (a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }, d: { x: number; y: number }) => { const o = (p: typeof a, q: typeof a, r: typeof a) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)); return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b) }
  it.skipIf(!FULL)('the pond is a simple lobed ring of at most 128 vertices inside the area, elongated and with bays', () => {
    let n = 0, long = 0, bays = 0
    for (let s = 1; s <= 60; s++) {
      const dr = draw(s), pond = poolOf(dr.lots); if (!pond || dr.kind !== 'lake') continue // a formal basin is a plain rectilinear figure (park ponds v19)
      n++; expect(pond.length).toBeLessThanOrEqual(128); expect(pond.length).toBeGreaterThanOrEqual(8)
      for (const v of pond) expect(pointInRings(v, [sq])).toBe(true)
      for (let i = 0; i < pond.length; i++) for (let j = i + 2; j < pond.length; j++) if (!(i === 0 && j === pond.length - 1)) expect(crosses(pond[i], pond[i + 1], pond[j], pond[(j + 1) % pond.length])).toBe(false)
      if (shape(pond).iq < 0.5) long++ // a bent chain's bounding box is no measure of elongation (park ponds v19)
      if (pond.some((p, i) => { const q = pond[(i + 1) % pond.length], t = pond[(i + 2) % pond.length]; return (q.x - p.x) * (t.y - q.y) - (q.y - p.y) * (t.x - q.x) < 0 })) bays++ // a right turn on a counter-clockwise ring: interior angle over 180
    }
    expect(n).toBeGreaterThan(10)
    expect(long / n).toBeGreaterThanOrEqual(0.65) // iq < 0.5 (a circle is 1)
    expect(bays / n).toBeGreaterThanOrEqual(0.8) // measured all with a concave vertex
  })
  it.skipIf(!FULL)('the pavilion stays on the real B5609 area, where the nine inner spots fail and the outer band holds it', () => {
    // S42 B5609 (LMK36 ground, 5 corners, shifted to its first vertex). Without the eight outer-band points 29 of these 60 seeds had no pavilion; under the programme draw seeds 5 and 16 (grove, under the wave D network; seeds 7 and 4 before it) land at these points. Kept on B5609's area for whatever programme a seed draws
    const b5609 = [[0, 0], [17.87, 71.48], [-58.55, 91.38], [-78.86, 10.82], [-1.41, -6.39]].map(([x, y]) => ({ x, y }))
    for (let s = 1; s <= 60; s++) expect([s, parkContents(b5609, mulberry32(s), { pavilion: true }).details.some(isPav)]).toEqual([s, true])
    for (const [s, x, y] of [[5, -21.96, 75.02], [16, -38.49, 9.45]]) {
      const c = ringCentroid(parkContents(b5609, mulberry32(s), { pavilion: true }).details.find(isPav)!)
      expect([s, Math.hypot(c.x - x, c.y - y) < 0.5]).toEqual([s, true])
    }
  })
  it.skipIf(!FULL)('trees are off any grid (many distinct x), 3 m apart, 3 m off paths, pond, pavilion and edge, same seed same output', () => {
    for (let s = 1; s <= 20; s++) {
      const { lots, details, paths } = draw(s), trees = details.filter((d) => d.length === 6).map(ringCentroid), pav = details.find(isPav), pond = lots.find((l) => l.kind === 'pool')
      expect(new Set(trees.map((t) => Math.round(t.x * 10))).size).toBeGreaterThan(Math.min(10, trees.length / 3))
      for (let i = 0; i < trees.length; i++) {
        for (let j = i + 1; j < trees.length; j++) expect(Math.hypot(trees[i].x - trees[j].x, trees[i].y - trees[j].y)).toBeGreaterThanOrEqual(3 - 1e-6)
        expect(distToRing(trees[i], sq)).toBeGreaterThanOrEqual(3 - 1e-6)
        for (const r of [...paths, ...(pond ? [pond.poly] : []), ...(pav ? [pav] : [])]) expect(pointInRings(trees[i], [r]) || distToRing(trees[i], r) < 3 - 1e-6).toBe(false)
      }
      expect(draw(s).details).toEqual(details)
    }
  })
})

describe('park tree clumping', () => {
  it.skipIf(!FULL)('the median share of trees with >= 2 other trees within 6 m is >= 0.39 (measured over 60 seeds: 0.64 with clusters, 0.14 with scatter only at 70 trees; 0.39 is halfway)', () => {
    const shares: number[] = []
    for (let s = 1; s <= 60; s++) {
      const t = draw(s).details.filter((d) => d.length === 6).map(ringCentroid)
      shares.push(t.filter((a) => t.filter((b) => b !== a && Math.hypot(a.x - b.x, a.y - b.y) <= 6).length >= 2).length / t.length)
    }
    shares.sort((x, y) => x - y); expect(shares[shares.length >> 1]).toBeGreaterThanOrEqual(0.39)
  })
})

describe('park odd areas', () => {
  const area = (r: { x: number; y: number }[]) => Math.abs(ringArea(r))
  it.skipIf(!FULL)('on an L-shaped area every pond lies inside it (a reflex corner may not poke into the pond)', () => {
    const L = [[0, 0], [140, 0], [140, 120], [90, 120], [90, 75], [0, 75]].map(([x, y]) => ({ x, y })); let ponds = 0
    for (let s = 1; s <= 120; s++) {
      const pond = parkContents(L, mulberry32(s), { pavilion: true }).lots.find((l) => l.kind === 'pool'); if (!pond) continue
      ponds++; const inside = intersection([ptsOf(pond.poly)], [ptsOf(L)]).reduce((t, g) => t + area(g[0].map(([x, y]) => ({ x, y }))), 0)
      expect([s, Math.abs(inside - area(pond.poly)) < 1]).toEqual([s, true])
    }
    expect(ponds).toBeGreaterThan(5)
  })
  it('a triangle whose long axis misses it gets no NaN geometry', () => {
    const r = parkContents([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 30 }], mulberry32(1), { pavilion: false })
    for (const l of r.lots) for (const p of l.poly) expect(Number.isFinite(p.x + p.y)).toBe(true)
  })
})

describe('park contents, clearances', () => {
  it.skipIf(!FULL)('the pavilion lies inside the area, trees keep 3 m off the pavilion and the edge, the cap holds at 200 (300 for a grove)', () => {
    const big = rectPoly(0, 0, 400, 400)
    for (let s = 0; s < 10; s++) {
      for (const area of [sq, big]) {
        const { lots, details, kind } = parkContents(area, mulberry32(s), { pavilion: true }), pav = details.find(isPav) ?? [], trees = details.filter((d) => d.length === 6)
        for (const v of pav) expect(pointInRings(v, [area])).toBe(true)
        for (const t of trees) { const c = ringCentroid(t); expect(distToRing(c, area)).toBeGreaterThanOrEqual(3 - 1e-6); if (pav.length) expect(pointInRings(c, [pav]) || distToRing(c, pav) < 3 - 1e-6).toBe(false) }
        expect(trees.length).toBeLessThanOrEqual(200 + (kind === 'grove' ? 100 : 0)); expect(lots.some((l) => l.kind === 'plaza' && l.role === 'path')).toBe(true)
      }
      const r = parkContents(big, mulberry32(s), { pavilion: true }), n = r.details.filter((d) => d.length === 6).length
      if (r.kind === 'lake' || r.kind === 'formal') expect(n).toBe(200)
    }
  })
})

describe('park path networks (visual wave D)', () => {
  type P = { x: number; y: number }
  const run = (a: P[], s: number) => parkContents(a, mulberry32(s), { pavilion: true })
  const pathsOf = (r: ReturnType<typeof run>) => r.lots.filter((l) => l.role === 'path').map((l) => l.poly)
  const gOf = (rs: P[][]) => rs.map((p) => inflate(ptsOf(p), 0.05)).reduce((a, b) => union(a, b)) // 5 cm so strips that only touch merge
  const areaOf = (g: Geom) => (g as MultiPolygon).reduce((t, p) => t + p.reduce((s, r, i) => s + (i ? -1 : 1) * Math.abs(ringArea(r.map(([x, y]) => ({ x, y })))), 0), 0) // holes (a shore loop round a pond) subtract
  const touchesEdge = (p: P[], a: P[]) => p.some((v) => distToRing(v, a) <= 1)
  const n80 = (a: P[], small = false) => { const per = a.reduce((t, p, i) => t + Math.hypot(a[(i + 1) % a.length].x - p.x, a[(i + 1) % a.length].y - p.y), 0); return small ? Math.min(6, Math.max(2, Math.round(per / 80))) : Math.min(12, Math.max(3, Math.round(per / 80))) }
  const crossesAny = (a: P[], b: P[]) => { const o = (p: P, q: P, r: P) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)); for (let i = 0; i + 1 < a.length; i++) for (let j = 0; j + 1 < b.length; j++) if (o(a[i], a[i + 1], b[j]) !== o(a[i], a[i + 1], b[j + 1]) && o(b[j], b[j + 1], a[i]) !== o(b[j], b[j + 1], a[i + 1])) return true; return false }
  it.skipIf(!FULL)('a 160 x 400 park: every programme gets the formula count of entrances, paths in every 100 m slice, a swinging spine, one piece, 2..12 % path', () => {
    const tall = rectPoly(0, 0, 160, 400), kinds = new Set<string>()
    for (let s = 0; s < 60; s++) {
      const r = run(tall, s), paths = pathsOf(r); kinds.add(r.kind)
      expect([s, r.entrances.length]).toEqual([s, n80(tall)])
      expect([s, paths.filter((p) => touchesEdge(p, tall)).length >= 8]).toEqual([s, true])
      const all = gOf(paths)
      for (let y = 0; y < 400; y += 100) expect([s, y, areaOf(intersection(all, [ptsOf(rectPoly(0, y, 160, 100))])) > 0]).toEqual([s, y, true])
      const xs = r.spine!.map((p) => p.x); expect([s, Math.max(...xs) - Math.min(...xs) >= 16]).toEqual([s, true])
      expect([s, all.length]).toEqual([s, 1])
      const share = areaOf(all) / (160 * 400); expect([s, share >= 0.02 && share <= 0.12]).toEqual([s, true])
      expect(r.net).toBe('spine')
    }
    expect(kinds.size).toBe(5)
  }, 240000)
  it.skipIf(!FULL)('a 100 x 100 park: 3..5 entrances, a meadow or grove star meets at its hub in three lots, a web crosses', () => {
    const b = rectPoly(0, 0, 100, 100); let stars = 0, webs = 0
    const disc = (c: P) => [ptsOf(Array.from({ length: 8 }, (_, j) => ({ x: c.x + 6 * Math.cos((Math.PI * j) / 4), y: c.y + 6 * Math.sin((Math.PI * j) / 4) })))]
    for (let s = 0; s < 100; s++) {
      const r = run(b, s), paths = r.lots.filter((l) => l.role === 'path')
      expect(r.entrances.length).toBeGreaterThanOrEqual(3); expect(r.entrances.length).toBeLessThanOrEqual(5)
      expect([s, paths.filter((l) => touchesEdge(l.poly, b)).length >= 3]).toEqual([s, true])
      if (r.net === 'star' && r.hub) { stars++; expect([s, paths.filter((l) => intersection(disc(r.hub!), [ptsOf(l.poly)]).length > 0).length >= 3]).toEqual([s, true]) }
      if (r.net === 'web') { webs++; let c = 0; for (let i = 0; i < r.lines.length; i++) for (let j = i + 1; j < r.lines.length; j++) if (crossesAny(r.lines[i], r.lines[j])) c++; expect([s, c >= 1]).toEqual([s, true]) }
    }
    expect(stars).toBeGreaterThan(10); expect(webs).toBeGreaterThan(5)
  }, 240000)
  it.skipIf(!FULL)('a pitch is ringed by a path loop on all four sides', () => {
    const b = rectPoly(0, 0, 200, 140); let n = 0
    for (let s = 0; s < 80; s++) {
      const r = run(b, s); if (r.kind !== 'pitch') continue
      n++; const o = r.details.find((d) => d.length === 4 && Math.abs(ringArea(d)) > 500)!, plaza = r.lots.filter((l) => l.kind === 'plaza')
      const ctr = ringCentroid(o), hw = Math.max(...o.map((p) => Math.abs(p.x - ctr.x))), hd = Math.max(...o.map((p) => Math.abs(p.y - ctr.y)))
      const slabs = [[ctr.x - 10, ctr.y + hd + 3, ctr.x + 10, ctr.y + hd + 12], [ctr.x - 10, ctr.y - hd - 12, ctr.x + 10, ctr.y - hd - 3], [ctr.x + hw + 3, ctr.y - 10, ctr.x + hw + 12, ctr.y + 10], [ctr.x - hw - 12, ctr.y - 10, ctr.x - hw - 3, ctr.y + 10]]
      for (const [a, b2, c, d] of slabs) expect([s, areaOf(intersection(gOf(plaza.map((l) => l.poly)), [ptsOf([{ x: a, y: b2 }, { x: c, y: b2 }, { x: c, y: d }, { x: a, y: d }])])) >= 55]).toEqual([s, true]) // a loop side crosses the 20 m wide slab with a 3 m band (60 m2); a rib alone about 27
    }
    expect(n).toBeGreaterThan(5)
  }, 120000)
  it.skipIf(!FULL)('at least 95 % of the entrances lie within 2 m of a path lot', () => {
    let tot = 0, hit = 0
    for (const a of [rectPoly(0, 0, 160, 400), rectPoly(0, 0, 100, 100), rectPoly(0, 0, 120, 100)]) for (let s = 0; s < 30; s++) {
      const r = run(a, s), paths = pathsOf(r)
      for (const e of r.entrances) { tot++; if (paths.some((p) => pointInRings(e, [p]) || distToRing(e, p) <= 2)) hit++ }
    }
    expect(hit / tot).toBeGreaterThanOrEqual(0.95) // measured 100 % on these boxes (2 of 270 missed on a 200 x 140 lake: the pond-shy rule)
  }, 240000)
})

describe('park green stays a simple ring (fix round 2)', () => {
  it.skipIf(!FULL)('no green lot touches itself along the area edge: S782 B1723 (8-gon ground, web of paths) and a turned 60 x 90 box, 40 seeds each', () => {
    // S782 B1723: every green was dropped by emit (the strips ended exactly on the edge, the clipper left a self-touching ring)
    const b1723 = [[1619.055, 731.515],[1643.817, 764.995],[1671.787, 791.326],[1635.469, 828.183],[1611.833, 842.521],[1557.371, 866.262],[1513.027, 760.736],[1614.589, 719.292]].map(([x, y]) => ({ x, y }))
    const turned = rectPoly(0, 0, 60, 90).map((p) => ({ x: p.x * Math.cos(0.5) - p.y * Math.sin(0.5), y: p.x * Math.sin(0.5) + p.y * Math.cos(0.5) }))
    const real = hashSeed(782008753, 'landmark-contents', 'B1723') // the sector's own stream
    for (const [name, a] of [['B1723', b1723], ['turned', turned]] as const) for (let s = -1; s < 40; s++) {
      const greens = parkContents(a, s < 0 ? mulberry32(real) : mulberry32(s), { pavilion: false }).lots.filter((l) => l.kind === 'green')
      expect([name, s, greens.length > 0]).toEqual([name, s, true])
      for (const l of greens) expect([name, s, simpleParts(l.poly).length]).toEqual([name, s, 1])
    }
  }, 120000)
})

describe('park ponds (v19)', () => {
  const areas = [rectPoly(0, 0, 120, 100), rectPoly(0, 0, 200, 130), rectPoly(0, 0, 260, 120)]
  const seeds = Array.from({ length: FULL ? 120 : 30 }, (_, i) => i)
  const ponds = () => areas.flatMap((a) => seeds.map((s) => { const r = parkContents(a, mulberry32(s), { pavilion: false }); return { kind: r.kind, poly: r.lots.find((l) => l.kind === 'pool')?.poly } })).flatMap((x) => (x.poly ? [{ kind: x.kind, poly: x.poly }] : []))
  it('lake ponds are not round: median iq <= 0.5 and convexity <= 0.8', () => {
    const lake = ponds().filter((p) => p.kind === 'lake').map((p) => shape(p.poly))
    expect(lake.length).toBeGreaterThan(10)
    expect(q(lake.map((m) => m.iq), 0.5)).toBeLessThanOrEqual(0.5)
    expect(q(lake.map((m) => m.convexity), 0.5)).toBeLessThanOrEqual(0.8)
  })
  it('a formal basin is one rectangle with rounded corners (radius 15-25 % of the short side), never an L or a T', () => {
    const formal = ponds().filter((p) => p.kind === 'formal')
    expect(formal.length).toBeGreaterThan(5)
    for (const { poly } of formal) {
      const xs = poly.map((p) => p.x), ys = poly.map((p) => p.y), w = Math.max(...xs) - Math.min(...xs), d = Math.max(...ys) - Math.min(...ys)
      const cr = poly.map((a, i) => { const b = poly[(i + 1) % poly.length], c = poly[(i + 2) % poly.length]; return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) })
      expect(cr.every((v) => v >= -1e-9) || cr.every((v) => v <= 1e-9)).toBe(true) // convex: no L or T
      const r = Math.sqrt((w * d - Math.abs(ringArea(poly))) / (4 - Math.PI)) // the bbox minus four quarter-circle cuts
      expect(r / Math.min(w, d)).toBeGreaterThanOrEqual(0.14); expect(r / Math.min(w, d)).toBeLessThanOrEqual(0.26)
    }
  })
  it('no pond is within 3 % of an ellipse', () => {
    for (const { poly } of ponds()) expect(ellipseResidual(poly)).toBeGreaterThanOrEqual(0.03)
  })
})
