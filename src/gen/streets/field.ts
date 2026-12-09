import type { Pt } from '../geometry'
import { hashSeed, mulberry32 } from '../rng'
import { effectiveIrregularity } from '../sector/zoning'
import { fractalNoise2D, valueNoise2D } from '../noise'
import type { SectorParams, Terrain } from '../types'
import * as trig from '../math'

const clamp = (lo: number, hi: number, v: number) => Math.max(lo, Math.min(hi, v))
const PATCH_MARGIN = 500
const SHORE_DIST = 300
const SEAM_BAND = 100
const BOUNDARY_REACH = 300
const SHORE_NOISE_M = 600
const SETBACK_MIN = 30
const SETBACK_SPAN = 120
const SHORE_BAND = 150
export const SHORE_GAP_ABOVE = 0.6
const NOISE_SCALE = 350
const NOISE_MAX = (35 * Math.PI) / 180
const GRID_STEP = 20
export const PLAN_CELL = 1500
const PLAN_COPY = 0.7
const PLANNED_BELOW = 0.4

export interface Patch { center: Pt; angle: number; size: number; shore: boolean }
export interface FieldSample { major: Pt; minor: Pt } // unit vectors, minor ⟂ major
export interface BasisField {
  name: 'grid' | 'boundary' | 'noise' | 'spine' | 'radial'
  /** line-field angle in radians, or null when this basis has nothing to say at p */
  angle(p: Pt): number | null
  weight(p: Pt): number
}
export interface RoadField { sizeM: number; patches: Patch[]; sample(p: Pt): FieldSample }

// terrain is immutable and reused across every shoreTangent call within a
// build (once per patch, twice per 20 m cache cell) — memoize the derived
// polylines per terrain instance instead of re-mapping every ring vertex
// on every call.
const shoreLinesCache = new WeakMap<Terrain, ShoreLine[]>()

/** a line the field aligns to; `w` is set on reach centres (width per vertex) and nowhere else */
interface ShoreLine { pts: Pt[]; w: number[] | null }
export interface ShoreHit { angle: number; dist: number; /** nearest line is a reach centre */ course: boolean; /** its influence radius (m), 0 off a centre */ reachM: number }

/** how far (m) a reach of full width w steers the field */
const reachRadius = (w: number) => clamp(60, 300, 3 * w)

/** the typed shore lines (every water ring when the terrain has none) and every reach centre */
function shoreLines(terrain: Terrain): ShoreLine[] {
  const cached = shoreLinesCache.get(terrain)
  if (cached) return cached
  const lines: ShoreLine[] = []
  if (terrain.shores) {
    for (const s of terrain.shores) if (s.line.length >= 2) lines.push({ pts: s.line, w: null })
  } else {
    for (const poly of terrain.water) {
      for (const ring of poly) {
        if (ring.length < 2) continue
        const pts: Pt[] = ring.map(([x, y]) => ({ x, y }))
        pts.push(pts[0])
        lines.push({ pts, w: null })
      }
    }
  }
  for (const r of terrain.reaches ?? []) if (r.centre.length >= 2) lines.push({ pts: r.centre, w: r.widthM })
  shoreLinesCache.set(terrain, lines)
  return lines
}

const SHORE_CELL = 100

interface ShoreGrid { ax: number[]; ay: number[]; bx: number[]; by: number[]; rad: number[]; hasReach: boolean; cells: Map<number, number[]> }
const shoreGridCache = new WeakMap<Terrain, ShoreGrid>()
const cellKey = (ix: number, iy: number) => ix * 100003 + iy

