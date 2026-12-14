import { describe, expect, it } from 'vitest'
import type { Road, Terrain } from '../types'
import { polylineLength } from '../geometry'
import { clearShore, offShore } from './shoreclear'

const pt = (x: number, y: number) => ({ x, y })
/** water east of x = 100, one shore line of `type` along its edge */
const terrain = (type: string): Terrain => ({
  water: [[[[100, -500], [600, -500], [600, 500], [100, 500], [100, -500]]]],
  land: [], bodies: [], reaches: [], streams: [],
  shores: [{ id: 's', bodyId: 'w', type, line: [pt(100, -500), pt(100, 500)] }],
} as unknown as Terrain)
const road = (id: string, cls: Road['class'], width: number, pts: Array<[number, number]>, extra: Partial<Road> = {}): Road =>
  ({ id, class: cls, width, name: null, points: pts.map(([x, y]) => pt(x, y)), ...extra })
const endX = (r: Road) => Math.max(...r.points.map((p) => p.x))

describe('clearShore', () => {
  it('a street ending on a beach stops with its end edge clear of the 9 m strip', () => {
    const [r] = clearShore([road('S1', 'street', 9, [[0, 0], [100, 0]])], terrain('beach'))
    expect(endX(r)).toBeLessThanOrEqual(100 - 4.5 - 4 + 0.01)
    expect(endX(r)).toBeGreaterThan(88)
  })
  it('a quay needs less than a beach', () => {
    const [q] = clearShore([road('S1', 'street', 9, [[0, 0], [100, 0]])], terrain('quay'))
    const [b] = clearShore([road('S1', 'street', 9, [[0, 0], [100, 0]])], terrain('beach'))
    expect(endX(q)).toBeGreaterThan(endX(b))
    expect(endX(q)).toBeLessThanOrEqual(100 - 1.1 - 4 + 0.01)
  })
  it('an arterial converging on the shore at a shallow angle is cut where its flank meets the symbol', () => {
    // 18 m wide: the flank on the water side meets the quay's 2.6 m when the centre is 9 + 2.6 m off the line
    const [r] = clearShore([road('A1', 'arterial', 18, [[50, -400], [100, 100]])], terrain('quay'))
    expect(endX(r)).toBeLessThanOrEqual(100 - 9 - 1.1 - 4 + 0.5)
    expect(endX(r)).toBeGreaterThan(80)
  })
  it('a street that is clear already, a deck, a highway and a junction stay as they are', () => {
    const far = road('S1', 'street', 9, [[0, 0], [60, 0]])
    const deck = road('A1-b1', 'arterial', 18, [[60, 40], [140, 40]], { bridge: true })
    const hw = road('H1', 'highway', 30, [[0, 80], [100, 80]])
    const side = road('S2', 'street', 9, [[0, 120], [100, 120]])
    const cross = road('S3', 'street', 9, [[50, 200], [100, 120]]) // ends on S2's end: S2's end is a junction
    const out = clearShore([far, deck, hw, side, cross], terrain('beach'))
    expect(out.find((r) => r.id === 'S1')).toBe(far)
    expect(out.find((r) => r.id === 'A1-b1')).toBe(deck)
    expect(out.find((r) => r.id === 'H1')).toBe(hw)
    expect(out.find((r) => r.id === 'S2')!.points.at(-1)).toEqual(pt(100, 120))
  })
  it('an arterial tip is no junction for a street end resting on it: both are cut clear of the symbol', () => {
    const ar = road('A1', 'arterial', 18, [[0, 0], [95, 0]]), st = road('S1', 'street', 9, [[20, -60], [95, 0]]) // the street ends on the arterial's tip
    const out = clearShore([ar, st], terrain('cliff'))
    expect(endX(out.find((r) => r.id === 'A1')!)).toBeLessThanOrEqual(100 - 5 - 4 + 0.01) // the end edge clears the symbol
    expect(endX(out.find((r) => r.id === 'S1')!)).toBeLessThan(95) // the street's end rested on the old tip: cut too, it is no anchor now
  })
  it('a short hook at an arterial tip beside the shore goes', () => {
    const [r] = clearShore([road('A1', 'arterial', 18, [[0, 0], [82, 0], [84, 3.5]])], terrain('cliff')) // 4 m last segment turning 60 degrees, 16 m off the line: the end edge is clear of the symbol, the flank of the hook is not
    expect(r.points.at(-1)).toEqual(pt(82, 0))
  })
  it('a road that is left shorter than 20 m by the cut is dropped, a longer remainder stays', () => {
    expect(clearShore([road('S1', 'street', 9, [[80, 0], [120, 0]])], terrain('beach'))).toEqual([]) // 80..~94: 14 m left
    expect(clearShore([road('S2', 'street', 9, [[60, 0], [120, 0]])], terrain('beach'))).toHaveLength(1) // 60..~94: 34 m
  })
  it('a street resting on a stub that is dropped in the same pass is cut too', () => {
    const stub = road('S1', 'street', 9, [[80, -40], [100, -40]]) // cut to ~11 m, dropped
    const feeder = road('S2', 'street', 9, [[30, -100], [90, -40]]) // its end rests on the stub, inside the symbol
    const out = clearShore([stub, feeder], terrain('beach'))
    expect(out.map((r) => r.id)).toEqual(['S2'])
    expect(endX(out[0])).toBeLessThan(90)
  })
  it('only the roads the predicate selects are cut', () => {
    const st = road('S1', 'street', 9, [[0, 0], [100, 0]]), ar = road('A1', 'arterial', 18, [[0, 50], [100, 50]])
    const out = clearShore([st, ar], terrain('beach'), (r) => r.class === 'street')
    expect(out.find((r) => r.id === 'A1')).toBe(ar)
    expect(endX(out.find((r) => r.id === 'S1')!)).toBeLessThan(100)
  })
})

