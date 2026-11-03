import { DETAIL_BUDGET } from '../render/svg'

/** desktop browsers repaint the full 4 km map (≈24k lots + buildings) without trouble; the cap only has to bite on iOS WebKit */
export const DETAIL_BUDGET_DESKTOP = 30000

/** iOS / iPadOS WebKit (iPadOS reports itself as a Mac with touch points) — the one platform whose GPU process dies on big repaints */
export function isIosWebKit(ua: string, platform: string, maxTouchPoints: number): boolean {
  return /iP(hone|ad|od)/.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1)
}

export function detailBudgetFor(ua: string, platform: string, maxTouchPoints: number): number {
  return isIosWebKit(ua, platform, maxTouchPoints) ? DETAIL_BUDGET : DETAIL_BUDGET_DESKTOP
}

export const detailBudget = detailBudgetFor(navigator.userAgent, navigator.platform, navigator.maxTouchPoints)
