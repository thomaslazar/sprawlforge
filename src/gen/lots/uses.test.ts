import { describe, expect, it } from 'vitest'
import { ZONE_TYPES, type Block, type BlockStyle, type Building, type District } from '../types'
import { USES, useName } from './uses'
const rectPoly = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]

const STYLES: BlockStyle[] = ['perimeter', 'terrace', 'shophouse', 'rows', 'zeilen', 'detached', 'villas', 'tower-park', 'podium', 'bigbox', 'sheds', 'plaza', 'garage', 'strip', 'megablock', 'compound', 'blockfill', 'officepark', 'arcology', 'landmark', 'park']
const bld = (id: string, shape = 'A2') => ({ id, shape }) as Building
const blk = (style: BlockStyle) => ({ style }) as Block
const dis = (zone: District['zone']) => ({ zone }) as District

describe('use', () => {
  it('every fabric x zone names a use', () => {
    for (const s of STYLES) expect(Object.keys(USES)).toContain(s)
    for (const s of Object.keys(USES) as BlockStyle[]) for (const z of ZONE_TYPES) expect(useName(bld('B1'), blk(s), dis(z)).length).toBeGreaterThan(0)
  })
  it('is deterministic per building id', () => {
    expect(useName(bld('BLD7'), blk('bigbox'), dis('industrial'))).toBe(useName(bld('BLD7'), blk('bigbox'), dis('industrial')))
  })
  it('varies across ids', () => {
    const names = new Set(Array.from({ length: 200 }, (_, i) => useName(bld(`BLD${i}`), blk('bigbox'), dis('industrial'))))
    expect(names.size).toBeGreaterThanOrEqual(2)
  })
  it('shape overrides win', () => {
    expect(useName(bld('x', 'F14'), blk('bigbox'), dis('corp'))).toBe('parking garage')
    expect(useName(bld('x', 'hive'), blk('megablock'), dis('slum'))).toBe('hive cell')
  })
  it('a G1 is a garage row', () => { expect(useName(bld('x', 'G1'), blk('rows'), dis('residential'))).toBe('garage row') })
  it('a zeilen A11 is a residential tower, any other zeilen shape apartment slabs', () => {
    for (const z of ZONE_TYPES) { expect(useName(bld('x', 'A11'), blk('zeilen'), dis(z))).toBe('residential tower'); expect(useName(bld('x', 'A3'), blk('zeilen'), dis(z))).toBe('apartment slabs') }
  })
  it('an officepark A11 is an office tower, A3 an office block', () => {
    for (const z of ZONE_TYPES) { expect(useName(bld('x', 'A11'), blk('officepark'), dis(z))).toBe('office tower'); expect(useName(bld('x', 'A3'), blk('officepark'), dis(z))).toBe('office block') }
  })
  it('landmark shapes name their kind', () => {
    expect(useName(bld('x', 'F10'), blk('landmark'), dis('industrial'))).toBe('power plant'); expect(useName(bld('x', 'F21'), blk('landmark'), dis('corp'))).toBe('data fort')
    expect(useName(bld('x', 'F14'), blk('garage'), dis('corp'))).toBe('parking garage')
    expect(useName({ ...bld('x', 'F24'), footprint: rectPoly(0, 0, 40, 25) }, blk('landmark'), dis('residential'))).toBe('discounter'); expect(useName({ ...bld('x', 'F24'), footprint: rectPoly(0, 0, 45, 30) }, blk('landmark'), dis('residential'))).toBe('supermarket'); expect(useName(bld('x', 'F25'), blk('landmark'), dis('slum'))).toBe('clinic')
    expect(useName(bld('x', 'A11'), { style: 'plaza', flags: { arcology: 'ARC1' } } as Block, dis('corp'))).toBe('office tower')
  })
  it('annex names only on arcology grounds, not on the built rim of a non-ring arcology', () => { // M4: rim blocks keep `flags.arcology`
    expect(useName(bld('x', 'A3'), { style: 'arcology', flags: { arcology: 'ARC1' } } as Block, dis('residential'))).toBe('office block')
    expect(useName(bld('x', 'A3'), { style: 'perimeter', flags: { arcology: 'ARC1' } } as Block, dis('residential'))).toBe('apartment block')
  })
  it('T12 a canopy drive-in names fuel station or drive-through, a plain one diner / motel / car wash / tyre shop, kiosks their list, row as before', () => {
    const ids = Array.from({ length: 80 }, (_, i) => `S${i}`)
    const names = (prog: NonNullable<Block['flags']['stripProgramme']>, canopy?: true) => new Set(ids.map((id) => useName({ ...bld(id), canopy } as Building, { style: 'strip', flags: { stripProgramme: prog } } as Block, dis('corp'))))
    expect([...names('drivein', true)].sort()).toEqual(['drive-through', 'fuel station'])
    expect([...names('drivein')].sort()).toEqual(['car wash', 'diner', 'motel', 'tyre shop'])
    expect([...names('kiosks')].sort()).toEqual(['kiosk row', 'plant hire', 'roadside store', 'scrap yard', 'storage', 'timber yard', 'workshop'])
    expect([...names('mixed')].sort()).toEqual(['motel', 'roadside store', 'trade counter', 'tyre shop'])
    expect([...names('row')].sort()).toEqual([...USES.strip._!].sort())
    expect(names('yards').size).toBeGreaterThan(0); expect([...names('yards')].every((n) => USES.sheds._!.includes(n))).toBe(true)
    expect([...names('bigbox')].every((n) => USES.bigbox.corp!.includes(n))).toBe(true)
    expect([...names('tower')].every((n) => n === 'office tower')).toBe(true)
  })
})
