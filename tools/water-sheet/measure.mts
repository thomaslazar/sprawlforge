// Water measurements of the hydrography pipeline (v19+), same tables as baseline-v18.txt where the quantity still exists. Seeds 1..40, 4 km unless named.
//   npx vite-node tools/water-sheet/measure.mts --new                 metrics (about 6 min), then the 5 full sectors (about 3 min)
//   npx vite-node tools/water-sheet/measure.mts --new --no-sector     metrics only
//   SEEDS=20 ...                                                      fewer seeds for the metrics part
// Run one at a time. Writes temp/water-sheet/ (json, sector PNGs).
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { generateSector } from '../../src/gen/sector/generate'
import { renderSector } from '../../src/render/svg'
import { getTheme } from '../../src/render/theme'
import { buildHydrography } from '../../src/gen/hydro'
import { buildElevation } from '../../src/gen/hydro/elevation'
import { circleFit, divider, meanderWavelength, q, resample, slope } from '../../src/gen/hydro/metrics'
import { waterParamsFor } from '../../src/gen/hydro/tags'
import * as trig from '../../src/gen/math'
import { type P, type Ring, G, area, f, hyp, hydroOf, mean, onEdge, plen, ringPts, shapeEx as shape, shoreRuns, stats } from './common.mts'

const args = process.argv.slice(2)
if (!args.includes('--new')) { console.error('usage: measure.mts --new [--no-sector]'); process.exit(1) }
const OUT = new URL('../../temp/water-sheet/', import.meta.url).pathname
mkdirSync(OUT, { recursive: true })

const N = Number(process.env.SEEDS ?? 40)
const SEEDS = Array.from({ length: N }, (_, i) => i + 1)
const out: Record<string, unknown[]> = {}
const table = (name: string, rows: Record<string, unknown>[]) => { out[name] = rows; console.log(`\n### ${name}`); console.table(rows) }
const r1 = (v: number, d = 2) => (Number.isFinite(v) ? Number(v.toFixed(d)) : null)

/** the main stretch of the river in the window: the longest clipped centre line of the highest-order reach */
function riverRow(seed: number, landform: string, sizeKm: number) {
  const x = hydroOf(seed, landform, { river: true }, sizeKm), rs = [...x.t.reaches, ...x.t.streams]
  const top = Math.max(0, ...rs.map((r) => r.order)), main = rs.filter((r) => r.order === top).sort((a, b) => plen(b.centre) - plen(a.centre))[0]
  const mouthInWin = x.t.bodies.some((b) => b.kind === 'estuary' || b.kind === 'sea')
  if (!main) return { seed, landform, sizeKm, reaches: 0, programmes: '' }
  const best = main.centre, Lw = plen(best), chordW = hyp(best[0], best.at(-1)!)
  const r50 = resample(best, 50), head = r50.slice(1).map((p, i) => trig.atan2(p.y - r50[i].y, p.x - r50[i].x))
  const turn = head.slice(1).map((h, i) => { let d = h - head[i]; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return (d * 180) / Math.PI })
  const totalTurn = turn.reduce((s, d) => s + Math.abs(d), 0), wavelength = meanderWavelength(best)
  const w = main.widthM, wm = mean(w), wsd = Math.sqrt(mean(w.map((v) => (v - wm) ** 2)))
  const r100 = resample(best, 100); let selfMin = Infinity
  for (let i = 0; i < r100.length; i++) for (let j = i + 6; j < r100.length; j++) selfMin = Math.min(selfMin, hyp(r100[i], r100[j]))
  const progs = [...new Set(x.t.reaches.concat(x.t.streams).map((r) => x.h.reaches.find((h) => h.id === r.id)?.programme ?? '?'))].join('+')
  return {
    seed, landform, sizeKm, reaches: rs.length, programmes: progs, order: top, inWinKm: r1(Lw / 1000, 1), sinuWin: r1(Lw / chordW),
    turnDegPer100m: r1(totalTurn / (Lw / 100), 1), wavelenM: r1(wavelength, 0), wavelenPerWidth: r1(wavelength / wm, 1),
    widthMeas: r1(wm, 0), widthCV: r1(wsd / wm), widthMin: r1(q(w, 0), 0), widthP90: r1(q(w, 0.9), 0), widthMax: r1(q(w, 0.999), 0),
    waterPolys: x.polys.length, mouthInWindow: mouthInWin, selfMinM: r1(selfMin, 0), bars: x.h.reaches.filter((h) => rs.some((r) => r.id === h.id)).reduce((a, h) => a + h.bars.length, 0),
  }
}
const rivInland = SEEDS.map((s) => riverRow(s, 'inland', 4)); table('river: inland+river, 4 km window', rivInland)
const rivCoast = SEEDS.map((s) => riverRow(s, 'coastal', 4)); table('river: coastal+river, 4 km window', rivCoast)
const rivBay = SEEDS.map((s) => riverRow(s, 'bay', 4)); table('river: bay+river, 4 km window', rivBay)

