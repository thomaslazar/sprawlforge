import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../../rng'
import { distToPolyline, pointInRings, type Pt } from '../../geometry'
import type { Furniture } from '../../types'
import { paths, streetEntrances } from './paths'

const sq = (x: number, y: number, w: number, h = w): Pt[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
const seeds = Array.from({ length: 60 }, (_, i) => i + 1)
const lot = sq(0, 0, 200, 150), closed = [...lot, lot[0]]
const ents: Pt[] = [{ x: 0, y: 60 }, { x: 200, y: 90 }, { x: 80, y: 0 }, { x: 120, y: 150 }]
const onlyPaths = (f: Furniture[]) => f.filter((x) => x.kind === 'path')
const ends = (f: Furniture[]) => onlyPaths(f).flatMap((x) => [x.ring[0], x.ring[x.ring.length - 1]])

describe('paths', () => {
  it('no entrance carries more than 2 path ends, and no point more than 3, on any lot shape or style mix', () => {
    const L: Pt[] = [{ x: 0, y: 0 }, { x: 160, y: 0 }, { x: 160, y: 60 }, { x: 70, y: 60 }, { x: 70, y: 140 }, { x: 0, y: 140 }]
    const clustered: Pt[] = [{ x: 198, y: 2 }, { x: 190, y: 0 }, { x: 200, y: 12 }, { x: 150, y: 0 }, { x: 200, y: 60 }]
    for (const [shape, es] of [[lot, ents], [lot, clustered], [L, [{ x: 0, y: 50 }, { x: 160, y: 30 }, { x: 30, y: 140 }, { x: 110, y: 60 }]], [sq(0, 0, 40, 120), [{ x: 0, y: 30 }, { x: 40, y: 90 }]]] as [Pt[], Pt[]][])
      for (const s of seeds) {
        const e = ends(paths(shape, ['net', 'curves', 'avenue'], [], es, mulberry32(s)))
        for (const p of e) {
          const n = e.filter((q) => Math.hypot(p.x - q.x, p.y - q.y) < 1).length
          expect(n).toBeLessThanOrEqual(es.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 1.5) ? 2 : 3)
        }
      }
  })
  it('every path lies inside the lot and ends on its boundary', () => {
    for (const s of seeds) for (const st of [['net'], ['curves'], ['avenue']] as const) {
      for (const f of onlyPaths(paths(lot, [...st], [], ents, mulberry32(s)))) {
        expect(f.open).toBe(true)
        expect(f.width).toBeGreaterThanOrEqual(2)
        expect(f.width).toBeLessThanOrEqual(5)
        for (const p of f.ring) expect(pointInRings(p, [lot]) || distToPolyline(p, closed) < 1).toBe(true)
      }
      if (st[0] === 'avenue') for (const e of ends(paths(lot, [...st], [], ents, mulberry32(s)))) expect(distToPolyline(e, closed)).toBeLessThan(1)
    }
  })
  it('a net path ends on the boundary or at a destination, within 1 m, or where another path meets it', () => {
    const dest = [{ x: 100, y: 75 }]
    for (const s of seeds) {
      const e = ends(paths(lot, ['net', 'curves'], dest, ents, mulberry32(s)))
      for (const p of e) expect(distToPolyline(p, closed) < 1 || Math.hypot(p.x - 100, p.y - 75) < 1 || e.filter((q) => Math.hypot(p.x - q.x, p.y - q.y) < 1).length >= 2).toBe(true)
    }
  })
  it('a net has a junction and no hub: no vertex is shared by more than half the paths', () => {
    for (const s of seeds) {
      const ps = onlyPaths(paths(lot, ['net'], [], ents, mulberry32(s))), e = ends(ps)
      const deg = e.map((p) => e.filter((q) => Math.hypot(p.x - q.x, p.y - q.y) < 1).length)
      expect(Math.max(...deg)).toBeGreaterThanOrEqual(3)
      expect(Math.max(...deg)).toBeLessThanOrEqual(Math.ceil(ps.length / 2))
      expect(Math.max(...deg)).toBeLessThanOrEqual(3)
    }
  })
  it('a loop is a closed ring inside the boundary', () => {
    for (const s of seeds) {
      const l = onlyPaths(paths(lot, ['loop'], [], ents, mulberry32(s)))
      expect(l).toHaveLength(1)
      const r = l[0].ring
      expect(Math.hypot(r[0].x - r[r.length - 1].x, r[0].y - r[r.length - 1].y)).toBeLessThan(1e-6)
      for (const p of r) expect(pointInRings(p, [lot])).toBe(true)
    }
  })
  it('a water path runs within 8 m of the pond along at least half its length', () => {
    const pond = [{ x: 80, y: 60 }, { x: 120, y: 55 }, { x: 125, y: 90 }, { x: 85, y: 95 }], pc = [...pond, pond[0]]
    for (const s of seeds) {
      const w = onlyPaths(paths(lot, ['water'], [], ents, mulberry32(s), { water: [pond] }))
      expect(w.length).toBeGreaterThan(0)
      const pts = w.flatMap((f) => f.ring)
      expect(pts.filter((p) => distToPolyline(p, pc) <= 8).length).toBeGreaterThanOrEqual(pts.length / 2)
    }
  })
  it('an avenue is one straight path with a tree row each side', () => {
    for (const s of seeds) {
      const f = paths(lot, ['avenue'], [], ents, mulberry32(s))
      expect(onlyPaths(f)).toHaveLength(1)
      expect(onlyPaths(f)[0].ring).toHaveLength(2)
      expect(f.filter((x) => x.kind === 'trees')).toHaveLength(2)
    }
  })
  it('paths keep out of a hole', () => {
    const hole = sq(60, 40, 80, 70), off = [[hole.map((p) => [p.x, p.y])]] as never
    for (const s of seeds) for (const f of paths(lot, ['net', 'loop', 'avenue'], [], ents, mulberry32(s), { off }))
      for (const p of f.ring) if (f.kind === 'path') expect(pointInRings(p, [hole])).toBe(false)
  })
  it('street entrances lie on the block side, and a lot away from the street still gets two', () => {
    const block = sq(0, 0, 200, 150), inner = sq(40, 40, 60), edge = sq(0, 0, 100, 60)
    for (const s of seeds) {
      const e = streetEntrances(edge, block, mulberry32(s))
      expect(e.length).toBeGreaterThanOrEqual(2)
      expect(e.length).toBeLessThanOrEqual(4)
      for (const p of e) expect(distToPolyline(p, [...block, block[0]])).toBeLessThan(1)
      for (const p of streetEntrances(edge, block, mulberry32(s))) expect(p.x === 0 || p.x === 100 || (p.y === 0 && p.x > 0 && p.x < 100) || p.x === 0).toBe(true)
      expect(streetEntrances(inner, block, mulberry32(s))).toHaveLength(2)
    }
  })
  it('a lot with no entrances and no destinations still never throws', () => {
    for (const s of seeds) expect(() => paths(sq(0, 0, 30, 20), ['net', 'loop', 'water', 'avenue', 'curves'], [], [], mulberry32(s))).not.toThrow()
  })
})
