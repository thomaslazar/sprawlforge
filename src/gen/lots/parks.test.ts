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

describe('park contents', () => {
  it('park contents: paths, pond off the paths, pavilion and trees', () => {
    let ponds = 0, trees = 0, pavs = 0
    for (let s = 0; s < 40; s++) {
      const { lots, details } = parkContents(sq, mulberry32(s), { pavilion: true }), paths = lots.filter((l) => l.kind === 'plaza'), pond = lots.filter((l) => l.kind === 'pool')
      expect(paths.length).toBeGreaterThan(0)
      expect(pond.length).toBeLessThanOrEqual(1); ponds += pond.length
      for (const p of pond) { expect(p.poly.length).toBeLessThanOrEqual(128); for (const q of p.poly) for (const x of paths) expect(distToRing(q, x.poly)).toBeGreaterThanOrEqual(3 - 0.05) }
      const pav = details.filter((d) => d.length !== 6) // trees are hexagons
      expect(pav.length).toBeLessThanOrEqual(1); pavs += pav.length; for (const v of pav) expect(Math.abs(ringArea(v))).toBeLessThanOrEqual(60)
      const ts = details.filter((d) => d.length === 6); expect(ts.length).toBeLessThanOrEqual(200); trees += ts.length
      for (const t of ts) for (const q of t) { expect(insideOrOn(q, sq, 0)).toBe(true); for (const x of [...paths, ...pond]) expect(distToRing(q, x.poly)).toBeGreaterThanOrEqual(3 - 1 - 0.05) }
      expect(pairOverlapMax(lots.filter((l) => l.kind !== 'pool').map((l) => l.poly))).toBeLessThanOrEqual(0.5)
    }
    expect(ponds).toBeGreaterThan(30); expect(pavs).toBeGreaterThan(30); expect(trees / 40).toBeGreaterThan(20) // clusters plus one scatter tree per 600 m² of green
  }, 60000)
  it('pins: the pond spot, the pavilion spot and the tree count follow the fixed draws', () => {
    const { lots, details } = parkContents(sq, mulberry32(1), { pavilion: true }), pond = lots.find((l) => l.kind === 'pool')!
    const c = ringCentroid(pond.poly)
    expect(Math.hypot(c.x - 60, c.y - 50)).toBeLessThan(3) // seed 1 draws the formal style: the lobed pond at the box centre inside the ring (round 2: was (30, 75) in the wobbled-ellipse wave)
    const pav = details.find((d) => d.length !== 6)!, pc = ringCentroid(pav)
    expect(pc.x).toBeCloseTo(6.3, 6); expect(pc.y).toBeCloseTo(50, 6) // the west outer-band midpoint (half + 1 + 0.3 x 6 m in from the edge); was (90, 75)
    const again = parkContents(sq, mulberry32(1), { pavilion: true }); expect(again.details).toEqual(details)
    expect(details.filter((d) => d.length === 6)).toHaveLength(48) // measured under mulberry32(1); was 38 (grid), 64, 73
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
    for (let s = 1; s <= 8; s++) { const r = mulberry32(s), o = landmarkLots('F25', CONTENTS.clinic!(140, 120, r), ground, [boxRing(ground)], r); pavs += o.details.filter((d) => d.length !== 6 && band(d)).length }
    expect(pavs).toBeGreaterThanOrEqual(1)
    expect(out.lots.filter((l) => l.kind === 'plaza' && band(l.poly)).length).toBeGreaterThan(0)
    expect(out.lots.filter((l) => l.kind === 'pool').length).toBeLessThanOrEqual(1)
    let ponds = 0; for (let s = 1; s <= 8; s++) { const r = mulberry32(s); ponds += landmarkLots('F25', CONTENTS.clinic!(140, 120, r), ground, [boxRing(ground)], r).lots.filter((l) => l.kind === 'pool').length }
    expect(ponds).toBeGreaterThanOrEqual(5) // a formal ring on the 140 x 60 band can leave the centre pond no room (2 of 8 seeds), the landscape style always finds one
    expect(out.details.filter((d) => d.length === 6).length).toBeGreaterThan(10)
  })
})

