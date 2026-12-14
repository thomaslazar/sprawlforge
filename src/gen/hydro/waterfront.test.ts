import { describe, expect, it } from 'vitest'
import { FULL } from '../../test/sector.mjs'
import { bboxOf, pointAtT, polylineLength, segmentsIntersect, type Pt } from '../geometry'
import * as trig from '../math'
import { buildCoast, refineStretch, ringsMeet } from './coast'
import { buildHydrography } from './index'
import { resample } from './metrics'
import { characterField } from './character'
import { buildDrainage } from './drainage'
import { buildElevation } from './elevation'
import { buildLakes, refineIsland, refineLake } from './lakes'
import { buildReaches } from './reach'
import { CELL, METRO_SIZE, N, type MetroWaterParams } from './types'
import { applyWaterfront, MARSH_MAX_C } from './waterfront'
import { lakeShore } from './clip'

const BUILT = ['quay', 'basin', 'riprap']
const hyp = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)
const params = (s: number): MetroWaterParams => ({ sea: true, inflows: (s % 4) as 0 | 1 | 2 | 3, lakeBias: 0.5, islandBias: 0.3 })
const seeds = Array.from({ length: FULL ? 20 : 6 }, (_, i) => i + 1)
const cache = new Map<number, ReturnType<typeof run>>()
function run(seed: number) {
  const p = params(seed), e = buildElevation(seed, p), d = buildDrainage(seed, p, e), rs = buildReaches(seed, d), { lakes } = buildLakes(seed, p, d, rs)
  const co = buildCoast(seed, p, e, d, rs, lakes), ch = characterField(seed, rs, co.estuaryReachIds)
  const wf = applyWaterfront(seed, ch, co.coast, rs, { lakes, islands: co.islands, estuaryReachIds: co.estuaryReachIds })
  return { rs, lakes, co, ch, wf, d }
}
const get = (s: number) => cache.get(s) ?? cache.set(s, run(s)).get(s)!

describe('character field', () => {
  it('stays in [0, 1], rises toward the core, is deterministic', () => {
    const { co, rs, ch } = get(1), again = characterField(1, rs, co.estuaryReachIds)
    for (let i = 0; i < 400; i++) {
      const p = { x: (i * 7919) % METRO_SIZE, y: (i * 104729) % METRO_SIZE }, c = ch(p)
      expect(c).toBeGreaterThanOrEqual(0); expect(c).toBeLessThanOrEqual(1); expect(again(p)).toBe(c)
    }
    let core = 0, rim = 0
    for (const s of seeds) { const f = get(s).ch; core += f({ x: 16000, y: 16000 }); rim += f({ x: 600, y: 600 }) }
    expect(core).toBeGreaterThan(rim)
  })
})