const lakeRows = SEEDS.flatMap((seed) => {
  const x = hydroOf(seed, 'inland', { lakes: true }, 4)
  return x.t.bodies.filter((b) => b.kind === 'lake').map((b, i) => {
    const s = shape(ringPts(b.poly[0] as Ring))
    return { seed, i, programme: x.h.lakes.find((l) => l.id === b.id)?.programme ?? '?', areaHa: r1(s.A / 1e4, 1), rEqM: r1(s.rEq, 0), iq: r1(s.iq), sdi: r1(s.sdi), convexity: r1(s.convexity), star: r1(s.star), radialCV: r1(s.radialCV), verts: s.n, islands: b.poly.length - 1,
      offCentreM: r1(hyp(s.c, { x: x.S / 2, y: x.S / 2 }), 0), touchesEdge: (b.poly[0] as Ring).some((p) => onEdge(p, x.S)) }
  })
})
table('lakes: inland+lakes, 4 km window (one row per lake body)', lakeRows)
const lakesPerSeed = SEEDS.map((seed) => lakeRows.filter((r) => r.seed === seed).length)

function bayRow(seed: number, sizeKm: number) {
  const x = hydroOf(seed, 'bay', {}, sizeKm), t = { S: x.S, polys: x.polys }
  if (!t.polys.length) return { seed, sizeKm, polys: 0 }
  const big = t.polys.reduce((a, b) => (area(ringPts(b[0])) > area(ringPts(a[0])) ? b : a))
  const ring = big[0], s = shape(ringPts(ring)), { runs, mouth } = shoreRuns(ring, t.S)
  const shore = runs.flat(), fit = circleFit(resample(runs.reduce((a, b) => (plen(b) > plen(a) ? b : a)), 40))
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]), maxExtent = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
  return { seed, sizeKm, bayType: x.h.bayType, polys: t.polys.length, waterPct: r1((100 * t.polys.reduce((a, p) => a + area(ringPts(p[0])), 0)) / (t.S * t.S), 1), closedLake: mouth === 0, mouthM: r1(mouth, 0), maxExtentM: r1(maxExtent, 0),
    mouthPerExtent: r1(mouth / maxExtent), iq: r1(s.iq), convexity: r1(s.convexity), fitR: r1(fit.r, 0), fitRmsRel: r1(fit.rmsRel, 3), fitArcDeg: r1(fit.arcDeg, 0), shoreKm: r1(plen(shore) / 1000, 1) }
}
const bay4 = SEEDS.map((s) => bayRow(s, 4)); table('bay: 4 km window', bay4)
const bay6 = SEEDS.map((s) => bayRow(s, 6)); table('bay: 6 km window', bay6)
const bay2 = SEEDS.map((s) => bayRow(s, 2)); table('bay: 2 km window', bay2)

function coastRow(seed: number, sizeKm: number) {
  const x = hydroOf(seed, 'coastal', {}, sizeKm), t = { S: x.S, polys: x.polys }
  const open = t.polys.filter((p) => p[0].some((v) => onEdge(v, t.S))), closed = t.polys.length - open.length
  if (!open.length) return { seed, sizeKm, polys: t.polys.length }
  const big = open.reduce((a, b) => (area(ringPts(b[0])) > area(ringPts(a[0])) ? b : a))
  const { runs } = shoreRuns(big[0], t.S), main = runs.reduce((a, b) => (plen(b) > plen(a) ? b : a))
  const L = plen(main), chord = hyp(main[0], main.at(-1)!)
  const rulers = [50, 100, 200, 400, 800], Ls = rulers.map((r) => divider(main, r))
  const D = 1 - slope(rulers.map(Math.log), Ls.map(Math.log))
  const ux = (main.at(-1)!.x - main[0].x) / chord, uy = (main.at(-1)!.y - main[0].y) / chord
  const off = resample(main, 25).map((p) => (p.x - main[0].x) * -uy + (p.y - main[0].y) * ux), rms = Math.sqrt(mean(off.map((o) => o * o)))
  return { seed, sizeKm, coastClass: x.h.coastClass, waterPct: r1((100 * t.polys.reduce((a, p) => a + area(ringPts(p[0])), 0)) / (t.S * t.S), 1), seaPolys: open.length, closedPonds: closed, islandsHoles: t.polys.reduce((a, p) => a + p.length - 1, 0),
    shoreKm: r1(L / 1000, 2), chordKm: r1(chord / 1000, 2), sinuosity: r1(L / chord), L50: r1(Ls[0] / 1000, 2), L200: r1(Ls[2] / 1000, 2), L800: r1(Ls[4] / 1000, 2), fractalD: r1(D, 3), rmsOffChordM: r1(rms, 0), maxOffChordM: r1(Math.max(...off.map(Math.abs)), 0) }
}
const coast4 = SEEDS.map((s) => coastRow(s, 4)); table('coast: coastal, 4 km window', coast4)
const coast6 = SEEDS.map((s) => coastRow(s, 6)); table('coast: coastal, 6 km window', coast6)

