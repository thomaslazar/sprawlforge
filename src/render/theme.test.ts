import { describe, expect, it } from 'vitest'
import { themes } from './theme'

describe('themes', () => {
  it('every theme defines ramp and highway level colours', () => {
    for (const t of Object.values(themes)) {
      expect(t.road.ramp).toMatch(/^#[0-9a-f]{6}$/i)
      for (const k of ['trench', 'hatch'] as const) expect(t.highway[k]).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })
  it('every theme defines compound colours', () => {
    for (const t of Object.values(themes)) for (const c of [t.compound.fence, t.compound.ground]) expect(c).toMatch(/^#[0-9a-f]{6}$/i)
  })
  it('every theme defines frontage colours', () => {
    for (const t of Object.values(themes)) for (const c of [t.frontage.fill, t.frontage.stroke]) expect(c).toMatch(/^#[0-9a-f]{6}$/i)
  })
  it('every theme defines arcology and megablock colours', () => {
    for (const t of Object.values(themes)) {
      for (const c of [t.arcology.fill, t.arcology.stroke, t.arcology.ring, t.megablock.fill, t.megablock.alley])
        expect(c).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })
})

describe('bank tokens (task 22b)', () => {
  const rgb = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))
  const dist = (a: string, b: string) => Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i]))
  it('the quay line is at least 60 apart in RGB from every road colour of its theme: it must not read as a street', () => {
    for (const t of Object.values(themes)) for (const [k, c] of Object.entries(t.road)) expect(dist(t.bank.quay, c), `${t.id} quay vs ${k}`).toBeGreaterThanOrEqual(60)
  })
  it('every theme has six different bank tokens, riprap among them', () => {
    for (const t of Object.values(themes)) {
      expect(Object.keys(t.bank).sort()).toEqual(['beach', 'cliff', 'marsh', 'quay', 'riprap', 'rock'])
      expect(new Set(Object.values(t.bank)).size, t.id).toBe(6)
    }
  })
})

describe('water tints', () => {
  const lightness = (c: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255); return ((Math.max(r, g, b) + Math.min(r, g, b)) / 2) * 100 }
  it('every theme tints lakes at least 6 lightness points off rivers', () => {
    for (const t of Object.values(themes)) expect(Math.abs(lightness(t.waterLake) - lightness(t.waterRiver)), t.id).toBeGreaterThanOrEqual(6)
  })
})

describe('district tints', () => {
  it('never read as water: blue is not the dominant channel (blueprint is blue by design)', () => {
    for (const t of Object.values(themes)) {
      if (t.id === 'blueprint') continue
      for (const [z, c] of Object.entries(t.districtFill)) {
        const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))
        expect(b, `${t.id} ${z}`).toBeLessThanOrEqual(Math.max(r, g))
      }
      const rgb = Object.entries(t.districtFill).map(([z, c]) => [z, [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))] as const)
      for (let i = 0; i < rgb.length; i++) for (let j = i + 1; j < rgb.length; j++)
        expect(Math.max(...rgb[i][1].map((v, k) => Math.abs(v - rgb[j][1][k]))), `${t.id} ${rgb[i][0]} vs ${rgb[j][0]}`).toBeGreaterThanOrEqual(6) // a visible gap between every pair
    }
  })
})
