import { describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 120000 }) // landscape parks run 60-seed loops of clipper work
import { mulberry32 } from '../rng'
import { ringArea, ringCentroid } from '../geometry'
import { CONTENTS, landmarkLots } from './landmark-table'
import { boxRing } from './fitbox'
import { distToRing, insideOrOn, pairOverlapMax, rectPoly } from './fixtures'
import { parkContents } from './parks'
import { pointInRings } from '../geometry'
import { inflate, intersection, union } from '../clip'

const sq = rectPoly(0, 0, 120, 100)
const isPav = (d: { x: number; y: number }[]) => d.length !== 6 && Math.abs(ringArea(d)) > 1 && Math.abs(ringArea(d)) <= 60 // trees are hexagons, the pitch rings are 1000 m² or a 2-vertex line

describe('park contents', () => {
  it('park contents: paths, pond off the paths, pavilion and trees', () => {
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
    const { lots, details } = parkContents(sq, mulberry32(5), { pavilion: true }), pond = lots.find((l) => l.kind === 'pool')!
    const c = ringCentroid(pond.poly)
    expect(Math.hypot(c.x - 60, c.y - 50)).toBeLessThan(4) // seed 5 draws the formal programme with a pond: the lobed pond at the box centre inside the ring (seed 1 was this before the programme draw)
    const pav = details.find(isPav)!, pc = ringCentroid(pav)
    expect(pc.x).toBeCloseTo(7.05, 6); expect(pc.y).toBeCloseTo(50, 6) // the west outer-band midpoint (half + 1 + 0.3 x 6 m in from the edge); was (6.3, 50) under seed 1
    const again = parkContents(sq, mulberry32(5), { pavilion: true }); expect(again.details).toEqual(details)
    expect(details.filter((d) => d.length === 6)).toHaveLength(90) // measured under mulberry32(5); was 48 under seed 1
    const bare = parkContents(sq, mulberry32(1), { pavilion: true }) // seed 1: formal without a pond, the ring centre is the first pavilion spot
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
  it('the clinic park (F25) carries the contents in y 60-120', () => {
    const ground = { origin: { x: 0, y: 0 }, angle: 0, w: 140, d: 120 }, cr = mulberry32(5)
    const out = landmarkLots('F25', CONTENTS.clinic!(140, 120, cr), ground, [boxRing(ground)], cr)
    const band = (p: { x: number; y: number }[]) => ringCentroid(p).y >= 60
    let pavs = 0 // the pavilion is skipped when no spot clears the paths and pond, so count it over a few seeds
    for (let s = 1; s <= 8; s++) { const r = mulberry32(s), o = landmarkLots('F25', CONTENTS.clinic!(140, 120, r), ground, [boxRing(ground)], r); pavs += o.details.filter((d) => isPav(d) && band(d)).length }
    expect(pavs).toBeGreaterThanOrEqual(1)
    expect(out.lots.filter((l) => l.kind === 'plaza' && band(l.poly)).length).toBeGreaterThan(0)
    expect(out.lots.filter((l) => l.kind === 'pool').length).toBeLessThanOrEqual(1)
    let ponds = 0; for (let s = 1; s <= 40; s++) { const r = mulberry32(s); ponds += landmarkLots('F25', CONTENTS.clinic!(140, 120, r), ground, [boxRing(ground)], r).lots.filter((l) => l.kind === 'pool').length }
    expect(ponds).toBeGreaterThanOrEqual(1); expect(ponds).toBeLessThanOrEqual(12) // the 140 x 60 band allows meadow, formal, grove and pitch: a pond only in a formal park, with chance 0.5 (measured 3 of 40 seeds, 0 of seeds 1..8)
    expect(out.details.filter((d) => d.length === 6).length).toBeGreaterThan(10)
  })
})

const draw = (s: number) => { const r = parkContents(sq, mulberry32(s), { pavilion: true }); return { ...r, paths: r.lots.filter((l) => l.role === 'path').map((l) => l.poly) } }
const onEdge = (p: { x: number; y: number }) => Math.min(p.x, 120 - p.x, p.y, 100 - p.y) < 0.05
const ptsOf = (r: { x: number; y: number }[]) => r.map((p) => [p.x, p.y] as [number, number])
const poolOf = (lots: { kind: string; poly: { x: number; y: number }[] }[]) => lots.find((l) => l.kind === 'pool')?.poly
const minDist = (a: { x: number; y: number }[], rs: { x: number; y: number }[][]) => Math.min(...a.flatMap((p) => rs.map((r) => distToRing(p, r))))

describe('park programmes (R58)', () => {
  it('lake: 3 m strips, spokes reach the area edge, every piece touches the edge or another, all paths one connected piece, the loop stays 3 m off the pond', () => {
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
  it('a path strip is 3 m wide: the one strip of a 30 x 80 park has area 3 x its length', () => {
    for (let s = 1; s <= 10; s++) {
      const paths = parkContents(rectPoly(0, 0, 30, 80), mulberry32(s), { pavilion: false }).lots.filter((l) => l.role === 'path')
      expect(paths).toHaveLength(1)
      const a = Math.abs(ringArea(paths[0].poly)), ys = paths[0].poly.map((p) => p.y)
      expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(75); expect(a).toBeGreaterThan(3 * 80 * 0.95); expect(a).toBeLessThan(3 * 80 * 1.12) // 80 m chord, a bend adds up to 12 %
    }
  })
  it('formal: the 4 m ring has rounded corners, one spoke reaches the edge, a pond (half the parks) sits inside the ring 3 m off it', () => {
    let n = 0, ponds = 0
    for (let s = 1; s <= 100; s++) {
      if (draw(s).kind !== 'formal') continue
      const { lots, paths } = draw(s), pond = poolOf(lots); n++; ponds += pond ? 1 : 0
      expect(paths).toHaveLength(2); expect(paths[1].some(onEdge)).toBe(true)
      for (const [cx, cy] of [[28, 23], [92, 23], [28, 77], [92, 77], [32, 27], [88, 27], [32, 73], [88, 73]]) for (const p of paths[0]) expect(Math.hypot(p.x - cx, p.y - cy)).toBeGreaterThan(0.01)
      if (pond) { expect(minDist(pond, paths)).toBeGreaterThanOrEqual(3 - 0.05); const c = ringCentroid(pond); expect(Math.hypot(c.x - 60, c.y - 50)).toBeLessThan(6) }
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
  it('every pond and pavilion lies inside the area and 3 m off every path, over 40 seeds', () => {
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
  it('every programme occurs with a share of at least 5 % over 200 seeds on 120 x 100', () => {
    const n: Record<string, number> = {}
    for (let s = 0; s < 200; s++) { const k = run(sq, s).kind; n[k] = (n[k] ?? 0) + 1 }
    for (const k of ['lake', 'meadow', 'formal', 'grove', 'pitch']) expect([k, (n[k] ?? 0) / 200 >= 0.05]).toEqual([k, true])
  }, 120000)
  it('lake never on a box under 80 x 80, pitch never under 70 x 50, formal never under 60 x 60', () => {
    for (let s = 0; s < 100; s++) {
      expect(run(rectPoly(0, 0, 70, 70), s).kind).not.toBe('lake')
      expect(run(rectPoly(0, 0, 65, 55), s).kind).not.toBe('pitch')
      expect(run(rectPoly(0, 0, 90, 45), s).kind).not.toBe('pitch')
      expect(run(rectPoly(0, 0, 100, 55), s).kind).not.toBe('formal')
    }
  }, 120000)
  it('meadow and grove have no pool lot', () => {
    for (let s = 0; s < 200; s++) { const r = run(sq, s); if (r.kind === 'meadow' || r.kind === 'grove') expect(r.lots.some((l) => l.kind === 'pool')).toBe(false) }
  }, 120000)
  it('pitch: the 60 x 40 outline and the halfway line in details, inside the area, 3 m clear of every path and every tree', () => {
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
  it('lake: the loop is a half ring in at least 30 % of 100 seeds (it covers under 70 % of the circle round the pond), 3 m off the pond', () => {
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
  it('meadow: every path lot touches the area edge or another path, all paths one connected piece (lake too)', () => {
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
  it('meadow: the middle stays open lawn, no tree farther from the edge than 25 m plus a cluster radius', () => {
    for (let s = 0; s < 200; s++) { const r = run(sq, s); if (r.kind === 'meadow') for (const c of treeCentres(r.details)) expect(distToRing(c, sq)).toBeLessThanOrEqual(25 + 20) }
  }, 120000)
  it('grove holds up to 300 trees, every other programme at most 200', () => {
    const big = rectPoly(0, 0, 400, 400); let grove = 0
    let top = 0
    for (let s = 0; s < 40; s++) { const r = run(big, s), n = treeCentres(r.details).length; if (r.kind === 'grove') { grove++; top = Math.max(top, n); expect(n).toBeLessThanOrEqual(300) } else expect(n).toBeLessThanOrEqual(200) }
    expect(grove).toBeGreaterThan(0); expect(top).toBeGreaterThan(200) // the grove cap of 300 is reachable (measured 300 on 400 x 400)
  }, 120000)
})

describe('park looks (visual wave A)', () => {
  const crosses = (a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }, d: { x: number; y: number }) => { const o = (p: typeof a, q: typeof a, r: typeof a) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)); return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b) }
  it('the pond is a simple lobed ring of at most 128 vertices inside the area, elongated and with bays', () => {
    let n = 0, long = 0, bays = 0
    for (let s = 1; s <= 60; s++) {
      const pond = poolOf(draw(s).lots); if (!pond) continue
      n++; expect(pond.length).toBeLessThanOrEqual(128); expect(pond.length).toBeGreaterThanOrEqual(8)
      for (const v of pond) expect(pointInRings(v, [sq])).toBe(true)
      for (let i = 0; i < pond.length; i++) for (let j = i + 2; j < pond.length; j++) if (!(i === 0 && j === pond.length - 1)) expect(crosses(pond[i], pond[i + 1], pond[j], pond[(j + 1) % pond.length])).toBe(false)
      const xs = pond.map((p) => p.x), ys = pond.map((p) => p.y), w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys)
      if (Math.max(w, h) / Math.min(w, h) >= 1.3) long++
      if (pond.some((p, i) => { const q = pond[(i + 1) % pond.length], t = pond[(i + 2) % pond.length]; return (q.x - p.x) * (t.y - q.y) - (q.y - p.y) * (t.x - q.x) < 0 })) bays++ // a right turn on a counter-clockwise ring: interior angle over 180
    }
    expect(n).toBeGreaterThan(10)
    expect(long / n).toBeGreaterThanOrEqual(0.65) // measured 48 / 60 with bounding-box aspect >= 1.3
    expect(bays / n).toBeGreaterThanOrEqual(0.8) // measured all with a concave vertex
  })
  it('the pavilion stays on the real B5609 area, where the nine inner spots fail and the outer band holds it', () => {
    // S42 B5609 (LMK36 ground, 5 corners, shifted to its first vertex). Without the eight outer-band points 29 of these 60 seeds had no pavilion; under the programme draw seed 7 (meadow) and seed 4 (pitch, so the pavilion also clears the pitch) land at these points. Kept on B5609's area for whatever programme a seed draws
    const b5609 = [[0, 0], [17.87, 71.48], [-58.55, 91.38], [-78.86, 10.82], [-1.41, -6.39]].map(([x, y]) => ({ x, y }))
    for (let s = 1; s <= 60; s++) expect([s, parkContents(b5609, mulberry32(s), { pavilion: true }).details.some(isPav)]).toEqual([s, true])
    for (const [s, x, y] of [[7, -21.96, 75.02], [4, -38.49, 9.45]]) {
      const c = ringCentroid(parkContents(b5609, mulberry32(s), { pavilion: true }).details.find(isPav)!)
      expect([s, Math.hypot(c.x - x, c.y - y) < 0.5]).toEqual([s, true])
    }
  })
  it('trees are off any grid (many distinct x), 3 m apart, 3 m off paths, pond, pavilion and edge, same seed same output', () => {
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
  it('the median share of trees with >= 2 other trees within 6 m is >= 0.39 (measured over 60 seeds: 0.64 with clusters, 0.14 with scatter only at 70 trees; 0.39 is halfway)', () => {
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
  it('on an L-shaped area every pond lies inside it (a reflex corner may not poke into the pond)', () => {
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
  it('the pavilion lies inside the area, trees keep 3 m off the pavilion and the edge, the cap holds at 200 (300 for a grove)', () => {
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
