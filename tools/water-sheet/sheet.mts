// Water contact sheets of the hydrography pipeline: the water polygons as the sector sees them + the river centre lines (red dashes).
//   npx vite-node tools/water-sheet/sheet.mts --new
// Writes temp/water-sheet/sheet-<config>.png (12 seeds each, seeds 1..12, 4 km unless named) and metro-<landform>.png (the whole 32 km metro, window drawn in red).
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { waterIn } from '../../src/gen/hydro/clip'
import { buildHydrography } from '../../src/gen/hydro'
import { METRO_SIZE } from '../../src/gen/hydro/types'
import { type Ring, hydroOf } from './common.mts'

if (!process.argv.includes('--new')) { console.error('usage: sheet.mts --new'); process.exit(1) }

const OUT = new URL('../../temp/water-sheet/', import.meta.url).pathname
mkdirSync(OUT, { recursive: true })
const d = (polys: Ring[][]) => polys.map((poly) => poly.map((r) => 'M' + r.map(([x, y]) => `${x.toFixed(0)},${y.toFixed(0)}`).join('L') + 'Z').join('')).join('')
const CELL = 400

function tile(seed: number, landform: string, water: { river?: boolean; lakes?: boolean; islands?: boolean }, sizeKm: number, i: number) {
  const t = hydroOf(seed, landform, water, sizeKm), k = CELL / t.S, ox = (i % 4) * (CELL + 8), oy = Math.floor(i / 4) * (CELL + 8)
  const river = [...t.t.reaches, ...t.t.streams].map((r) => `<polyline points="${r.centre.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ')}" fill="none" stroke="#d33" stroke-width="${6 / k / 4}" stroke-dasharray="${40},${40}"/>`).join('')
  const prog = [t.h.coastClass !== 'none' ? t.h.coastClass : '', t.h.bayType ?? ''].filter(Boolean).join('/')
  return `<g transform="translate(${ox},${oy})"><svg width="${CELL}" height="${CELL}" viewBox="0 0 ${t.S} ${t.S}"><rect width="${t.S}" height="${t.S}" fill="#efe9dc"/><path d="${d(t.polys)}" fill="#7fb2d6" fill-rule="evenodd" stroke="#2b5d85" stroke-width="${1 / k}"/>${river}<rect x="${100}" y="${t.S - 160}" width="1000" height="${30}" fill="#222"/></svg><text x="6" y="16" font-size="13" font-family="monospace">seed ${seed} ${landform} ${sizeKm} km ${prog}</text></g>`
}
const sheets: [string, string, object, number][] = [
  ['inland-river', 'inland', { river: true }, 4], ['coastal', 'coastal', {}, 4], ['coastal-river', 'coastal', { river: true }, 4], ['bay', 'bay', {}, 4], ['bay-6km', 'bay', {}, 6], ['bay-river', 'bay', { river: true }, 4],
  ['inland-lakes', 'inland', { lakes: true }, 4], ['coastal-river-lakes-islands', 'coastal', { river: true, lakes: true, islands: true }, 4], ['inland-river-2km', 'inland', { river: true }, 2],
]
const pages: [string, string, number, number][] = sheets.map(([name, lf, w, sz]) => [`sheet-${name}`, Array.from({ length: 12 }, (_, i) => tile(i + 1, lf, w, sz, i)).join(''), 4 * (CELL + 8), 3 * (CELL + 8)])

// whole-metro views: 32 km at 160 m detail; the chosen sector window (4 km) in red, the river centre lines in red
for (const [lf, w] of [['coastal', { river: true }], ['bay', { river: true }], ['inland', { river: true, lakes: true }]] as const) {
  const tiles = [1, 2, 3, 4, 5, 6].map((seed, i) => {
    const x = hydroOf(seed, lf, w, 4), h = buildHydrography(x.h.metroSeed, x.h.params), win = x.rect
    const t = waterIn(h, { x: 0, y: 0, w: METRO_SIZE, h: METRO_SIZE }, 160)
    const river = [...t.reaches, ...t.streams].map((r) => `<polyline points="${r.centre.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ')}" fill="none" stroke="#d33" stroke-width="120"/>`).join('')
    return `<g transform="translate(${(i % 3) * 508},${Math.floor(i / 3) * 508})"><svg width="500" height="500" viewBox="0 0 ${METRO_SIZE} ${METRO_SIZE}"><rect width="${METRO_SIZE}" height="${METRO_SIZE}" fill="#efe9dc"/><path d="${d(t.water as Ring[][])}" fill="#7fb2d6" fill-rule="evenodd"/>${river}<rect x="${win.x}" y="${win.y}" width="4000" height="4000" fill="none" stroke="#d00" stroke-width="150"/></svg><text x="6" y="16" font-size="13" font-family="monospace">metro of seed ${seed} ${lf} ${h.coastClass} (32 km)</text></g>`
  }).join('')
  pages.push([`metro-${lf}`, tiles, 3 * 508, 2 * 508])
}

const b = await chromium.launch()
for (const [name, body, w, h] of pages) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`
  writeFileSync(`${OUT}${name}.svg`, svg)
  const page = await b.newPage({ viewport: { width: w, height: h } })
  await page.setContent(`<body style="margin:0;background:#fff">${svg}</body>`)
  await page.screenshot({ path: `${OUT}${name}.png` })
  await page.close()
  console.log('wrote', `temp/water-sheet/${name}.png`)
}
await b.close()
