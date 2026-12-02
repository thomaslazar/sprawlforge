import { describe, expect, it } from 'vitest'
import { anchoredZoom, dragOffset, doubleTapZoom, initialView, isDoubleTap, panTo, pinch, viewBoxFor, renderWindowFor, visibleRectFor, rectContains, clampRect, resizeView, MAX_ZOOM, MIN_ZOOM, ZOOM_STEP, type Pt, type View } from './gesture'

const worldAt = (v: View, p: Pt) => ({ x: (p.x - v.x) / v.zoom, y: (p.y - v.y) / v.zoom })
const same = (a: Pt, b: Pt) => {
  expect(a.x).toBeCloseTo(b.x)
  expect(a.y).toBeCloseTo(b.y)
}

describe('anchoredZoom', () => {
  it('keeps the world point under the anchor fixed', () => {
    const v = { x: 30, y: -20, zoom: 2 }
    const c = { x: 100, y: 80 }
    const r = anchoredZoom(v, 3, c)
    same(worldAt(r, c), worldAt(v, c))
    expect(r.zoom).toBe(3)
  })
  it('works at the map centre for the button step', () => {
    const v = { x: 30, y: -20, zoom: 2 }
    const c = { x: 200, y: 150 }
    const r = anchoredZoom(v, v.zoom * ZOOM_STEP, c)
    same(worldAt(r, c), worldAt(v, c))
    expect(r.zoom).toBeCloseTo(3)
  })
  it('clamps to the zoom range and still anchors', () => {
    const c = { x: 120, y: 60 }
    const v = { x: 0, y: 0, zoom: 19 }
    const r = anchoredZoom(v, 40, c)
    expect(r.zoom).toBe(MAX_ZOOM)
    same(worldAt(r, c), worldAt(v, c))
    expect(anchoredZoom({ x: 0, y: 0, zoom: 1 }, 0.01, c).zoom).toBe(MIN_ZOOM)
  })
})

describe('constants', () => {
  it('are pinned to the spec values', () => {
    expect([MIN_ZOOM, MAX_ZOOM, ZOOM_STEP]).toEqual([0.2, 20, 1.5])
  })
})

describe('pinch', () => {
  const P = (x: number, y: number): Pt => ({ x, y })
  it('spreading fingers zooms about the old midpoint and follows the new one', () => {
    const v = { x: 0, y: 0, zoom: 1 }
    const r = pinch(v, [P(100, 100), P(200, 100)], [P(50, 100), P(250, 100)])
    expect(r.zoom).toBeCloseTo(2)
    same(worldAt(r, P(150, 100)), worldAt(v, P(150, 100)))
  })
  it('zooming while the midpoint moves anchors at the previous midpoint, then pans', () => {
    const v = { x: 40, y: -15, zoom: 1.5 }
    const m0 = P(150, 100)
    const m1 = P(160, 120)
    const r = pinch(v, [P(100, 100), P(200, 100)], [P(60, 120), P(260, 120)])
    expect(r.zoom).toBeCloseTo(3)
    // world point under the old midpoint now sits under the new midpoint
    same(worldAt(r, m1), worldAt(v, m0))
    // pure zoom about m0 then the (10,20) midpoint delta
    const z = anchoredZoom(v, 3, m0)
    expect(r.x).toBeCloseTo(z.x + 10)
    expect(r.y).toBeCloseTo(z.y + 20)
  })
  it('moving together only pans', () => {
    const v = { x: 5, y: 7, zoom: 1.5 }
    const r = pinch(v, [P(100, 100), P(200, 100)], [P(110, 105), P(210, 105)])
    expect(r.zoom).toBeCloseTo(1.5)
    expect(r.x).toBeCloseTo(15)
    expect(r.y).toBeCloseTo(12)
  })
  it('clamps at the max zoom', () => {
    const r = pinch({ x: 0, y: 0, zoom: 19 }, [P(100, 100), P(110, 100)], [P(0, 100), P(300, 100)])
    expect(r.zoom).toBe(MAX_ZOOM)
  })
  it('zero previous distance returns the view unchanged', () => {
    const v = { x: 1, y: 2, zoom: 3 }
    expect(pinch(v, [P(5, 5), P(5, 5)], [P(0, 0), P(9, 9)])).toBe(v)
  })
})

