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
export function buildElevation(seed: number, p: MetroWaterParams): { h: Float64Array; coastClass: CoastClass; seaDir: Pt | null } {
  const rng = mulberry32(hashSeed(seed, 'hydro-elev'))
  const coastClass: CoastClass = p.sea ? mulberry32(hashSeed(seed, 'hydro-coast')).pick(CLASSES) : 'none'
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
    h[j * N + i] = e
  }
  return { h, coastClass, seaDir }
}

