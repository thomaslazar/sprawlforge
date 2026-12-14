import * as trig from '../math'
import type { Pt } from '../geometry'
import { fractalNoise2D } from '../noise'
import { hashSeed, mulberry32 } from '../rng'
import { CELL, METRO_SIZE, N, type BayType, type CoastClass, type MetroWaterParams } from './types'

const CLASSES: readonly CoastClass[] = ['shelf', 'bight', 'headland', 'estuary', 'sound']
const SEA_DIRS: readonly Pt[] = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }]

/** smooth compact bump: 1 at d=0, 0 for |d| >= 1 (no exp: stays bit-exact across engines) */
const bump = (d: number): number => { const t = 1 - d * d; return t > 0 ? t * t : 0 }

/**
 * Samples `f` (noise coordinates = cell index * k) on every `step`th cell and bilinearly
 * interpolates: every term is low-frequency, so the fine cells need no noise call of their own.
 */
function lattice(f: (x: number, y: number) => number, step: number, k: number): (i: number, j: number) => number {
  const m = Math.ceil(N / step) + 1
  const g = new Float64Array(m * m)
  for (let b = 0; b < m; b++) for (let a = 0; a < m; a++) g[b * m + a] = f(a * step * k, b * step * k)
  return (i, j) => {
    const fx = (i + 0.5) / step, fy = (j + 0.5) / step
    const a = Math.floor(fx), b = Math.floor(fy), tx = fx - a, ty = fy - b
    return (g[b * m + a] * (1 - tx) + g[b * m + a + 1] * tx) * (1 - ty) + (g[(b + 1) * m + a] * (1 - tx) + g[(b + 1) * m + a + 1] * tx) * ty
  }
}

/**
 * Coarse metro elevation, N x N cells of CELL m, row-major (index y*N+x), metres, sea level 0.
 * With `sea`, the sea lies along one metro side (`seaDir`, axis-aligned unit vector) and the
 * coast-class mask shapes the shore; without, every cell is land.
 * Sea-side border cells are always < 0 and the opposite border > 0: every term except the
 * tilt and the noise is faded by inland distance u, and those two are small at the borders.
 */
