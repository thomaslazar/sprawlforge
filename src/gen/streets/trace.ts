import { angleGapLines, bboxOf, inWindow, onWindowEdge, PARALLEL_ANGLE, pointAtT, pointInRings, polylineLength, segHit, segmentsIntersect, simplifyPolyline, type Pt } from '../geometry'
import type { Rng } from '../rng'
import { RING_ID_PREFIX } from '../landmarks/place'
import { confluences, crossesReach, wideReaches } from '../hydro/reaches'
import { highwayBlocksDeck, inWater, nearWater } from '../sector/bridges'
import type { ReachSlice, Road, RoadClass, Terrain } from '../types'
import { shoreTangent, type RoadField } from './field'
import { crossingGuard, HOOK_MIN_WALK, joinCurve, JOIN_AHEAD } from './join'
import { smoothBends } from './smooth'
import * as trig from '../math'

export const FRONTAGE_ID_PREFIX = 'F'

export interface Seed {
  at: Pt
  dir?: Pt
  crossWater?: boolean
  /** overrides the caller's axis for this seed only (river/highway crossings: 'minor') */
  axis?: 'major' | 'minor'
  /** overrides the station width for this seed's crossWater band (see crossingSeeds) */
  corridorWidth?: number
  /** trace along dir only (a spoke leaves its ring outward; inward is the plaza) */
  oneWay?: boolean
}

export interface TraceOpts {
  separation: number
  step: number
  maxSteps: number
  minLength: number
  /** 0..1 separation jitter, 0..1 per-1000m decay probability — both 0 for planned */
  jitter: number
  decay: number
  /** radians per step, default π (no clamp) */
  maxTurn?: number
  /** arterials only: continue across a narrow river corridor as a bridge instead of stopping at the bank */
  bridgeRivers?: boolean
  /** simple polygons (arcology plazas, megablock cores) no streamline may enter */
  obstacles?: Pt[][]
  /** stop where the field direction flips (default: only when maxTurn is unset) */
  stopAtSingularity?: boolean
  /** fillet radius (m) for polyline bends sharper than 15° */
  smoothRadius?: number
  /** arterials: water this far (m) ahead that is no bridgeable river bends the road along the shore (undefined = no steer) */
  shoreLookahead?: number
  /** highway only: a river ahead counts as bridgeable only if its span there is <= deckMax; 0 after the one bridge */
  deckMax?: number
  /** highway only: once steering, keep the shore heading until the field's ray is dry this far (m) or meets a river a deck can span */
  steerHold?: number
}

/** share of walkers that dock: they walk straight on and stop at the bank */
export const DOCK_CHANCE = 0.15
/** net heading change (rad) since the first steered step after which the steer gives up */
export const SHORE_MAX_TURN = Math.PI
const RIVER_STEER_SLACK = 60

export const MAJOR: TraceOpts = { separation: 400, step: 10, maxSteps: 600, minLength: 60, jitter: 0, decay: 0, bridgeRivers: true, maxTurn: (15 * Math.PI) / 180, stopAtSingularity: true, smoothRadius: 60, shoreLookahead: 60 }
export const MINOR: TraceOpts = { separation: 100, step: 10, maxSteps: 200, minLength: 60, jitter: 0.4, decay: 0.2, smoothRadius: 25 }

// highway > arterial > street > ramp
const CLASS_RANK: Record<RoadClass, number> = { highway: 3, arterial: 2, street: 1, ramp: 0 }
// a streamline's own rank is implied by the axis it walks: MAJOR/major traces
// are arterial-grade, MINOR/minor traces are street-grade. Both callers of
// traceStreamline (traceLayer here, the highway tracer in task 5) only ever
// snap against roads already in the index at that pipeline stage — the
// highway is traced before anything is indexed, so its own rank never
// matters — so this is equivalent to threading a `cls` through and shorter.
const ownRankFor = (axis: 'major' | 'minor'): number => CLASS_RANK[axis === 'major' ? 'arterial' : 'street']

const clamp = (lo: number, hi: number, v: number) => Math.max(lo, Math.min(hi, v))

function normalize(v: Pt): Pt {
  const len = trig.hypot(v.x, v.y) || 1
  return { x: v.x / len, y: v.y / len }
}

/** flip v to whichever sign of the (sign-ambiguous) line field is closer to ref */
function towards(v: Pt, ref: Pt): Pt {
  return v.x * ref.x + v.y * ref.y < 0 ? { x: -v.x, y: -v.y } : v
}

interface Seg { id: string; cls: RoadClass; a: Pt; b: Pt; arc: number; total: number; x0: number; x1: number; y0: number; y1: number }

/** a segment whose bbox is further than this beyond the query radius can't be a hit; the slack only covers float rounding */
const BBOX_SLACK = 1e-6

/** a nearestMatching hit; `edge` = arc distance (m) from the hit point to the nearer end of its road */
export interface MatchHit { id: string; at: Pt; dist: number; segAngle: number; cls: RoadClass; edge: number; arcAtFoot: number }

/** uniform grid hash of road segments; nearest() scans only the cells within radius */
export class RoadIndex {
  private cellSize: number
  private cells = new Map<number, Seg[]>()
  /** road id -> keys of the buckets holding its segments, so remove() touches only those */
  private keysById = new Map<string, Set<number>>()
  private pointsById = new Map<string, Pt[]>()

  constructor(cellSize: number) {
    this.cellSize = cellSize
  }