const draw = (s: number) => { const { lots, details } = parkContents(sq, mulberry32(s), { pavilion: true }); return { lots, details, paths: lots.filter((l) => l.role === 'path').map((l) => l.poly) } }
const isLandscape = (s: number) => mulberry32(s).next() < 0.6 // the style is the first draw of the park
const onEdge = (p: { x: number; y: number }) => Math.min(p.x, 120 - p.x, p.y, 100 - p.y) < 0.05
const ptsOf = (r: { x: number; y: number }[]) => r.map((p) => [p.x, p.y] as [number, number])
const poolOf = (lots: { kind: string; poly: { x: number; y: number }[] }[]) => lots.find((l) => l.kind === 'pool')?.poly
const minDist = (a: { x: number; y: number }[], rs: { x: number; y: number }[][]) => Math.min(...a.flatMap((p) => rs.map((r) => distToRing(p, r))))

describe('park styles (R58)', () => {
  it('both styles occur, 60 / 40 within reason over 60 seeds', () => {
    let l = 0
    for (let s = 1; s <= 60; s++) l += isLandscape(s) ? 1 : 0
    expect(l).toBeGreaterThan(25); expect(l).toBeLessThan(47)
  })
  it('landscape: 3 m strips, spokes reach the area edge, all paths one connected piece, the loop stays 3 m off the pond', () => {
    let n = 0
    for (let s = 1; s <= 60; s++) {
      if (!isLandscape(s)) continue
      const { lots, paths } = draw(s), pond = poolOf(lots)!; n++
      expect(paths.length).toBeGreaterThanOrEqual(3) // the loop and at least two spokes
      for (const sp of paths.slice(1)) expect(sp.some(onEdge)).toBe(true)
      expect(pond).toBeDefined(); expect(minDist(pond, paths)).toBeGreaterThanOrEqual(3 - 0.05) // measured 3.45 over 38 landscape seeds: the shore offset 5..9 m less the 1.5 m half width
      const merged = paths.map((p) => inflate(ptsOf(p), 0.05)).reduce((a, b) => union(a, b)) // 5 cm so strips that only touch edge to edge merge
      expect(merged).toHaveLength(1)
    }
    expect(n).toBeGreaterThan(20)
  }, 120000)
  it('a path strip is 3 m wide: the one strip of a 30 x 80 park has area 3 x its length', () => {
    for (let s = 1; s <= 10; s++) {
      const paths = parkContents(rectPoly(0, 0, 30, 80), mulberry32(s), { pavilion: false }).lots.filter((l) => l.role === 'path')
      expect(paths).toHaveLength(1)
      const a = Math.abs(ringArea(paths[0].poly)), ys = paths[0].poly.map((p) => p.y)
      expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(75); expect(a).toBeGreaterThan(3 * 80 * 0.95); expect(a).toBeLessThan(3 * 80 * 1.12) // 80 m chord, a bend adds up to 12 %
    }
  })
  it('formal: the 4 m ring has rounded corners, one spoke reaches the edge, the pond sits inside the ring 3 m off it', () => {
    let n = 0
    for (let s = 1; s <= 60; s++) {
      if (isLandscape(s)) continue
      const { lots, paths } = draw(s), pond = poolOf(lots)!; n++
      expect(paths).toHaveLength(2); expect(paths[1].some(onEdge)).toBe(true)
      for (const [cx, cy] of [[28, 23], [92, 23], [28, 77], [92, 77], [32, 27], [88, 27], [32, 73], [88, 73]]) for (const p of paths[0]) expect(Math.hypot(p.x - cx, p.y - cy)).toBeGreaterThan(0.01)
      expect(minDist(pond, paths)).toBeGreaterThanOrEqual(3 - 0.05)
      const c = ringCentroid(pond); expect(Math.hypot(c.x - 60, c.y - 50)).toBeLessThan(6)
      const ring = paths[0], xs = ring.map((p) => p.x), ys = ring.map((p) => p.y); expect(Math.min(...xs)).toBeCloseTo(30 - 2, 0); expect(Math.max(...ys)).toBeCloseTo(75 + 2, 0)
    }
    expect(n).toBeGreaterThan(10)
  })
  it('a 40..60 m park gets a meadow loop and no pond; a short side under 40 m gets the one bent path', () => {
    for (let s = 1; s <= 10; s++) {
      const r = parkContents(rectPoly(0, 0, 80, 50), mulberry32(s), { pavilion: false })
      expect(r.lots.some((l) => l.kind === 'pool')).toBe(false); expect(r.lots.some((l) => l.role === 'path')).toBe(true)
    }
  })
  it('every pond and pavilion lies inside the area and 3 m off every path, over 40 seeds', () => {
    let ponds = 0, pavs = 0
    for (let s = 1; s <= 40; s++) {
      const { lots, details, paths } = draw(s), pond = lots.find((l) => l.kind === 'pool'), pav = details.find((d) => d.length !== 6)
      for (const r of [pond?.poly, pav]) { if (!r) continue; for (const v of r) { expect(pointInRings(v, [sq])).toBe(true); for (const x of paths) { expect(pointInRings(v, [x])).toBe(false); expect(distToRing(v, x)).toBeGreaterThanOrEqual(3 - 0.05) } } }
      ponds += pond ? 1 : 0; pavs += pav ? 1 : 0
    }
    expect(ponds).toBe(40); expect(pavs).toBeGreaterThan(36)
  })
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
    expect(n).toBe(60)
    expect(long / n).toBeGreaterThanOrEqual(0.65) // measured 48 / 60 with bounding-box aspect >= 1.3
    expect(bays / n).toBeGreaterThanOrEqual(0.8) // measured 60 / 60 with a concave vertex
  })
  it('the pavilion stays on the real B5609 area, where the nine inner spots fail and the outer band holds it', () => {
    // S42 B5609 (LMK36 ground, 5 corners, shifted to its first vertex). Without the eight outer-band points 29 of these 60 seeds had no pavilion; seeds 1 and 4 land at these band points
    const b5609 = [[0, 0], [17.87, 71.48], [-58.55, 91.38], [-78.86, 10.82], [-1.41, -6.39]].map(([x, y]) => ({ x, y }))
    for (let s = 1; s <= 60; s++) expect([s, parkContents(b5609, mulberry32(s), { pavilion: true }).details.some((d) => d.length !== 6)]).toEqual([s, true])
    for (const [s, x, y] of [[1, -21.96, 75.02], [4, -54.13, 83.13]]) {
      const c = ringCentroid(parkContents(b5609, mulberry32(s), { pavilion: true }).details.find((d) => d.length !== 6)!)
      expect([s, Math.hypot(c.x - x, c.y - y) < 0.5]).toEqual([s, true])
    }
  })
  it('trees are off any grid (many distinct x), 3 m apart, 3 m off paths, pond, pavilion and edge, same seed same output', () => {
    for (let s = 1; s <= 20; s++) {
      const { lots, details, paths } = draw(s), trees = details.filter((d) => d.length === 6).map(ringCentroid), pav = details.find((d) => d.length !== 6), pond = lots.find((l) => l.kind === 'pool')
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
    for (let s = 1; s <= 60; s++) {
      const pond = parkContents(L, mulberry32(s), { pavilion: true }).lots.find((l) => l.kind === 'pool'); if (!pond) continue
      ponds++; const inside = intersection([ptsOf(pond.poly)], [ptsOf(L)]).reduce((t, g) => t + area(g[0].map(([x, y]) => ({ x, y }))), 0)
      expect([s, Math.abs(inside - area(pond.poly)) < 1]).toEqual([s, true])
    }
    expect(ponds).toBeGreaterThan(10)
  })
  it('a triangle whose long axis misses it gets no NaN geometry', () => {
    const r = parkContents([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 30 }], mulberry32(1), { pavilion: false })
    for (const l of r.lots) for (const p of l.poly) expect(Number.isFinite(p.x + p.y)).toBe(true)
  })
})

describe('park contents, clearances', () => {
  it('the pavilion lies inside the area, trees keep 3 m off the pavilion and the edge, the cap holds at 200', () => {
    const big = rectPoly(0, 0, 400, 400)
    for (let s = 0; s < 10; s++) {
      for (const area of [sq, big]) {
        const { lots, details } = parkContents(area, mulberry32(s), { pavilion: true }), pav = details.find((d) => d.length !== 6) ?? [], trees = details.filter((d) => d.length === 6)
        for (const v of pav) expect(pointInRings(v, [area])).toBe(true)
        for (const t of trees) { const c = ringCentroid(t); expect(distToRing(c, area)).toBeGreaterThanOrEqual(3 - 1e-6); if (pav.length) expect(pointInRings(c, [pav]) || distToRing(c, pav) < 3 - 1e-6).toBe(false) }
        expect(trees.length).toBeLessThanOrEqual(200); expect(lots.some((l) => l.kind === 'plaza' && l.role === 'path')).toBe(true)
      }
      expect(parkContents(big, mulberry32(s), { pavilion: true }).details.filter((d) => d.length === 6)).toHaveLength(200)
    }
  })
})
