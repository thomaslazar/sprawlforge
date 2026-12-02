import { describe, expect, it } from 'vitest'
import { scaleBar } from './scale'

describe('scaleBar', () => {
  it('1 px/m gives 100 m', () => expect(scaleBar(1)).toEqual({ metres: 100, px: 100, label: '100 m' }))
  it('0.05 px/m gives 2 km', () => expect(scaleBar(0.05)).toEqual({ metres: 2000, px: 100, label: '2 km' }))
  it('3 px/m gives 50 m at 150 px', () => expect(scaleBar(3)).toEqual({ metres: 50, px: 150, label: '50 m' }))
  it('0.0001 px/m gives 1000 km', () => expect(scaleBar(0.0001)).toEqual({ metres: 1000000, px: 100, label: '1000 km' }))
  it('0 px/m gives the empty result', () => expect(scaleBar(0)).toEqual({ metres: 0, px: 0, label: '' }))
})