  add(id: string, points: Pt[], cls: RoadClass): void {
    const total = polylineLength(points)
    this.pointsById.set(id, points)
    let keys = this.keysById.get(id)
    if (!keys) { keys = new Set(); this.keysById.set(id, keys) }
    let arc = 0
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i]
      const seg: Seg = {
        id, cls, a, b, arc, total,
        x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y),
      }
      arc += trig.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
      const cx0 = Math.floor(Math.min(seg.a.x, seg.b.x) / this.cellSize)
      const cx1 = Math.floor(Math.max(seg.a.x, seg.b.x) / this.cellSize)
      const cy0 = Math.floor(Math.min(seg.a.y, seg.b.y) / this.cellSize)
      const cy1 = Math.floor(Math.max(seg.a.y, seg.b.y) / this.cellSize)
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          const key = cx * 100003 + cy
          let bucket = this.cells.get(key)
          if (!bucket) { bucket = []; this.cells.set(key, bucket) }
          bucket.push(seg)
          keys.add(key)
        }
      }
    }
  }

  remove(id: string): void {
    const keys = this.keysById.get(id)
    if (!keys) return
    for (const k of keys) this.cells.set(k, this.cells.get(k)!.filter((seg) => seg.id !== id))
    this.keysById.delete(id)
    this.pointsById.delete(id)
  }

  has(id: string): boolean {
    return this.keysById.has(id)
  }

  /** add the id of every road with a segment within `reach` m of segment a-b (sampled every 4 m, so the query radius is padded by 2 m) */
  markNear(a: Pt, b: Pt, reach: number, out: Set<string>): void {
    const visit = (seg: Seg) => { out.add(seg.id) }
    const n = Math.max(1, Math.ceil(trig.hypot(b.x - a.x, b.y - a.y) / 4))
    for (let k = 0; k <= n; k++) this.forEachInRadius({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n }, reach + 2, visit)
  }

  forEachInRadius(p: Pt, radius: number, visit: (seg: Seg, pt: Pt, d: number, edge: number, arcAtFoot: number) => void): void {
    const cx0 = Math.floor((p.x - radius) / this.cellSize)
    const cx1 = Math.floor((p.x + radius) / this.cellSize)
    const cy0 = Math.floor((p.y - radius) / this.cellSize)
    const cy1 = Math.floor((p.y + radius) / this.cellSize)
    const lim = radius + BBOX_SLACK
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const bucket = this.cells.get(cx * 100003 + cy)
        if (!bucket) continue
        for (let i = 0; i < bucket.length; i++) {
          const seg = bucket[i]
          if (p.x < seg.x0 - lim || p.x > seg.x1 + lim || p.y < seg.y0 - lim || p.y > seg.y1 + lim) continue
          // nearest point on the segment; only allocate the point for hits
          const abx = seg.b.x - seg.a.x
          const aby = seg.b.y - seg.a.y
          const len2 = abx * abx + aby * aby || 1
          const t = clamp(0, 1, ((p.x - seg.a.x) * abx + (p.y - seg.a.y) * aby) / len2)
          const qx = seg.a.x + t * abx
          const qy = seg.a.y + t * aby
          const d = trig.hypot(p.x - qx, p.y - qy)
          if (d <= radius) {
            const at = seg.arc + t * Math.sqrt(len2)
            visit(seg, { x: qx, y: qy }, d, Math.min(at, seg.total - at), at)
          }
        }
      }
    }
  }

  nearest(
    p: Pt, radius: number, filter?: (cls: RoadClass) => boolean,
  ): { id: string; at: Pt; dist: number; segAngle: number; edge: number } | null {
    // same scan as forEachInRadius, inlined so a hit is only allocated when it becomes the best (and no closure per call)
    let best: { id: string; at: Pt; dist: number; segAngle: number; edge: number } | null = null
    let bestD = Infinity
    const cx0 = Math.floor((p.x - radius) / this.cellSize)
    const cx1 = Math.floor((p.x + radius) / this.cellSize)
    const cy0 = Math.floor((p.y - radius) / this.cellSize)
    const cy1 = Math.floor((p.y + radius) / this.cellSize)
    const lim = radius + BBOX_SLACK
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const bucket = this.cells.get(cx * 100003 + cy)
        if (!bucket) continue
        for (let i = 0; i < bucket.length; i++) {
          const seg = bucket[i]
          if (p.x < seg.x0 - lim || p.x > seg.x1 + lim || p.y < seg.y0 - lim || p.y > seg.y1 + lim) continue
          if (filter && !filter(seg.cls)) continue
          const abx = seg.b.x - seg.a.x
          const aby = seg.b.y - seg.a.y
          const len2 = abx * abx + aby * aby || 1
          const t = clamp(0, 1, ((p.x - seg.a.x) * abx + (p.y - seg.a.y) * aby) / len2)
          const qx = seg.a.x + t * abx
          const qy = seg.a.y + t * aby
          const d = trig.hypot(p.x - qx, p.y - qy)
          if (d <= radius && d < bestD) {
            const at = seg.arc + t * Math.sqrt(len2)
            bestD = d
            best = { id: seg.id, at: { x: qx, y: qy }, dist: d, segAngle: trig.atan2(seg.b.y - seg.a.y, seg.b.x - seg.a.x), edge: Math.min(at, seg.total - at) }
          }
        }
      }
    }
    return best
  }

  /**
   * Nearest segment within radius that ALSO satisfies `test` (given its id,
   * distance and direction) — unlike `nearest`, a closer segment that fails
   * `test` doesn't hide a farther one that passes it. Needed for rule 4
   * (parallel-road stop): a genuinely near-parallel neighbor can sit farther
   * away than some closer, merely-crossing road, and `nearest`'s "closest
   * point wins outright" would silently mask the one that actually matters.
   */
  nearestMatching(
    p: Pt, radius: number, test: (hit: MatchHit) => boolean,
  ): MatchHit | null {
    let best: MatchHit | null = null
    this.forEachInRadius(p, radius, (seg, pt, d, edge, arcAtFoot) => {
      const segAngle = trig.atan2(seg.b.y - seg.a.y, seg.b.x - seg.a.x)
      const hit = { id: seg.id, at: pt, dist: d, segAngle, cls: seg.cls, edge, arcAtFoot }
      if (!test(hit)) return
      if (!best || d < best.dist) best = hit
    })
    return best
  }

  /** true when segment a-b crosses or touches an indexed segment passing `test` */
  segmentCrosses(a: Pt, b: Pt, test: (id: string, cls: RoadClass) => boolean): boolean {
    let hit = false
    // a segment meeting a-b has a point within half its length of the midpoint
    this.forEachInRadius({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, trig.hypot(b.x - a.x, b.y - a.y) / 2, (seg) => {
      if (!hit && test(seg.id, seg.cls) && segmentsIntersect(a, b, seg.a, seg.b)) hit = true
    })
    return hit
  }

  /** the first indexed segment passing `test` that segment a-b crosses (nearest to a): road id, crossing point, segment angle */
  firstCrossing(a: Pt, b: Pt, test: (id: string, cls: RoadClass) => boolean): { id: string; at: Pt; segAngle: number } | null {
    let best: { id: string; at: Pt; segAngle: number } | null = null, bestT = Infinity
    this.forEachInRadius({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, trig.hypot(b.x - a.x, b.y - a.y) / 2, (seg) => {
      if (!test(seg.id, seg.cls)) return
      const t = segHit(a, b, seg.a, seg.b)
      if (t === null || t >= bestT) return
      bestT = t
      best = { id: seg.id, at: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, segAngle: trig.atan2(seg.b.y - seg.a.y, seg.b.x - seg.a.x) }
    })
    return best
  }

  /** the point `arc` m along the hit road from the foot (+ toward the segment's b end), clamped to the road's ends, and the road's unit direction there */
  pointAlong(hit: MatchHit, arc: number): { at: Pt; tangent: Pt } {
    const pts = this.pointsById.get(hit.id)!
    const len = polylineLength(pts)
    const t = clamp(0, 1, (hit.arcAtFoot + arc) / len)
    const a = pointAtT(pts, Math.max(0, t - 1 / len)), b = pointAtT(pts, Math.min(1, t + 1 / len))
    return { at: pointAtT(pts, t), tangent: normalize({ x: b.x - a.x, y: b.y - a.y }) }
  }
}

function fieldDirAt(field: RoadField, axis: 'major' | 'minor', p: Pt, ref: Pt): Pt {
  const s = field.sample(p)
  return towards(axis === 'major' ? s.major : s.minor, ref)
}

/** RK4 through the (sign-resolved) direction field; returns a unit direction */
function rk4Dir(field: RoadField, axis: 'major' | 'minor', p: Pt, prevDir: Pt, step: number): Pt {
  const k1 = fieldDirAt(field, axis, p, prevDir)
  const k2 = fieldDirAt(field, axis, { x: p.x + (step / 2) * k1.x, y: p.y + (step / 2) * k1.y }, k1)
  const k3 = fieldDirAt(field, axis, { x: p.x + (step / 2) * k2.x, y: p.y + (step / 2) * k2.y }, k2)
  const k4 = fieldDirAt(field, axis, { x: p.x + step * k3.x, y: p.y + step * k3.y }, k3)
  return normalize({ x: k1.x + 2 * k2.x + 2 * k3.x + k4.x, y: k1.y + 2 * k2.y + 2 * k3.y + k4.y })
}

/** clamp the turn from prevDir to rawDir to at most maxTurn radians */
function clampTurn(prevDir: Pt, rawDir: Pt, maxTurn: number): Pt {
  const prevA = trig.atan2(prevDir.y, prevDir.x)
  const rawA = trig.atan2(rawDir.y, rawDir.x)
  const diff = trig.atan2(trig.sin(rawA - prevA), trig.cos(rawA - prevA))
  const a = prevA + clamp(-maxTurn, maxTurn, diff)
  return { x: trig.cos(a), y: trig.sin(a) }
}


export interface ReachHit { slice: ReachSlice; at: Pt; dist: number; /** full width interpolated at `at` */ widthM: number; /** unit flow direction at `at` */ tangent: Pt }

/** the reach centre nearest to p, with the width and tangent there; null with no reach in the window */
export function nearestReach(terrain: Terrain, p: Pt): ReachHit | null {
  let best: ReachHit | null = null
  for (const slice of wideReaches(terrain)) {
    const c = slice.centre
    for (let i = 0; i < c.length - 1; i++) {
      const a = c[i], b = c[i + 1]
      const abx = b.x - a.x, aby = b.y - a.y
      const len2 = abx * abx + aby * aby || 1
      const f = clamp(0, 1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2)
      const at = { x: a.x + f * abx, y: a.y + f * aby }
      const dist = trig.hypot(p.x - at.x, p.y - at.y)
      if (best && dist >= best.dist) continue
      const l = trig.hypot(abx, aby) || 1
      best = { slice, at, dist, widthM: slice.widthM[i] + (slice.widthM[i + 1] - slice.widthM[i]) * f, tangent: { x: abx / l, y: aby / l } }
    }
  }
  return best
}


/**
 * a crossWater seed may wet-cross the river corridor only; sea/lake still
 * stop it. `corridorWidth` (from a Seed measured by crossingSeeds)
 * overrides the station width — the actual carved channel varies
 * past it at any given point (see crossingSeeds).
 */
function inRiverBand(terrain: Terrain, p: Pt, margin: number, corridorWidth?: number): boolean {
  const hit = nearestReach(terrain, p)
  return !!hit && hit.dist <= (corridorWidth ?? hit.widthM) + margin
}

/** water at q is a river the walker may bridge, so it is not steered around */
function riverAhead(terrain: Terrain, q: Pt, deckMax: number | undefined): boolean {
  return inRiverBand(terrain, q, RIVER_STEER_SLACK) && (deckMax === undefined || riverSpanAt(terrain, q) <= deckMax)
}

/** the first wet point along p + v*d (d in steps, up to reach), or null: the window edge ends the ray */
function firstWet(terrain: Terrain, p: Pt, v: Pt, reach: number, step: number, sizeM: number): Pt | null {
  for (let d = step; d <= reach; d += step) {
    const q = { x: p.x + v.x * d, y: p.y + v.y * d }
    if (!inWindow(q, sizeM)) return null
    if (inWater(terrain, q)) return q
  }
  return null
}

/** unit tangent of the polyline segment nearest to p */
export function courseTangentAt(line: Pt[], p: Pt): Pt {
  let best = Infinity
  let tangent: Pt = { x: 0, y: 1 }
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i]
    const b = line[i + 1]
    const abx = b.x - a.x
    const aby = b.y - a.y
    const len2 = abx * abx + aby * aby || 1
    const f = clamp(0, 1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2)
    const d = trig.hypot(p.x - (a.x + f * abx), p.y - (a.y + f * aby))
    if (d < best) { best = d; const l = trig.hypot(abx, aby) || 1; tangent = { x: abx / l, y: aby / l } }
  }
  return tangent
}

