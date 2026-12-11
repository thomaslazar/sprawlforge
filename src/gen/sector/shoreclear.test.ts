import { describe, expect, it } from 'vitest'
import type { Road, Terrain } from '../types'
import { clearShore } from './shoreclear'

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
    expect(endX(r)).toBeLessThanOrEqual(100 - 6 + 0.01)
    expect(endX(r)).toBeGreaterThan(90)
  })
  it('a quay needs less than a beach', () => {
    const [q] = clearShore([road('S1', 'street', 9, [[0, 0], [100, 0]])], terrain('quay'))
    const [b] = clearShore([road('S1', 'street', 9, [[0, 0], [100, 0]])], terrain('beach'))
    expect(endX(q)).toBeGreaterThan(endX(b))
    expect(endX(q)).toBeLessThanOrEqual(100 - 2.6 + 0.01)
  })
  it('an arterial converging on the shore at a shallow angle is cut where its flank meets the symbol', () => {
    // 18 m wide: the flank on the water side meets the quay's 2.6 m when the centre is 9 + 2.6 m off the line
    const [r] = clearShore([road('A1', 'arterial', 18, [[50, -400], [100, 100]])], terrain('quay'))
    expect(endX(r)).toBeLessThanOrEqual(100 - 9 - 2.6 + 0.5)
    expect(endX(r)).toBeGreaterThan(80)
  })
  it('a street that is clear already, a deck, a highway and a junction stay as they are', () => {
    const far = road('S1', 'street', 9, [[0, 0], [60, 0]])
    const deck = road('A1-b1', 'arterial', 18, [[60, 40], [140, 40]], { bridge: true })
    const hw = road('H1', 'highway', 30, [[0, 80], [100, 80]])
    const side = road('S2', 'street', 9, [[0, 120], [100, 120]])
    const cross = road('S3', 'street', 9, [[100, 120], [100, 200]]) // ends on S2's end: S2's end is a junction
    const out = clearShore([far, deck, hw, side, cross], terrain('beach'))
    expect(out.find((r) => r.id === 'S1')).toBe(far)
    expect(out.find((r) => r.id === 'A1-b1')).toBe(deck)
    expect(out.find((r) => r.id === 'H1')).toBe(hw)
    expect(out.find((r) => r.id === 'S2')!.points.at(-1)).toEqual(pt(100, 120))
  })
  it('a road that is left shorter than 20 m by the cut is dropped, a longer remainder stays', () => {
    expect(clearShore([road('S1', 'street', 9, [[80, 0], [120, 0]])], terrain('beach'))).toEqual([]) // 80..~94: 14 m left
    expect(clearShore([road('S2', 'street', 9, [[60, 0], [120, 0]])], terrain('beach'))).toHaveLength(1) // 60..~94: 34 m
  })
  it('only the roads the predicate selects are cut', () => {
    const st = road('S1', 'street', 9, [[0, 0], [100, 0]]), ar = road('A1', 'arterial', 18, [[0, 50], [100, 50]])
    const out = clearShore([st, ar], terrain('beach'), (r) => r.class === 'street')
    expect(out.find((r) => r.id === 'A1')).toBe(ar)
    expect(endX(out.find((r) => r.id === 'S1')!)).toBeLessThan(100)
  })
})
