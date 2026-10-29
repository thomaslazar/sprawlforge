import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../rng'
import { ringArea, ringCentroid } from '../geometry'
import { CONTENTS, landmarkLots } from './landmark-table'
import { boxRing } from './fitbox'
import { distToRing, insideOrOn, pairOverlapMax, rectPoly } from './fixtures'
import { parkContents } from './parks'
import { pointInRings } from '../geometry'

const sq = rectPoly(0, 0, 120, 100)

describe('park contents', () => {
  it('park contents: paths, pond off the paths, pavilion and trees', () => {
    let ponds = 0, trees = 0, pavs = 0
    for (let s = 0; s < 40; s++) {
      const { lots, details } = parkContents(sq, mulberry32(s), { pavilion: true }), paths = lots.filter((l) => l.kind === 'plaza'), pond = lots.filter((l) => l.kind === 'pool')
      expect(paths.length).toBeGreaterThan(0)
      expect(pond.length).toBeLessThanOrEqual(1); ponds += pond.length
      for (const p of pond) { expect(p.poly).toHaveLength(32); for (const q of p.poly) for (const x of paths) expect(distToRing(q, x.poly)).toBeGreaterThanOrEqual(3 - 0.05) }
      const pav = details.filter((d) => d.length !== 6) // trees are hexagons
      expect(pav.length).toBeLessThanOrEqual(1); pavs += pav.length; for (const v of pav) expect(Math.abs(ringArea(v))).toBeLessThanOrEqual(60)
      const ts = details.filter((d) => d.length === 6); expect(ts.length).toBeLessThanOrEqual(200); trees += ts.length
      for (const t of ts) for (const q of t) { expect(insideOrOn(q, sq, 0)).toBe(true); for (const x of [...paths, ...pond]) expect(distToRing(q, x.poly)).toBeGreaterThanOrEqual(3 - 1 - 0.05) }
      expect(pairOverlapMax(lots.filter((l) => l.kind !== 'pool').map((l) => l.poly))).toBeLessThanOrEqual(0.5)
    }
    expect(ponds).toBeGreaterThan(30); expect(pavs).toBeGreaterThan(30); expect(trees / 40).toBeGreaterThan(20) // clusters plus one scatter tree per 600 m² of green
  })
  it('pins: the pond spot, the pavilion spot and the tree count follow the fixed draws', () => {
    const { lots, details } = parkContents(sq, mulberry32(1), { pavilion: true }), pond = lots.find((l) => l.kind === 'pool')!
    const c = ringCentroid(pond.poly)
    expect(Math.hypot(c.x - 30, c.y - 75)).toBeLessThan(3) // the west far quarter centre (the wobbled shore moves the centroid a little) under mulberry32(1); visual wave A: was (30, 75), then (90, 75) before the bow went by strip length
    const pav = details.find((d) => d.length !== 6)!, pc = ringCentroid(pav)
    expect(pc.x).toBeCloseTo(90, 6); expect(pc.y).toBeCloseTo(75, 6) // visual wave A: was (60, 25), then (30, 75); // Task 13c round 2: was (90, 75), start 0..16 now lands on the midway spot (w/2, d/4); round 1: was the octagon at (51.5, 58.5), the corner 3 m off the cross; now start 0..7 lands on the east far quarter centre
    const again = parkContents(sq, mulberry32(1), { pavilion: true }); expect(again.details).toEqual(details)
    expect(details.filter((d) => d.length === 6)).toHaveLength(73) // measured under mulberry32(1); visual wave A (clusters): was 38, then 64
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
    expect(out.lots.filter((l) => l.kind === 'pool')).toHaveLength(1)
    expect(out.details.filter((d) => d.length === 6).length).toBeGreaterThan(10)
  })
})

const layoutOf = (paths: { x: number; y: number }[][]): string => {
  const inP = (x: number, y: number) => paths.some((r) => pointInRings({ x, y }, [r])), touch = (f: (p: { x: number; y: number }) => boolean) => paths.some((r) => r.some(f))
  const bot = touch((p) => p.y < 0.01), top = touch((p) => p.y > 99.99), left = touch((p) => p.x < 0.01), right = touch((p) => p.x > 119.99)
  if (inP(30, 40) && inP(30, 60) && !inP(60, 50)) return 'loop'
  if (inP(3, 3) && inP(117, 97)) return 'diagonals'
  if (bot && top && left && right) return 'cross'
  if (left && right && bot !== top) return 'tee'
  return 'other'
}
const edges = (pts: { x: number; y: number }[]) => ({ bot: pts.some((p) => p.y < 0.1), top: pts.some((p) => p.y > 99.9), left: pts.some((p) => p.x < 0.1), right: pts.some((p) => p.x > 119.9) })
const draw = (s: number) => { const { lots, details } = parkContents(sq, mulberry32(s), { pavilion: true }); return { lots, details, paths: lots.filter((l) => l.role === 'path').map((l) => l.poly) } }

