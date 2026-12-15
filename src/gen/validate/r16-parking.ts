import { pointInRings, ringCentroid, distToPolyline, type Pt } from '../geometry'
import { fitBox, holds } from '../lots/fitbox'
import { nearFacade } from '../lots/measure'
import { SETBACK } from '../lots/setback'
import type { Lot, ParkingLayout } from '../types'
import { netOf } from './net'
import { mid } from './poly'
import type { Rule, Violation } from './types'

/** an entry mouth sits on the street edge: its midpoint within this of the edge (m); the fit box snaps to a 1 m grid */
const ENTRY_TOL_M = 1.25
/** the street edge lies a setback off the centreline, more where a ramp or the sunken highway clears the block (m): the centreline reach is the widest setback plus the entry tolerance and the 2 m outline simplification */
const STREET_REACH_M = SETBACK.sunken + ENTRY_TOL_M + 2
/** a drive lot's outline carries the mouths opening on it (m) */
const DRIVE_TOL_M = 0.5
/** stall length along a bay (m) */
const STALL_M = 2.5
/** bay and lot sizes (m): a single row of 4 stalls is 10 x 11, a double module 13 x 16; 2 mm of clipper grid slack */
const ONE_ROW = [10, 11], MODULE = [13, 16], GRID_SLACK_M = 0.002
/** edge-parallel and entrance-distance tolerances of a lot beside its building (m): one served building, two */
const FACADE_ONE_M = 2.05, FACADE_TWO_M = 3.05
const FACADE_STYLES = new Set(['zeilen', 'officepark'])

const drawn = (l: ParkingLayout) => l.bays.reduce((t, b) => t + Math.round(Math.hypot(b[1].x - b[0].x, b[1].y - b[0].y) / STALL_M), 0)
const longest = (r: Pt[]): [Pt, Pt] => {
  let best: [Pt, Pt] = [r[0], r[1]], bl = 0
  r.forEach((a, i) => { const b = r[(i + 1) % r.length], l = Math.hypot(b.x - a.x, b.y - a.y); if (l > bl) { bl = l; best = [a, b] } })
  return best
}
/** one bay strip: every bay on the first one's aisle edge, on the same side */
const oneRow = (bs: Pt[][]): boolean => {
  if (!bs.length) return true
  const [a, b, , d] = bs[0], l = Math.hypot(b.x - a.x, b.y - a.y) || 1
  const off = (p: Pt) => Math.abs(((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / l)
  return bs.every(([p, q, , r]) => off(p) < 0.05 && off(q) < 0.05 && (r.x - p.x) * (d.x - a.x) + (r.y - p.y) * (d.y - a.y) > 0)
}

/** R16: stalls are counted as drawn, every lot has an entry, underground blocks draw no lot, a zeilen lot sits at its building's entrance */
export const r16Parking: Rule = {
  id: 'R16',
  severity: 'error',
  check(m) {
    const out: Violation[] = []
    const v = (at: Pt, ids: string[], msg: string, severity: Violation['severity'] = 'error') => out.push({ rule: 'R16', severity, at, ids, msg })
    const parked = m.lots.filter((l): l is Lot & { layout: ParkingLayout } => !!l.layout && l.poly.length > 2)
    if (!parked.length) return out
    const net = netOf(m), S = m.meta.sizeM
    const style = new Map(m.blocks.map((b) => [b.id, b.style])), byBlock = new Map<string, Lot[]>()
    for (const l of m.lots) byBlock.set(l.blockId, [...(byBlock.get(l.blockId) ?? []), l])
    const onOutline = (p: Pt, ring: Pt[]) => distToPolyline(p, [...ring, ring[0]]) <= DRIVE_TOL_M
    const streetEntry = (e: Pt[]) => e.some((p, i) => !!net.near(mid(p, e[(i + 1) % e.length]), STREET_REACH_M))
    const edgeEntry = (e: Pt[]) => [(p: Pt) => p.x, (p: Pt) => p.y, (p: Pt) => S - p.x, (p: Pt) => S - p.y].some((f) => e.filter((p) => f(p) <= 1e-6).length >= 2)
    const entryOk = (e: Pt[], l: Lot) => streetEntry(e) || edgeEntry(e)
      || (byBlock.get(l.blockId) ?? []).some((y) => (y.kind === 'plaza' && y.layout?.kind === 'driveway' || y.kind === 'yard') && e.some((p, i) => onOutline(mid(p, e[(i + 1) % e.length]), y.poly)))
    const landmarkBlocks = new Map<string, typeof m.landmarks>()
    for (const k of m.landmarks) landmarkBlocks.set(k.blockId, [...(landmarkBlocks.get(k.blockId) ?? []), k])
    const onLandmark = (l: Lot) => (landmarkBlocks.get(l.blockId) ?? []).some((k) => pointInRings(ringCentroid(l.poly), [k.ground]) || l.layout?.kind === 'driveway')
    for (const l of parked) {
      const { layout } = l, st = style.get(l.blockId)
      if (layout.kind === 'lot' || layout.kind === 'driveway') {
        if (layout.stalls !== drawn(layout)) v(l.poly[0], [l.id], `lot ${l.id} counts ${layout.stalls} stalls and draws ${drawn(layout)}`)
        else if (layout.kind === 'lot') {
          const [w, d] = oneRow(layout.bays) ? ONE_ROW : MODULE
          if (!holds(fitBox(l.poly, longest(l.poly)), w - GRID_SLACK_M, d - GRID_SLACK_M)) v(l.poly[0], [l.id], `lot ${l.id} is smaller than one parking module`)
        }
      }
      if (!['zeilen', 'officepark'].includes(st ?? '') && !(layout.kind === 'driveway' && !layout.entries.length && st === 'arcology') && !layout.entries.some((e) => entryOk(e, l)))
        v(l.poly[0], [l.id], `lot ${l.id} has no entry on a street edge or its drive`, 'warn')
    }
    // an underground block draws no lot, except a pooled garage block, a zeilen block and a landmark's own lots
    const withLot = new Set(parked.filter((l) => !onLandmark(l)).map((l) => l.blockId)), pooled = new Set(m.buildings.filter((b) => b.parking === 'garage').map((b) => b.blockId))
    for (const b of m.buildings)
      if (b.parking === 'underground' && withLot.has(b.blockId) && !pooled.has(b.blockId) && style.get(b.blockId) !== 'zeilen') v(b.footprint[0], [b.id, b.blockId], `building ${b.id} parks underground and its block draws a lot`)
    const bld = new Map(m.buildings.map((b) => [b.id, b]))
    for (const l of parked) {
      if (l.kind !== 'parking' || !FACADE_STYLES.has(style.get(l.blockId) ?? '')) continue
      for (const id of l.layout.servesIds) {
        const b = bld.get(id)
        if (b && !nearFacade(l.poly, b, l.layout.servesIds.length === 2 ? FACADE_TWO_M : FACADE_ONE_M)) v(l.poly[0], [l.id, id], `lot ${l.id} is not at the entrance of ${id}`, 'warn')
      }
    }
    return out
  },
}