/** every shore segment, in shoreLines order, bucketed into SHORE_CELL squares by bbox */
function shoreGrid(terrain: Terrain): ShoreGrid {
  const cached = shoreGridCache.get(terrain)
  if (cached) return cached
  const g: ShoreGrid = { ax: [], ay: [], bx: [], by: [], rad: [], hasReach: false, cells: new Map() }
  for (const { pts: line, w } of shoreLines(terrain)) {
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i]
      const b = line[i + 1]
      const k = g.ax.length
      g.ax.push(a.x); g.ay.push(a.y); g.bx.push(b.x); g.by.push(b.y)
      g.rad.push(w ? reachRadius((w[i] + w[i + 1]) / 2) : 0)
      if (w) g.hasReach = true
      const x0 = Math.floor(Math.min(a.x, b.x) / SHORE_CELL), x1 = Math.floor(Math.max(a.x, b.x) / SHORE_CELL)
      const y0 = Math.floor(Math.min(a.y, b.y) / SHORE_CELL), y1 = Math.floor(Math.max(a.y, b.y) / SHORE_CELL)
      for (let ix = x0; ix <= x1; ix++) {
        for (let iy = y0; iy <= y1; iy++) {
          const key = cellKey(ix, iy)
          const cell = g.cells.get(key)
          if (cell) cell.push(k)
          else g.cells.set(key, [k])
        }
      }
    }
  }
  shoreGridCache.set(terrain, g)
  return g
}

/**
 * nearest edge across all shore lines and reach centres: its direction and distance.
 * With `maxDist`, returns null when nothing lies within it (callers that only
 * care about near shore) and searches only the surrounding grid cells; ties
 * resolve to the earliest segment, same as the unbounded linear scan.
 */
export function shoreTangent(terrain: Terrain, p: Pt, maxDist?: number): ShoreHit | null {
  const g = shoreGrid(terrain)
  if (maxDist === undefined) return pickHit(g, p, g.ax.map((_, k) => k), Infinity)
  const cx = Math.floor(p.x / SHORE_CELL)
  const cy = Math.floor(p.y / SHORE_CELL)
  // a reach centre steers up to 300 m out, so with reaches about the search covers that far even past a nearer bank
  const maxR = Math.ceil(Math.max(maxDist, g.hasReach ? 300 : 0) / SHORE_CELL)
  const seen: number[] = []
  let best = Infinity
  const visit = (ix: number, iy: number) => {
    const cell = g.cells.get(cellKey(ix, iy))
    if (!cell) return
    for (const k of cell) { seen.push(k); best = Math.min(best, segDist(g, k, p)) }
  }
  for (let r = 0; r <= maxR; r++) {
    if (r === 0) visit(cx, cy)
    else {
      for (let i = -r; i <= r; i++) { visit(cx + i, cy - r); visit(cx + i, cy + r) }
      for (let i = -r + 1; i < r; i++) { visit(cx - r, cy + i); visit(cx + r, cy + i) }
    }
    // ring r has shown every segment within r cells: stop once the nearest is inside it (with reaches the radius decides, so no early stop)
    if (!g.hasReach && best <= r * SHORE_CELL) break
  }
  return pickHit(g, p, seen, maxDist)
}

const segDist = (g: ShoreGrid, k: number, p: Pt): number => {
  const abx = g.bx[k] - g.ax[k]
  const aby = g.by[k] - g.ay[k]
  const len2 = abx * abx + aby * aby || 1
  const t = clamp(0, 1, ((p.x - g.ax[k]) * abx + (p.y - g.ay[k]) * aby) / len2)
  return trig.hypot(p.x - (g.ax[k] + t * abx), p.y - (g.ay[k] + t * aby))
}

/**
 * A reach centre whose influence radius holds p (the strongest pull, 1 - d / radius) wins over any nearer shore line, so the
 * width-scaled radius holds on land past the banks; otherwise the nearest segment within maxDist (ties: the earliest).
 */
function pickHit(g: ShoreGrid, p: Pt, ks: number[], maxDist: number): ShoreHit | null {
  let near = -1, nearD = Infinity, pull = -1, pullK = -1
  for (const k of ks) {
    const d = segDist(g, k, p)
    if (d < nearD || (d === nearD && k < near)) { nearD = d; near = k }
    const f = g.rad[k] > 0 ? 1 - d / g.rad[k] : -1
    if (f > pull || (f === pull && f > 0 && k < pullK)) { pull = f; pullK = k }
  }
  if (pull > 0) return hitOf(g, pullK, segDist(g, pullK, p))
  return near < 0 || nearD > maxDist ? null : hitOf(g, near, nearD)
}

