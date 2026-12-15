import { ringArea, ringCentroid, type Pt } from '../geometry'
import type { SectorModel } from '../types'
import { slabDetails } from '../lots/zeilen'

/**
 * The sector generates past its window by OVERSCAN on every side and crops after, so the window edge is
 * no boundary: a road runs on out of the frame, a block crossing the edge is laid as the whole block
 * and shows cut by the frame (user 2026-12-08; neighbouring sectors fitting together is the metroplex's job).
 */
export const OVERSCAN = 200
const LABEL_M2 = 40_000

const shiftPts = <T>(v: T, d: number): T => {
  if (Array.isArray(v)) return v.map((e) => shiftPts(e, d)) as T
  if (v && typeof v === 'object') {
    const o = Object.fromEntries(Object.entries(v).map(([k, e]) => [k, shiftPts(e, d)])) as Record<string, unknown>
    if (typeof o.x === 'number' && typeof o.y === 'number') { o.x -= d; o.y -= d }
    return o as T
  }
  return v
}

/** every point ({x, y}) moved by -d on both axes; terrain rings ([x, y]) are not points, see `cropToWindow` */
export const shiftBy = shiftPts

const box = (pts: Pt[], m: number) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y) }
  return { x0: x0 - m, y0: y0 - m, x1: x1 + m, y1: y1 + m }
}
const hits = (pts: Pt[], s: number): boolean => { const b = box(pts, 0); return b.x1 >= 0 && b.y1 >= 0 && b.x0 <= s && b.y0 <= s }

/** the model generated on the window grown by `pad`, moved into window coordinates; a block (with its lots and buildings) or other ground wholly outside the window goes (by bounding box). A road off the window stays where it runs by an edge block. */
export function cropToWindow(m: SectorModel, sizeM: number, pad: number): SectorModel {
  const s = shiftBy(m, pad)
  const ring = (r: Array<[number, number]>) => r.map(([x, y]) => [x - pad, y - pad] as [number, number])
  const t = m.terrain, pts = (l: Pt[]) => l.map((p) => ({ x: p.x - pad, y: p.y - pad }))
  const terrain = {
    ...s.terrain, water: t.water.map((p) => p.map(ring)), land: t.land.map((p) => p.map(ring)),
    bodies: t.bodies.map((b) => ({ ...b, poly: b.poly.map(ring) })),
    reaches: t.reaches.map((r) => ({ ...r, centre: pts(r.centre) })),
    streams: t.streams.map((r) => ({ ...r, centre: pts(r.centre) })),
    shores: t.shores.map((r) => ({ ...r, line: pts(r.line) })),
  }
  const blocks = s.blocks.filter((b) => hits(b.footprint, sizeM))
  const blockIds = new Set(blocks.map((b) => b.id))
  // the shift moves a slab's edge by an ulp: an edge of 20 m times n then counts a stair fewer than the details laid for it, so a slab whose count differs is laid again on its final footprint
  const restair = (b: SectorModel['buildings'][number]) => {
    if (!b.details?.length || b.entrance === undefined || !(b.shape === 'A3' || b.shape === 'A24' || b.shape === 'A25')) return b
    const d = slabDetails(b.footprint, b.shape, b.entrance)
    return d.length === b.details.length ? b : { ...b, details: d }
  }
  const buildings = s.buildings.filter((b) => blockIds.has(b.blockId)).map(restair)
  const buildingIds = new Set(buildings.map((b) => b.id)), allIds = new Set(s.buildings.map((b) => b.id))
  // a label sits over the district's blocks in the window; one with less than LABEL_M2 of them shows none
  const inside = (p: Pt) => p.x >= 0 && p.y >= 0 && p.x <= sizeM && p.y <= sizeM
  // a road stays when it reaches into the window or runs by a block that does (the edge blocks read their setbacks from it); the highway stays whole (its stations are fractions of its length)
  const edge = blocks.filter((b) => !b.footprint.every((p) => p.x >= 0 && p.y >= 0 && p.x <= sizeM && p.y <= sizeM)).map((b) => box(b.footprint, 40)) // the setback reach and then some
  const kept = s.roads.filter((r) => { const q = box(r.points, 0); return r.class === 'highway' || hits(r.points, sizeM) || edge.some((e) => q.x1 >= e.x0 && q.x0 <= e.x1 && q.y1 >= e.y0 && q.y0 <= e.y1) })
  // a highway crossing names a road: one that went goes with it
  const roadBase = new Set(kept.map((r) => r.id.split('-')[0]))
  const roads = kept.map((r) => (r.crossings ? { ...r, crossings: r.crossings.filter((c) => roadBase.has(c.roadId.split('-')[0])) } : r))
  const districts = s.districts.filter((d) => hits(d.poly, sizeM) || blocks.some((b) => b.districtId === d.id)).map((d) => {
    let sx = 0, sy = 0, a = 0
    for (const b of blocks) {
      if (b.districtId !== d.id) continue
      const c = ringCentroid(b.footprint), w = Math.abs(ringArea(b.footprint))
      if (inside(c)) { sx += c.x * w; sy += c.y * w; a += w }
    }
    return a < LABEL_M2 ? { ...d, offMap: true as const } : { ...d, labelAt: { x: sx / a, y: sy / a } }
  })
  return {
    ...s, terrain, blocks, buildings, districts, roads,
    lots: s.lots.filter((l) => blockIds.has(l.blockId)),
    // a landmark's POI names no building: it stays with a kept landmark even where the centre lies just off the window (S2268 LMK27, v19), else it stays by position
    pois: s.pois.filter((p) => buildingIds.has(p.buildingId) || (!allIds.has(p.buildingId) && (hits([p.at], sizeM) || s.landmarks.some((l) => blockIds.has(l.blockId) && l.kind === p.type && l.name === p.name)))),
    piers: s.piers.filter((p) => hits(p.points, sizeM)),
    compounds: s.compounds.filter((c) => blockIds.has(c.blockId)),
    landmarks: s.landmarks.filter((l) => blockIds.has(l.blockId)),
    arcologies: s.arcologies.filter((a) => hits(a.footprint, sizeM)),
    megablocks: s.megablocks.filter((k) => hits(k.footprint.length ? k.footprint : k.core, sizeM)),
    parks: s.parks.filter((p) => hits(p.ring, sizeM)),
  }
}
