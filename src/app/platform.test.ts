import { describe, expect, it } from 'vitest'
import { DETAIL_BUDGET } from '../render/svg'
import { DETAIL_BUDGET_DESKTOP, detailBudgetFor, isIosWebKit } from './platform'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'
const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

describe('detail budget per platform', () => {
  it('iPhone gets the iOS cap', () => {
    expect(isIosWebKit(IPHONE, 'iPhone', 5)).toBe(true)
    expect(detailBudgetFor(IPHONE, 'iPhone', 5)).toBe(DETAIL_BUDGET)
  })
  it('iPadOS in desktop mode (Mac UA with touch) gets the iOS cap', () => {
    expect(isIosWebKit(MAC, 'MacIntel', 5)).toBe(true)
    expect(detailBudgetFor(MAC, 'MacIntel', 5)).toBe(DETAIL_BUDGET)
  })
  it('a real Mac and desktop Chrome get the desktop budget', () => {
    expect(isIosWebKit(MAC, 'MacIntel', 0)).toBe(false)
    expect(detailBudgetFor(MAC, 'MacIntel', 0)).toBe(DETAIL_BUDGET_DESKTOP)
    expect(detailBudgetFor(CHROME, 'Linux x86_64', 0)).toBe(DETAIL_BUDGET_DESKTOP)
    expect(DETAIL_BUDGET_DESKTOP).toBeGreaterThan(24406) // seed 42, 4 km S42Q: 14,691 lots + 9,715 buildings draw in full on desktop
  })
})