// whole 32 km metros: coast class, coast length and the chained coast line (all coast stretches, in order along the coast)
const coastMetro = SEEDS.slice(0, 20).map((seed) => {
  const h = buildHydrography(seed, waterParamsFor({ landform: 'coastal', river: false, lakes: false, islands: false }, seed)), line = h.coast.flatMap((c) => c.line)
  const chord = hyp(line[0], line.at(-1)!), types: Record<string, number> = {}
  for (const c of h.coast) types[c.type] = (types[c.type] ?? 0) + plen(c.line) / 1000
  return { seed, coastClass: h.coastClass, stretches: h.coast.length, shoreKm: r1(plen(line) / 1000, 1), chordKm: r1(chord / 1000, 1), sinuosity: r1(plen(line) / chord), islands: h.islands.length, types: Object.entries(types).map(([k, v]) => `${k}:${v.toFixed(1)}`).join(' ') }
})
table('coast at metro scale: whole 32 km metro (coastal, no tags)', coastMetro)

// programme mix over whole metros (spec 9): shows whether one recipe dominates
const mix = (name: string, get: (seed: number) => string[]) => { const n: Record<string, number> = {}; for (const s of SEEDS) for (const k of get(s)) n[k] = (n[k] ?? 0) + 1; console.log(`  ${name}:`, Object.entries(n).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' | ')) }
console.log('\n================ PROGRAMME MIX (seeds 1..' + N + ') ================')
const mixP = (s: number) => waterParamsFor({ landform: 'coastal', river: true, lakes: true, islands: true }, s)
mix('coast class (coastal metros)', (s) => [buildElevation(s, mixP(s)).coastClass])
mix('bay type (bay cove 4 km)', (s) => [buildElevation(s, { ...mixP(s), cove: 4000 }).bayType ?? '?'])
mix('reach programmes (coastal+river+lakes+islands metros), by reach', (s) => buildHydrography(s, mixP(s)).reaches.map((r) => r.programme))
mix('lake programmes (same metros), by lake', (s) => buildHydrography(s, mixP(s)).lakes.map((l) => l.programme))
mix('shore types (same metros), by km of coast', (s) => buildHydrography(s, mixP(s)).coast.flatMap((c) => Array(Math.round(plen(c.line) / 1000)).fill(c.type)))

