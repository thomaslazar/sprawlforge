import { describe, expect, it } from 'vitest'
import type { SectorParams } from '../types'
import { FULL, sector } from '../../test/sector.mjs'
import { nearestOnPolyline, pointInRings, ringArea, ringCentroid, type Pt } from '../geometry'
import { bodyAt } from '../hydro/clip'
import { inWater } from './bridges'

// seed 58, 2 km, inland + river: the braided reach R13794 puts three lens bars in the window (seed 23's R6729 ends 41 m north of its window)
const params: SectorParams = { density: 0.5, corpDominance: 0.5, poiDensity: 0.5, irregularity: 0.5, landform: 'inland', river: true, lakes: false, islands: false, piers: false, arcology: false, megablock: false, pack: 'generic', theme: 'print', seed: 58, size: 2 }

describe('lens bars at sector level', () => {
  it.skipIf(!FULL)('a bar is land, no street or lot lies in the water around it, bridges cross the whole channel', () => {
    const m = sector(params), t = m.terrain
    const holes = t.bodies.filter(b => b.kind === 'river').flatMap(b => b.poly.slice(1)).map(r => r.map(([x, y]): Pt => ({ x, y }))).filter(r => Math.abs(ringArea(r)) > 500)
    expect(holes.length, 'a bar in the window').toBeGreaterThan(0)
    for (const h of holes) {
      const n = h.length >> 1, c = [ringCentroid(h), ...h.slice(0, n).map((q, i) => ({ x: (q.x + h[i + n].x) / 2, y: (q.y + h[i + n].y) / 2 }))].find(q => pointInRings(q, [h]))! // a bent lens can have its centroid outside
      expect(c, 'an interior point').toBeTruthy()
      expect(bodyAt(t, c, 0)).toBeNull() // land for bodyAt
      expect(inWater(t, c)).toBe(false)
    }
    const nearBar = (q: Pt) => holes.some(h => nearestOnPolyline(q, h).dist < 200)
    for (const l of m.lots) { const c = ringCentroid(l.poly); if (nearBar(c)) expect(inWater(t, c), `lot ${l.id} centre in the water by a bar`).toBe(false) } // (slivers far from any bar can have a wet centre: not a bar matter)
    for (const r of m.roads) {
      if (r.bridge) { expect(inWater(t, r.points[0]), `${r.id} starts dry`).toBe(false); expect(inWater(t, r.points.at(-1)!), `${r.id} ends dry`).toBe(false); continue }
      for (let i = 0; i + 1 < r.points.length; i++) {
        const a = r.points[i], b = r.points[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 5))
        for (let k = 0; k <= n; k++) expect(inWater(t, { x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n }), `${r.id} in water`).toBe(false)
      }
    }
  })
})