describe('pan hand-over', () => {
  it('does not jump after a pinch and then moves one to one', () => {
    const P = (x: number, y: number): Pt => ({ x, y })
    const v = pinch({ x: 12, y: -8, zoom: 2.5 }, [P(100, 100), P(200, 100)], [P(60, 110), P(260, 110)])
    const p = { x: 260, y: 110 } // finger that stays down
    const off = dragOffset(v, p)
    expect(panTo(v, off, p)).toEqual(v)
    const m = panTo(v, off, { x: p.x + 7, y: p.y + 3 })
    expect(m.x).toBe(v.x + 7)
    expect(m.y).toBe(v.y + 3)
    expect(m.zoom).toBe(v.zoom)
  })
})

describe('isDoubleTap', () => {
  const a = { t: 1000, x: 10, y: 10 }
  it('applies the time and distance windows', () => {
    expect(isDoubleTap(null, a)).toBe(false)
    expect(isDoubleTap(a, { t: 1250, x: 30, y: 10 })).toBe(true)
    expect(isDoubleTap(a, { t: 1350, x: 10, y: 10 })).toBe(false)
    expect(isDoubleTap(a, { t: 1250, x: 50, y: 10 })).toBe(false)
    expect(isDoubleTap(a, { t: 1300, x: 40, y: 10 })).toBe(true)
  })
})

describe('doubleTapZoom', () => {
  it('doubles below 10 and resets at or above', () => {
    expect(doubleTapZoom(1)).toBe(2)
    expect(doubleTapZoom(9.9)).toBeCloseTo(19.8)
    expect(doubleTapZoom(10)).toBe(1)
    expect(doubleTapZoom(15)).toBe(1)
  })
})

describe('viewBox baking', () => {
  it('initialView centres the sector square', () => {
    const v = initialView(390, 844, 2000)
    expect(v.x).toBeCloseTo(0)
    expect(v.y).toBeCloseTo(227)
    expect(v.zoom).toBe(1)
  })
  it('viewBoxFor the initial view shows the letterboxed window', () => {
    const b = viewBoxFor(initialView(390, 844, 2000), 390, 844, 2000)
    expect(b.x).toBeCloseTo(-1000, 1)
    expect(b.y).toBeCloseTo(-3328.2, 1)
    expect(b.w).toBeCloseTo(4000, 1)
    expect(b.h).toBeCloseTo(8656.4, 1)
  })
  it('zooming x2 at the centre gives the overscanned window', () => {
    const v = anchoredZoom(initialView(400, 400, 2000), 2, { x: 200, y: 200 })
    const b = viewBoxFor(v, 400, 400, 2000)
    expect(b.x).toBeCloseTo(0, 2)
    expect(b.y).toBeCloseTo(0, 2)
    expect(b.w).toBeCloseTo(2000, 2)
    expect(b.h).toBeCloseTo(2000, 2)
  })
  it('a pan moves the window by the opposite px / fit', () => {
    const v0 = initialView(400, 400, 2000)
    const b0 = viewBoxFor(v0, 400, 400, 2000)
    const b1 = viewBoxFor(panTo(v0, dragOffset(v0, { x: 0, y: 0 }), { x: 20, y: 10 }), 400, 400, 2000)
    const fit = 400 / 2000
    expect(b1.x - b0.x).toBeCloseTo(-20 / fit)
    expect(b1.y - b0.y).toBeCloseTo(-10 / fit)
  })
})