describe('park path layouts (R58)', () => {
  it('path layouts vary: all four appear and every park is one of them', () => {
    const seen = new Set<string>()
    for (let s = 1; s <= 40; s++) seen.add(layoutOf(draw(s).paths))
    expect([...seen].sort()).toEqual(['cross', 'diagonals', 'loop', 'tee'])
  })
  it('cross spans both axes edge to edge; diagonals hit the opposite corners; tee reaches one long edge; loop leaves the centre free and sits on the inset line', () => {
    const by: Record<string, number[]> = { cross: [], diagonals: [], tee: [], loop: [] }
    for (let s = 1; s <= 40; s++) by[layoutOf(draw(s).paths)]?.push(s)
    for (const k of Object.keys(by)) expect(by[k].length).toBeGreaterThan(0)
    for (const s of by.cross) { const ps = draw(s).paths, xs = ps.flat().map((p) => p.x), ys = ps.flat().map((p) => p.y); expect(Math.min(...xs)).toBeCloseTo(0, 1); expect(Math.max(...xs)).toBeCloseTo(120, 1); expect(Math.min(...ys)).toBeCloseTo(0, 1); expect(Math.max(...ys)).toBeCloseTo(100, 1) }
    for (const s of by.diagonals) { const ps = draw(s).paths; for (const [x, y] of [[3, 3], [117, 97], [117, 3], [3, 97]]) expect(ps.some((r) => pointInRings({ x, y }, [r]))).toBe(true) }
    for (const s of by.tee) { const pts = draw(s).paths.flat(), e = edges(pts); expect(e.left && e.right).toBe(true); expect(e.bot !== e.top).toBe(true) } // full strip edge to edge, one long edge reached
    for (const s of by.loop) { const ps = draw(s).paths; expect(ps.some((r) => pointInRings({ x: 60, y: 50 }, [r]))).toBe(false); expect(ps.some((r) => pointInRings({ x: 30, y: 45 }, [r]))).toBe(true); expect(ps.some((r) => pointInRings({ x: 90, y: 45 }, [r]))).toBe(true); const e = edges(ps.flat()); expect([e.left, e.right, e.bot, e.top].filter(Boolean)).toHaveLength(1) } // the ring touches no edge, the spoke reaches exactly one
  })
  it('the path area per layout matches its strips within 10 %', () => {
    const seen = new Set<string>()
    for (let s = 1; s <= 40; s++) {
      const { paths } = draw(s), k = layoutOf(paths), area = paths.reduce((t, r) => t + Math.abs(ringArea(r)), 0), pts = paths.flat()
      seen.add(k)
      let lo: number, hi: number
      if (k === 'cross') lo = hi = 4 * 120 + 4 * 100 - 16
      else if (k === 'diagonals') lo = hi = 2 * 4 * Math.hypot(120, 100) - 16 / Math.sin(2 * Math.atan(100 / 120)) // two 4 m strips less the crossing parallelogram (ends clipped at the corners)
      else if (k === 'tee') { const ys = pts.filter((p) => p.x < 0.01).map((p) => p.y), yc = (Math.min(...ys) + Math.max(...ys)) / 2, L = edges(pts).bot ? yc : 100 - yc; lo = hi = 4 * 120 + 4 * (L - 2) } // main strip plus the branch from its centre line to the edge
      else { lo = 880 + 4 * 23; hi = 880 + 4 * 28 } // ring (64 x 54 less 56 x 46) plus a spoke of 23 m (top, bottom) or 28 m (sides) beyond the strip
      expect(area).toBeGreaterThan(lo * 0.9); expect(area).toBeLessThan(hi * 1.1)
    }
    expect(seen.size).toBe(4)
  })
  it('a 30 x 80 area gets exactly one strip along the long axis', () => {
    for (let s = 1; s <= 10; s++) {
      const paths = parkContents(rectPoly(0, 0, 30, 80), mulberry32(s), { pavilion: false }).lots.filter((l) => l.role === 'path')
      expect(paths).toHaveLength(1)
      const xs = paths[0].poly.map((p) => p.x), ys = paths[0].poly.map((p) => p.y)
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(4, 1); expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(80, 1)
    }
  })
  it('over 40 seeds every pond and pavilion lies inside the area and 3 m off every path', () => {
    let ponds = 0, pavs = 0
    for (let s = 1; s <= 40; s++) {
      const { lots, details, paths } = draw(s), pond = lots.find((l) => l.kind === 'pool'), pav = details.find((d) => d.length !== 6)
      for (const r of [pond?.poly, pav]) { if (!r) continue; for (const v of r) { expect(pointInRings(v, [sq])).toBe(true); for (const x of paths) { expect(pointInRings(v, [x])).toBe(false); expect(distToRing(v, x)).toBeGreaterThanOrEqual(3 - 0.05) } } }
      ponds += pond ? 1 : 0; pavs += pav ? 1 : 0
    }
    expect(ponds).toBeGreaterThan(30); expect(pavs).toBeGreaterThan(30)
  })
  it('on 120 x 100 every layout gets a pond and a pavilion on every seed; a diagonals pond has radius factor 1, 0.75 or 0.5', () => {
    const n: Record<string, { all: number; pond: number; pav: number }> = {}, xhalf: Record<string, number[]> = {}, meanG: Record<string, number[]> = {}
    for (let s = 1; s <= 40; s++) {
      const d = draw(s), k = layoutOf(d.paths), t = (n[k] ??= { all: 0, pond: 0, pav: 0 }), pond = d.lots.find((l) => l.kind === 'pool')
      t.all++; t.pond += pond ? 1 : 0; t.pav += d.details.some((x) => x.length !== 6) ? 1 : 0
      if (pond) { const xs = pond.poly.map((p) => p.x); (xhalf[k] ??= []).push((Math.max(...xs) - Math.min(...xs)) / 2); (meanG[k] ??= []).push(ratios(pond.poly).mean) }
    }
    expect(Object.keys(n).sort()).toEqual(['cross', 'diagonals', 'loop', 'tee'])
    for (const k of Object.keys(n)) expect([k, n[k]]).toEqual([k, { all: n[k].all, pond: n[k].all, pav: n[k].all }])
    for (const m of meanG.diagonals) expect([1, 0.75, 0.5].some((f) => Math.abs(m - f) < 0.03)).toBe(true) // a pass factor (a wobbled full-size shore can now squeeze into a triangle): the wobble averages out over the 32 vertices, so the mean radius ratio is the shrink factor (a wobbled half extent can reach 0.15 w x 1.36 = 24.5 full size, 18.4 at x 0.75, so an extent bound cannot tell them apart)
    for (const x of xhalf.cross) expect(x).toBeGreaterThan(0.15 * 120 * 0.7)
  })
})