describe('offShore', () => {
  const clearM = (type: string, hw: number) => hw + { quay: 1.1, beach: 4.5 }[type]! + 4
  const along = (x0: number, x1: number) => Array.from({ length: 41 }, (_, i) => [x0 + ((x1 - x0) * i) / 40, -200 + 10 * i] as [number, number])
  it('an arterial running along a quay moves inland until its flank clears the symbol, none of it is cut', () => {
    const a = road('A1', 'arterial', 18, along(95, 95))
    const [r] = offShore([a], terrain('quay'))
    expect(polylineLength(r.points)).toBeGreaterThanOrEqual(polylineLength(a.points) - 0.01)
    for (const p of r.points) expect(100 - p.x).toBeGreaterThanOrEqual(clearM('quay', 9) - 0.01)
    expect(Math.abs(r.points[0].y - a.points[0].y)).toBeLessThan(1)
  })
  it('a road already clear, a road meeting the shore head on, a deck and a street stay as they are', () => {
    const far = road('A1', 'arterial', 18, along(40, 40)), head = road('A2', 'arterial', 18, [[0, 0], [60, 0], [95, 0]])
    const deck = road('A3-b1', 'arterial', 18, along(98, 98), { bridge: true }), st = road('S1', 'street', 9, along(98, 98))
    const out = offShore([far, head, deck, st], terrain('quay'))
    expect(out).toEqual([far, head, deck, st])
  })
  it('the end of a road resting on a moved road moves with it', () => {
    const a = road('A1', 'arterial', 18, along(95, 95)), t = road('A2', 'arterial', 18, [[0, 0], [95, 0]])
    const out = offShore([a, t], terrain('quay'))
    const at = out[1].points.at(-1)!
    expect(Math.min(...out[0].points.slice(0, -1).map((p, i) => dist(p, out[0].points[i + 1], at)))).toBeLessThan(0.5)
  })
})
function dist(a: { x: number; y: number }, b: { x: number; y: number }, p: { x: number; y: number }) {
  const dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}
