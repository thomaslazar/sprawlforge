import { ringArea } from '../geometry'
import type { Rule, Violation } from './types'

/** the window's water (sea, estuary, river, lake, canal, basin) is at most this share of it */
const MAX_WATER = 0.5
/** a lake under this (m2) is a pond: noLakes allows it */
const LAKE_M2 = 20000

/** R15: the window holds the water its resolved tags ask for (1 % of rolls miss by design: the window search drops a constraint) */
export const r15Tags: Rule = {
  id: 'R15',
  severity: 'warn',
  check(m) {
    const t = m.terrain, out: Violation[] = []
    const v = (msg: string) => out.push({ rule: 'R15', severity: 'warn', at: { x: 0, y: 0 }, ids: [], msg })
    const kinds = new Set(t.bodies.map((b) => b.kind))
    const water = t.water.reduce((s, poly) => s + poly.reduce((a, r, i) => a + (i ? -1 : 1) * Math.abs(ringArea(r.map(([x, y]) => ({ x, y })))), 0), 0)
    if (water > MAX_WATER * m.meta.sizeM ** 2) v('water covers more than half of the window')
    const sea = kinds.has('sea') || kinds.has('estuary')
    if (t.landform === 'inland' && sea) v('inland tag but the window holds the sea')
    if (t.landform !== 'inland' && !sea) v(`${t.landform} tag but the window holds no sea`)
    const river = kinds.has('river') || kinds.has('estuary') || t.reaches.length > 0
    if (t.river && !river) v('river tag but the window holds no river')
    if (!t.river && kinds.has('river')) v('no river tag but the window holds a river')
    const lake = t.bodies.some((b) => b.kind === 'lake' && Math.abs(ringArea(b.poly[0].map(([x, y]) => ({ x, y })))) > LAKE_M2)
    if (t.lakes && !kinds.has('lake')) v('lakes tag but the window holds no lake')
    if (!t.lakes && !(t.islands && t.landform === 'inland') && lake) v('no lakes tag but the window holds a lake')
    return out
  },
}
