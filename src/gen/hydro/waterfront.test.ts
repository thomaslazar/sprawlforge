import { describe, expect, it } from 'vitest'
import { FULL } from '../../test/sector.mjs'
import { pointAtT, polylineLength, type Pt } from '../geometry'
import * as trig from '../math'
import { buildCoast, ringsMeet } from './coast'
import { characterField } from './character'
import { buildDrainage } from './drainage'
import { buildElevation } from './elevation'
import { buildLakes, refineIsland, refineLake } from './lakes'
import { buildReaches } from './reach'
import { METRO_SIZE, type MetroWaterParams } from './types'
import { applyWaterfront } from './waterfront'

const hyp = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)
const params = (s: number): MetroWaterParams => ({ sea: true, inflows: (s % 4) as 0 | 1 | 2 | 3, lakeBias: 0.5, islandBias: 0.3 })
const seeds = Array.from({ length: FULL ? 20 : 6 }, (_, i) => i + 1)
const cache = new Map<number, ReturnType<typeof run>>()
function run(seed: number) {
  const p = params(seed), e = buildElevation(seed, p), d = buildDrainage(seed, p, e), rs = buildReaches(seed, d), { lakes } = buildLakes(seed, p, d, rs)
  const co = buildCoast(seed, p, e, d, rs, lakes), ch = characterField(seed, co.coast, rs, co.estuaryReachIds)
  const wf = applyWaterfront(seed, ch, co.coast, rs, { lakes, islands: co.islands, estuaryReachIds: co.estuaryReachIds })
  return { rs, lakes, co, ch, wf }
}
const get = (s: number) => cache.get(s) ?? cache.set(s, run(s)).get(s)!

describe('character field', () => {
  it('stays in [0, 1], rises toward the core, is deterministic', () => {
    const { co, rs, ch } = get(1), again = characterField(1, co.coast, rs, co.estuaryReachIds)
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
  it('T24: built share of shoreline where c > 0.3 has median 0.60-0.70', () => {
    const shares = seeds.map(s => {
      const { co, rs, ch, wf } = get(s)
      let built = 0, all = 0
      co.coast.forEach((st, i) => { const l = polylineLength(st.line); if (ch(pointAtT(st.line, 0.5)) > 0.3) { all += l; if (wf.coast[i].type === 'quay' || wf.coast[i].type === 'basin') built += l } })
      rs.forEach((r, i) => { if (r.asLine) return; const l = polylineLength(r.centre); if (ch(pointAtT(r.centre, 0.5)) > 0.3) { all += l; if (wf.reaches[i].programme === 'canalised') built += l } })
      return built / all
    }).sort((a, b) => a - b)
    const med = shares[shares.length >> 1]
    expect(med).toBeGreaterThanOrEqual(0.6); expect(med).toBeLessThanOrEqual(0.7)
  })

  it('basins are 80-400 m deep and never cut through lakes, islands, rivers, the coast or each other', () => {
    let n = 0
    for (const s of seeds) {
      const { rs, lakes, co, wf } = get(s), others = [...lakes.map(l => refineLake(l, s, 20)), ...co.islands.map(i => refineIsland(i, s, 20))]
      wf.basins.forEach((b, i) => {
        n++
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

  it('is deterministic and leaves the inputs alone', () => {
    const { rs, co, ch, lakes } = get(3), before = JSON.stringify(co.coast)
    const a = applyWaterfront(3, ch, co.coast, rs, { lakes, islands: co.islands }), b = applyWaterfront(3, ch, co.coast, rs, { lakes, islands: co.islands })
    expect(JSON.stringify(a)).toBe(JSON.stringify(b)); expect(JSON.stringify(co.coast)).toBe(before)
  })
})
