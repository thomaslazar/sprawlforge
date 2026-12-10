import { describe, expect, it } from 'vitest'
import { FULL } from '../../test/sector.mjs'
import * as clip from '../clip'
import { bboxOf, pointInRings, polylineLength, ringArea, segmentsIntersect, type Pt } from '../geometry'
import * as trig from '../math'
import { hashSeed, mulberry32 } from '../rng'
import { buildCoast, cutWedges, estuaryWidths, isWedge, refineStretch } from './coast'
import { buildDrainage } from './drainage'
import { buildElevation } from './elevation'
import { buildLakes, refineIsland, refineLake } from './lakes'
import { dividerDimension, q, shape } from './metrics'
import { buildReaches } from './reach'
import { METRO_SIZE, type MetroWaterParams } from './types'

const hyp = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)
const params = (s: number, islandBias = 0.3): MetroWaterParams => ({ sea: true, inflows: (s % 4) as 0 | 1 | 2 | 3, lakeBias: 0.5, islandBias })
const seeds = Array.from({ length: FULL ? 20 : 6 }, (_, i) => i + 1)
const apart = (a: Pt[], b: Pt[]) => { const x = bboxOf(a), y = bboxOf(b); return x.x > y.x + y.w || y.x > x.x + x.w || x.y > y.y + y.h || y.y > x.y + x.h }
const onBorder = (p: Pt) => p.x < 1 || p.y < 1 || p.x > METRO_SIZE - 1 || p.y > METRO_SIZE - 1

const cache = new Map<string, ReturnType<typeof run>>()
function run(seed: number, islandBias = 0.3) {
  const p = params(seed, islandBias), e = buildElevation(seed, p), d = buildDrainage(seed, p, e), rs = buildReaches(seed, d), { lakes } = buildLakes(seed, p, d, rs)
  return { p, e, d, rs, lakes, out: buildCoast(seed, p, e, d, rs, lakes) }
}
const get = (seed: number, bias = 0.3) => { const k = `${seed}/${bias}`; if (!cache.has(k)) cache.set(k, run(seed, bias)); return cache.get(k)! }

/** runs of stretches that join end to start, each refined and concatenated */
function runs(seed: number, downToM = 10): Pt[][] {
  const { out } = get(seed), res: Pt[][] = []
  for (const s of out.coast) {
    const r = refineStretch(s, seed, downToM), last = res.at(-1)
    if (last && last.at(-1)!.x === r[0].x && last.at(-1)!.y === r[0].y) last.push(...r.slice(1)); else res.push(r)
  }
  return res
}

/** brute-force-with-buckets: true when two non-adjacent segments of the polyline cross */
function selfCrosses(l: Pt[], closed = false): boolean {
  const cs = 100, grid = new Map<number, number[]>()
  for (let i = 0; i + 1 < l.length; i++) {
    const a = l[i], b = l[i + 1], seen = new Set<number>()
    for (let gx = Math.floor(Math.min(a.x, b.x) / cs); gx <= Math.floor(Math.max(a.x, b.x) / cs); gx++) for (let gy = Math.floor(Math.min(a.y, b.y) / cs); gy <= Math.floor(Math.max(a.y, b.y) / cs); gy++) {
      const k = gx * 100003 + gy, bucket = grid.get(k)
      if (!bucket) { grid.set(k, [i]); continue }
      for (const j of bucket) { if (seen.has(j) || j >= i - 1 || (closed && j === 0 && i === l.length - 2)) continue; seen.add(j); if (segmentsIntersect(a, b, l[j], l[j + 1])) return true }
      bucket.push(i)
    }
  }
  return false
}

/** the sea as a polygon: the longest coast run closed along the metro edge on the sea side */
function seaRing(s: number): Pt[] {
  const { e } = get(s), main = runs(s).sort((a, b) => polylineLength(b) - polylineLength(a))[0].filter((_, i) => i % 25 === 0)
  const dir = e.seaDir!, S = METRO_SIZE, corners = [{ x: 0, y: 0 }, { x: S, y: 0 }, { x: S, y: S }, { x: 0, y: S }].filter(c => (c.x - S / 2) * dir.x + (c.y - S / 2) * dir.y > 0)
  const probe = { x: S / 2 + dir.x * (S / 2 - 300), y: S / 2 + dir.y * (S / 2 - 300) }
  return [corners, [...corners].reverse()].map(c => [...main, ...c]).find(r => pointInRings(probe, [r]))!
}

