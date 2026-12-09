import { describe, expect, it } from 'vitest'
import { FULL } from '../../test/sector.mjs'
import { ringArea } from '../geometry'
import * as trig from '../math'
import { reachPolygon } from './banks'
import { buildDrainage } from './drainage'
import { buildElevation } from './elevation'
import { buildReaches } from './reach'
import type { MetroWaterParams, Reach } from './types'

const params = (s: number): MetroWaterParams => ({ sea: s % 2 === 0, inflows: (s % 4) as 0 | 1 | 2 | 3, lakeBias: 0.3, islandBias: 0.3 })
const reaches = (s: number): Reach[] => { const p = params(s), d = buildDrainage(s, p, buildElevation(s, p)); return buildReaches(s, d) }

/** width of the outer ring across the centre line at station i: nearest crossing each side of the normal */
function across(poly: [number, number][][], r: Reach, i: number): number {
  const a = r.centre[i - 1], b = r.centre[i + 1], c = r.centre[i], len = trig.hypot(b.x - a.x, b.y - a.y)
  const nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len
  let lo = -Infinity, hi = Infinity
  const ring = poly[0]
  for (let k = 0; k + 1 < ring.length; k++) {
    const [px, py] = ring[k], [qx, qy] = ring[k + 1]
    const sp = (px - c.x) * ny - (py - c.y) * nx, sq = (qx - c.x) * ny - (qy - c.y) * nx // signed distance off the normal line
    if (sp * sq > 0) continue
    const u = sp === sq ? 0 : sp / (sp - sq), t = (px + (qx - px) * u - c.x) * nx + (py + (qy - py) * u - c.y) * ny
    if (t < 0) lo = Math.max(lo, t); else hi = Math.min(hi, t)
  }
  return hi - lo
}

describe('reachPolygon', () => {
  const rs = reaches(1).filter(r => !r.asLine)
  const widest = rs.reduce((m, r) => (Math.max(...r.widthM) > Math.max(...m.widthM) ? r : m))
  it('T8: drawn width is 0.9-1.1 x widthM at every station', () => {
    const bad: string[] = []
    for (const r of FULL ? rs : [widest]) {
      const poly = reachPolygon(r, 10)
      for (let i = 2; i < r.centre.length - 2; i++) {
        const k = across(poly, r, i) / r.widthM[i]
        if (k < 0.9 || k > 1.1) bad.push(`${r.id}@${i}: ${k.toFixed(2)}`)
      }
    }
    expect(bad).toEqual([])
  })
  it('is one polygon with positive area, deterministic', () => {
    const p = reachPolygon(widest, 10)
    expect(Math.abs(ringArea(p[0].map(([x, y]) => ({ x, y }))))).toBeGreaterThan(0)
    expect(reachPolygon(widest, 10)).toEqual(p)
  })
  it('wide reaches carry point-bar holes inside the outer ring', () => {
    const wide = reaches(1).concat(...(FULL ? [3, 5].map(reaches) : [])).find(r => r.programme === 'lowland-meander' && Math.max(...r.widthM) >= 60)
    if (!wide) return // seed has no wide lowland reach: covered by the full tier
    expect(reachPolygon(wide, 10).length).toBeGreaterThan(1)
  })
  it('timing: widest reach of seed 1 at 10 m', () => {
    const t = performance.now(); reachPolygon(widest, 10)
    console.log('widest', Math.max(...widest.widthM).toFixed(0), 'm,', widest.centre.length, 'stations:', (performance.now() - t).toFixed(0), 'ms')
  })
})
