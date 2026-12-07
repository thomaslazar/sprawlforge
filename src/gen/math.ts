/**
 * Portable trig: Math.sin / cos / atan2 / hypot ... are "implementation-approximated" in JavaScript,
 * and V8 versions disagree in the last bit (node 22 vs Chromium 151: about 1 input in 10), as do
 * other engines (Safari). One bit grows into a different map, so the generator computes these from
 * + - * / and sqrt only, which IEEE 754 fixes exactly: the same seed is the same map everywhere.
 * Kernels after fdlibm (Sun, 1993); accurate to an ulp or two, which the generator never notices.
 */

const PIO2_1 = 1.57079632673412561417e+00, PIO2_2 = 6.07710050630396597660e-11, PIO2_3 = 2.02226624871116645580e-21
const S1 = -1.66666666666666324348e-01, S2 = 8.33333333332248946124e-03, S3 = -1.98412698298579493134e-04
const S4 = 2.75573137070700676789e-06, S5 = -2.50507602534068634195e-08, S6 = 1.58969099521155010221e-10
const C1 = 4.16666666666666019037e-02, C2 = -1.38888888888741095749e-03, C3 = 2.48015872894767294178e-05
const C4 = -2.75573143513906633035e-07, C5 = 2.08757232129817482790e-09, C6 = -1.13596475577881948265e-11

const kSin = (x: number): number => { const z = x * x; return x + z * x * (S1 + z * (S2 + z * (S3 + z * (S4 + z * (S5 + z * S6))))) }
const kCos = (x: number): number => { const z = x * x; return 1 - (0.5 * z - z * z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))))) }

// ponytail: three-part Cody-Waite reduction, exact for |x| < 2^20 (1e6 rad); beyond that it drifts but stays deterministic
const reduce = (x: number): [number, number] => { const n = Math.round(x * 0.63661977236758134308); return [((x - n * PIO2_1) - n * PIO2_2) - n * PIO2_3, n & 3] }

export function sin(x: number): number {
  if (!Number.isFinite(x)) return NaN
  const [y, q] = reduce(x)
  return q === 0 ? kSin(y) : q === 1 ? kCos(y) : q === 2 ? -kSin(y) : -kCos(y)
}

export function cos(x: number): number {
  if (!Number.isFinite(x)) return NaN
  const [y, q] = reduce(x)
  return q === 0 ? kCos(y) : q === 1 ? -kSin(y) : q === 2 ? -kCos(y) : kSin(y)
}

export const tan = (x: number): number => sin(x) / cos(x)

const ATANHI = [4.63647609000806093515e-01, 7.85398163397448278999e-01, 9.82793723247329054082e-01, 1.57079632679489655800e+00]
const ATANLO = [2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17]
const AT = [3.33333333333329318027e-01, -1.99999999998764832476e-01, 1.42857142725034663711e-01, -1.11111104054623557880e-01,
  9.09088713343650656196e-02, -7.69187620504482999495e-02, 6.66107313738753120669e-02, -5.83357013379057348645e-02,
  4.97687799461593236017e-02, -3.65315727442169155270e-02, 1.62858201153657823623e-02]

export function atan(v: number): number {
  if (Number.isNaN(v)) return NaN
  let x = Math.abs(v), id = -1
  if (x >= 0.4375) {
    if (x < 1.1875) { if (x < 0.6875) { id = 0; x = (2 * x - 1) / (2 + x) } else { id = 1; x = (x - 1) / (x + 1) } }
    else if (x < 2.4375) { id = 2; x = (x - 1.5) / (1 + 1.5 * x) }
    else { id = 3; x = -1 / x }
  }
  const z = x * x, w = z * z
  const s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))))
  const s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))))
  const r = id < 0 ? x - x * (s1 + s2) : ATANHI[id] - ((x * (s1 + s2) - ATANLO[id]) - x)
  return v < 0 ? -r : r
}

const PI = 3.14159265358979311600e+00, PI_LO = 1.2246467991473531772e-16
const neg = (y: number): boolean => y < 0 || Object.is(y, -0)

export function atan2(y: number, x: number): number {
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN
  if (x === 0) return y === 0 ? (neg(x) ? (neg(y) ? -PI : PI) : y) : y > 0 ? PI / 2 : -PI / 2
  if (y === 0) return x > 0 ? y : neg(y) ? -PI : PI
  const z = atan(Math.abs(y / x))
  if (x > 0) return y < 0 ? -z : z
  return y > 0 ? PI - (z - PI_LO) : (z - PI_LO) - PI
}

export const asin = (x: number): number => atan2(x, Math.sqrt((1 - x) * (1 + x)))
export const acos = (x: number): number => atan2(Math.sqrt((1 - x) * (1 + x)), x)

/** plain sqrt of the squares: the generator's lengths never come near overflow */
export const hypot = (x: number, y: number): number => Math.sqrt(x * x + y * y)