/** wet length through q along the course normal at q, both ways; Infinity with no river or when a side is still wet at the full reach */
export function riverSpanAt(terrain: Terrain, q: Pt): number {
  const hit = nearestReach(terrain, q)
  if (!hit) return Infinity
  const t = hit.tangent
  let span = 0
  for (const sign of [1, -1]) {
    let d = CROSSING_SAMPLE_STEP
    for (; d <= CROSSING_MAX_REACH; d += CROSSING_SAMPLE_STEP) {
      if (!inWater(terrain, { x: q.x - sign * t.y * d, y: q.y + sign * t.x * d })) break
    }
    if (d > CROSSING_MAX_REACH) return Infinity
    span += d - CROSSING_SAMPLE_STEP
  }
  return span
}

function clampToWindow(p: Pt, sizeM: number): Pt {
  return { x: clamp(0, sizeM, p.x), y: clamp(0, sizeM, p.y) }
}

const CROSSING_MAX_REACH = 450
/** generous band used only to choose the upstream sign at a mouth */
const RIVER_SIGN_SLACK = 450
/** a river deck may land on an arterial this far (m) past the far bank, crossing it at DECK_LANDING_ANGLE or more */
const DECK_LANDING = 120
const DECK_LANDING_ANGLE = Math.PI / 4
const CROSSING_SAMPLE_STEP = 10
/** a raw direction flip beyond this between two steps is a field singularity: stop, never clamp (a clamped hairpin is a U-loop) */
const SINGULARITY_TURN = (60 * Math.PI) / 180
/** a street may end on a near-parallel road only broadside and after a real run (a stub right beside its parent is a wedge) */
const JOIN_MIN_ANGLE = (60 * Math.PI) / 180
/** an arterial joins a near-parallel road only when heading into it at least this steeply: a parallel neighbour (planned grid) is not converging */
const JOIN_CONVERGE = (5 * Math.PI) / 180
/** an arterial with both ends on the same road is a crescent when shorter than this many separations: dropped */
const CRESCENT_MAX = 3

/** how steeply (sine of the angle) a walker at p heading dir closes on the hit road's line: <= 0 parallel or leaving */
function approach(hit: MatchHit, p: Pt, dir: Pt): number {
  let nx = -trig.sin(hit.segAngle), ny = trig.cos(hit.segAngle)
  if (nx * (p.x - hit.at.x) + ny * (p.y - hit.at.y) < 0) { nx = -nx; ny = -ny }
  return -(nx * dir.x + ny * dir.y)
}