const hitOf = (g: ShoreGrid, k: number, dist: number): ShoreHit =>
  ({ angle: trig.atan2(g.by[k] - g.ay[k], g.bx[k] - g.ax[k]), dist, course: g.rad[k] > 0, reachM: g.rad[k] })

function nearestOf(from: Pt, pool: Patch[]): Patch | null {
  let best: Patch | null = null
  let bestD = Infinity
  for (const patch of pool) {
    const d = trig.hypot(from.x - patch.center.x, from.y - patch.center.y)
    if (d < bestD) { bestD = d; best = patch }
  }
  return best
}

/** jittered lattice of orientation patches over the window plus a 500 m margin (spec §5) */
export function buildPatches(params: SectorParams, terrain: Terrain, sizeM: number): Patch[] {
  const irr = effectiveIrregularity(params)
  const rng = mulberry32(hashSeed(params.seed, 'patches'))
  const lo = -PATCH_MARGIN
  const hi = sizeM + PATCH_MARGIN
  const patches: Patch[] = []
  const planned = new Set<Patch>()
  const planAngles = new Map<number, number>()
  // planned areas share one grid angle per plan cell; a cell copies its west (else north) neighbour with PLAN_COPY
  const planAngle = (center: Pt) => {
    const ix = Math.floor(center.x / PLAN_CELL)
    const iy = Math.floor(center.y / PLAN_CELL)
    const key = cellKey(ix, iy)
    let angle = planAngles.get(key)
    if (angle === undefined) {
      const copy = rng.chance(PLAN_COPY)
      const neighbour = planAngles.get(cellKey(ix - 1, iy)) ?? planAngles.get(cellKey(ix, iy - 1))
      angle = copy && neighbour !== undefined ? neighbour : rng.next() * Math.PI
      planAngles.set(key, angle)
    }
    return angle
  }

  for (let y = lo; y <= hi; ) {
    const spacing = clamp(400, 900, 900 - 500 * ((irr({ x: lo, y }) - 0.05) / 0.9))
    for (let x = lo; x <= hi; x += spacing) {
      const center = {
        x: x + (rng.next() * 2 - 1) * 0.3 * spacing,
        y: y + (rng.next() * 2 - 1) * 0.3 * spacing,
      }
      const tangent = shoreTangent(terrain, center, SHORE_DIST)
      const shore = tangent !== null && tangent.dist < SHORE_DIST
      const isPlanned = !shore && irr(center) < PLANNED_BELOW
      const patch: Patch = { center, angle: shore ? tangent!.angle : isPlanned ? planAngle(center) : 0, size: spacing, shore }
      if (isPlanned) planned.add(patch)
      patches.push(patch)
    }
    y += spacing
  }

  const shorePatches = patches.filter((patch) => patch.shore)
  for (const patch of patches) {
    if (patch.shore || planned.has(patch)) continue
    if (rng.chance(0.6)) {
      const nearestShore = nearestOf(patch.center, shorePatches)
      patch.angle = nearestShore ? nearestShore.angle : rng.next() * Math.PI
    } else {
      patch.angle = rng.next() * Math.PI
    }
  }
  return patches
}

const PATCH_CELL = 300
const patchKey = (ix: number, iy: number) => ix * 100003 + iy

function patchGrid(patches: Patch[]): Map<number, number[]> {
  const grid = new Map<number, number[]>()
  patches.forEach((patch, k) => {
    const key = patchKey(Math.floor(patch.center.x / PATCH_CELL), Math.floor(patch.center.y / PATCH_CELL))
    const cell = grid.get(key)
    if (cell) cell.push(k)
    else grid.set(key, [k])
  })
  return grid
}

/**
 * The two nearest patches to p, ordered by (distance, index) — the same pair a
 * linear scan in index order with strict `<` picks — found by ring search
 * over the patch grid (after ring r every patch within r * PATCH_CELL is seen).
 */