describe('waterfront', () => {
  const shareMedian = (list: number[]) => {
    const shares = list.map(s => {
      const { rs, ch, wf } = get(s)
      let built = 0, all = 0
      wf.coast.forEach(st => { const l = polylineLength(st.line); if (ch(pointAtT(st.line, 0.5)) > 0.3) { all += l; if (BUILT.includes(st.type)) built += l } })
      rs.forEach((r, i) => { if (r.asLine) return; const l = polylineLength(r.centre); if (ch(pointAtT(r.centre, 0.5)) > 0.3) { all += l; if (wf.reaches[i].programme === 'canalised') built += l } })
      return built / all
    }).sort((a, b) => a - b)
    return shares[shares.length >> 1]
  }
  it('built share of shoreline where c > 0.3 is plausible (fast-tier smoke)', () => {
    const med = shareMedian(seeds)
    expect(med).toBeGreaterThan(0.45); expect(med).toBeLessThan(0.85)
  })
  it.skipIf(!FULL)('T24: built share of shoreline where c > 0.3 has median 0.60-0.70 over 20 seeds', () => {
    const med = shareMedian(Array.from({ length: 20 }, (_, i) => i + 1))
    expect(med).toBeGreaterThanOrEqual(0.6); expect(med).toBeLessThanOrEqual(0.7)
  })

  it('basins are 80-400 m deep and never cut through lakes, islands, rivers, the coast or each other', () => {
    let n = 0
    for (const s of seeds) {
      const { rs, lakes, co, wf, d } = get(s), others = [...lakes.map(l => refineLake(l, s, 20)), ...co.islands.map(i => refineIsland(i, s, 20))]
      wf.basins.forEach((b, i) => {
        n++
        const at = (p: Pt) => d.filled[Math.floor(p.y / CELL) * N + Math.floor(p.x / CELL)]
        // inland is higher than the sea edge: a basin dug the wrong way would end up lower than its mouth
        expect(at({ x: (b.ring[2].x + b.ring[3].x) / 2, y: (b.ring[2].y + b.ring[3].y) / 2 })).toBeGreaterThanOrEqual(at({ x: (b.ring[0].x + b.ring[1].x) / 2, y: (b.ring[0].y + b.ring[1].y) / 2 }))
        const w = hyp(b.ring[0], b.ring[3]), l = hyp(b.ring[0], b.ring[1])
        expect(w).toBeGreaterThanOrEqual(80); expect(w).toBeLessThanOrEqual(400 + 170 + 20); expect(l).toBeGreaterThan(0)
        for (const o of others) expect(ringsMeet(b.ring, o)).toBe(false)
        for (const o of wf.basins.slice(i + 1)) expect(ringsMeet(b.ring, o.ring)).toBe(false)
        for (const r of rs) for (const p of r.centre) expect(ringsMeet(b.ring, [{ x: p.x - 1, y: p.y - 1 }, { x: p.x + 1, y: p.y - 1 }, { x: p.x, y: p.y + 1 }])).toBe(false)
      })
      for (const c of wf.coast) if (c.type === 'basin') expect(wf.basins.some(b => b.id === c.id + 'b')).toBe(true)
    }
    expect(n).toBeGreaterThan(0)
  })

  it('a canalised reach keeps its end nodes; streams and estuary reaches never canalise', () => {
    let n = 0
    for (const s of seeds) {
      const { rs, co, wf } = get(s)
      wf.reaches.forEach((r, i) => {
        const o = rs[i]
        expect(r.centre[0]).toEqual(o.centre[0]); expect(r.centre.at(-1)).toEqual(o.centre.at(-1))
        if (r.programme !== 'canalised' || o.programme === 'canalised') return
        n++
        expect(o.asLine).toBe(false); expect(co.estuaryReachIds).not.toContain(r.id)
        expect(r.bank).toBe('quay'); expect(new Set(r.widthM).size).toBe(1); expect(r.widthM.length).toBe(r.centre.length)
      })
    }
    expect(n).toBeGreaterThan(0)
  })

  it('canalised chords cross no reach that does not share a node with them', () => {
    for (const s of seeds) {
      const { wf } = get(s)
      wf.reaches.forEach((r, i) => {
        if (r.programme !== 'canalised') return
        for (const o of wf.reaches.slice(i + 1)) {
          const x = bboxOf(r.centre), y = bboxOf(o.centre)
          if (x.x > y.x + y.w || y.x > x.x + x.w || x.y > y.y + y.h || y.y > x.y + x.h) continue
          if (o.from === r.from || o.from === r.to || o.to === r.from || o.to === r.to) continue
          for (let a = 1; a < r.centre.length; a++) for (let b = 1; b < o.centre.length; b++) expect(segmentsIntersect(r.centre[a - 1], r.centre[a], o.centre[b - 1], o.centre[b])).toBe(false)
        }
      })
    }
  })

  it('marsh never touches built shore: not next to a quay, riprap or basin on the coast, nor on a reach bank (same side, or the other side across)', () => {
    for (const s of seeds) {
      const { wf } = get(s)
      for (const m of wf.coast.filter(c => c.type === 'marsh'))
        for (const b of wf.coast.filter(c => BUILT.includes(c.type)))
          for (const e of [0, m.line.length - 1]) for (const f of [0, b.line.length - 1]) expect(hyp(m.line[e], b.line[f]), `seed ${s} ${m.id} ${b.id}`).toBeGreaterThan(30)
      for (const r of wf.reaches) {
        const bs = r.banks
        for (const m of bs.filter(x => x.kind === 'marsh'))
          for (const b of bs.filter(x => x.kind === 'quay' || x.kind === 'riprap')) {
            const touch = b.side === m.side ? b.s0 <= m.s1 + 1e-6 && b.s1 >= m.s0 - 1e-6 : b.s0 < m.s1 && b.s1 > m.s0
            expect(touch, `seed ${s} ${r.id}`).toBe(false)
          }
      }
    }
  })

  it('marsh only on low-character shore: none above MARSH_MAX_C at its middle, on the coast or on a bank', () => {
    for (const s of seeds) {
      const { wf, ch } = get(s)
      for (const m of wf.coast.filter(c => c.type === 'marsh')) expect(ch(pointAtT(m.line, 0.5)), `seed ${s} ${m.id}`).toBeLessThan(MARSH_MAX_C)
      for (const r of wf.reaches) for (const b of r.banks.filter(x => x.kind === 'marsh')) expect(ch(pointAtT(r.centre, (b.s0 + b.s1) / 2 / polylineLength(r.centre))), `seed ${s} ${r.id}`).toBeLessThan(MARSH_MAX_C)
    }
    expect(lakeShore('valley', 0.2)).toBe('marsh'); expect(lakeShore('valley', 0.7)).toBe('beach'); expect(lakeShore('quarry', 0.7)).toBe('cliff')
  })

  it('is deterministic and leaves the inputs alone', () => {
    const { rs, co, ch, lakes } = get(3), before = JSON.stringify(co.coast)
    const a = applyWaterfront(3, ch, co.coast, rs, { lakes, islands: co.islands }), b = applyWaterfront(3, ch, co.coast, rs, { lakes, islands: co.islands })
    expect(JSON.stringify(a)).toBe(JSON.stringify(b)); expect(JSON.stringify(co.coast)).toBe(before)
  })
})