function traceHalf(
  field: RoadField, axis: 'major' | 'minor', start: Pt, initDir: Pt,
  terrain: Terrain, sizeM: number, index: RoadIndex, opts: TraceOpts,
  sep: number, rng: Rng, irregularityAt: (p: Pt) => number, crossWater: boolean,
  sourceId: string | null, seedAt: Pt, corridorWidth: number | undefined, decayEnds?: Pt[],
): Pt[] {
  const ownRank = ownRankFor(axis)
  const sameOrHigher = (c: RoadClass) => CLASS_RANK[c] >= ownRank
  const maxTurn = opts.maxTurn ?? Math.PI
  const obstacles = (opts.obstacles ?? []).map((ring) => ({ ring, box: bboxOf(ring) }))
  const inObstacle = (q: Pt) => obstacles.some((o) => q.x >= o.box.x && q.x <= o.box.x + o.box.w && q.y >= o.box.y && q.y <= o.box.y + o.box.h && pointInRings(q, [o.ring]))
  const pts: Pt[] = []
  let p = start
  let dir = initDir
  let bridges = 0
  let dock = false, dockDecided = false, steering = false, turned = 0
  let prevRaw = initDir
  // parent exclusion (rules 3 and 4): only while the trace is
  // still within 0.35 × sep of the seed; beyond that the parent is ordinary
  // an arcology ring (id K<n>) is a closed circle: a spoke leaving it is never a twin of the far side
  const isRing = (id: string) => id.startsWith(RING_ID_PREFIX)
  const isSourceAt = (id: string, at: Pt) =>
    id === sourceId && trig.hypot(at.x - seedAt.x, at.y - seedAt.y) < 0.35 * opts.separation
  for (let i = 0; i < opts.maxSteps; i++) {
    const rawDir = rk4Dir(field, axis, p, dir, opts.step)
    const ref = steering ? prevRaw : dir
    // the highway (maxTurn set) is smoothed by its clamp instead
    if (i > 0 && (opts.stopAtSingularity ?? opts.maxTurn === undefined) && trig.acos(clamp(-1, 1, ref.x * rawDir.x + ref.y * rawDir.y)) > SINGULARITY_TURN) break
    // a steered heading is up to 90° off the field: the flip is judged against the last raw direction instead
    prevRaw = rawDir
    let want = rawDir
    if (opts.shoreLookahead && !dock && Math.abs(turned) < SHORE_MAX_TURN) {
      // water along the heading, or along the field's own heading (a walker hugging the bank would otherwise drift into it between steers)
      // deckMax is the highway gate. The highway marches the ray: the walker meets the FIRST wet point, and its turning radius needs that coast's tangent, not the far probe's.
      // Arterials keep the far probe (`snaps endpoints` went red with the marched one).
      // ponytail: the marched probe is arguably the general rule; unify when arterial pins are re-measured.
      const wet = [dir, rawDir].map((v) => {
        const far = { x: p.x + v.x * opts.shoreLookahead!, y: p.y + v.y * opts.shoreLookahead! }
        return opts.deckMax === undefined ? (inWater(terrain, far) ? far : null) : firstWet(terrain, p, v, opts.shoreLookahead!, opts.step, sizeM)
      }).find((q) => q)
      const hw = opts.deckMax !== undefined
      const wetReach = hw && wet ? nearestReach(terrain, wet) : null
      if (wet && !riverAhead(terrain, wet, opts.deckMax)) {
        if (opts.bridgeRivers && !dockDecided) { dockDecided = true; dock = rng.chance(DOCK_CHANCE) }
        if (dock) { /* walks on to the bank */ } else if (wetReach && wetReach.dist <= wetReach.widthM + RIVER_SIGN_SLACK) {
          // a river too wide to deck: turn toward the narrower reach (tie: the side nearer the heading)
          const tg = wetReach.tangent
          const spanOn = (sign: number) => { const n = nearestReach(terrain, { x: p.x + sign * tg.x * 200, y: p.y + sign * tg.y * 200 }); return n ? riverSpanAt(terrain, n.at) : Infinity }
          const [up, down] = [spanOn(1), spanOn(-1)]
          const sign = up === down ? (tg.x * dir.x + tg.y * dir.y >= 0 ? 1 : -1) : up < down ? 1 : -1
          want = { x: sign * tg.x, y: sign * tg.y }
        } else {
          const t = shoreTangent(terrain, hw ? wet : p, opts.shoreLookahead)
          if (t) want = towards({ x: trig.cos(t.angle), y: trig.sin(t.angle) }, dir)
        }
      } else if (hw && steering && opts.steerHold && !dock) {
        // hold the shore heading until the field's own ray is clear
        const hit = firstWet(terrain, p, rawDir, opts.steerHold, opts.step, sizeM)
        const hitReach = hit ? nearestReach(terrain, hit) : null
        const clear = !hit || (!!hitReach && hitReach.dist <= hitReach.widthM + RIVER_SIGN_SLACK && riverSpanAt(terrain, hit) <= opts.deckMax!)
        const t = clear ? null : shoreTangent(terrain, p, opts.steerHold)
        if (t) want = towards({ x: trig.cos(t.angle), y: trig.sin(t.angle) }, dir)
      }
    }
    const newDir = clampTurn(dir, want, maxTurn)
    if (want !== rawDir) steering = true
    // net signed heading change since the first steered step (field turns count too): a coast zigzag stays bounded, a loop does not
    if (steering) turned += trig.atan2(dir.x * newDir.y - dir.y * newDir.x, dir.x * newDir.x + dir.y * newDir.y)
    const next = { x: p.x + newDir.x * opts.step, y: p.y + newDir.y * opts.step }

    if (!inWindow(next, sizeM)) {
      pts.push(clampToWindow(next, sizeM))
      break
    }
    if (inObstacle(next)) break
    if (inWater(terrain, next) && !(crossWater && inRiverBand(terrain, next, opts.step, corridorWidth))) {
      // arterials bridge a narrow river along their current heading (at most 2 per half)
      if (!opts.bridgeRivers || crossWater || bridges >= 2 || !wideReaches(terrain).length) break
      let d = opts.step
      while (d <= CROSSING_MAX_REACH && inWater(terrain, { x: p.x + dir.x * d, y: p.y + dir.y * d })) d += CROSSING_SAMPLE_STEP
      const land = { x: p.x + dir.x * d, y: p.y + dir.y * d }
      if (d > CROSSING_MAX_REACH || !inWindow(land, sizeM)) break
      // the deck must cross the river course (not a sea inlet / lake) and clear every road of its own rank or higher
      if (!crossesReach(terrain, p, land)) break
      // except the arterial it lands on: met by the deck's straight dry extension within DECK_LANDING, at 45° or more
      const reach = { x: land.x + dir.x * DECK_LANDING, y: land.y + dir.y * DECK_LANDING }
      let onto = index.firstCrossing(land, reach, (_id, cls) => cls === 'arterial')
      if (onto && angleGapLines(trig.atan2(dir.y, dir.x), onto.segAngle) < DECK_LANDING_ANGLE) onto = null
      for (let s = CROSSING_SAMPLE_STEP; onto && s < trig.hypot(onto.at.x - land.x, onto.at.y - land.y); s += CROSSING_SAMPLE_STEP) {
        const q = { x: land.x + dir.x * s, y: land.y + dir.y * s }
        if (inWater(terrain, q) || inObstacle(q)) onto = null
      }
      let blocked = false
      for (let s = 0; s < d && !blocked; s += CROSSING_SAMPLE_STEP) {
        blocked = !!index.nearestMatching({ x: p.x + dir.x * s, y: p.y + dir.y * s }, 0.3 * sep, (h) => h.cls !== 'highway' && sameOrHigher(h.cls) && h.id !== onto?.id)
      }
      blocked ||= highwayBlocksDeck(index, terrain, p, land, 0.3 * sep)
      if (blocked) break
      pts.push(land)
      // the deck ends on its landing road: a T, anchored
      if (onto) { pts.push(onto.at); break }
      p = land
      bridges++
      continue
    }

    // a seed forked off an existing road (e.g. a street seeded ON an
    // arterial) sits at distance ~0 from it; excluding that one specific
    // segment (not a blanket grace window, and not for the whole trace —
    // R6) lets the child immediately leave its parent while every OTHER
    // road, and the parent itself once far enough away, is still checked.
    // an arterial crosses the highway (over/under, decided later); only the river-deck check above treats it as an obstacle
    const hitSame = index.nearest(next, 0.3 * sep, opts.bridgeRivers ? (c) => c !== 'highway' && sameOrHigher(c) : sameOrHigher)
    if (hitSame && !isSourceAt(hitSame.id, next)) {
      // the walker overshot the target by < 1 step: backtrack (at most 2 points) so the road ends on it without doubling back.
      // A foot still behind after that means the walker is leaving this road (e.g. its own parent), not hitting it: keep walking.
      const foot = hitSame.at
      const aheadAt = (n: number) => {
        const last = n > 0 ? pts[n - 1] : start
        const prev = n >= 2 ? pts[n - 2] : n === 1 ? start : { x: start.x - initDir.x, y: start.y - initDir.y }
        return (foot.x - last.x) * (last.x - prev.x) + (foot.y - last.y) * (last.y - prev.y) >= 0
      }
      let keep = -1
      for (let k = 0; k <= 2 && k <= pts.length && keep < 0; k++) if (aheadAt(pts.length - k)) keep = pts.length - k
      if (keep >= 0) {
        pts.length = keep
        if (!inObstacle(foot)) pts.push(foot)
        break
      }
    }

    // nearestMatching, not nearest: a closer but merely-CROSSING road (angle
    // >= 25°) must not hide a farther but genuinely near-parallel one — with
    // plain `nearest` a doubled lane could sit safely past whatever nearer
    // road happens to win the distance comparison and never get caught.
    const dirAngle = trig.atan2(newDir.y, newDir.x)
    // a child that hugs its own parent from the seed on is a sliver twin (the
    // parent exclusion below would let it run on for 0.35 sep): kill this half (arterials only)
    if (opts.bridgeRivers && sourceId && pts.length < 4 && index.nearestMatching(
      next, 25, (hit) => hit.id === sourceId && angleGapLines(trig.atan2(newDir.y, newDir.x), hit.segAngle) < PARALLEL_ANGLE,
    )) return []
    const hitPar = index.nearestMatching(
      // an arterial that has crossed the highway and walks away from it is not running along it (the foot is behind)
      next, 0.7 * sep, (hit) => !isSourceAt(hit.id, next) && !isRing(hit.id) && angleGapLines(dirAngle, hit.segAngle) < PARALLEL_ANGLE
        && !(opts.bridgeRivers && hit.cls === 'highway' && (hit.at.x - p.x) * dir.x + (hit.at.y - p.y) * dir.y < 0),
    )
    if (hitPar) {
      // a street stopped by a near-parallel road would end free and the prune would drop it (and the
      // void it blocked stays empty): end it on that road instead, if the foot lies ahead of the walker
      const foot = hitPar.at
      const join = angleGapLines(trig.atan2(foot.y - p.y, foot.x - p.x), hitPar.segAngle)
      if (!opts.bridgeRivers && hitPar.cls !== 'highway' && hitPar.edge >= 6 && join > JOIN_MIN_ANGLE && pts.length * opts.step >= 0.5 * sep && (foot.x - p.x) * dir.x + (foot.y - p.y) * dir.y > 0 && !inObstacle(foot)) pts.push(foot)
      // join only a road we are converging on (foot ahead, not receding since last step): curving back into a road we are leaving makes a long side-by-side run
      const before = opts.bridgeRivers ? index.nearestMatching(p, 0.7 * sep, (h) => h.id === hitPar.id) : null
      // only onto an arterial: a frontage road (class street) is indexed before the arterials and must stop, not catch, a walker
      if (opts.bridgeRivers && hitPar.cls === 'arterial' && !isSourceAt(hitPar.id, next) && polylineLength([start, ...pts]) >= HOOK_MIN_WALK * opts.separation
        && (foot.x - p.x) * dir.x + (foot.y - p.y) * dir.y >= 0 && approach(hitPar, p, dir) >= trig.sin(JOIN_CONVERGE) && (!before || hitPar.dist <= before.dist + 0.1)) {
        const sign = trig.cos(hitPar.segAngle) * dir.x + trig.sin(hitPar.segAngle) * dir.y > 0 ? 1 : -1
        // arrive at JOIN_ARRIVE to the road where the curve meets it (a curving road turns between foot and target)
        const { at: target, tangent } = index.pointAlong(hitPar, sign * JOIN_AHEAD * sep)
        const crosses = crossingGuard(index, p, target, null, hitPar.id)
        // crossing a third arterial: the curve ends on it (crosses.cut)
        const curve = joinCurve(p, dir, target, tangent, (q, dirAt) =>
          inWater(terrain, q) || inObstacle(q) || !inWindow(q, sizeM)
          || !!index.nearestMatching(q, 0.15 * sep, (h) => h.id !== hitPar.id && h.cls !== 'highway' && sameOrHigher(h.cls) && angleGapLines(trig.atan2(dirAt.y, dirAt.x), h.segAngle) < PARALLEL_ANGLE)
          || crosses(q)) ?? crosses.cut?.pts
        if (curve) pts.push(...curve)
      }
      break
    }

    pts.push(next)
    p = next
    dir = newDir

    if (irregularityAt(p) > 0.4 && rng.chance((opts.decay * opts.step) / 1000)) { decayEnds?.push(p); break }
  }
  return pts
}

