import { describe, expect, it } from 'vitest'
import { ringArea, type Pt } from '../geometry'
import { sampleTerrain } from '../hydro/sample'
import type { Road, SectorParams } from '../types'
import {
  dropOutAndBack,
  buildPlanarGraph, clipFacesToLand, degree4Vertices, snapStreets, facesOf, dropSlivers, pruneDanglers, simplifyFace, repeatSpans, isPalindromeSpan, windowRing,
} from './graph'

const road = (id: string, points: Pt[]): Road => ({ id, class: 'street', points, width: 9, name: null })

const coastalParams: SectorParams = {
  seed: 42, size: 4, density: 0.5, corpDominance: 0.5, poiDensity: 0.5, irregularity: 0.5,
  landform: 'coastal', river: false, lakes: false, islands: false, piers: false, arcology: false, megablock: false, pack: 'generic', theme: 'neon',
}

const totalArea = (faces: Pt[][]): number => faces.reduce((s, f) => s + Math.abs(ringArea(f)), 0)

const SEED7_RING: Pt[] = ([[0,1236.214],[40.834,1239.875],[70.225,1245.833],[156.112,1272.689],[377.551,1334.838],[386.232,1336.995],[371.77,1366.376],[312.109,1349.64],[120.57,1295.913],[120.778,1295.168],[102.466,1290.505],[0,1264.41],[96.382,1283.786],[95.146,1288.641],[89.705,1287.255],[102.466,1290.505],[95.146,1288.641],[96.382,1283.786],[0,1264.41]] as Array<[number, number]>).map(([x, y]) => ({ x, y }))
describe('streets/graph', () => {
  it('snapStreets draws a street as the graph welds it: ends 4 m off the ring land on it, an end near a vertex on the vertex (P1 B0202)', () => {
    const ring = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]
    const s1 = road('S1', [{ x: 50, y: 4 }, { x: 50, y: 96 }]), s2 = road('S2', [{ x: 3, y: 40 }, { x: 47, y: 40 }]), art = { ...road('A1', [{ x: 0, y: 60 }, { x: 100, y: 60 }]), class: 'arterial' as const }
    const [a, s1s, s2s] = snapStreets([art, s1, s2], [ring])
    expect(a).toBe(art) // only streets move
    expect(s1s.points).toEqual([{ x: 50, y: 4 }, { x: 50, y: 40 }, { x: 50, y: 60 }, { x: 50, y: 96 }]) // ends welded onto the ring keep their own points; split where S2 ends, cut where the arterial crosses
    expect(s2s.points).toEqual([{ x: 3, y: 40 }, { x: 50, y: 40 }])
    // every face edge is a ring edge or lies on a drawn road
    const g = buildPlanarGraph([art, s1s, s2s], [ring])
    expect(snapStreets([art, s1s, s2s], [ring]).map((r) => r.points)).toEqual([art, s1s, s2s].map((r) => r.points))
    expect(facesOf(g).length).toBe(5)
  })
  const noLoops = (r: Pt[]): boolean => repeatSpans(r).every(([i, j]) => isPalindromeSpan(r, i, j) || Math.abs(ringArea(r.slice(i, j))) >= 1)

  it('simplifyFace excises the zero-area zig-zag but keeps the filament', () => {
    const out = simplifyFace(SEED7_RING)
    expect(out.length).toBe(16)
    expect(noLoops(out)).toBe(true)
    expect(out.some((p) => p.x === 89.705)).toBe(false)
    expect(out.some((p) => p.x === 96.382 && p.y === 1283.786)).toBe(true)
    expect(Math.abs(Math.abs(ringArea(out)) - 12694) / 12694).toBeLessThan(0.01)
  })

  it('simplifyFace finds the zig-zag from every ring start', () => {
    for (let k = 0; k < SEED7_RING.length; k++) {
      const out = simplifyFace([...SEED7_RING.slice(k), ...SEED7_RING.slice(0, k)])
      expect(noLoops(out)).toBe(true)
      expect(noLoops([...out.slice(1), out[0]])).toBe(true)
      expect(Math.abs(Math.abs(ringArea(out)) - 12694) / 12694).toBeLessThan(0.01)
      expect(out.length).toBeLessThan(SEED7_RING.length)
    }
  })

  it('simplifyFace leaves a real-area loop hanging off a bridge unchanged', () => {
    // 10 x 10 m island (100 m2) behind a 20 m bridge
    const ring = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }, { x: 0, y: 60 }, { x: 20, y: 60 }, { x: 20, y: 50 }, { x: 30, y: 50 }, { x: 30, y: 60 }, { x: 20, y: 60 }, { x: 0, y: 60 }]
    expect(simplifyFace(ring)).toEqual(ring)
  })

  it('simplifyFace keeps a cul-de-sac filament untouched', () => {
    const ring = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 50, y: 100 }, { x: 50, y: 60 }, { x: 50, y: 100 }, { x: 0, y: 100 }]
    expect(simplifyFace(ring)).toEqual(ring)
  })

  it('simplifyFace leaves a simple ring unchanged', () => {
    const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]
    expect(simplifyFace(sq)).toEqual(sq)
  })

  it('two crossing roads on a square give four faces', () => {
    const roads = [
      road('r1', [{ x: 500, y: 0 }, { x: 500, y: 1000 }]),
      road('r2', [{ x: 0, y: 500 }, { x: 1000, y: 500 }]),
    ]
    const g = buildPlanarGraph(roads, [windowRing(1000)])
    const faces = facesOf(g)
    expect(faces.length).toBe(4)
    for (const f of faces) {
      expect(Math.abs(ringArea(f) - 250000)).toBeLessThan(10)
      expect(ringArea(f)).toBeGreaterThan(0) // CCW
    }
    expect(totalArea(faces)).toBeCloseTo(1000000, 0)
  })

  it('welds endpoints within snapTol', () => {
    const roads = [
      road('r1', [{ x: 500, y: 0 }, { x: 500, y: 1000 }]),
      // stops 3 m short of r1 (x=500) — still within the default 5 m snapTol
      road('r2', [{ x: 0, y: 500 }, { x: 497, y: 500 }]),
    ]
    const g = buildPlanarGraph(roads, [windowRing(1000)])
    const faces = facesOf(g)
    expect(faces.length).toBe(3)
    const areas = faces.map((f) => Math.abs(ringArea(f))).sort((a, b) => a - b)
    expect(areas[0]).toBeCloseTo(250000, -1)
    expect(areas[1]).toBeCloseTo(250000, -1)
    expect(areas[2]).toBeCloseTo(500000, -1)
  })

  it('faces close against window and land boundary', () => {
    const sizeM = coastalParams.size * 1000
    const terrain = sampleTerrain(coastalParams)
    const boundaries: Pt[][] = terrain.land.flatMap((poly) => poly.map((ring) => ring.map(([x, y]) => ({ x, y }))))
    const landArea = boundaries.reduce((s, ring) => s + ringArea(ring), 0)
    // regression (v19 coast): a road at y 0.4 x sizeM welded onto a coast jag; the cut point moved off the line and the edge still crossed a ring edge, so facesOf kept 13 % of the land. Needs the re-cut after the vertex snap
    const roads = [road('r1', [{ x: 0, y: sizeM * 0.4 }, { x: sizeM, y: sizeM * 0.4 }])]
    const g = pruneDanglers(buildPlanarGraph(roads, boundaries))
    const faces = facesOf(g)
    expect(faces.length).toBeGreaterThanOrEqual(2)
    expect(Math.abs(totalArea(faces) - Math.abs(landArea)) / Math.abs(landArea)).toBeLessThan(0.01)
  })

  it('dangling road does not split a face', () => {
    const roads = [road('r1', [{ x: 500, y: 0 }, { x: 500, y: 400 }])]
    const g = pruneDanglers(buildPlanarGraph(roads, [windowRing(1000)]))
    const faces = facesOf(g)
    expect(faces.length).toBe(1)
    expect(Math.abs(ringArea(faces[0]))).toBeCloseTo(1000000, 0)
  })

  it('dropSlivers drops thin faces without touching neighbours', () => {
    const rect = (x0: number, x1: number): Pt[] => [
      { x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: 1000 }, { x: x0, y: 1000 },
    ]
    const faces = [rect(-1000, 0), rect(0, 15), rect(15, 1015)]
    const kept = dropSlivers(faces)
    expect(kept.length).toBe(2)
    expect(kept[1]).toEqual(faces[2])
  })

  it('degree4Vertices counts crossroads', () => {
    const roads = [
      road('r1', [{ x: 500, y: 0 }, { x: 500, y: 1000 }]),
      road('r2', [{ x: 0, y: 500 }, { x: 1000, y: 500 }]),
    ]
    const g = buildPlanarGraph(roads, [windowRing(1000)])
    const verts = degree4Vertices(g)
    expect(verts.length).toBe(1)
    expect(verts[0].x).toBeCloseTo(500, 0)
    expect(verts[0].y).toBeCloseTo(500, 0)
  })

  it('is deterministic', () => {
    const sizeM = coastalParams.size * 1000
    const terrain = sampleTerrain(coastalParams)
    const boundaries: Pt[][] = terrain.land.flatMap((poly) => poly.map((ring) => ring.map(([x, y]) => ({ x, y }))))
    const roads = [
      road('r1', [{ x: 0, y: sizeM / 2 }, { x: sizeM, y: sizeM / 2 }]),
      road('r2', [{ x: sizeM / 2, y: 0 }, { x: sizeM / 2, y: sizeM }]),
    ]
    const run = () => {
      const g = pruneDanglers(buildPlanarGraph(roads, boundaries))
      return { g, faces: facesOf(g) }
    }
    const a = run()
    const b = run()
    expect(a.g).toEqual(b.g)
    expect(a.faces).toEqual(b.faces)
  })

  it('isolated loop inside a square yields exactly two faces', () => {
    // a closed square road loop, entirely disconnected from the window boundary
    const loop = [{ x: 400, y: 400 }, { x: 600, y: 400 }, { x: 600, y: 600 }, { x: 400, y: 600 }]
    const roads = [road('loop', [...loop, loop[0]])]
    const g = buildPlanarGraph(roads, [windowRing(1000)])
    const faces = facesOf(g)
    expect(faces.length).toBe(2)
    // distinct faces (not the same loop returned twice, once reversed): the
    // window's own face (still the full 1,000,000 — the loop is a disjoint
    // component, so subtracting its hole is out of scope) and the loop's
    // small interior, both concentric so centroids alone can't tell them
    // apart — compare areas instead.
    const areas = faces.map((f) => Math.abs(ringArea(f))).sort((a, b) => a - b)
    expect(areas[0]).toBeCloseTo(40000, 0)
    expect(areas[1]).toBeCloseTo(1000000, 0)
  })

  it('disconnected stub does not add a face', () => {
    // a 2-point road touching nothing — fully isolated
    const roads = [road('stub', [{ x: 200, y: 200 }, { x: 250, y: 250 }])]
    const g = buildPlanarGraph(roads, [windowRing(1000)])
    const rawFaces = facesOf(g)
    expect(rawFaces.every((f) => Math.abs(ringArea(f)) > 1)).toBe(true) // no zero-area ring leaked
    const faces = facesOf(pruneDanglers(g))
    expect(faces.length).toBe(1)
  })

  it('clipFacesToLand keeps only the land footprint', () => {
    const sizeM = coastalParams.size * 1000
    const terrain = sampleTerrain(coastalParams)
    const g = buildPlanarGraph([], [windowRing(sizeM)])
    const faces = facesOf(g)
    const clipped = clipFacesToLand(faces, terrain)
    expect(clipped.length).toBeGreaterThan(0)
    for (const { poly, footprint } of clipped) {
      expect(Math.abs(ringArea(footprint))).toBeGreaterThan(0)
      for (const ring of [poly, footprint]) expect(ring[0]).not.toEqual(ring[ring.length - 1])
    }
  })
})

