import { DETAIL_BUDGET } from '../render/svg'

/** above it desktop draws the detail as a bitmap too: fast pan/zoom on huge maps; the 4 km map (about 34k subpaths) stays vector at zoom 1 */
export const DETAIL_BUDGET_DESKTOP = 40000

/** iOS / iPadOS WebKit (iPadOS reports itself as a Mac with touch points) — the one platform whose GPU process dies on big repaints */
export function isIosWebKit(ua: string, platform: string, maxTouchPoints: number): boolean {
  return /iP(hone|ad|od)/.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1)
}

export function detailBudgetFor(ua: string, platform: string, maxTouchPoints: number): number {
  return isIosWebKit(ua, platform, maxTouchPoints) ? DETAIL_BUDGET : DETAIL_BUDGET_DESKTOP
}

export const detailBudget = detailBudgetFor(navigator.userAgent, navigator.platform, navigator.maxTouchPoints)

/** iOS caps a canvas at 16.7 Mpx: the 2x png (4096 px square) is exactly the limit */
export const iosWebKit = isIosWebKit(navigator.userAgent, navigator.platform, navigator.maxTouchPoints)