export function traceStreamline(
  field: RoadField, axis: 'major' | 'minor', seed: Seed, terrain: Terrain, sizeM: number,
  index: RoadIndex, opts: TraceOpts, rng: Rng, irregularityAt: (p: Pt) => number, decayEnds?: Pt[],
): Pt[] | null {
  // reach centres (and so crossingSeeds) are clipped to the overscanned
  // rect, which reaches past the window edge — a seed out there would put an
  // out-of-window point straight into the result, breaking window
  // containment. No road for a seed that isn't even on the map.
  if (!inWindow(seed.at, sizeM)) return null
  const useAxis = seed.axis ?? axis
  const irr = irregularityAt(seed.at)
  const jitterScale = (Math.max(0, irr - 0.4) / 0.55) * (rng.next() - 0.5) * 2
  const sep = opts.separation * (1 + opts.jitter * jitterScale)
  const crossWater = !!seed.crossWater
  const ownRank = ownRankFor(useAxis)
  const source = index.nearest(seed.at, 0.3 * sep, (c) => CLASS_RANK[c] >= ownRank)
  const sourceId = source?.id ?? null

  const sample = field.sample(seed.at)
  const initDir = seed.dir ? normalize(seed.dir) : (useAxis === 'major' ? sample.major : sample.minor)
  // a twin is never born: seeded along its own parent
  if (source && angleGapLines(trig.atan2(initDir.y, initDir.x), source.segAngle) < PARALLEL_ANGLE) return null
  const forward = traceHalf(
    field, useAxis, seed.at, initDir, terrain, sizeM, index, opts, sep, rng, irregularityAt,
    crossWater, sourceId, seed.at, seed.corridorWidth, decayEnds,
  )
  const backward = seed.oneWay ? [] : traceHalf(
    field, useAxis, seed.at, { x: -initDir.x, y: -initDir.y }, terrain, sizeM, index, opts, sep, rng, irregularityAt,
    crossWater, sourceId, seed.at, seed.corridorWidth, decayEnds,
  )

  const points = [...backward.slice().reverse(), seed.at, ...forward]
  if (polylineLength(points) < opts.minLength) return null
  // a crescent: the join rule let a U-turning arterial end on the very road its other end sits on; a short one is a hairpin, not a road
  if (opts.bridgeRivers && polylineLength(points) < CRESCENT_MAX * opts.separation) {
    const a = index.nearestMatching(points[0], 6, () => true)?.id
    const b = index.nearestMatching(points[points.length - 1], 6, () => true)?.id
    if (a && a === b) return null
  }
  return points
}

/**
 * Cut short tails that poke past a junction: walking back from each end of a
 * road, the first point within `weld` metres of ANOTHER indexed road inside
 * the first `maxStub` metres of arc becomes the new end (moved onto that
 * road). Cause-agnostic cleanup for the little "blips" a step-discretised
 * trace leaves beyond the road it snapped to.
 */
