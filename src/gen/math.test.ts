import { describe, expect, it } from 'vitest'
import { acos, asin, atan, atan2, cos, hypot, sin, tan } from './math'

describe('portable trig', () => {
  it('matches Math to about an ulp', () => {
    let s = 7; const r = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 }
    const near = (a: number, b: number) => Math.abs(a - b) <= 4e-16 * Math.max(1, Math.abs(b))
    for (let i = 0; i < 10000; i++) {
      const a = (r() * 2 - 1) * (i % 10 ? 10 : 5000), b = (r() * 2 - 1) * 10, u = r() * 2 - 1
      expect(near(sin(a), Math.sin(a)) && near(cos(a), Math.cos(a)) && near(atan(a), Math.atan(a)) && near(atan2(a, b), Math.atan2(a, b))
        && near(asin(u), Math.asin(u)) && near(acos(u), Math.acos(u)) && near(hypot(a, b), Math.hypot(a, b)), `${a} ${b} ${u}`).toBe(true)
      if (Math.abs(Math.cos(a)) > 1e-3) expect(Math.abs(tan(a) - Math.tan(a)) <= 1e-12 * Math.max(1, Math.abs(Math.tan(a)))).toBe(true)
    }
  })
  it('keeps the edge cases of Math', () => {
    for (const [y, x] of [[0, 0], [-0, 0], [0, -0], [-0, -0], [1, 0], [-1, 0], [0, -1], [-0, -1], [0, 1], [-0, 1], [1, -Infinity], [Infinity, 1]])
      expect(Object.is(atan2(y, x), Math.atan2(y, x)), `${y} ${x}`).toBe(true)
    expect([sin(NaN), cos(Infinity), atan(NaN), asin(2), acos(-2)].every(Number.isNaN)).toBe(true)
    expect([acos(1), acos(-1), asin(1), atan(Infinity)]).toEqual([0, Math.PI, Math.PI / 2, Math.PI / 2])
  })
})