const SPOTS120 = [[30, 25], [90, 25], [30, 75], [90, 75], [60, 50], [60, 25], [60, 75], [30, 50], [90, 50]]
// each vertex's radius over the unwobbled 0.15 w x 0.12 d ellipse radius at its angle, about the nearest spot: the spread of that ratio is the wobble (a plain ellipse scores 0)
const ratios = (poly: { x: number; y: number }[]) => {
  const c = ringCentroid(poly), [mx, my] = SPOTS120.reduce((b, q) => (Math.hypot(q[0] - c.x, q[1] - c.y) < Math.hypot(b[0] - c.x, b[1] - c.y) ? q : b))
  const g = poly.map((p) => Math.hypot((p.x - mx) / (0.15 * 120), (p.y - my) / (0.12 * 100))), mean = g.reduce((t, v) => t + v, 0) / g.length
  return { mean, spread: (Math.max(...g) - Math.min(...g)) / mean }
}


describe('park looks (visual wave A)', () => {
  it('the pond shore is not an ellipse: the radius ratio to the plain ellipse varies by >= 5 % and the pond stays clear', () => {
    let seen = 0
    for (let s = 1; s <= 40; s++) {
      const { lots, paths } = draw(s), pond = lots.find((l) => l.kind === 'pool'); if (!pond) continue
      seen++; expect(ratios(pond.poly).spread).toBeGreaterThan(0.05); expect(pond.poly).toHaveLength(32)
      for (const v of pond.poly) { expect(pointInRings(v, [sq])).toBe(true); for (const x of paths) expect(distToRing(v, x)).toBeGreaterThanOrEqual(3 - 0.05) }
    }
    expect(seen).toBeGreaterThan(30)
  })
  it('cross and tee strips bow by at least 1 m and keep their 4 m width', () => {
    let n = 0
    const run = (paths: { x: number; y: number }[][], x: number) => { // the vertical run of path at column x: [centre, length]
      let lo = NaN, hi = NaN
      for (let y = 0; y <= 100; y += 0.05) if (paths.some((r) => pointInRings({ x, y }, [r]))) { if (Number.isNaN(lo)) lo = y; hi = y }
      return [(lo + hi) / 2, hi - lo]
    }
    for (let s = 1; s <= 60; s++) {
      const { paths } = draw(s), k = layoutOf(paths); if (k !== 'cross' && k !== 'tee') continue
      n++; const [c0] = run(paths, 1), [c1, w1] = run(paths, 30) // column 30 meets only the long strip
      expect(Math.abs(c1 - c0)).toBeGreaterThanOrEqual(1); expect(w1).toBeGreaterThan(3.8); expect(w1).toBeLessThan(4.5)
    }
    expect(n).toBeGreaterThan(5)
  })
  it('loop corners are rounded: no ring vertex at the exact inset corner', () => {
    let loops = 0
    for (let s = 1; s <= 60; s++) {
      const { paths } = draw(s); if (layoutOf(paths) !== 'loop') continue
      loops++
      for (const [cx, cy] of [[28, 23], [92, 23], [28, 77], [92, 77], [32, 27], [88, 27], [32, 73], [88, 73]]) for (const r of paths) for (const p of r) expect(Math.hypot(p.x - cx, p.y - cy)).toBeGreaterThan(0.01)
    }
    expect(loops).toBeGreaterThan(5)
  })
  it('every loop pond sits at the box centre when the box is 60 x 60 or more', () => {
    let loops = 0
    for (let s = 1; s <= 60; s++) {
      const { lots, paths } = draw(s); if (layoutOf(paths) !== 'loop') continue
      const pond = lots.find((l) => l.kind === 'pool'); if (!pond) continue
      loops++; const c = ringCentroid(pond.poly); expect(Math.hypot(c.x - 60, c.y - 50)).toBeLessThan(3)
    }
    expect(loops).toBeGreaterThan(5)
  })
  it('a loop layout keeps a pavilion, also on the real B5609 area, where the outer-band fallback is needed', () => {
    let loops = 0
    for (const [w, d] of [[120, 100], [115, 116], [100, 90]]) for (let s = 1; s <= 80; s++) {
      const a = rectPoly(0, 0, w, d), { details, lots } = parkContents(a, mulberry32(s), { pavilion: true }), paths = lots.filter((l) => l.role === 'path').map((l) => l.poly)
      const inP = (x: number, y: number) => paths.some((r) => pointInRings({ x, y }, [r]))
      if (!(inP(0.25 * w, 0.4 * d) && inP(0.25 * w, 0.6 * d) && !inP(w / 2, d / 2))) continue // a loop
      loops++; expect([w, d, s, details.some((x) => x.length !== 6)]).toEqual([w, d, s, true])
    }
    expect(loops).toBeGreaterThan(10)
    // S42 B5609 (LMK36 ground, 5 corners, shifted to its first vertex): these seeds draw a loop whose 17 spots all fail; the pavilion is then in the outer band at a fixed point
    const b5609 = [[0, 0], [17.87, 71.48], [-58.55, 91.38], [-78.86, 10.82], [-1.41, -6.39]].map(([x, y]) => ({ x, y }))
    for (const [s, x, y] of [[20, -22.62, 72.38], [30, -22.62, 72.38], [43, -22.62, 72.38], [44, -22.62, 72.38], [48, -37.82, 12.1]]) {
      const pav = parkContents(b5609, mulberry32(s), { pavilion: true }).details.find((d) => d.length !== 6)!, c = ringCentroid(pav)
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
  it('the median nearest-neighbour distance is under 0.85 of a uniform scatter at the same count (measured 0.53-0.80 over 40 seeds)', () => {
    for (let s = 1; s <= 40; s++) {
      const t = draw(s).details.filter((d) => d.length === 6).map(ringCentroid)
      const nn = t.map((a, i) => Math.min(...t.filter((_, j) => j !== i).map((b) => Math.hypot(a.x - b.x, a.y - b.y)))).sort((x, y) => x - y)
      expect([s, nn[nn.length >> 1] / (0.5 * Math.sqrt(12000 / t.length)) < 0.85]).toEqual([s, true]) // uniform: 0.5 / sqrt(density)
    }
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