export function trimStubs(roads: Road[], index: RoadIndex, maxStub = 40, weld = 3): Road[] {
  return roads.map((r) => {
    let pts = r.points
    for (const fromEnd of [false, true]) {
      const seq = fromEnd ? pts.slice().reverse() : pts
      let arc = 0
      let cutAt = -1
      let joinPt: Pt | null = null
      for (let i = 1; i < seq.length && arc <= maxStub; i++) {
        arc += trig.hypot(seq[i].x - seq[i - 1].x, seq[i].y - seq[i - 1].y)
        if (arc > maxStub) break
        const hit = index.nearestMatching(seq[i], weld, (h) => h.id !== r.id)
        if (hit) { cutAt = i; joinPt = hit.at }
      }
      // only a tail: the end itself must NOT already sit on another road
      const endHit = index.nearestMatching(seq[0], weld, (h) => h.id !== r.id)
      // cutAt on the last point would leave a 1-point (zero-length) road: a road shorter than maxStub keeps its tail
      if (cutAt > 0 && cutAt < seq.length - 1 && joinPt && !endHit) {
        const kept = seq.slice(cutAt)
        kept[0] = joinPt
        pts = fromEnd ? kept.reverse() : kept
      }
    }
    return pts === r.points ? r : { ...r, points: pts }
  })
}

/** jittered lattice at `spacing`, filtered by `accept`, shuffled for lattice-order independence */
export function poissonSeeds(sizeM: number, spacing: number, rng: Rng, accept: (p: Pt) => boolean): Seed[] {
  const seeds: Seed[] = []
  for (let y = spacing / 2; y < sizeM; y += spacing) {
    for (let x = spacing / 2; x < sizeM; x += spacing) {
      const p = { x: x + (rng.next() * 2 - 1) * 0.3 * spacing, y: y + (rng.next() * 2 - 1) * 0.3 * spacing }
      if (accept(p)) seeds.push({ at: p })
    }
  }
  for (let i = seeds.length - 1; i > 0; i--) {
    const j = rng.int(0, i)
    ;[seeds[i], seeds[j]] = [seeds[j], seeds[i]]
  }
  return seeds
}

function tangentAt(points: Pt[], t: number): Pt {
  const len = polylineLength(points)
  const eps = Math.min(1, len * 0.001) || 1
  const a = pointAtT(points, t)
  const b = pointAtT(points, Math.min(1, t + eps / len))
  return normalize({ x: b.x - a.x, y: b.y - a.y })
}

/** seeds every `every` m along a polyline, dir = segment normal, flipping side when alternate */
export function seedsAlong(points: Pt[], every: number, alternate: boolean, reject?: (p: Pt) => boolean, bothWithin?: { size: number; m: number }): Seed[] {
  const len = polylineLength(points)
  const seeds: Seed[] = []
  let flip = false
  for (let dist = every; dist < len; dist += every) {
    const t = dist / len
    const tangent = tangentAt(points, t)
    const normal = { x: -tangent.y, y: tangent.x }
    const at = pointAtT(points, t)
    if (!reject?.(at)) {
      // near the window edge a strip between road and edge would get one seed per 200 m: seed both sides
      const edge = bothWithin && Math.min(at.x, at.y, bothWithin.size - at.x, bothWithin.size - at.y) < bothWithin.m
      if (edge) seeds.push({ at, dir: normal }, { at, dir: { x: -normal.x, y: -normal.y } })
      else seeds.push({ at, dir: flip && alternate ? { x: -normal.x, y: -normal.y } : normal })
    }
    flip = !flip
  }
  return seeds
}

/** spacing (m) between crossings: the highest order in the window is the trunk, every lower order a tributary */
export const CROSSING_SPACING = { trunk: [600, 1200], tributary: [200, 400] } as const
/** longest span (m) a deck bridges; a station wider than this (an estuary seaward) gets no crossing */
export const DECK_LIMIT_M = 350
const STATION_STEP = 10
/** a crossing station is straight when the centre turns at most this much over 40 m either side */
const STRAIGHT_RAD = (20 * Math.PI) / 180
/** a crossing keeps this many widths clear of a confluence */
const CONFLUENCE_CLEAR = 2

/**
 * Wet extent from `at` along ±normal, sampled every 10 m up to 450 m each
 * side (the carve profile tapers monotonically outward, rivers.ts, so the
 * first dry sample on a side ends that side's wet zone); null if either
 * side is still wet at the full 450 m reach (too wide to size confidently).
 */
export function measureCorridorWidth(terrain: Terrain, at: Pt, normal: Pt): number | null {
  let maxWet = 0
  for (const sign of [1, -1] as const) {
    for (let d = CROSSING_SAMPLE_STEP; d <= CROSSING_MAX_REACH; d += CROSSING_SAMPLE_STEP) {
      if (!inWater(terrain, { x: at.x + sign * normal.x * d, y: at.y + sign * normal.y * d })) break
      maxWet = Math.max(maxWet, d)
      if (d === CROSSING_MAX_REACH) return null
    }
  }
  return maxWet + CROSSING_SAMPLE_STEP
}

export interface CrossingStation { slice: ReachSlice; /** arc length along the slice */ s: number; at: Pt; /** unit flow direction */ tangent: Pt; widthM: number; corridorWidth: number }

/** the straight-run local width minima of the slice, resampled every STATION_STEP m of arc, with width and flow direction */
function stationsOf(slice: ReachSlice): Omit<CrossingStation, 'corridorWidth'>[] {
  const c = slice.centre
  const cum = [0]
  for (let i = 1; i < c.length; i++) cum.push(cum[i - 1] + trig.hypot(c[i].x - c[i - 1].x, c[i].y - c[i - 1].y))
  const raw: { s: number; at: Pt; widthM: number }[] = []
  let k = 0
  for (let s = 0; s <= cum[cum.length - 1]; s += STATION_STEP) {
    while (k < c.length - 2 && cum[k + 1] < s) k++
    const f = cum[k + 1] > cum[k] ? (s - cum[k]) / (cum[k + 1] - cum[k]) : 0
    raw.push({ s, at: { x: c[k].x + (c[k + 1].x - c[k].x) * f, y: c[k].y + (c[k + 1].y - c[k].y) * f }, widthM: slice.widthM[k] + (slice.widthM[k + 1] - slice.widthM[k]) * f })
  }
  const run = 40 / STATION_STEP
  const out: Omit<CrossingStation, 'corridorWidth'>[] = []
  for (let i = run; i < raw.length - run; i++) {
    const [a, m, b] = [raw[i - run].at, raw[i].at, raw[i + run].at]
    const turn = trig.atan2((m.x - a.x) * (b.y - m.y) - (m.y - a.y) * (b.x - m.x), (m.x - a.x) * (b.x - m.x) + (m.y - a.y) * (b.y - m.y))
    if (Math.abs(turn) > STRAIGHT_RAD) continue
    // a local width minimum: nothing within one width along the centre is narrower
    const reach = Math.max(1, Math.round(raw[i].widthM / STATION_STEP))
    if (raw.slice(Math.max(0, i - reach), i + reach + 1).some((r) => r.widthM < raw[i].widthM)) continue
    out.push({ slice, s: raw[i].s, at: m, widthM: raw[i].widthM, tangent: normalize({ x: raw[i + 1].at.x - raw[i - 1].at.x, y: raw[i + 1].at.y - raw[i - 1].at.y }) })
  }
  return out
}