export function buildElevation(seed: number, p: MetroWaterParams, coveV?: number): { h: Float64Array; coastClass: CoastClass; seaDir: Pt | null; coveAt: Pt | null; coveHead: Pt | null; bayType: BayType | null; coveAtPt: ((p: Pt) => { sd: number; cu: number; w: number; head: number }) | null; natural: ((p: Pt) => boolean) | null; harbour: Pt[] | null } {
  const rng = mulberry32(hashSeed(seed, 'hydro-elev'))
  const picked: CoastClass = p.sea ? mulberry32(hashSeed(seed, 'hydro-coast')).pick(CLASSES) : 'none'
  // a bay's inlet is the coast's feature: bight, estuary and sound shores would drown or hide it
  const coastClass: CoastClass = p.cove && (picked === 'bight' || picked === 'estuary' || picked === 'sound') ? 'shelf' : picked
  const seaDir = p.sea ? rng.pick(SEA_DIRS) : null
  const dir = seaDir ?? rng.pick(SEA_DIRS) // dry metro: same tilt, never crossing 0
  const k = CELL / 6000 // noise lattice units per cell
  const noise = lattice(fractalNoise2D(hashSeed(seed, 'hydro-noise'), 3), 4, k)
  const warp = p.sea ? lattice(fractalNoise2D(hashSeed(seed, 'hydro-coast-wobble'), 2), 4, k * 0.7) : null
  const ridgeNoise = p.sea ? lattice(fractalNoise2D(hashSeed(seed, 'hydro-ridge-n'), 2), 4, k) : null
  const chainNoise = coastClass === 'sound' ? lattice(fractalNoise2D(hashSeed(seed, 'hydro-noise'), 2), 2, k * 2.3) : null
  // 1-2 ridge lines: lateral position v0 and wobble phase, running across the tilt
  const ridges = Array.from({ length: rng.int(1, 2) }, () => ({ v0: 0.15 + 0.7 * rng.next(), w: 0.04 + 0.04 * rng.next(), a: 18 + 14 * rng.next() }))
  const u0 = 0.3 + 0.08 * rng.next() // coast line: fraction of the metro from the sea border
  const lat0 = 0.25 + 0.5 * rng.next() // lateral centre of the class feature (trunk mouth, headland, bight)
  // sound: the offshore chain hides the mainland shore, which would otherwise stay a straight line (T20): bow it to one side
  const bow = coastClass === 'sound' ? (mulberry32(hashSeed(seed, 'hydro-sound-bow')).chance(0.5) ? 1 : -1) * 0.1 : 0
  const bightR = (8000 + 7000 * rng.next()) / METRO_SIZE / 2 // 8-15 km across
  const cove = p.sea && p.cove ? coveOf(seed, lat0, p.cove!, coveV) : null
  const spit = p.sea && coastClass === 'estuary' ? { side: mulberry32(hashSeed(seed, 'hydro-spit')).chance(0.5) ? 1 : -1, from: 500 + 600 * mulberry32(hashSeed(seed, 'hydro-spit')).next() } : null
  const coastU = (i: number, j: number, v: number): number => u0 + 0.06 * (warp!(i, j) - 0.5) + bow * (1 - 4 * (v - 0.5) ** 2) // the nominal coast: e = 0 lies near it, up to a kilometre off (the noise)
  const noiseM = cove ? lattice(fractalNoise2D(hashSeed(seed, 'hydro-cove-n'), 2), 2, k * 1.5) : null
  const h = new Float64Array(N * N)
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const px = (i + 0.5) / N, py = (j + 0.5) / N
    const u = 1 - (0.5 + (px - 0.5) * dir.x + (py - 0.5) * dir.y) // 0 at the sea border, 1 inland
    const v = 0.5 + (py - 0.5) * dir.x - (px - 0.5) * dir.y        // lateral 0..1
    const n = noise(i, j) - 0.5                                     // -0.5..0.5
    let e: number
    if (!p.sea) {
      e = 40 + 30 * n + 12 * (u - 0.5)
    } else {
      const coast = coastU(i, j, v)
      e = (u - coast) * 120 + 16 * n
      // ridges ride the inland side only (u-faded, so the sea border stays below 0)
      for (const r of ridges) e += u * r.a * bump((v - r.v0 - 0.15 * (ridgeNoise!(i, j) - 0.5)) / r.w)
      const dv = v - lat0
      const inland = bump(Math.min(1, u / 0.9)) // 1 at the sea border, fading to 0 inland
      switch (coastClass) {
        case 'shelf': e += 10 * (0.3 - u) * (1 - u); break // gentle extra tilt
        case 'bight': e -= 60 * bump(trig.hypot(dv, u - coast) / bightR) * (1 - u); break
        case 'headland': e += 100 * bump(trig.hypot(dv / 0.12, (u - (coast - 0.04)) / 0.12)); break // on the coast it rides, so the promontory is always joined to the mainland (a fixed u left it an island when the coast lay inland)
        case 'estuary': e -= 55 * bump(dv / (0.05 + 0.1 * Math.max(0, 0.7 - u))) * inland; break
        case 'sound': {
          const chain = 0.5 + 0.5 * (chainNoise!(i, j) - 0.5) * 4 // island spacing along the coast
          e += 50 * Math.min(1, Math.max(0, chain)) * bump((u - (coast - 0.07)) / 0.04) // offshore chain
          e -= 40 * bump((u - (coast + 0.08)) / 0.07) * (1 - u)                    // calm channel behind it
          break
        }
      }
    }
    h[j * N + i] = e
  }
  // the shore line per lateral column (cells across the tilt), found on the base field and averaged over 9 columns: the spit and the cove sit on the coast as it is, not on its nominal line
  const col = (v: number) => Math.min(N - 1, Math.max(0, Math.round(v * N - 0.5))), cellAt = (c: number, kk: number) => { // lateral column c, depth index kk -> cell (i, j)
    const px = dir.x ? (dir.x > 0 ? 1 - (kk + 0.5) / N : (kk + 0.5) / N) : (dir.y > 0 ? 1 - (c + 0.5) / N : (c + 0.5) / N), py = dir.x ? (dir.x > 0 ? (c + 0.5) / N : 1 - (c + 0.5) / N) : (dir.y > 0 ? 1 - (kk + 0.5) / N : (kk + 0.5) / N)
    return { i: Math.min(N - 1, Math.floor(px * N)), j: Math.min(N - 1, Math.floor(py * N)) }
  }
  const shoreU = new Float64Array(N).fill(u0)
  let harbourShore = u0
  if (p.sea && (cove || spit)) {
    const raw = new Float64Array(N).fill(u0)
    for (let c = 0; c < N; c++) for (let kk = 0; kk + 1 < N; kk++) {
      const A = cellAt(c, kk), B = cellAt(c, kk + 1), ea = h[A.j * N + A.i], eb = h[B.j * N + B.i]
      if (ea < 0 && eb >= 0) { raw[c] = (kk + 0.5 + ea / (ea - eb)) / N; break }
    }
    for (let c = 0; c < N; c++) { let t = 0; for (let d = -4; d <= 4; d++) t += raw[Math.min(N - 1, Math.max(0, c + d))]; shoreU[c] = t / 9 }
    if (cove) { let t = 0; for (let d = -8; d <= 8; d++) t += shoreU[Math.min(N - 1, Math.max(0, col(cove.v) + d))]; harbourShore = t / 17 }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const px = (i + 0.5) / N, py = (j + 0.5) / N
      const u = 1 - (0.5 + (px - 0.5) * dir.x + (py - 0.5) * dir.y), v = 0.5 + (py - 0.5) * dir.x - (px - 0.5) * dir.y
      let e = h[j * N + i]
    if (p.sea && spit) { // a spit across one flank of the funnel mouth: a one-cell row of land on the coast, tapering to the free tip
      const cu = (u - shoreU[col(lat0 + 0.14 * spit.side)]) * METRO_SIZE, t = (v - lat0) * METRO_SIZE * spit.side // on the shore line beside the funnel (the columns inside it run to its head)
      if (cu >= -125 && cu < 125 && t > spit.from && t < 3600) e = Math.max(e, 30 * Math.min(1, (t - spit.from) / 700))
    }
    if (cove) { // flood the inlet: blend to -8 m across the last 100 m inside its outline
      const cu = (u - (cove.kind === 'harbour' ? harbourShore : shoreU[col(v)])) * METRO_SIZE, w = (v - cove.v) * METRO_SIZE // the harbour keeps one straight shore line: its walls then lie along cell rows and columns
      if (cove.kind === 'harbour') { // the basin itself is a vector ring (below); the raster floods only the cells a whole cell inside it, so its contour stays within the ring
        const hw = cove.boxes[0].hw
        if (Math.abs(w) < hw + 400 && Math.abs(cu) < 1000) e = cu < 0 ? Math.min(e, -8) : Math.max(e, 8) // a straight reclaimed front 400 m either side of the basin: the coast there is the one shore line the ring starts on
        if (cu < cove.head - CELL && Math.abs(w) < hw - CELL) e = -8
      } else {
        const sd = coveSdf(cove, cu, w) + 0.08 * (p.cove ?? 0) * (noiseM!(i, j) - 0.5)
        const t = Math.min(1, Math.max(0, -sd / 100)), rim = 0.4 * p.cove!
        // without a river tag: a cliff rim round the outline on the land side, so the inlet keeps its own catchment and no river drains into it (with one, the river's mouth is the inlet); a lagoon keeps its barrier free of it
        if (!p.inflows) e += 25 * bump((sd - rim / 2) / (rim / 2)) * Math.min(1, Math.max(0, (cu - (cove.kind === 'lagoon' ? BARRIER_M : 0)) / 400))
        e = e * (1 - t) - 8 * t
      }
      if (cove.barrier) { // lagoon: the land between the sea and the lagoon is held above 12 m, but for the inlet cell (one cell column, so it stays narrower than 0.2 of the lagoon)
        const b = cove.barrier, wb = w - b.c
        if (Math.abs(wb) <= b.hw) {
          if (wb - b.gap >= -CELL / 2 && wb - b.gap < CELL / 2 && cu >= -400 && cu < BARRIER_M) e = Math.min(e, -2)
          else if (cu >= -60 && cu < BARRIER_M) e = Math.max(e, 12)
        }
      }
      if (cove.mole) { // harbour: a breakwater off the mouth, detached from the shore
        const m = cove.mole, cm = (u - shoreU[col(cove.v)]) * METRO_SIZE // one common shore line: the breakwater is one straight row of cells
        if (cm >= m.u0 && cm < m.u1 && Math.abs(w - m.c) <= m.hw) e = Math.max(e, 6)
      }
    }
      h[j * N + i] = e
    }
  }
  // metro metres: three quarters up the inlet (where the window search aims) and just beyond its head (where a lakes tag puts a tarn)
  const at = (m: number): Pt | null => {
    if (!cove) return null
    const s = 0.5 - (shoreU[col(cove.v)] + m / METRO_SIZE), t = cove.v - 0.5
    return { x: (0.5 + s * seaDir!.x - t * seaDir!.y) * METRO_SIZE, y: (0.5 + s * seaDir!.y + t * seaDir!.x) * METRO_SIZE }
  }
  // a metro point against the cove: signed distance (m, negative inside) to its water, inland distance cu from the shore, lateral offset w and the cove's depth; the coast stretches round it are typed after the cove (coast.ts)
  const coveAtPt = cove ? (q: Pt) => {
    const a = q.x / METRO_SIZE - 0.5, b = q.y / METRO_SIZE - 0.5, u = 1 - (0.5 + a * dir.x + b * dir.y), v = 0.5 + b * dir.x - a * dir.y
    const cu = (u - shoreU[col(v)]) * METRO_SIZE, w = (v - cove.v) * METRO_SIZE
    return { sd: coveSdf(cove, cu, w), cu, w, head: cove.head }
  } : null
  // where the shore is natural by design: round a bay inlet other than the harbour, and along the spit of an estuary mouth (waterfront.ts never builds it, coast.ts roughens it)
  const natural = cove || spit ? (q: Pt): boolean => {
    if (cove && cove.kind !== 'harbour' && coveAtPt!(q).sd < NATURAL_M) return true
    if (!spit) return false
    const a = q.x / METRO_SIZE - 0.5, b = q.y / METRO_SIZE - 0.5, u = 1 - (0.5 + a * dir.x + b * dir.y), v = 0.5 + b * dir.x - a * dir.y
    const t = (v - lat0) * METRO_SIZE * spit.side
    return Math.abs((u - shoreU[col(lat0 + 0.14 * spit.side)]) * METRO_SIZE) < NATURAL_M && t > spit.from - 700 && t < 4300
  } : null
  // the harbour basin in metro metres: a rectangle from the one shore line (20 m into the sea, so the mouth is open) to the head, the throat's width, axis-aligned to the shore
  const harbour = cove?.kind === 'harbour' ? ([[-SEA_MARGIN_M, -1], [-SEA_MARGIN_M, 1], [cove.head, 1], [cove.head, -1]] as const).map(([cu, k]) => {
    const s = 0.5 - (harbourShore + cu / METRO_SIZE), t = cove.v + (k * cove.boxes[0].hw) / METRO_SIZE - 0.5
    return { x: (0.5 + s * dir.x - t * dir.y) * METRO_SIZE, y: (0.5 + s * dir.y + t * dir.x) * METRO_SIZE }
  }) : null
  return { h, coastClass, seaDir, coveAt: cove && at(cove.aim), coveHead: cove && at(cove.head + 0.18 * p.cove!), bayType: cove?.kind ?? null, coveAtPt, natural, harbour }
}


