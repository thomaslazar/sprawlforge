const MAX_PX = 150

/** the largest 1/2/5 x 10^n m (n >= 0) bar that fits in MAX_PX at the given screen scale */
export function scaleBar(pxPerMetre: number): { metres: number; px: number; label: string } {
  if (!(pxPerMetre > 0) || !Number.isFinite(pxPerMetre)) return { metres: 0, px: 0, label: '' }
  const maxM = (MAX_PX / pxPerMetre) * (1 + 1e-9)
  const pow = 10 ** Math.max(0, Math.floor(Math.log10(maxM)))
  const metres = [5, 2, 1].map((k) => k * pow).find((m) => m <= maxM) ?? pow
  return { metres, px: metres * pxPerMetre, label: metres < 1000 ? `${metres} m` : `${metres / 1000} km` }
}