/**
 * Crossing stations per river and canal slice (spec 8.2): straight runs at
 * a width no larger than the slice's median, narrowest within each spacing
 * window (trunk 600-1200 m, tributary 200-400 m), at least 2 widths from a
 * confluence and never wider than the deck limit. Streams get none.
 * A station is on a straight run, so `tangent` rotated 90 degrees is the deck.
 * `corridorWidth` is the measured wet extent along that normal; a station
 * still wet at the full reach is skipped. With `sizeM`, stations outside the window do not count.
 */
/** straight-run stations of every slice that may carry a crossing: at the slice's median width or narrower, within the deck limit, clear of confluences (and inside the window when `sizeM` is given) */
export function crossingCandidates(terrain: Terrain, sizeM?: number): Omit<CrossingStation, 'corridorWidth'>[] {
  const slices = wideReaches(terrain)
  const joins = confluences(slices)
  return slices.flatMap((slice) => narrowStations(slice).filter((q) => (sizeM === undefined || inWindow(q.at, sizeM)) &&
    !joins.some((j) => trig.hypot(j.x - q.at.x, j.y - q.at.y) < CONFLUENCE_CLEAR * q.widthM)))
}

/** the straight-run local width minima of a slice that are at or under its median width and within the deck limit: where a deck may go */
export function narrowStations(slice: ReachSlice): Omit<CrossingStation, 'corridorWidth'>[] {
  const med = [...slice.widthM].sort((a, b) => a - b)[slice.widthM.length >> 1]
  return stationsOf(slice).filter((q) => q.widthM <= med && q.widthM <= DECK_LIMIT_M)
}

export function crossingStations(terrain: Terrain, rng: Rng, sizeM?: number): CrossingStation[] {
  const slices = wideReaches(terrain)
  if (!slices.length) return []
  const top = Math.max(...slices.map((r) => r.order))
  const all = crossingCandidates(terrain, sizeM)
  const measured = (q: Omit<CrossingStation, 'corridorWidth'>): CrossingStation | null => {
    const corridorWidth = measureCorridorWidth(terrain, q.at, { x: -q.tangent.y, y: q.tangent.x })
    return corridorWidth === null ? null : { ...q, corridorWidth }
  }
  const out: CrossingStation[] = []
  for (const slice of slices) {
    const [lo, hi] = slice.order === top ? CROSSING_SPACING.trunk : CROSSING_SPACING.tributary
    const ok = all.filter((q) => q.slice === slice)
    const total = polylineLength(slice.centre)
    const narrowest = (a: typeof ok) => [...a].sort((x, y) => x.widthM - y.widthM || x.s - y.s)
    if (total < lo) { // a short slice (a stub, a window-clipped end) gets one crossing if it is longer than 4 widths
      for (const q of narrowest(ok.filter((q) => total > 4 * q.widthM))) { const m = measured(q); if (m) { out.push(m); break } }
      continue
    }
    // ponytail: a window with no candidate leaves a gap longer than hi (the next window opens right after it)
    let cursor = lo / 2 + (rng.next() * lo) / 2 - lo // first window opens between lo/2 and lo
    for (; cursor + lo <= total; cursor += hi - lo) {
      const win = narrowest(ok.filter((q) => q.s >= cursor + lo && q.s <= cursor + hi))
      for (const q of win) {
        const m = measured(q)
        if (!m) continue
        out.push(m)
        cursor = q.s - (hi - lo) // the loop step then opens the next window lo m past this crossing
        break
      }
    }
  }
  return out
}

/** one crossWater seed per crossing station, perpendicular to flow on the minor axis (near a river the field's major axis runs along it) */
export function crossingSeeds(terrain: Terrain, rng: Rng, sizeM?: number): Seed[] {
  return crossingStations(terrain, rng, sizeM).map((q) => ({ at: q.at, dir: { x: -q.tangent.y, y: q.tangent.x }, crossWater: true, axis: 'minor', corridorWidth: q.corridorWidth }))
}

// a seed can sit exactly on the road it forked from (seedsAlong places it
// there by construction) — the source-resolution radius only needs to catch
// that near-zero-distance case, not a general nearby-road search.
const SEED_SOURCE_RADIUS = 1

/**
 * trace every seed in order, indexing successes as it goes; caps the queue at 4×(sizeM/separation)².
 * With `expand`, `seeds` is a FIFO work queue: each kept road pushes its own child seeds,
 * and the cap counts kept roads instead of processed seeds.
 */
export function traceLayer(
  field: RoadField, axis: 'major' | 'minor', seeds: Seed[], terrain: Terrain, sizeM: number,
  index: RoadIndex, opts: TraceOpts, rng: Rng, irregularityAt: (p: Pt) => number,
  idPrefix: string, cls: RoadClass, decayEnds?: Pt[], expand?: (road: Road) => Seed[],
): Road[] {
  const ownRank = CLASS_RANK[cls]
  const sameOrHigher = (c: RoadClass) => CLASS_RANK[c] >= ownRank
  const cap = 4 * (sizeM / opts.separation) ** 2
  const roads: Road[] = []
  let n = 0
  for (let i = 0; i < seeds.length && (expand ? n < cap : i < cap); i++) {
    const seed = seeds[i]
    // R14: a seed forked from an already-indexed road (seedsAlong places it
    // exactly on its parent) must not be rejected for sitting on that road —
    // only for sitting near a DIFFERENT same-or-higher road. Resolve the
    // parent (any class, ~1 m) the same way traceStreamline resolves its own
    // sourceId, then only reject when the same-or-higher blocker isn't it.
    const source = index.nearest(seed.at, SEED_SOURCE_RADIUS, () => true)
    const blocker = index.nearest(seed.at, 0.3 * opts.separation, sameOrHigher)
    if (blocker && blocker.id !== source?.id) continue
    const raw = traceStreamline(field, axis, seed, terrain, sizeM, index, opts, rng, irregularityAt, decayEnds)
    if (!raw) continue
    const points = opts.smoothRadius ? smoothBends(simplifyPolyline(raw, 1), opts.smoothRadius) : raw
    n += 1
    const id = idPrefix + String(n).padStart(3, '0')
    index.add(id, points, cls)
    const road: Road = { id, class: cls, points, width: cls === 'arterial' ? 18 : 9, name: null }
    roads.push(road)
    if (expand) seeds.push(...expand(road))
  }
  return roads
}

export const endKey = (p: Pt): string => `${p.x},${p.y}`

export interface PruneOpts {
  /** classes a road end may legitimately meet */
  accept: (cls: RoadClass) => boolean
  minLength: number
  /** `endKey`s of ends that may dangle (decay cul-de-sacs) */
  keep?: Set<string>
  weld?: number
  /** a junction must be >= weld m of arc from both ends of the other road (end-to-end chains don't anchor) */
  interiorOnly?: boolean
  /** id prefixes of roads never pruned (default K rings and F frontage); the post-trim pass in generate.ts passes only K */
  exemptPrefixes?: string[]
  /** replaces the plain "near water" acceptance of an end; `stubLength` = arc length from the end to the nearest accepted junction (whole road if none) */
  waterAnchor?: (p: Pt, stubLength: number) => boolean
  /** an end for which this returns true counts as anchored (a T end on the highway) */
  anchorEnd?: (p: Pt) => boolean
}

const PRUNE_MEET_M = 1 // an end this near (m) a road it meets is on it
const PRUNE_HOOK_M: [number, number] = [1, 2.2] // a cut foot this far (m) from a vertex that rests on the same road is a hook, not noise: pruneDangling ends the road on the vertex (measured: B004 1.99 m; shorter feet are sub-metre noise, longer ones moved the S782 lots and stay)

