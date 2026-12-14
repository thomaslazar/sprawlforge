import type { Violation } from '../gen/validate'

export interface Marker { x: number; y: number; rule: string; severity: 'error' | 'warn' }

/** one marker per violation, errors first (stable within a severity) */
export const violationMarkers = (v: Violation[]): Marker[] =>
  [...v.filter((a) => a.severity === 'error'), ...v.filter((a) => a.severity === 'warn')]
    .map((a) => ({ x: a.at.x, y: a.at.y, rule: a.rule, severity: a.severity }))

/** `validate: 2 errors, 1 warns (R01 2, R07 1)` — uicheck greps this line */
export function violationSummary(v: Violation[]): string {
  const errors = v.filter((a) => a.severity === 'error').length
  const per = new Map<string, number>()
  for (const a of v) per.set(a.rule, (per.get(a.rule) ?? 0) + 1)
  const list = [...per].map(([r, n]) => `${r} ${n}`).join(', ')
  return `validate: ${errors} errors, ${v.length - errors} warns${list ? ` (${list})` : ''}`
}

/** a drawn cap keeps the phone's SVG paint cheap; the rest is counted in the label */
export const MARKER_CAP = 200

/** SVG snippet in world metres for the top of the map svg; `sizeM` scales shapes with the map */
export function markersSvg(v: Violation[], sizeM: number): string {
  const ms = violationMarkers(v)
  const r = sizeM / 250
  const parts = ms.slice(0, MARKER_CAP).map((m) => {
    const c = m.severity === 'error' ? '#ff2a2a' : '#ffb000'
    return `<g data-violation="${m.rule}"><circle cx="${m.x.toFixed(1)}" cy="${m.y.toFixed(1)}" r="${r.toFixed(1)}" fill="none" stroke="${c}" stroke-width="${(r / 4).toFixed(1)}"/><text x="${(m.x + r * 1.3).toFixed(1)}" y="${m.y.toFixed(1)}" font-size="${(r * 1.6).toFixed(1)}" fill="${c}">${m.rule}</text></g>`
  })
  if (ms.length > MARKER_CAP) parts.push(`<text x="${r}" y="${r * 3}" font-size="${(r * 2).toFixed(1)}" fill="#ff2a2a">+${ms.length - MARKER_CAP} more</text>`)
  return `<g class="violations" pointer-events="none">${parts.join('')}</g>`
}