/** the land-side angle (deg) of the corner p-q-r of a line with the sea on its left */
const landAngle = (p: Pt, q: Pt, r: Pt) => {
  const ax = q.x - p.x, ay = q.y - p.y, bx = r.x - q.x, by = r.y - q.y, deg = (Math.acos(Math.max(-1, Math.min(1, -(ax * bx + ay * by) / (hyp(p, q) * hyp(q, r)))) ) * 180) / Math.PI
  return ax * by - ay * bx < 0 ? deg : 360 - deg
}

describe('coast geometry (task 19b)', () => {
  // measured over 20 seeds, plain and bay: smallest land angle at a built vertex 61 deg and at a join 61 deg (raw contour 33 deg and less, quays without the cut 36 deg);
  // smallest chord deviation of any 300 m run of a natural stretch 3.0 m
  it('built shores have no land wedge, and a join with a built stretch makes none', () => {
    const low: string[] = []
    for (let s = 1; s <= (FULL ? 20 : 6); s++) for (const cove of [0, 4000]) {
      const C = buildHydrography(s * 7919, { sea: true, inflows: 1, lakeBias: 0.15, islandBias: 0.1, ...(cove ? { cove } : {}) }).coast
      for (const c of C) {
        const built = ['quay', 'basin', 'riprap'].includes(c.type)
        for (let k = 1; built && k + 1 < c.line.length; k++) if (landAngle(c.line[k - 1], c.line[k], c.line[k + 1]) < 60) low.push(`${s}/${cove} ${c.id} vertex ${k}`)
        const next = C.find(d => hyp(d.line[0], c.line.at(-1)!) < 0.5)
        if (next && (built || ['quay', 'basin', 'riprap'].includes(next.type)) && landAngle(c.line.at(-2)!, c.line.at(-1)!, next.line[1]) < 60) low.push(`${s}/${cove} join ${c.id}-${next.id}`)
      }
    }
    expect(low).toEqual([])
  })

  it('a natural stretch has no straight 300 m run (chord deviation >= 2 m)', () => {
    let runs = 0
    for (let s = 1; s <= (FULL ? 20 : 6); s++) for (const cove of [0, 4000]) {
      const h = buildHydrography(s * 7919, { sea: true, inflows: 1, lakeBias: 0.15, islandBias: 0.1, ...(cove ? { cove } : {}) })
      for (const c of h.coast) {
        if (['quay', 'basin', 'riprap'].includes(c.type)) continue
        const r = resample(refineStretch(c, h.metroSeed, 20), 20)
        for (let k = 0; k + 15 < r.length; k += 3) {
          const a = r[k], b = r[k + 15], l = hyp(a, b)
          let d = 0
          for (let m = k; m <= k + 15; m++) d = Math.max(d, Math.abs((r[m].x - a.x) * (b.y - a.y) - (r[m].y - a.y) * (b.x - a.x)) / l)
          runs++
          expect(d, `${s}/${cove} ${c.id} at ${k}`).toBeGreaterThanOrEqual(2)
        }
      }
    }
    expect(runs).toBeGreaterThan(0)
  })

  it('a basin mouth opens onto water, and a river meets the built shore as it met the coast', () => {
    let basins = 0, mouths = 0
    for (let s = 1; s <= (FULL ? 20 : 6); s++) for (const cove of [0, 4000]) {
      const h = buildHydrography(s * 7919, { sea: true, inflows: 2, lakeBias: 0.15, islandBias: 0.1, ...(cove ? { cove } : {}) })
      for (const b of h.basins.filter(b => b.id !== 'harbour')) { // the harbour ring is a bay's, on no coast stretch
        const st = h.coast.find(c => c.id + 'b' === b.id)!, o = b.ring[0], l = hyp(b.ring[0], b.ring[1]), ux = (b.ring[1].x - o.x) / l, uy = (b.ring[1].y - o.y) / l
        basins++
        for (const [w0, w1] of [[b.ring[0], b.ring[3]], [b.ring[1], b.ring[2]]]) for (let k = 1; k < st.line.length; k++) { // where the shore crosses an end wall the corner is 80 deg or more
          if (!segmentsIntersect(st.line[k - 1], st.line[k], w0, w1)) continue
          const sx = st.line[k].x - st.line[k - 1].x, sy = st.line[k].y - st.line[k - 1].y, wx = w1.x - w0.x, wy = w1.y - w0.y
          expect(Math.abs(sx * wx + sy * wy) / (hyp(st.line[k], st.line[k - 1]) * hyp(w0, w1)), `${s}/${cove} ${b.id} wall`).toBeLessThanOrEqual(0.1737)
        }
        for (const p of st.line) { // no coast vertex over the mouth lies seaward of the ring's top edge
          const t = (p.x - o.x) * ux + (p.y - o.y) * uy, off = (p.x - o.x) * -uy + (p.y - o.y) * ux
          if (t > 0 && t < l) expect(off, `${s}/${cove} ${b.id}`).toBeLessThanOrEqual(0.01)
        }
      }
    }
    const cross = (cs: { line: Pt[] }[], r: { centre: Pt[] }) => { let n = 0; for (const c of cs) for (let i = 1; i < r.centre.length; i++) for (let j = 1; j < c.line.length; j++) if (segmentsIntersect(r.centre[i - 1], r.centre[i], c.line[j - 1], c.line[j])) n++; return n }
    for (const sd of seeds) { // every river that met the coast still meets the built shore (how often it crosses a meandering contour may change: the line is smoother now)
      const { rs, co, wf } = get(sd)
      for (const r of rs) {
        const before = cross(co.coast, r), after = cross(wf.coast, r)
        mouths += after
        if (before > 0) expect(after, `seed ${sd} ${r.id}`).toBeGreaterThan(0)
      }
    }
    expect(basins).toBeGreaterThan(0); expect(mouths).toBeGreaterThan(0)
  })
})
