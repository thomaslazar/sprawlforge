import { describe, expect, it } from 'vitest'
import { FULL } from '../../test/sector.mjs'
import type { Landform, SectorParams } from '../types'
import { bodiesIn, buildHydrography } from './index'
import { bayShape, CHECKS, hydrographyFor, namesFor, windowMemo } from './window'
import { resolveTerrain } from './tags'

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {}
const P = (seed: number, landform: Landform | 'auto', river = false, lakes = false, islands = false, size = 4): SectorParams =>
  ({ seed, size, density: 0.5, corpDominance: 0.5, poiDensity: 0.5, irregularity: 0.5, landform, river, lakes, islands, piers: false, arcology: false, megablock: false, pack: 'generic', theme: 'default' })
const COMBOS: [Landform, boolean, boolean, boolean][] = []
for (const lf of ['inland', 'coastal', 'bay'] as const) for (const r of [false, true]) for (const l of [false, true]) for (const i of [false, true]) COMBOS.push([lf, r, l, i])
const met = (p: SectorParams) => { const w = hydrographyFor(p), want = namesFor(resolveTerrain(p)); return want.every(n => w.met.includes(n)) }

const SEEDS = FULL ? 10 : 1 // 10 seeds per combination take ~50 s: the fast tier keeps 1 seed on all 24 combinations
const strip = ({ character: _c, ...h }: ReturnType<typeof buildHydrography>) => h

describe('hydrographyFor', () => {
  it('is deterministic and keeps the window inside the metro', () => {
    const p = P(7, 'coastal', true, false, false), a = hydrographyFor(p)
    windowMemo.clear()
    for (let s = 11; s < 15; s++) buildHydrography(s, { sea: false, inflows: 0, lakeBias: 0.5, islandBias: 0.3 }) // push the metro out of the build memo
    const b = hydrographyFor(p)
    expect(b.h).not.toBe(a.h)
    expect(strip(b.h)).toEqual(strip(a.h))
    expect(b.rect).toEqual(a.rect)
    expect(b.met).toEqual(a.met)
    expect(b.h.metroSeed).toBe(a.h.metroSeed)
    expect(a.rect).toMatchObject({ w: 4000, h: 4000 })
    expect(a.rect.x).toBeGreaterThanOrEqual(0); expect(a.rect.x + 4000).toBeLessThanOrEqual(32000)
    expect(a.rect.y).toBeGreaterThanOrEqual(0); expect(a.rect.y + 4000).toBeLessThanOrEqual(32000)
  })

  it('every tag combination returns a window', () => {
    for (const [lf, r, l, i] of COMBOS) for (let s = 1; s <= SEEDS; s++) {
      const p = P(s, lf, r, l, i), w = hydrographyFor(p), tag = `${lf} ${r} ${l} ${i} seed ${s}`
      expect(w.rect.w, tag).toBe(4000)
      expect(namesFor(resolveTerrain(p)).filter(n => !w.met.includes(n)), tag).toEqual([])
    }
  })

  it('every window keeps half its area as land: the check is listed for every landform and met on the coastal repro', () => {
    for (const lf of ['inland', 'coastal', 'bay'] as const) expect(namesFor(resolveTerrain(P(1, lf)))).toContain('land')
    expect(CHECKS.land).toBeTypeOf('function')
    const w = hydrographyFor(P(42, 'coastal', true, false, false, 6))
    expect(w.met).toContain('land')
    expect(CHECKS.land(w.h, w.rect)).toBe(true)
  })

  it('the land check fails over open sea', () => {
    const { h } = hydrographyFor(P(42, 'coastal', true, false, false, 6)), seen: boolean[] = []
    for (let y = 0; y + 6000 <= 32000; y += 2000) for (let x = 0; x + 6000 <= 32000; x += 2000) seen.push(CHECKS.land(h, { x, y, w: 6000, h: 6000 }))
    expect(seen).toContain(false); expect(seen).toContain(true)
  })

  it('review focus 3: bay, river, lakes, islands at 2 km terminates', () => {
    for (let s = 1; s <= (FULL ? 20 : 1); s++) expect(hydrographyFor(P(s, 'bay', true, true, true, 2)).rect.w).toBe(2000)
  })

  it('review focus 5: the extreme seeds with auto return a window', () => {
    for (const s of [0, 4294967295]) expect(hydrographyFor(P(s, 'auto')).rect.w).toBe(4000)
  })

  it('T15, T16: a bay window holds a cove that is no circle, mouth / extent 0.25..0.8 (a lagoon: under 0.25), open to the sea', () => {
    let seen = 0
    for (let s = 1; s <= 40 && seen < (FULL ? 6 : 1); s++) {
      const w = hydrographyFor(P(s, 'bay'))
      if (!w.met.includes('bayShape')) continue
      seen++
      const c = bayShape(w.h, w.rect)!
      expect(c.rmsRel).toBeGreaterThanOrEqual(0.08)
      if (w.h.bayType === 'lagoon') expect(c.mouth / c.extent).toBeLessThan(0.25) // entered through a narrow inlet
      else { expect(c.mouth / c.extent).toBeGreaterThanOrEqual(0.25); expect(c.mouth / c.extent).toBeLessThanOrEqual(0.8) }
      expect(bodiesIn(w.h, w.rect, 100).some(b => b.kind === 'sea' || b.kind === 'estuary')).toBe(true)
    }
    expect(seen).toBeGreaterThan(0)
  })

  it('the bay window holds the tag\'s inlet: the cove is in the rect, whatever the type', () => {
    for (let s = 1; s <= 6; s++) {
      const w = hydrographyFor(P(s, 'bay')), c = w.h.coveAt!
      expect(c.x >= w.rect.x && c.x <= w.rect.x + w.rect.w && c.y >= w.rect.y && c.y <= w.rect.y + w.rect.h, `seed ${s} (${w.h.bayType})`).toBe(true)
    }
  })

  it.skipIf(!FULL)('every bay type of spec 9.4 is found and accepted (bayShape met) at least 3 times in 100 seeds', () => {
    const n: Record<string, number> = {}
    for (let s = 1; s <= 100; s++) { const w = hydrographyFor(P(s, 'bay')); if (w.met.includes('bayShape')) n[w.h.bayType!] = (n[w.h.bayType!] ?? 0) + 1 }
    for (const t of ['ria', 'funnel', 'bight', 'harbour', 'lagoon']) expect(n[t] ?? 0, t).toBeGreaterThanOrEqual(3)
  })

  it.skipIf(!FULL)('T23: all tag constraints are met for >= 99 % of seeds per tag combination', async () => {
    const n = +(env.T23_SEEDS ?? 500), low: string[] = [], all: string[] = []
    for (const [lf, r, l, i] of COMBOS.filter(c => !env.T23_ONLY || c[0] === env.T23_ONLY)) {
      let ok = 0
      for (let s = 1; s <= n; s++) {
        if (met(P(s, lf, r, l, i))) ok++
        if (s % 20 === 0) await new Promise(res => setTimeout(res, 0)) // yield so the vitest worker RPC does not time out over the long sweep
      }
      const line = `${lf} river=${r} lakes=${l} islands=${i}: ${((100 * ok) / n).toFixed(1)} %`
      all.push(line)
      if (ok / n < 0.99) low.push(line)
    }
    console.log(all.join('\n'))
    expect(low, 'combinations under 99 %').toEqual([])
  }, 3600000) // water rebuild (v19): 12000 windows; measured 100 % in 21 of 24 combinations, bay river 99.6-99.8 % in the three with a river; the run died of the 60 s default timeout, not of a rate
})