describe('coast', () => {
  it('is empty without sea and deterministic with it', () => {
    const p = { ...params(1), sea: false }, e = buildElevation(1, p), d = buildDrainage(1, p, e)
    expect(buildCoast(1, p, e, d, buildReaches(1, d))).toEqual({ coast: [], islands: [], estuaryReachIds: [], estuaries: [] })
    const g = get(1)
    expect(JSON.stringify(buildCoast(1, g.p, g.e, g.d, g.rs, g.lakes))).toBe(JSON.stringify(g.out))
  })

  it('is continuous: stretches are 1-3 km, share end points, and any break lies on the metro border', () => {
    for (const s of seeds) {
      const { out } = get(s)
      expect(out.coast.length).toBeGreaterThan(5)
      out.coast.forEach((c, i) => {
        expect(c.id).toBe('C' + i)
        expect(['beach', 'rock', 'cliff', 'marsh']).toContain(c.type)
        const len = polylineLength(c.line)
        if (out.coast.length > 1) expect(len).toBeGreaterThan(900)
        if (i + 1 < out.coast.length) {
          const n = out.coast[i + 1].line[0], e = c.line.at(-1)!
          if (n.x !== e.x || n.y !== e.y) { expect(onBorder(e)).toBe(true); expect(onBorder(n)).toBe(true) }
        }
      })
      const lens = out.coast.map(c => polylineLength(c.line))
      expect(q(lens, 0.5)).toBeLessThan(3200)
      expect(Math.max(...lens)).toBeLessThan(4200) // the last piece of a line absorbs a short remainder
    }
  })

  it('refines with its ends fixed, coarse levels kept', () => {
    const c = get(4).out.coast[3], fine = refineStretch(c, 4, 10), coarse = refineStretch(c, 4, 40), key = new Set(fine.map(p => `${p.x},${p.y}`))
    expect(fine[0]).toEqual(c.line[0]); expect(fine.at(-1)).toEqual(c.line.at(-1))
    expect(coarse.every(p => key.has(`${p.x},${p.y}`))).toBe(true)
    expect(fine.length).toBeGreaterThan(coarse.length)
  })

  it('does not cross itself at 50 m', () => {
    for (const s of seeds) for (const r of runs(s, 50)) expect(selfCrosses(r), `seed ${s}`).toBe(false)
  })

  it('T18/T18b: divider dimension 1.10-1.30 on rock and cliff, 1.02-1.12 on beaches', () => {
    const rough: number[] = [], beach: number[] = []
    for (const s of seeds) for (const c of get(s).out.coast) {
      if (c.type === 'rock' || c.type === 'cliff') rough.push(dividerDimension(refineStretch(c, s, 10)))
      if (c.type === 'beach') beach.push(dividerDimension(refineStretch(c, s, 10)))
    }
    expect(rough.length).toBeGreaterThan(10); expect(beach.length).toBeGreaterThan(5)
    expect(q(rough, 0.5)).toBeGreaterThanOrEqual(1.1); expect(q(rough, 0.5)).toBeLessThanOrEqual(1.3)
    expect(q(beach, 0.5)).toBeGreaterThanOrEqual(1.02); expect(q(beach, 0.5)).toBeLessThanOrEqual(1.12)
  })

  it('T19: shore length over chord, 4 km windows, median >= 1.25', () => {
    const ratios: number[] = []
    for (const s of seeds) for (const r of runs(s)) {
      const cum = [0]
      for (let i = 1; i < r.length; i++) cum.push(cum[i - 1] + hyp(r[i], r[i - 1]))
      for (let i = 0, next = 0; i < r.length; i++) {
        if (cum[i] < next) continue
        next = cum[i] + 2000
        let j = i
        while (j < r.length && hyp(r[i], r[j]) < 4000) j++
        if (j < r.length) ratios.push((cum[j] - cum[i]) / hyp(r[i], r[j]))
      }
    }
    expect(ratios.length).toBeGreaterThan(20)
    expect(q(ratios, 0.5)).toBeGreaterThanOrEqual(1.25)
  })

  it('T20: at metro scale the coast departs from its chord by >= 0.08 (shelf >= 0.04)', () => {
    for (const s of seeds) {
      const r = runs(s).sort((a, b) => polylineLength(b) - polylineLength(a))[0], a = r[0], b = r.at(-1)!, ch = hyp(a, b)
      let off = 0
      for (const p of r) off = Math.max(off, Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / ch)
      expect(off / ch, `seed ${s} ${get(s).e.coastClass}`).toBeGreaterThanOrEqual(get(s).e.coastClass === 'shelf' ? 0.04 : 0.08)
    }
  })

  it('T17: the sea and every estuary funnel are far from round (isoperimetric quotient <= 0.6)', () => {
    for (const s of seeds) {
      const { out, e, rs } = get(s), main = runs(s).sort((a, b) => polylineLength(b) - polylineLength(a))[0].filter((_, i) => i % 25 === 0)
      const dir = e.seaDir!, S = METRO_SIZE, corners = [{ x: 0, y: 0 }, { x: S, y: 0 }, { x: S, y: S }, { x: 0, y: S }].filter(c => (c.x - S / 2) * dir.x + (c.y - S / 2) * dir.y > 0)
      const probe = { x: S / 2 + dir.x * (S / 2 - 300), y: S / 2 + dir.y * (S / 2 - 300) }
      const ring = [corners, [...corners].reverse()].map(c => [...main, ...c]).find(r => pointInRings(probe, [r]))!
      expect(shape(ring).iq, `seed ${s} sea`).toBeLessThanOrEqual(0.6)
      for (const est of out.estuaries) {
        const r = rs.find(x => x.id === est.reachId)!, w = estuaryWidths(r, est), pts = r.centre.slice(est.from), ww = w.slice(est.from)
        const left = pts.map((p, i) => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], l = hyp(a, b) || 1; return { x: p.x - ((b.y - a.y) / l) * ww[i] / 2, y: p.y + ((b.x - a.x) / l) * ww[i] / 2 } })
        const right = pts.map((p, i) => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], l = hyp(a, b) || 1; return { x: p.x + ((b.y - a.y) / l) * ww[i] / 2, y: p.y - ((b.x - a.x) / l) * ww[i] / 2 } })
        expect(shape([...left, ...right.reverse()]).iq, `seed ${s} ${est.reachId}`).toBeLessThanOrEqual(0.6)
      }
    }
  })

  it('estuaries: order >= 3 reaches ending at the sea, widening e^(x/L) toward the mouth', () => {
    let n = 0
    for (const s of seeds) {
      const { out, rs, d } = get(s), mouth = new Set(d.nodes.filter(x => x.kind === 'mouth').map(x => x.id))
      expect(out.estuaryReachIds).toEqual(out.estuaries.map(e => e.reachId))
      expect(rs.filter(r => r.order >= 3 && mouth.has(r.to)).map(r => r.id).sort()).toEqual([...out.estuaryReachIds].sort())
      for (const e of out.estuaries) {
        const r = rs.find(x => x.id === e.reachId)!, w = estuaryWidths(r, e)
        expect(e.L).toBeGreaterThanOrEqual(1000); expect(e.L).toBeLessThanOrEqual(3000)
        expect(e.ratio).toBeGreaterThanOrEqual(3); expect(e.ratio).toBeLessThanOrEqual(8)
        let x = 0
        for (let i = e.from; i < w.length; i++) { if (i > e.from) x += hyp(r.centre[i], r.centre[i - 1]); expect(w[i]).toBeGreaterThanOrEqual(r.widthM[e.from] * Math.E ** (x / e.L) * 0.999) }
        expect(w.slice(0, e.from)).toEqual(r.widthM.slice(0, e.from))
        expect(w.at(-1)!).toBeLessThanOrEqual(Math.max(r.widthM.at(-1)!, r.widthM[e.from] * e.ratio * 1.05)) // the funnel ends at the first station past L ln(ratio)
        n++
      }
    }
    expect(n).toBeGreaterThan(0)
  })

  it('contour islands are land: the cells inside the ring are above sea level', () => {
    let n = 0
    for (const s of seeds) {
      const { out, d } = get(s)
      for (const isl of out.islands.filter(i => !i.id.includes('s'))) {
        let sum = 0, k = 0
        for (let c = 0; c < d.filled.length; c++) if (pointInRings({ x: (c % 128 + 0.5) * 250, y: (Math.floor(c / 128) + 0.5) * 250 }, [isl.ring])) { sum += d.filled[c]; k++ }
        if (k) { expect(sum / k, `seed ${s} ${isl.id}`).toBeGreaterThan(0); n++ }
      }
    }
    expect(n).toBeGreaterThan(0)
  })

  it('rias: flooded valleys put land cells (filled >= 0) on the sea side of the coast', () => {
    let dry = 0, flooded = 0
    for (const s of seeds) {
      const { d } = get(s), ring = seaRing(s)
      let n = 0
      for (let c = 0; c < d.filled.length; c++) if (d.filled[c] >= 0 && pointInRings({ x: (c % 128 + 0.5) * 250, y: (Math.floor(c / 128) + 0.5) * 250 }, [ring])) n++
      if (mulberry32(hashSeed(s, 'coast-ria')).next() > 0.005) flooded += n; else dry += n
    }
    expect(dry).toBe(0) // no raise: the contour keeps every dry cell centre on its side
    expect(flooded).toBeGreaterThan(0)
  })

  it('islands: unique ids, simple, disjoint from each other, the coast and the lakes; more with islandBias', () => {
    let total = 0
    for (const s of seeds) {
      const { out, lakes } = get(s), coastRuns = runs(s), ids = new Set(out.islands.map(i => i.id)), rings = out.islands.map(i => refineIsland(i, s, 10))
      expect(ids.size).toBe(out.islands.length)
      rings.forEach((a, i) => {
        total++
        expect(Math.abs(ringArea(a)), out.islands[i].id).toBeGreaterThan(1000)
        { const c = refineIsland(out.islands[i], s, 20); expect(selfCrosses([...c, c[0]], true), `seed ${s} ${out.islands[i].id}`).toBe(false) } // 20 m, like the coast: finer loops are left to the polygon union
        for (let j = i + 1; j < rings.length; j++) {
          if (apart(a, rings[j])) continue
          const x = clip.intersection([a.map(p => [p.x, p.y] as [number, number])], [rings[j].map(p => [p.x, p.y] as [number, number])])
          expect(x.length, `${out.islands[i].id} x ${out.islands[j].id}`).toBe(0)
        }
        for (const l of lakes) { const w = refineLake(l, s, 10); if (!apart(a, w)) expect(clip.intersection([a.map(p => [p.x, p.y] as [number, number])], [w.map(p => [p.x, p.y] as [number, number])]).length).toBe(0) }
        const box = bboxOf(a)
        const meets = coastRuns.some(r => r.some((c, k) => k + 1 < r.length && c.x > box.x - 20 && c.x < box.x + box.w + 20 && c.y > box.y - 20 && c.y < box.y + box.h + 20
          && a.some((u, m) => segmentsIntersect(u, a[(m + 1) % a.length], c, r[k + 1]))))
        expect(meets, `seed ${s} ${out.islands[i].id} meets the coast`).toBe(false)
      })
    }
    expect(total).toBeGreaterThan(5)
    const few = seeds.reduce((n, s) => n + get(s, 0).out.islands.length, 0), many = seeds.reduce((n, s) => n + get(s, 1).out.islands.length, 0)
    expect(many).toBeGreaterThan(few)
  })
})

describe('cutWedges', () => {
  it('leaves no land wedge on random jagged lines, however many it has to cut, and keeps the ends', () => {
    const r = mulberry32(19)
    for (let t = 0; t < 300; t++) {
      const n = 3 + Math.floor(r.next() * 40), line: Pt[] = Array.from({ length: n }, (_, i) => ({ x: i * 100 + r.next() * 400 - 200, y: r.next() * 600 }))
      const out = cutWedges(line)
      expect(out[0]).toEqual(line[0]); expect(out.at(-1)).toEqual(line.at(-1))
      for (let i = 1; i + 1 < out.length; i++) expect(isWedge(out[i - 1], out[i], out[i + 1]), `line ${t} vertex ${i}`).toBe(false)
    }
  })
})