/** coast stretches within this many m of a natural bay's water are the bay's shore: never built, always refined (coast.ts, waterfront.ts) */
export const NATURAL_M = 700
const SEA_MARGIN_M = 20
export const BARRIER_M = 330 // a lagoon's water starts this far inland of the coast: the barrier between it and the sea

/** one box of a cove outline in metres: inland distance u0..u1 from the coast, lateral centre c and half-width hw, corner radius r (0 = harbour) */
interface CoveBox { u0: number; u1: number; c: number; hw: number; r: number }
interface Cove {
  v: number; kind: BayType; boxes: CoveBox[]
  smooth: number                                    // smooth-union radius, m: 0 keeps the rectilinear corners (harbour)
  aim: number; head: number                         // inland distance (m) of the window search's aim point and of the head
  barrier?: { c: number; hw: number; gap: number }  // lagoon: lateral centre, half-length and the inlet's lateral offset, m
  mole?: { u0: number; u1: number; c: number; hw: number } // harbour: the breakwater, m
}

/**
 * The bay tag's inlet (spec 9.4), one of five types drawn from its own rng. Every outline is a union of rounded boxes that
 * points inland from a seeded point on the coast; the natural types are smooth-unioned, so the walls curve (no straight run for the refine to leave bare).
 * Lengths follow the window edge `win`; the whole inlet fits one window. With a river tag the caller passes the lateral position of the main river's mouth.
 *  - ria: a narrow, deep valley that doglegs and has a side arm;
 *  - funnel: a trumpet narrowing to its head, four stacked boxes merged;
 *  - bight: a wide bowl with an uneven head;
 *  - harbour: one rectangular basin with sharp corners and a breakwater row off the mouth;
 *  - lagoon: a lobed water body behind a barrier of land, joined to the sea by one inlet cell.
 */
