import { intersection, union } from '../clip'
import { pointInRings, ringArea, ringCentroid, type Pt } from '../geometry'
import { clipSegmentToRing } from '../streets/lots'
import { distToPolyline } from '../geometry'
import type { Arcology, Block, District, Road } from '../types'
import * as trig from '../math'

/** R38/R47: district and park grounds claim their blocks and clear their streets (between `toBlocks` and `markWetSpans`) */

const REACH = 200, HALF = 0.5, MIN_RUN = 30, SNAP = 2
const ring = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
const dist = (a: Pt, b: Pt) => trig.hypot(b.x - a.x, b.y - a.y)
const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

/** a ring without its needles: a vertex (or a near-duplicate of the one before it) where the ring runs out and back within NEEDLE_M of itself goes, until none is left */
const NEEDLE_M = 0.01
function dropNeedles(r0: Pt[]): Pt[] {
  const r = r0.slice()
  for (let i = 0, quiet = 0; r.length > 3 && quiet < r.length; i = (i + 1) % r.length) {
    const a = r[(i + r.length - 1) % r.length], b = r[i], c = r[(i + 1) % r.length], ux = b.x - a.x, uy = b.y - a.y, l = dist(a, b)
    const back = ux * (c.x - b.x) + uy * (c.y - b.y) < 0 && Math.abs(ux * (c.y - a.y) - uy * (c.x - a.x)) / (l || 1) < NEEDLE_M // c lies back along ab
    if (l < NEEDLE_M || back) { r.splice(i, 1); i = Math.max(-1, i - 2); quiet = 0 } else quiet++
  }
  return r
}

/** the point of `ring` nearest `p` */
function nearestOnRing(p: Pt, ring: Pt[]): Pt {
  let best = ring[0], bd = Infinity
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy
    const t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)) : 0, q = lerp(a, b, t)
    if (dist(p, q) < bd) { best = q; bd = dist(p, q) }
  }
  return best
}

/** the pieces of a street outside `ground` (cut exactly at its edge) and the length inside; a run lying along the edge (both ends and middle within 0.5 m) counts as outside */
function outsideRuns(pts: Pt[], ground: Pt[]): { runs: Pt[][]; inside: number } {
  const edge = [...ground, ground[0]], runs: Pt[][] = []
  let inside = 0
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], l = dist(a, b)
    if (!l) continue
    const ins = clipSegmentToRing(a, b, ground).filter(([p, q]) => Math.max(distToPolyline(p, edge), distToPolyline(lerp(p, q, 0.5), edge), distToPolyline(q, edge)) > HALF)
    const ts = ins.map(([p, q]) => [dist(a, p) / l, dist(a, q) / l]).sort((x, y) => x[0] - y[0])
    inside += ts.reduce((t, [t0, t1]) => t + (t1 - t0) * l, 0)
    let at = 0
    for (const [t0, t1] of [...ts, [1, 1]]) {
      if (t0 - at > 1e-9) {
        const p = lerp(a, b, at), q = lerp(a, b, t0), last = runs[runs.length - 1]
        if (last && dist(last[last.length - 1], p) < 1e-6) last.push(q)
        else runs.push([p, q])
      }
      at = Math.max(at, t1)
    }
  }
  return { runs, inside }
}

/**
 * the ground of a `district` arcology: every block of the district holding the centre with its centroid within r + 200 m, merged (largest ring, no holes);
 * streets at least half inside go, crossing ones keep their outside runs (ids `<id>-g<k>`, runs under 30 m dropped). No block in reach: the ground is round.
 */
export function claimGround(a: Arcology, blocks: Block[], districts: District[], streets: Road[]): { arcology: Arcology; blocks: Block[]; streets: Road[] } {
  const fallback = { arcology: { ...a, ground: 'round' as const, groundFallback: true as const }, blocks, streets }
  if (a.ground !== 'district' && a.ground !== 'park') return { arcology: a, blocks, streets }
  const home = districts.find((d) => pointInRings(a.center, [d.poly]))
  if (!home) return fallback
  const own = blocks.filter((b) => b.districtId === home.id)
  const near = own.filter((b) => dist(ringCentroid(b.footprint), a.center) <= a.radius + REACH)
  if (!near.length) return fallback
  const merged = union([ring(near[0].footprint)], ...near.slice(1).map((b) => [ring(b.footprint)] as [number, number][][]))
  const rings = merged.map((pg) => pg[0].slice(0, -1).map(([x, y]) => ({ x, y }))).sort((p, q) => Math.abs(ringArea(q)) - Math.abs(ringArea(p)))
  // the union can keep a zero-width slit where two blocks meet along a street (seed 382792872): a street along it would count as outside the ground
  const ground = rings[0] && dropNeedles(ringArea(rings[0]) < 0 ? [...rings[0]].reverse() : rings[0])
  if (!ground || !pointInRings(a.center, [ground])) return fallback
  // a concave block's centroid may lie outside its own ring (seed 992816913 B5301): a block lying mostly in the ground is claimed too; a near block outside the kept ring stays
  const inGround = (b: Block) => intersection([ring(b.footprint)], [ring(ground)]).reduce((t, pg) => t + Math.abs(ringArea(pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0) >= 0.5 * Math.abs(ringArea(b.footprint))
  const claimed = own.filter((b) => pointInRings(ringCentroid(b.footprint), [ground]) || inGround(b))
  if (!claimed.length) return fallback
  const first = claimed.map((b) => b.id).sort()[0], gone = new Set(claimed.map((b) => b.id))
  const out: Block[] = []
  for (const b of blocks) {
    if (b.id === first) out.push({ ...b, poly: ground, footprint: ground, style: 'arcology', alleys: [], flags: { ...b.flags, arcology: a.id } })
    else if (!gone.has(b.id)) out.push(b)
  }
  // a boundary street's end can lie up to the 2 m R1 budget inside the simplified footprint: it ends on the edge instead (T19/T31: no street point deeper than 1 m)
  const snap = (r: Road): Road => (r.points.some((p) => pointInRings(p, [ground]) && distToPolyline(p, [...ground, ground[0]]) <= SNAP)
    ? { ...r, points: r.points.map((p) => (pointInRings(p, [ground]) && distToPolyline(p, [...ground, ground[0]]) <= SNAP ? nearestOnRing(p, ground) : p)) } : r)
  const rest = streets.map(snap).flatMap((s): Road[] => {
    const { runs, inside } = outsideRuns(s.points, ground)
    if (!inside && runs.length === 1 && runs[0].length === s.points.length) return [s]
    const len = inside + runs.reduce((t, r) => t + r.slice(1).reduce((u, p, i) => u + dist(r[i], p), 0), 0)
    if (inside >= 0.5 * len) return []
    return runs.filter((r) => r.slice(1).reduce((u, p, i) => u + dist(r[i], p), 0) >= MIN_RUN).map((points, k) => ({ ...s, id: `${s.id}-g${k + 1}`, points }))
  })
  return { arcology: { ...a, plaza: ground }, blocks: out, streets: rest }
}
