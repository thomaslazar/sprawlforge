import * as trig from '../math'
import type { Pt } from '../geometry'
import { fractalNoise2D } from '../noise'
import { hashSeed, mulberry32 } from '../rng'
import { CELL, METRO_SIZE, N, type CoastClass, type MetroWaterParams } from './types'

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
export function buildElevation(seed: number, p: MetroWaterParams, coveV?: number): { h: Float64Array; coastClass: CoastClass; seaDir: Pt | null; coveAt: Pt | null; coveHead: Pt | null } {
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
      const coast = u0 + 0.06 * (warp!(i, j) - 0.5) + bow * (1 - 4 * (v - 0.5) ** 2)
      e = (u - coast) * 120 + 16 * n
      // ridges ride the inland side only (u-faded, so the sea border stays below 0)
      for (const r of ridges) e += u * r.a * bump((v - r.v0 - 0.15 * (ridgeNoise!(i, j) - 0.5)) / r.w)
      const dv = v - lat0
      const inland = bump(Math.min(1, u / 0.9)) // 1 at the sea border, fading to 0 inland
      switch (coastClass) {
        case 'shelf': e += 10 * (0.3 - u) * (1 - u); break // gentle extra tilt
        case 'bight': e -= 60 * bump(trig.hypot(dv, u - coast) / bightR) * (1 - u); break
        case 'headland': e += 70 * bump(trig.hypot(dv / 0.12, (u - 0.22) / 0.16)); break
        case 'estuary': e -= 55 * bump(dv / (0.05 + 0.1 * Math.max(0, 0.7 - u))) * inland; break
        case 'sound': {
          const chain = 0.5 + 0.5 * (chainNoise!(i, j) - 0.5) * 4 // island spacing along the coast
          e += 50 * Math.min(1, Math.max(0, chain)) * bump((u - (coast - 0.07)) / 0.04) // offshore chain
          e -= 40 * bump((u - (coast + 0.08)) / 0.07) * (1 - u)                    // calm channel behind it
          break
        }
      }
    }
    if (cove) { // flood the inlet: blend to -8 m across the last 100 m inside its outline
      const sd = coveSdf(cove, (u - u0) * METRO_SIZE, (v - cove.v) * METRO_SIZE) + 0.08 * (p.cove ?? 0) * (noiseM!(i, j) - 0.5)
      const t = Math.min(1, Math.max(0, -sd / 100)), rim = 0.4 * p.cove!
      // without a river tag: a cliff rim round the outline on the land side, so the inlet keeps its own catchment and no river drains into it (with one, the river's mouth is the inlet)
      if (!p.inflows) e += 25 * bump((sd - rim / 2) / (rim / 2)) * Math.min(1, Math.max(0, ((u - u0) * METRO_SIZE) / 400))
      e = e * (1 - t) - 8 * t
    }
    h[j * N + i] = e
  }
  // metro metres: three quarters up the inlet (where the window search aims) and just beyond its head (where a lakes tag puts a tarn)
  const at = (m: number): Pt | null => {
    if (!cove) return null
    const s = 0.5 - (u0 + m / METRO_SIZE), t = cove.v - 0.5
    return { x: (0.5 + s * seaDir!.x - t * seaDir!.y) * METRO_SIZE, y: (0.5 + s * seaDir!.y + t * seaDir!.x) * METRO_SIZE }
  }
  return { h, coastClass, seaDir, coveAt: cove && at(cove.boxes[0].u1 * 0.75), coveHead: cove && at(cove.boxes[0].u1 + 0.18 * p.cove!) }
}


/** one box of a cove outline in metres: inland distance u0..u1 from the coast, lateral half-width hw, corner radius r (0 = harbour) */
interface CoveBox { u0: number; u1: number; c: number; hw: number; r: number }
interface Cove { v: number; boxes: CoveBox[] }

/**
 * The bay tag's inlet (spec 9.4): a union of rounded boxes pointing inland from a seeded point on the coast, mouth 0.22-0.35 of the window edge for a ria and 0.3-0.5 for the other programmes, designed mouth / depth 0.25-0.45, at most 0.9 of the edge deep.
 * With a river tag the caller passes the lateral position of the main river's mouth.
 * Programmes: ria (narrow and deep, with a side arm), round bay, harbour (sharp rectilinear corners, a narrower throat behind a breakwater gap).
 */
function coveOf(seed: number, lat0: number, win: number, coveV?: number): Cove {
  const r = mulberry32(hashSeed(seed, 'hydro-cove')), kind = r.pick(['ria', 'round', 'harbour'] as const)
  const side = lat0 < 0.5 ? 1 : -1
  let v = Math.min(0.85, Math.max(0.15, lat0 + side * (0.25 + 0.1 * r.next())))
  if (coveV !== undefined) v = Math.min(0.85, Math.max(0.15, coveV)) // the lateral line of a through-river's mouth: the inlet takes it (index.ts)
  const mouth = win * (kind === 'ria' ? 0.22 + 0.13 * r.next() : 0.3 + 0.2 * r.next()), depth = Math.min(0.9 * win, mouth / (0.25 + 0.2 * r.next())), hw = mouth / 2 // the whole inlet fits one window
  const boxes: CoveBox[] = [{ u0: -win, u1: depth, c: 0, hw, r: kind === 'harbour' ? 0 : 0.45 * hw }]
  if (kind === 'ria') boxes.push({ u0: depth * 0.35, u1: depth * 0.85, c: (r.chance(0.5) ? 1 : -1) * hw * 1.6, hw: hw * 0.55, r: 0.3 * hw }) // a side arm
  if (kind === 'round') boxes.push({ u0: depth * 0.5, u1: depth * 1.1, c: (r.next() - 0.5) * hw * 0.6, hw: hw * 0.6, r: 0.5 * hw }) // a lobe at the head: the outline is never one arc
  if (kind === 'harbour') boxes.push({ u0: depth * 0.6, u1: depth * 1.05, c: 0, hw: hw * 0.45, r: 0 }) // a basin behind the quay
  return { v, boxes }
}

/** signed distance (m, negative inside) to the union of a cove's rounded boxes at inland distance u, lateral offset w */
function coveSdf(c: Cove, u: number, w: number): number {
  let d = Infinity
  for (const b of c.boxes) {
    const cu = (b.u0 + b.u1) / 2, hu = (b.u1 - b.u0) / 2 - b.r, hv = b.hw - b.r
    const qx = Math.abs(u - cu) - hu, qy = Math.abs(w - b.c) - hv
    d = Math.min(d, trig.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - b.r)
  }
  return d
}