function coveOf(seed: number, lat0: number, win: number, coveV?: number): Cove {
  const r = mulberry32(hashSeed(seed, 'hydro-cove')), kind = r.pick(['ria', 'funnel', 'bight', 'harbour', 'lagoon'] as const)
  const side = lat0 < 0.5 ? 1 : -1, sgn = r.chance(0.5) ? 1 : -1
  let v = Math.min(0.85, Math.max(0.15, lat0 + side * (0.25 + 0.1 * r.next())))
  if (coveV !== undefined) v = Math.min(0.85, Math.max(0.15, coveV)) // the lateral line of a through-river's mouth: the inlet takes it (index.ts)
  const cap = 0.9 * win
  switch (kind) {
    case 'ria': {
      const mouth = win * (0.22 + 0.13 * r.next()), depth = Math.min(cap, mouth / (0.25 + 0.2 * r.next())), hw = mouth / 2
      return { v, kind, smooth: 0.8 * hw, aim: depth * 0.75, head: depth, boxes: [
        { u0: -win, u1: depth * 0.5, c: 0, hw, r: 0.45 * hw },
        { u0: depth * 0.3, u1: depth * 0.8, c: sgn * hw * 0.8, hw: hw * 0.75, r: 0.4 * hw },
        { u0: depth * 0.6, u1: depth, c: -sgn * hw * 0.1, hw: hw * 0.55, r: 0.4 * hw },
        { u0: depth * 0.3, u1: depth * 0.7, c: -sgn * hw * 1.7, hw: hw * 0.45, r: 0.35 * hw }, // a side arm
      ] }
    }
    case 'funnel': {
      const hw0 = win * (0.15 + 0.1 * r.next()), depth = Math.min(cap, 2 * hw0 / (0.3 + 0.15 * r.next()))
      return { v, kind, smooth: 0.9 * hw0, aim: depth * 0.75, head: depth, boxes: [0, 1, 2, 3].map(k => { const t = k / 3, hw = hw0 * (1 - 0.75 * t); return { u0: -win, u1: depth * (0.35 + 0.65 * t), c: sgn * 0.2 * hw0 * t, hw, r: 0.5 * hw } }) }
    }
    case 'bight': {
      const mouth = win * (0.4 + 0.15 * r.next()), depth = Math.min(cap, mouth / (0.6 + 0.15 * r.next())), hw = mouth / 2
      return { v, kind, smooth: 0.8 * hw, aim: depth * 0.75, head: depth, boxes: [
        { u0: -win, u1: depth * 0.7, c: 0, hw, r: 0.8 * hw },
        { u0: depth * 0.3, u1: depth, c: -sgn * hw * 0.35, hw: hw * 0.55, r: 0.5 * hw },
        { u0: depth * 0.4, u1: depth * 0.9, c: sgn * hw * 0.55, hw: hw * 0.4, r: 0.4 * hw },
      ] }
    }
    case 'harbour': {
      const mouth = Math.max(win * (0.3 + 0.2 * r.next()), 2 * CELL * 1.2), depth = Math.min(cap, mouth / (0.25 + 0.2 * r.next())), hw = mouth / 2
      return { v, kind, smooth: 0, aim: depth * 0.75, head: depth, boxes: [
        { u0: -win, u1: depth, c: 0, hw, r: 0 }, // one box: a stepped basin leaves diagonal chords on the 250 m raster
      ], mole: { u0: -420, u1: -170, c: sgn * hw * 0.15, hw: hw * 1.3 } }
    }
    default: { // lagoon
      const ext = win * (0.55 + 0.3 * r.next()), hw = ext / 2, d = Math.min(cap - BARRIER_M, ext * (0.3 + 0.15 * r.next()))
      const w0 = BARRIER_M, w1 = BARRIER_M + d
      return { v, kind, smooth: 0.35 * hw, aim: w0 + 0.5 * d, head: w1, boxes: [
        { u0: w0, u1: w1, c: 0, hw, r: 0.5 * Math.min(hw, d / 2) },
        { u0: w0, u1: w0 + 0.6 * d, c: -hw * 0.75, hw: hw * 0.35, r: 0.3 * d },
        { u0: w0, u1: w0 + 0.7 * d, c: hw * 0.8, hw: hw * 0.3, r: 0.3 * d },
        { u0: w0 + 0.5 * d, u1: w1 + 0.15 * d, c: sgn * hw * 0.25, hw: hw * 0.4, r: 0.3 * d },
      ], barrier: { c: 0, hw: hw * 1.25, gap: sgn * hw * (0.3 + 0.3 * r.next()) } }
    }
  }
}

/** signed distance (m, negative inside) to the union of a cove's rounded boxes at inland distance u, lateral offset w; smooth-unioned (polynomial smin) unless `smooth` is 0 */
function coveSdf(c: Cove, u: number, w: number): number {
  let d = Infinity
  for (const b of c.boxes) {
    const cu = (b.u0 + b.u1) / 2, hu = (b.u1 - b.u0) / 2 - b.r, hv = b.hw - b.r
    const qx = Math.abs(u - cu) - hu, qy = Math.abs(w - b.c) - hv
    const e = trig.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - b.r
    if (!c.smooth || d === Infinity) d = Math.min(d, e)
    else { const k = c.smooth, h = Math.max(k - Math.abs(d - e), 0) / k; d = Math.min(d, e) - h * h * k / 4 }
  }
  return d
}