/** the cut foot, then the vertex `rest[0]` a hook's length away: a hook by its length (PRUNE_HOOK_M), or a longer one (under PRUNE_HAIRPIN_M) whose vertex turns the road back by over 100 degrees (R07: B024 on seed 1937392862, 2.4 m) */
const PRUNE_HAIRPIN_M = 5
export function isHook(foot: Pt, rest: Pt[]): boolean {
  const hook = trig.hypot(foot.x - rest[0].x, foot.y - rest[0].y)
  if (hook >= PRUNE_HOOK_M[0] && hook < PRUNE_HOOK_M[1]) return true
  if (!rest[1] || hook < PRUNE_HOOK_M[1] || hook >= PRUNE_HAIRPIN_M) return false
  const [ux, uy, vx, vy] = [rest[0].x - foot.x, rest[0].y - foot.y, rest[1].x - rest[0].x, rest[1].y - rest[0].y]
  return ux * vx + uy * vy < Math.cos((100 * Math.PI) / 180) * hook * trig.hypot(vx, vy)
}
/**
 * Prune, never invent: a road end that is not on the window edge, near water,
 * or welded to the interior (>= weld m from both ends) of an accepted road is cut back along the polyline to the first
 * junction with an accepted road (the dangling tail goes); no junction, or a
 * remainder under `minLength`, drops the road. `index` must hold every road
 * (incl. `roads`) and is kept in sync as roads are cut; repeats until stable
 * (a cut can un-anchor a neighbour), max 10 passes. Only changed roads are new objects.
 * Pass 0 checks every road; later passes re-check only roads a change could have affected: those with a segment
 * within 2 * weld of the geometry that changed (a check reads the index within `weld` of its polyline, and the
 * `edge` of a hit segment, which moves when its road is cut, reaches `weld` further), plus the cut road itself.
 */
export function pruneDangling(roads: Road[], index: RoadIndex, terrain: Terrain, sizeM: number, opts: PruneOpts): Road[] {
  const weld = opts.weld ?? 6
  const exempt = opts.exemptPrefixes ?? [RING_ID_PREFIX, FRONTAGE_ID_PREFIX]
  const dirty = new Set<string>()
  // old/new polylines differ only in segments whose endpoints are not both shared (cuts keep point refs)
  const markChange = (old: Pt[], neu: Pt[]) => {
    for (const [a, b] of [[old, neu], [neu, old]]) {
      const other = new Set(b)
      for (let i = 1; i < a.length; i++) {
        if (!other.has(a[i - 1]) || !other.has(a[i])) index.markNear(a[i - 1], a[i], 2 * weld, dirty)
      }
    }
  }
  let cur = roads
  for (let pass = 0; pass < 10; pass++) {
    let changed = false
    const next: Road[] = []
    for (const r of cur) {
      // F roads end on water, obstacles or the window by construction
      // K roads are never pruned: a closed ring has no ends, an open half ring ends on its end spokes
      if (exempt.some((x) => r.id.startsWith(x))) { next.push(r); continue }
      if (!dirty.delete(r.id) && pass > 0 && index.has(r.id)) { next.push(r); continue }
      const near = (p: Pt, anyEnd = false) => index.nearestMatching(p, weld, (h) => h.id !== r.id && opts.accept(h.cls) && (anyEnd || !opts.interiorOnly || h.edge >= weld))
      let pts = r.points
      let dead = false
      for (const fromEnd of [false, true]) {
        const seq = fromEnd ? pts.slice().reverse() : pts
        const end = seq[0]
        if (seq.length < 2 || onWindowEdge(end, sizeM, 1) || opts.keep?.has(endKey(end)) || opts.anchorEnd?.(end)) continue
        // an end within weld of a road counts as met, but an arterial that rule 4 stopped just past a junction (A012 on A013, 3.8 m, seed 42 arcology) ends free there: it ends on the road
        const met = near(end)
        if (met) {
          if (!opts.interiorOnly && met.dist > PRUNE_MEET_M) {
            // cut back along the last leg, never sideways (a move onto the road's foot kinks the end: S2982258224): the leg point nearest the foot, when it is on the road
            const [ax, ay] = [seq[1].x - end.x, seq[1].y - end.y], t = clamp(0, 1, ((met.at.x - end.x) * ax + (met.at.y - end.y) * ay) / ((ax * ax + ay * ay) || 1))
            const cut = { x: end.x + ax * t, y: end.y + ay * t }, back = index.nearestMatching(cut, PRUNE_MEET_M, (h) => h.id === met.id)
            if (back && trig.hypot(cut.x - seq[1].x, cut.y - seq[1].y) > PRUNE_MEET_M) { const moved = [back.at, ...seq.slice(1)]; pts = fromEnd ? moved.reverse() : moved }
          }
          continue
        }
        const dx = end.x - seq[1].x
        const dy = end.y - seq[1].y
        const len = trig.hypot(dx, dy) || 1
        // an end reached FROM water is a deck landing, not a water anchor: it needs a junction like any dry end
        const landing = inWater(terrain, { x: end.x - (dx / len) * 20, y: end.y - (dy / len) * 20 })
        const wet = !landing && (nearWater(terrain, end, 15) || inWater(terrain, { x: end.x + (dx / len) * 15, y: end.y + (dy / len) * 15 }))
        if (wet && !opts.waterAnchor) continue
        // walk inward in ~5 m samples to the first junction
        let kept: Pt[] | null = null
        let stub = 0
        let done = 0 // arc length of seq[0..i-1]
        for (let i = 1; i < seq.length && !kept; i++) {
          const a = seq[i - 1]
          const b = seq[i]
          const seg = trig.hypot(b.x - a.x, b.y - a.y)
          const n = Math.max(1, Math.ceil(seg / 5))
          for (let k = 1; k <= n; k++) {
            const q = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n }
            stub = done + trig.hypot(q.x - a.x, q.y - a.y)
            // any end counts here: a trunk cut back to the foot of a side street it carries keeps that street; interiorOnly would drop the whole trunk and cascade
            const hit = near(q, true)
            // a wet end that only touches another road's end is a chain, not an anchor: both tails go
            if (hit && !(opts.interiorOnly && wet && stub <= weld && hit.edge < weld)) { const rest = seq.slice(k === n ? i + 1 : i), tip = rest.length > 0 && isHook(hit.at, rest) && near(rest[0], true)?.id === hit.id; kept = tip ? rest : [hit.at, ...rest].filter((c, j, all) => !j || c.x !== all[j - 1].x || c.y !== all[j - 1].y); break } // the foot may be the next vertex itself: no zero-length segment (A001 on S2982258224); a vertex a hook's length (PRUNE_HOOK_M) from the foot that already rests on the same road is where the road ends: no short hook along it (B004 on A013)
          }
          done += seg
        }
        if (wet && opts.waterAnchor!(end, kept ? stub : polylineLength(seq))) continue
        if (!kept) { dead = true; break }
        pts = fromEnd ? kept.reverse() : kept
      }
      if (dead || (pts !== r.points && polylineLength(pts) < opts.minLength)) {
        markChange(r.points, [])
        index.remove(r.id); changed = true; continue
      }
      if (pts !== r.points) {
        const nr = { ...r, points: pts }
        markChange(r.points, pts)
        index.remove(r.id); index.add(r.id, pts, r.class)
        dirty.add(r.id)
        next.push(nr); changed = true
      } else next.push(r)
    }
    cur = next
    if (!changed) break
  }
  return cur
}