describe('dropOutAndBack', () => {
  const P = (...c: number[][]) => c.map(([x, y]) => ({ x, y }))
  it('drops a-b-a to a and a-b-c-b-a to a, keeps the rest of the line', () => {
    expect(dropOutAndBack(P([0, 0], [5, 0], [0, 0], [3, 4]))).toEqual(P([0, 0], [3, 4]))
    expect(dropOutAndBack(P([0, 50], [0, 0], [5, 0], [6, 1], [5, 0], [0, 0], [40, -30]))).toEqual(P([0, 50], [0, 0], [40, -30]))
    // a turn over 100 degrees on a leg under 15 m is cut at its base (S136 on S3017268931: 31 m out, 12 m back, 161 degrees)
    expect(dropOutAndBack(P([0, 0], [31, 8], [19, 9], [40, 40]))).toEqual(P([0, 0], [19, 9], [40, 40]))
    expect(dropOutAndBack(P([0, 0], [1, 0], [2, 1]))).toEqual(P([0, 0], [1, 0], [2, 1]))
  })
  it('bends a long-legged hairpin in two, on its legs and within 6 m of the corner, unless the corner is a junction', () => {
    const out = dropOutAndBack(P([0, 0], [100, 0], [-10, 40]))
    expect(out.length).toBe(4)
    for (let i = 2; i < out.length; i++) {
      const [a, b, c] = [out[i - 2], out[i - 1], out[i]]
      const t = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x)
      expect(Math.abs(Math.atan2(Math.sin(t), Math.cos(t)))).toBeLessThan((100 * Math.PI) / 180)
    }
    expect(out[1].y).toBeCloseTo(0) // on the first leg
    expect(100 - out[1].x).toBeLessThanOrEqual(6 + 1e-9)
    expect(Math.hypot(out[2].x - 100, out[2].y)).toBeLessThanOrEqual(6 + 1e-9)
    expect(dropOutAndBack(P([0, 0], [100, 0], [-10, 40]), new Set(['100,0']))).toEqual(P([0, 0], [100, 0], [-10, 40]))
  })
})