describe('render window', () => {
  it('at load is the whole map, clamped', () => {
    expect(renderWindowFor(initialView(390, 844, 2000), 390, 844, 2000)).toEqual({ x: 0, y: 0, w: 2000, h: 2000 })
  })
  it('at zoom 4 about the centre: 500 m visible, 1500 m window', () => {
    const v = anchoredZoom(initialView(400, 400, 2000), 4, { x: 200, y: 200 })
    const r = visibleRectFor(v, 400, 400, 2000)
    expect(r.x).toBeCloseTo(750); expect(r.y).toBeCloseTo(750); expect(r.w).toBeCloseTo(500); expect(r.h).toBeCloseTo(500)
    const w = renderWindowFor(v, 400, 400, 2000)
    expect(w.x).toBeCloseTo(250); expect(w.y).toBeCloseTo(250); expect(w.w).toBeCloseTo(1500); expect(w.h).toBeCloseTo(1500)
  })
  it('mid-map 400 m visible gives a 1200 m window centred the same', () => {
    const v = anchoredZoom(initialView(400, 400, 2000), 5, { x: 200, y: 200 })
    const w = renderWindowFor(v, 400, 400, 2000)
    expect(w.x).toBeCloseTo(400); expect(w.w).toBeCloseTo(1200); expect(w.y).toBeCloseTo(400); expect(w.h).toBeCloseTo(1200)
  })
  it('rectContains', () => {
    const o = { x: 0, y: 0, w: 100, h: 100 }
    expect(rectContains(o, { x: 10, y: 10, w: 80, h: 80 })).toBe(true)
    expect(rectContains(o, { x: 10, y: 10, w: 100, h: 80 })).toBe(false)
    expect(rectContains(o, { x: -1, y: 10, w: 5, h: 5 })).toBe(false)
    expect(rectContains(o, o)).toBe(true)
  })
  it('one edge clamps: zoomed 4x near the left edge', () => {
    const v = anchoredZoom(initialView(400, 400, 2000), 4, { x: 0, y: 200 }) // world x 0 at the anchor
    const r = visibleRectFor(v, 400, 400, 2000)
    expect(r.x).toBeCloseTo(0); expect(r.w).toBeCloseTo(500)
    const w = renderWindowFor(v, 400, 400, 2000)
    expect(w.x).toBe(0)
    expect(w.w).toBeCloseTo(1000) // left edge clamped, right edge +500 m
    expect(w.y).toBeCloseTo(r.y - 500); expect(w.h).toBeCloseTo(1500)
  })
  it.each([[390, 844, 2000], [390, 844, 4000], [1400, 900, 2000], [1400, 900, 4000]])(
    'at the initial view, the clamped visible rect is contained in the render window (%i x %i, S %i)',
    (cw, ch, S) => {
      const v = initialView(cw, ch, S)
      const vis = clampRect(visibleRectFor(v, cw, ch, S), S)
      expect(rectContains(renderWindowFor(v, cw, ch, S), vis)).toBe(true)
      expect(rectContains(renderWindowFor(v, cw, ch, S), visibleRectFor(v, cw, ch, S))).toBe(cw === ch) // unclamped is outside, the bug
    },
  )
  it('clampRect cuts to the map', () => {
    expect(clampRect({ x: -10, y: 5, w: 50, h: 300 }, 100)).toEqual({ x: 0, y: 5, w: 40, h: 95 })
    expect(clampRect({ x: 200, y: 0, w: 10, h: 10 }, 100).w).toBe(0)
  })
})

describe('resizeView', () => {
  it('rotating at the initial view keeps the map centred and fitted', () => {
    const v = resizeView(initialView(390, 844, 2000), { cw: 390, ch: 844 }, { cw: 844, ch: 390 })
    const e = initialView(844, 390, 2000)
    expect(v.x).toBeCloseTo(e.x); expect(v.y).toBeCloseTo(e.y); expect(v.zoom).toBe(1)
  })
  it('keeps the world point at the screen centre when zoomed', () => {
    const o = { cw: 400, ch: 800 }, n = { cw: 800, ch: 400 }
    const v = { x: -300, y: -120, zoom: 3 }
    const k = (c: { cw: number; ch: number }) => (Math.min(c.cw, c.ch) / 2000) * v.zoom
    const nv = resizeView(v, o, n)
    expect((n.cw / 2 - nv.x) / k(n)).toBeCloseTo((o.cw / 2 - v.x) / k(o))
    expect((n.ch / 2 - nv.y) / k(n)).toBeCloseTo((o.ch / 2 - v.y) / k(o))
  })
})