const col = <T,>(rows: T[], k: keyof T) => rows.map((r) => r[k] as unknown as number).filter((v) => typeof v === 'number' && Number.isFinite(v))
const pct = (rows: unknown[], pred: (r: never) => boolean) => `${f((100 * rows.filter(pred as never).length) / rows.length, 0)} %`
console.log('\n================ AGGREGATES (seeds 1..' + N + ') ================')
for (const [name, rows] of [['inland+river 4 km', rivInland], ['coastal+river 4 km', rivCoast], ['bay+river 4 km', rivBay]] as const) {
  console.log(`\n[river ${name}]`)
  console.log('  sinuosity in window      ', stats(col(rows, 'sinuWin')))
  console.log('  turn deg per 100 m       ', stats(col(rows, 'turnDegPer100m'), 1))
  console.log('  meander wavelength m     ', stats(col(rows, 'wavelenM'), 0), ' | per width', stats(col(rows, 'wavelenPerWidth'), 1))
  console.log('  width measured m         ', stats(col(rows, 'widthMeas'), 0), ' | CV', stats(col(rows, 'widthCV')))
  console.log('  width min m', stats(col(rows, 'widthMin'), 0), ' || p90 m', stats(col(rows, 'widthP90'), 0), ' || max m', stats(col(rows, 'widthMax'), 0))
  console.log('  water polygons in window ', stats(col(rows, 'waterPolys'), 1), '| windows with no river', pct(rows, (r: { reaches: number }) => r.reaches === 0))
  console.log('  sea/estuary in window    ', pct(rows, (r: { mouthInWindow?: boolean }) => !!r.mouthInWindow))
  console.log('  self-approach < 250 m    ', pct(rows, (r: { selfMinM?: number }) => (r.selfMinM ?? Infinity) < 250), '| min', stats(col(rows, 'selfMinM'), 0))
  console.log('  window programmes        ', Object.entries(rows.reduce((a: Record<string, number>, r) => { for (const k of String((r as { programmes?: string }).programmes ?? '').split('+').filter(Boolean)) a[k] = (a[k] ?? 0) + 1; return a }, {})).map(([k, v]) => `${k} ${v}`).join(' | '))
}
console.log('\n[lakes inland+lakes 4 km]')
console.log('  lakes per seed     ', stats(lakesPerSeed, 1), '| programmes', Object.entries(lakeRows.reduce((a: Record<string, number>, r) => { a[String(r.programme)] = (a[String(r.programme)] ?? 0) + 1; return a }, {})).map(([k, v]) => `${k} ${v}`).join(' | '))
const mainLakes = SEEDS.map((seed) => lakeRows.filter((r) => r.seed === seed).sort((a, b) => b.areaHa! - a.areaHa!)[0]).filter(Boolean)
console.log('  largest lake: area ha', stats(col(mainLakes, 'areaHa'), 1), '| rEq m', stats(col(mainLakes, 'rEqM'), 0))
console.log('  largest lake: IQ    ', stats(col(mainLakes, 'iq')), '| SDI', stats(col(mainLakes, 'sdi')), '| convexity', stats(col(mainLakes, 'convexity')))
console.log('  largest lake: star-shaped fraction', stats(col(mainLakes, 'star')), '| radial CV', stats(col(mainLakes, 'radialCV')), '| centroid off window centre m', stats(col(mainLakes, 'offCentreM'), 0))
console.log('  all lakes: IQ       ', stats(col(lakeRows, 'iq')), '| SDI', stats(col(lakeRows, 'sdi')), '| convexity', stats(col(lakeRows, 'convexity')), '| with an island:', pct(lakeRows, (r: { islands: number }) => r.islands > 0))
for (const [name, rows] of [['4 km', bay4], ['6 km', bay6], ['2 km', bay2]] as const) {
  console.log(`\n[bay ${name}]`)
  console.log('  closed (no window contact = reads as a lake)', pct(rows, (r: { closedLake: boolean }) => r.closedLake), '| mouth/extent < 0.5', pct(rows, (r: { mouthPerExtent: number }) => r.mouthPerExtent < 0.5))
  console.log('  mouth m', stats(col(rows, 'mouthM'), 0), '| mouth/extent', stats(col(rows, 'mouthPerExtent')))
  console.log('  circle fit: R m', stats(col(rows, 'fitR'), 0), '| rms residual / R', stats(col(rows, 'fitRmsRel'), 3), '| arc deg', stats(col(rows, 'fitArcDeg'), 0))
  console.log('  IQ', stats(col(rows, 'iq')), '| convexity', stats(col(rows, 'convexity')), '| water %', stats(col(rows, 'waterPct'), 1))
}
for (const [name, rows] of [['4 km', coast4], ['6 km', coast6]] as const) {
  console.log(`\n[coast ${name}]`)
  console.log('  sinuosity (shore / chord)', stats(col(rows, 'sinuosity')), '| fractal D (divider 50..800 m)', stats(col(rows, 'fractalD'), 3))
  console.log('  rms off chord m', stats(col(rows, 'rmsOffChordM'), 0), '| max off chord m', stats(col(rows, 'maxOffChordM'), 0), '| water %', stats(col(rows, 'waterPct'), 1))
  console.log('  sea polygons', stats(col(rows, 'seaPolys'), 1), '| closed ponds/lagoons', stats(col(rows, 'closedPonds'), 1), '| islands (holes)', stats(col(rows, 'islandsHoles'), 1))
}
console.log('\n[coast at metro scale 32 km] sinuosity', stats(col(coastMetro, 'sinuosity')), '| shore km', stats(col(coastMetro, 'shoreKm'), 1), '| chord km', stats(col(coastMetro, 'chordKm'), 1))

