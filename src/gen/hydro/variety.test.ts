import { describe, expect, it } from 'vitest'
import { FULL } from '../../test/sector.mjs'
import type { Landform, SectorParams } from '../types'
import { buildElevation } from './elevation'
import { sectorWater } from './clip'
import { buildHydrography } from './index'
import { q } from './metrics'
import { resolveTerrain, waterParamsFor } from './tags'
import { hydrographyFor } from './window'

/** T22: the water of one tag set must not be one recipe with other numbers; and every programme of spec 9 turns up. */
const P = (seed: number, landform: Landform, river: boolean, lakes: boolean): SectorParams =>
  ({ seed, size: 4, density: 0.5, corpDominance: 0.5, poiDensity: 0.5, irregularity: 0.5, landform, river, lakes, islands: false, piers: false, arcology: false, megablock: false, pack: 'generic', theme: 'default' })

const R = 64, S = 4000
type Mask = Uint8Array
function mask(p: SectorParams): Mask {
  const { h, rect } = hydrographyFor(p), t = sectorWater(h, rect, 0, resolveTerrain(p)), m = new Uint8Array(R * R)
  for (let j = 0; j < R; j++) for (let i = 0; i < R; i++) {
    const x = (i + 0.5) * (S / R), y = (j + 0.5) * (S / R)
    let wet = false
    for (const poly of t.water) {
      let c = false
      for (const r of poly) for (let a = 1; a < r.length; a++) {
        const [x0, y0] = r[a - 1], [x1, y1] = r[a]
        if ((y0 > y) !== (y1 > y) && x < ((x1 - x0) * (y - y0)) / (y1 - y0) + x0) c = !c
      }
      if (c) { wet = true; break }
    }
    m[j * R + i] = wet ? 1 : 0
  }
  return m
}
const centroid = (m: Mask) => { let n = 0, sx = 0, sy = 0; m.forEach((v, k) => { if (v) { n++; sx += k % R; sy += (k / R) | 0 } }); return n ? [Math.round(sx / n - R / 2), Math.round(sy / n - R / 2)] : [0, 0] }
function iou(a: Mask, b: Mask) {
  const [ax, ay] = centroid(a), [bx, by] = centroid(b), sa = new Set<number>(), sb = new Set<number>()
  a.forEach((v, k) => { if (v) sa.add((k % R - ax + R) + (((k / R) | 0) - ay + R) * 3 * R) })
  b.forEach((v, k) => { if (v) sb.add((k % R - bx + R) + (((k / R) | 0) - by + R) * 3 * R) })
  let inter = 0
  sa.forEach(k => { if (sb.has(k)) inter++ })
  return inter / (sa.size + sb.size - inter || 1)
}

const TAGS: [string, Landform, boolean, boolean][] = [
  ['inland river', 'inland', true, false], ['inland lakes', 'inland', false, true], ['coastal', 'coastal', false, false],
  ['coastal river', 'coastal', true, false], ['bay', 'bay', false, false], ['bay river', 'bay', true, false],
]

describe('water variety (T22)', () => {
  for (const [name, lf, river, lakes] of TAGS) {
    it.skipIf(!FULL)(`${name}: 12 seeds, median pairwise aligned IoU <= 0.5`, () => {
      const ms = Array.from({ length: 12 }, (_, i) => mask(P(i + 1, lf, river, lakes))), ious: number[] = []
      for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) ious.push(iou(ms[i], ms[j]))
      expect(q(ious, 0.5), name).toBeLessThanOrEqual(0.5)
    })
  }

  it.skipIf(!FULL)('every spec 9 programme appears at least 3 times in 100 seeds', () => {
    const n = new Map<string, number>(), add = (k: string) => n.set(k, (n.get(k) ?? 0) + 1)
    for (let s = 1; s <= 100; s++) {
      const e = buildElevation(s, waterParamsFor({ landform: 'coastal', river: true, lakes: false, islands: false }, s))
      add(`coast:${e.coastClass}`)
      add(`bay:${buildElevation(s, { sea: true, inflows: 0, lakeBias: 0.15, islandBias: 0.1, cove: 2000 }).bayType}`)
      const h = buildHydrography(s, { sea: s % 2 === 0, inflows: ((s % 3) + 1) as 1 | 2 | 3, lakeBias: 0.7, islandBias: 0.6 })
      for (const r of h.reaches) add(`reach:${r.programme}`)
      for (const l of h.lakes) add(`lake:${l.programme}`)
    }
    const want = ['coast:shelf', 'coast:bight', 'coast:headland', 'coast:estuary', 'coast:sound', 'bay:ria', 'bay:funnel', 'bay:bight', 'bay:harbour', 'bay:lagoon',
      'reach:lowland-meander', 'reach:confined-valley', 'reach:braided', 'reach:anabranch', 'reach:canalised',
      'lake:valley', 'lake:reservoir', 'lake:quarry', 'lake:oxbow', 'lake:pond-chain', 'lake:island-lake']
    expect(want.filter(k => (n.get(k) ?? 0) < 3).map(k => `${k}=${n.get(k) ?? 0}`)).toEqual([])
  })
})
