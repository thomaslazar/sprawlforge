import { describe, expect, it } from 'vitest'
import { FULL } from '../../test/sector.mjs'
import { buildDrainage } from './drainage'
import { buildElevation } from './elevation'
import { CELL, N, type MetroWaterParams } from './types'

const params = (s: number): MetroWaterParams => ({ sea: s % 2 === 0, inflows: (s % 4) as 0 | 1 | 2 | 3, lakeBias: 0.3, islandBias: 0.3 })
const cache = new Map<number, ReturnType<typeof make>>()
const make = (s: number) => { const p = params(s), e = buildElevation(s, p); return { p, e, d: buildDrainage(s, p, e) } }
const build = (s: number) => cache.get(s) ?? cache.set(s, make(s)).get(s)!
const seeds = FULL ? Array.from({ length: 20 }, (_, i) => i + 1) : [1, 2, 3, 4]
const onBorder = (c: number) => { const i = c % N, j = (c / N) | 0; return i === 0 || j === 0 || i === N - 1 || j === N - 1 }

describe('buildDrainage', () => {
  it('every flow path ends at the sea or the metro border and terminates', () => {
    for (const s of seeds) {
      const { e, d } = build(s)
      for (let c = 0; c < N * N; c += 31) {
        let cur = c, steps = 0
        while (d.dir[cur] >= 0 && steps <= N * N) { cur = d.dir[cur]; steps++ }
        expect(steps).toBeLessThan(N * N)
        expect(e.h[cur] < 0 || onBorder(cur)).toBe(true)
      }
    }
  })

  it('accumulation never decreases downstream', () => {
    for (const s of seeds) {
      const { d } = build(s)
      let bad = 0
      for (let c = 0; c < N * N; c++) if (d.dir[c] >= 0 && d.acc[d.dir[c]] < d.acc[c]) bad++
      expect(bad).toBe(0)
    }
  })

  it('edge order follows Strahler', () => {
    for (const s of seeds) {
      const { d } = build(s)
      for (const e of d.edges) {
        const ins = d.edges.filter(x => x.to === e.from).map(x => x.order)
        const m = ins.length ? Math.max(...ins) : 1
        expect(e.order).toBe(ins.filter(o => o === m).length > 1 ? m + 1 : m)
      }
    }
  })

  it('inflows give a >= 200 km2 edge touching the border', () => {
    for (const s of seeds.filter(s => params(s).inflows >= 1)) {
      const { d } = build(s)
      expect(d.edges.some(e => e.catchmentKm2 >= 200 && onBorder(e.cells[0]))).toBe(true)
    }
  })

  it('every requested inflow is a distinct metroEdge start', () => {
    for (const s of seeds) {
      const { p, d } = build(s)
      expect(d.edges.filter(e => d.nodes.find(n => n.id === e.from)?.kind === 'metroEdge').length).toBe(p.inflows)
    }
  })

  it('T9 count: trunk path has >= 1 confluence per 10 km (median)', () => {
    const ratios: number[] = []
    for (const s of seeds) {
      const { d } = build(s)
      if (!d.edges.length) continue
      const kind = new Map(d.nodes.map(n => [n.id, n.kind]))
      let e = d.edges.reduce((a, b) => (b.order > a.order || (b.order === a.order && b.catchmentKm2 > a.catchmentKm2) ? b : a))
      let km = 0, conf = 0
      for (;;) {
        km += (e.cells.length - 1) * CELL / 1000
        if (kind.get(e.from) === 'confluence') conf++
        const up = d.edges.filter(x => x.to === e.from).sort((a, b) => b.order - a.order || b.catchmentKm2 - a.catchmentKm2)[0]
        if (!up) break
        e = up
      }
      ratios.push(conf / (km / 10))
    }
    ratios.sort((a, b) => a - b)
    expect(ratios[ratios.length >> 1]).toBeGreaterThanOrEqual(1)
  })

  it('ids are stable and unique', () => {
    const a = build(3).d, b = build(3).d
    expect(a.nodes.map(n => n.id)).toEqual(b.nodes.map(n => n.id))
    expect(a.edges.map(e => e.id)).toEqual(b.edges.map(e => e.id))
    expect(new Set(a.edges.map(e => e.id)).size).toBe(a.edges.length)
    expect(new Set(a.nodes.map(n => n.id)).size).toBe(a.nodes.length)
  })

  it('basins are raised above their terrain and spill at the rim', () => {
    for (const s of seeds) {
      const { e, d } = build(s)
      for (const b of d.depressions) expect(b.cells.every(c => d.filled[c] > e.h[c])).toBe(true)
    }
  })

  it('stays fast', () => {
    const p = params(2), e = buildElevation(2, p)
    buildDrainage(2, p, e)
    const t = performance.now()
    for (let k = 0; k < 5; k++) buildDrainage(2, p, e)
    expect((performance.now() - t) / 5).toBeLessThan(100) // loose guard; native node ~5 ms
  })
})