const hair = SEEDS.map((s) => {
  const x = hydroOf(s, 'inland', { river: true }, 4), main = [...x.t.reaches, ...x.t.streams].sort((a, b) => plen(b.centre) - plen(a.centre))[0]
  const r = main ? resample(main.centre, 50) : []
  let mx = 0
  for (let i = 3; i + 3 < r.length; i++) { const a = trig.atan2(r[i].y - r[i - 3].y, r[i].x - r[i - 3].x), b = trig.atan2(r[i + 3].y - r[i].y, r[i + 3].x - r[i].x); let d = Math.abs(b - a); if (d > Math.PI) d = 2 * Math.PI - d; if (hyp(r[i - 3], r[i + 3]) < 400) mx = Math.max(mx, (d * 180) / Math.PI) }
  return { seed: s, maxTurn300m: Math.round(mx) }
})
console.log('\n[hairpins, inland+river 4 km] max heading change within 300 m of path, deg:', stats(hair.map((h) => h.maxTurn300m), 0), '| seeds >= 120 deg:', hair.filter((h) => h.maxTurn300m >= 120).length, '/', N, '| >= 90 deg:', hair.filter((h) => h.maxTurn300m >= 90).length, '/', N)

writeFileSync(`${OUT}metrics.json`, JSON.stringify(out, null, 1))
console.log('\nwrote temp/water-sheet/metrics.json')

if (!args.includes('--no-sector')) {

const MAPS: [string, object][] = [
  ['bay-river-s7-4km', { seed: 7, size: 4, landform: 'bay', river: true }],
  ['coastal-river-s42-4km', { seed: 42, size: 4, landform: 'coastal', river: true }],
  ['inland-river-lakes-s3-4km', { seed: 3, size: 4, landform: 'inland', river: true, lakes: true }],
  ['all-water-s782008753-2km', { seed: 782008753, size: 2, river: true, lakes: true, islands: true, piers: true }],
  ['inland-s42-4km', { seed: 42, size: 4 }],
]
const b = await chromium.launch()
const shot = async (svg: string, path: string) => { const page = await b.newPage({ viewport: { width: 1600, height: 1600 } }); await page.setContent(`<body style="margin:0">${svg.replace('<svg ', '<svg width="1600" height="1600" ')}</body>`); await page.screenshot({ path }); await page.close() }
const ponds: Record<string, unknown>[] = [], rows: Record<string, unknown>[] = []
for (const [name, p] of MAPS) {
  const t0 = Date.now(), m = generateSector({ ...G, ...p } as never) as any
  await shot(renderSector(m, getTheme('print')), `${OUT}sector-${name}.png`)
  if (name === MAPS[0][0]) await shot(renderSector(m, getTheme('neon')), `${OUT}sector-${name}-neon.png`)
  for (const l of m.lots.filter((l: any) => l.kind === 'pool')) { const s = shape(l.poly); ponds.push({ map: name, lot: l.id, areaM2: Math.round(s.A), iq: +s.iq.toFixed(2), sdi: +s.sdi.toFixed(2), convexity: +s.convexity.toFixed(2), verts: s.n, rightAngles: l.poly.filter((_: unknown, i: number) => { const a = l.poly[(i + l.poly.length - 1) % l.poly.length], c = l.poly[i], d = l.poly[(i + 1) % l.poly.length]; const ang = Math.abs(Math.atan2((a.x - c.x) * (d.y - c.y) - (a.y - c.y) * (d.x - c.x), (a.x - c.x) * (d.x - c.x) + (a.y - c.y) * (d.y - c.y))); return Math.abs(ang - Math.PI / 2) < 0.03 }).length }) }
  const bridges = m.roads.filter((r: any) => r.bridge)
  rows.push({ map: name, sec: Math.round((Date.now() - t0) / 1000), waterPolys: m.terrain.water.length, waterVerts: m.terrain.water.reduce((a: number, poly: any) => a + poly.reduce((x: number, r: any) => x + r.length, 0), 0), bridges: bridges.length, bridgeClasses: [...new Set(bridges.map((r: any) => r.class))].join(','), poolLots: m.lots.filter((l: any) => l.kind === 'pool').length, piers: m.piers.length })
  console.log('done', name)
}
await b.close()
console.table(rows); console.table(ponds)
const col = (k: string) => ponds.map((p) => p[k] as number)
console.log(`park ponds (n=${ponds.length}): area m2 ${stats(col('areaM2'), 0)} | IQ ${stats(col('iq'))} | SDI ${stats(col('sdi'))} | convexity ${stats(col('convexity'))} | verts ${stats(col('verts'), 0)} | right-angle corners ${stats(col('rightAngles'), 0)} | p10 IQ ${q(col('iq'), 0.1)} mean ${mean(col('iq')).toFixed(2)}`)
writeFileSync(`${OUT}ponds.json`, JSON.stringify({ rows, ponds }, null, 1))

}