function nearestTwo(patches: Patch[], grid: Map<number, number[]>, p: Pt): [Patch | null, Patch | null, number, number] {
  let i1 = -1, i2 = -1
  let d1 = Infinity, d2 = Infinity
  const cx = Math.floor(p.x / PATCH_CELL)
  const cy = Math.floor(p.y / PATCH_CELL)
  const visit = (ix: number, iy: number) => {
    const cell = grid.get(patchKey(ix, iy))
    if (!cell) return
    for (const k of cell) {
      const c = patches[k].center
      const d = trig.hypot(p.x - c.x, p.y - c.y)
      if (d < d1 || (d === d1 && k < i1)) { i2 = i1; d2 = d1; i1 = k; d1 = d }
      else if (d < d2 || (d === d2 && k < i2)) { i2 = k; d2 = d }
    }
  }
  // patches.length bounds the search: past that many rings every cell was visited
  for (let r = 0; r <= patches.length + 2; r++) {
    if (r === 0) visit(cx, cy)
    else {
      for (let i = -r; i <= r; i++) { visit(cx + i, cy - r); visit(cx + i, cy + r) }
      for (let i = -r + 1; i < r; i++) { visit(cx - r, cy + i); visit(cx + r, cy + i) }
    }
    if (d2 <= r * PATCH_CELL) break
  }
  return [i1 >= 0 ? patches[i1] : null, i2 >= 0 ? patches[i2] : null, d1, d2]
}

/** grid basis: blend of nearest + second-nearest patch, doubled-angle, smooth across the Voronoi seam */
function gridBasis(patches: Patch[]): BasisField {
  const grid = patchGrid(patches)
  return {
    name: 'grid',
    angle(p) {
      const [first, second, d1, d2] = nearestTwo(patches, grid, p)
      if (!first) return null
      if (!second) return first!.angle
      const w2 = clamp(0, 1, 1 - (d2 - d1) / SEAM_BAND)
      const sx = trig.cos(2 * first.angle) + w2 * trig.cos(2 * second.angle)
      const sy = trig.sin(2 * first.angle) + w2 * trig.sin(2 * second.angle)
      return sx === 0 && sy === 0 ? 0 : trig.atan2(sy, sx) / 2
    },
    weight: () => 1,
  }
}

/** streets converge on `center`: weight 1.5 at rInner fading linearly to 0 at rOuter, 0 inside rInner */
export function radialBasis(center: Pt, rInner: number, rOuter: number): BasisField {
  return {
    name: 'radial',
    angle: (p) => trig.atan2(center.y - p.y, center.x - p.x),
    weight(p) {
      const d = trig.hypot(p.x - center.x, p.y - center.y)
      return d < rInner || d >= rOuter ? 0 : 1.5 * (1 - (d - rInner) / (rOuter - rInner))
    },
  }
}

export interface ShoreProfile { setback(p: Pt): number; off(p: Pt): boolean }

export function shoreProfile(params: SectorParams): ShoreProfile {
  const n1 = valueNoise2D(hashSeed(params.seed, 'shore-setback'))
  const n2 = valueNoise2D(hashSeed(params.seed, 'shore-gap'))
  return {
    setback: (p) => SETBACK_MIN + SETBACK_SPAN * n1(p.x / SHORE_NOISE_M, p.y / SHORE_NOISE_M),
    off: (p) => n2(p.x / SHORE_NOISE_M, p.y / SHORE_NOISE_M) > SHORE_GAP_ABOVE,
  }
}

export function boundaryBasis(terrain: Terrain, profile: ShoreProfile): BasisField {
  // angle() then weight() are always called back-to-back for the same p by
  // the sample() cache fill — memoize the one-point lookback so we don't
  // walk every shoreline segment twice per point.
  let lastP: Pt | null = null
  let lastTangent: ReturnType<typeof shoreTangent> = null
  const tangentAt = (p: Pt) => {
    if (!lastP || lastP.x !== p.x || lastP.y !== p.y) {
      lastP = p
      lastTangent = shoreTangent(terrain, p, BOUNDARY_REACH)
    }
    return lastTangent
  }
  return {
    name: 'boundary',
    angle: (p) => tangentAt(p)?.angle ?? null,
    weight: (p) => {
      const tangent = tangentAt(p)
      if (!tangent) return 0
      if (tangent.course) return clamp(0, 1, 1 - tangent.dist / tangent.reachM)
      if (profile.off(p)) return 0
      const s = profile.setback(p)
      return clamp(0, 1, tangent.dist < s ? tangent.dist / s : 1 - (tangent.dist - s) / SHORE_BAND)
    },
  }
}

