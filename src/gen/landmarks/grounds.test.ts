import { describe, expect, it } from 'vitest'
import { pointInRings, polylineLength, type Pt } from '../geometry'
import { circleRing, distToRing, rectPoly } from '../lots/fixtures'
import type { Arcology, Block, District, Road } from '../types'
import { claimGround } from './grounds'

// a 5 x 5 grid of 100 m blocks that meet on the street centrelines (9 m streets), one 600 x 600 m district
const blocks: Block[] = Array.from({ length: 25 }, (_, k) => {
  const i = k % 5, j = Math.floor(k / 5), fp = rectPoly(50 + 100 * i, 50 + 100 * j, 100, 100)
  return { id: `B${k}`, districtId: 'D1', poly: fp, footprint: fp, style: 'rows', alleys: [], flags: {} } as Block
})
const line = (id: string, a: Pt, b: Pt): Road => ({ id, class: 'street', points: [a, b], width: 9, name: null })
const streets: Road[] = Array.from({ length: 6 }, (_, k) => [
  line(`V${k}`, { x: 50 + 100 * k, y: 0 }, { x: 50 + 100 * k, y: 600 }), line(`H${k}`, { x: 0, y: 50 + 100 * k }, { x: 600, y: 50 + 100 * k }),
]).flat()
const district = { id: 'D1', poly: rectPoly(0, 0, 600, 600) } as District
const centre = { x: 300, y: 300 }
const arc = { id: 'ARC1', ground: 'district', center: centre, radius: 100, towerAt: centre, footprint: circleRing(centre, 60, 16), plaza: circleRing(centre, 140, 8), angle: 0 } as unknown as Arcology

describe('district ground claim', () => {
  it('a district ground claims the blocks in reach', () => {
    const r = claimGround(arc, blocks, [district], streets)
    expect(r.arcology.ground).toBe('district'); expect(r.blocks.filter((b) => b.style === 'arcology')).toHaveLength(1)
    const g = r.blocks.find((b) => b.style === 'arcology')!
    expect(g.footprint).toEqual(r.arcology.plaza); expect(pointInRings(arc.center, [g.footprint])).toBe(true)
    const claimedCount = blocks.filter((b) => Math.hypot(b.footprint[0].x + 50 - centre.x, b.footprint[0].y + 50 - centre.y) <= arc.radius + 200).length
    expect(r.blocks.length).toBe(blocks.length - claimedCount + 1)
    for (const s of r.streets) for (const p of s.points) if (pointInRings(p, [g.footprint])) expect(distToRing(p, g.footprint)).toBeLessThanOrEqual(1)
    for (const s of r.streets) expect(polylineLength(s.points)).toBeGreaterThanOrEqual(30)
  })
  it('a street crossing the ground keeps its outside runs, cut at the edge', () => {
    // reach 150 m: the ground is the 3 x 3 blocks round the centre; a street through it is a third inside
    const small = { ...arc, radius: -50 } as Arcology
    const r = claimGround(small, blocks, [district], [line('X', { x: 0, y: 330 }, { x: 900, y: 330 })])
    expect(r.blocks.filter((b) => b.style === 'arcology')).toHaveLength(1)
    const g = r.blocks.find((b) => b.style === 'arcology')!
    expect(r.streets.length).toBe(2)
    for (const s of r.streets) { expect(s.id).toMatch(/^X-g\d$/); expect(s.points.some((p) => distToRing(p, g.footprint) < 1e-6)).toBe(true) }
  })
  it('a park ground claims like a district ground', () => {
    const r = claimGround({ ...arc, ground: 'park' }, blocks, [district], streets)
    expect(r.arcology.ground).toBe('park'); expect(r.blocks.filter((b) => b.style === 'arcology')).toHaveLength(1)
  })
  it('a park ground with no block in reach falls back to round', () => {
    const r = claimGround({ ...arc, ground: 'park', center: { x: 5000, y: 5000 } }, blocks, [district], streets).arcology
    expect(r.ground).toBe('round'); expect(r.groundFallback).toBe(true)
  })
  it('a district ground with no block in reach falls back to round', () => {
    const r = claimGround({ ...arc, center: { x: 5000, y: 5000 } }, blocks, [district], streets)
    expect(r.arcology.ground).toBe('round'); expect(r.arcology.groundFallback).toBe(true); expect(r.blocks).toBe(blocks); expect(r.streets).toBe(streets)
  })
})