function noiseBasis(params: SectorParams, grid: BasisField): BasisField {
  const irr = effectiveIrregularity(params)
  const noise = fractalNoise2D(hashSeed(params.seed, 'field-noise'), 2)
  return {
    name: 'noise',
    angle: (p) => {
      const base = grid.angle(p)
      if (base === null) return null
      const offset = (noise(p.x / NOISE_SCALE, p.y / NOISE_SCALE) - 0.5) * 2 * NOISE_MAX
      return base + offset
    },
    weight: (p) => {
      const i = irr(p)
      return i > 0.4 ? 0.5 * i : 0
    },
  }
}

export function buildBasisFields(
  params: SectorParams,
  terrain: Terrain,
  _sizeM: number,
  patches: Patch[],
  extra: BasisField[] = [],
): BasisField[] {
  const grid = gridBasis(patches)
  const boundary = boundaryBasis(terrain, shoreProfile(params))
  const noise = noiseBasis(params, grid)
  return [grid, boundary, noise, ...extra]
}

export function buildRoadField(
  params: SectorParams,
  terrain: Terrain,
  sizeM: number,
  extra?: BasisField[],
): RoadField {
  const patches = buildPatches(params, terrain, sizeM)
  const bases = buildBasisFields(params, terrain, sizeM, patches, extra)

  // ponytail: lazy cache fill, precompute the whole grid if profiling says so
  const cols = Math.floor(sizeM / GRID_STEP) + 1
  const filled = new Uint8Array(cols * cols)
  const vx = new Float32Array(cols * cols)
  const vy = new Float32Array(cols * cols)

  /** fills the cell's vector on first use and returns its index into vx/vy */
  const cellVector = (ix: number, iy: number): number => {
    const idx = iy * cols + ix
    if (!filled[idx]) {
      const p = { x: ix * GRID_STEP, y: iy * GRID_STEP }
      let sx = 0
      let sy = 0
      for (const basis of bases) {
        const a = basis.angle(p)
        if (a === null) continue
        const w = basis.weight(p)
        if (w === 0) continue
        sx += w * trig.cos(2 * a)
        sy += w * trig.sin(2 * a)
      }
      vx[idx] = sx
      vy[idx] = sy
      filled[idx] = 1
    }
    return idx
  }

  const sample = (p: Pt): FieldSample => {
    const cx = clamp(0, cols - 1, p.x / GRID_STEP)
    const cy = clamp(0, cols - 1, p.y / GRID_STEP)
    const ix0 = Math.floor(cx)
    const iy0 = Math.floor(cy)
    const ix1 = Math.min(cols - 1, ix0 + 1)
    const iy1 = Math.min(cols - 1, iy0 + 1)
    const fx = cx - ix0
    const fy = cy - iy0
    const i00 = cellVector(ix0, iy0), i10 = cellVector(ix1, iy0)
    const i01 = cellVector(ix0, iy1), i11 = cellVector(ix1, iy1)
    const x00 = vx[i00], y00 = vy[i00], x10 = vx[i10], y10 = vy[i10]
    const x01 = vx[i01], y01 = vy[i01], x11 = vx[i11], y11 = vy[i11]
    const sx = (x00 * (1 - fx) + x10 * fx) * (1 - fy) + (x01 * (1 - fx) + x11 * fx) * fy
    const sy = (y00 * (1 - fx) + y10 * fx) * (1 - fy) + (y01 * (1 - fx) + y11 * fx) * fy
    const theta = sx === 0 && sy === 0 ? 0 : trig.atan2(sy, sx) / 2
    const major = { x: trig.cos(theta), y: trig.sin(theta) }
    const minor = { x: -major.y, y: major.x }
    return { major, minor }
  }

  return { sizeM, patches, sample }
}
