// Water audit measurements of the CURRENT pipeline (terrain field + contour). Seeds 1..40, 4 km unless named.
//   npx vite-node tools/water-sheet/measure.mts --old                 terrain metrics + extras (about 1-2 min), then the 5 full sectors (about 3 min)
//   npx vite-node tools/water-sheet/measure.mts --old --no-sector     terrain metrics + extras only
//   SEEDS=20 ...                                                      fewer seeds for the metrics part
// --new (buildHydrography) arrives with the rebuild. Run one at a time. Writes temp/water-sheet/ (json, sector PNGs).
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { contourWater } from '../../src/gen/terrain/contour'
import { METRO_SIZE } from '../../src/gen/terrain/field'
import { makeTerrainField, nearestOnPolyline } from '../../src/gen/terrain/rivers'
import { resolveTerrain, sampleTerrain } from '../../src/gen/terrain'
import { generateSector } from '../../src/gen/sector/generate'
import { renderSector } from '../../src/render/svg'
import { getTheme } from '../../src/render/theme'
import { hashSeed } from '../../src/gen/rng'
import { divider, q, resample, slope } from '../../src/gen/hydro/metrics'
import { type P, type Ring, G, area, f, hyp, inPolys, mean, onEdge, plen, ringPts, shapeEx as shape, shoreRuns, stats, terrainOf } from './common.mts'
import { circleFit } from '../../src/gen/hydro/metrics'

const args = process.argv.slice(2)
if (args.includes('--new')) { console.error('--new: buildHydrography is not yet available'); process.exit(1) }
if (!args.includes('--old')) { console.error('usage: measure.mts --old [--no-sector]'); process.exit(1) }
const OUT = new URL('../../temp/water-sheet/', import.meta.url).pathname
mkdirSync(OUT, { recursive: true })

{

const N = Number(process.env.SEEDS ?? 40)
const SEEDS = Array.from({ length: N }, (_, i) => i + 1)
const out: Record<string, unknown[]> = {}
const table = (name: string, rows: Record<string, unknown>[]) => { out[name] = rows; console.log(`\n### ${name}`); console.table(rows) }
const r1 = (v: number, d = 2) => (Number.isFinite(v) ? Number(v.toFixed(d)) : null)

function riverRow(seed: number, landform: string, sizeKm: number) {
  const t = terrainOf(seed, landform, { river: true }, sizeKm)
  const course = t.field.river!.course, S = t.S, win = t.win
  const inWin = (p: P) => p.x >= win.x && p.y >= win.y && p.x <= win.x + S && p.y <= win.y + S
  const rs = resample(course, 25)
  // in-window stretch: longest consecutive run of resampled points inside the window
  let best: P[] = [], cur: P[] = []
  for (const p of rs) { if (inWin(p)) cur.push(p); else { if (cur.length > best.length) best = cur; cur = [] } }
  if (cur.length > best.length) best = cur
  const L = plen(course), chord = hyp(course[0], course.at(-1)!)
  const Lw = plen(best), chordW = best.length > 1 ? hyp(best[0], best.at(-1)!) : NaN
  // heading turn per 100 m (deg) on a 50 m resample, and inflection-based meander wavelength (bend counted once it has turned >= 15 deg)
  const r50 = resample(best, 50), head = r50.slice(1).map((p, i) => Math.atan2(p.y - r50[i].y, p.x - r50[i].x))
  const turn = head.slice(1).map((h, i) => { let d = h - head[i]; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return (d * 180) / Math.PI })
  let bends = 0, acc = 0
  for (const d of turn) { if (acc !== 0 && Math.sign(d) !== Math.sign(acc)) { if (Math.abs(acc) >= 15) bends++; acc = 0 } acc += d }
  if (Math.abs(acc) >= 15) bends++
  const wavelength = bends >= 2 ? (2 * chordW) / bends : NaN // valley length per full meander (two bends)
  const totalTurn = turn.reduce((s, d) => s + Math.abs(d), 0)
  // channel width: wet span across the course, measured in the true field (2 m steps) at every 25 m station
  const widths: number[] = [], nominal: number[] = []
  let dryStations = 0, polyDry = 0
  for (let i = 1; i < best.length - 1; i++) {
    const p = best[i], tx = best[i + 1].x - best[i - 1].x, ty = best[i + 1].y - best[i - 1].y, tl = Math.hypot(tx, ty) || 1, nx = -ty / tl, ny = tx / tl
    if (t.field.heightSea(p.x, p.y) < 0.05) continue // station already in the sea / on the beach: not channel
    let w = 0
    if (t.field.height(p.x, p.y) < 0) for (const sg of [-1, 1]) for (let d = 2; d <= 600; d += 2) { if (t.field.height(p.x + sg * nx * d, p.y + sg * ny * d) >= 0) break; w += 2 }
    else dryStations++
    if (!inPolys({ x: p.x - win.x, y: p.y - win.y }, t.polys)) polyDry++
    widths.push(w)
    const t01 = nearestOnPolyline(p, course).t01
    nominal.push(30 + 60 * t01)
  }
  const wPos = widths.filter((w) => w > 0 && w < 1200)
  const wm = mean(wPos), wsd = Math.sqrt(mean(wPos.map((w) => (w - wm) ** 2)))
  // where does it enter/leave the window, does it start or end inside
  const side = (p: P) => { const d = [p.x - win.x, p.y - win.y, win.x + S - p.x, win.y + S - p.y], k = d.indexOf(Math.min(...d)); return 'WNES'[k] }
  const srcIn = inWin(course[0]), endIn = inWin(course.at(-1)!)
  // tightest self-approach: non-neighbouring stations (> 600 m apart along the course) closer than 250 m
  const r100 = resample(course, 100); let selfMin = Infinity
  for (let i = 0; i < r100.length; i++) for (let j = i + 6; j < r100.length; j++) selfMin = Math.min(selfMin, hyp(r100[i], r100[j]))
  // water polygons the in-window river is split into (river-only inland: every polygon is river)
  return {
    seed, landform, sizeKm, courseKm: r1(L / 1000, 1), sinuAll: r1(L / chord), inWinKm: r1(Lw / 1000, 1), sinuWin: r1(Lw / chordW),
    turnDegPer100m: r1(totalTurn / (Lw / 100), 1), bends, wavelenM: r1(wavelength, 0), wavelenPerWidth: r1(wavelength / mean(nominal), 1),
    widthNominal: r1(mean(nominal), 0), widthMeas: r1(wm, 0), widthCV: r1(wsd / wm), widthMin: r1(q(wPos, 0), 0), widthP90: r1(q(wPos, 0.9), 0), widthMax: r1(q(wPos, 0.999), 0),
    dryPct: r1((100 * dryStations) / Math.max(1, widths.length), 1), polyDryPct: r1((100 * polyDry) / Math.max(1, widths.length), 1),
    waterPolys: t.polys.length, srcInWindow: srcIn, endInWindow: endIn, enter: srcIn ? 'source' : side(best[0]), exit: endIn ? 'mouth' : side(best.at(-1)!),
    selfMinM: r1(selfMin, 0), steps: (course.length - 2) / 2,
  }
}
const rivInland = SEEDS.map((s) => riverRow(s, 'inland', 4))
table('river: inland+river, 4 km window', rivInland)
const rivCoast = SEEDS.map((s) => riverRow(s, 'coastal', 4))
table('river: coastal+river (estuary), 4 km window', rivCoast)
const rivBay = SEEDS.map((s) => riverRow(s, 'bay', 4))
table('river: bay+river, 4 km window', rivBay)

const dep = SEEDS.map((seed) => {
  const metroSeed = hashSeed(seed, 'metro-ctx')
  const c = [2000, 4000, 6000].map((sz) => makeTerrainField(metroSeed, 'inland' as never, { river: true, lakes: false, islands: false }, sz).river!.course)
  const box = (p: P) => Math.abs(p.x - METRO_SIZE / 2) < 1000 && Math.abs(p.y - METRO_SIZE / 2) < 1000
  const a = resample(c[0], 50).filter(box)
  const d = (o: P[]) => (a.length ? mean(a.map((p) => nearestOnPolyline(p, o).dist)) : NaN)
  return { seed, meanDist_2km_vs_4km_m: r1(d(c[1]), 0), meanDist_2km_vs_6km_m: r1(d(c[2]), 0), sameSource_2_4: hyp(c[0][0], c[1][0]) < 1 }
})
table('river window dependence (inland): same metro seed, window 2 / 4 / 6 km', dep)

const lakeRows = SEEDS.flatMap((seed) => {
  const t = terrainOf(seed, 'inland', { lakes: true }, 4)
  return t.polys.map((poly, i) => {
    const s = shape(ringPts(poly[0]))
    return { seed, i, areaHa: r1(s.A / 1e4, 1), rEqM: r1(s.rEq, 0), iq: r1(s.iq), sdi: r1(s.sdi), convexity: r1(s.convexity), star: r1(s.star), radialCV: r1(s.radialCV), verts: s.n, islands: poly.length - 1,
      offCentreM: r1(hyp(s.c, { x: t.S / 2, y: t.S / 2 }), 0), touchesEdge: poly[0].some((p) => onEdge(p, t.S)) }
  })
})
table('lakes: inland+lakes, 4 km window (one row per water polygon)', lakeRows)
const lakesPerSeed = SEEDS.map((seed) => lakeRows.filter((r) => r.seed === seed).length)

function bayRow(seed: number, sizeKm: number) {
  const t = terrainOf(seed, 'bay', {}, sizeKm)
  if (!t.polys.length) return { seed, sizeKm, polys: 0 }
  const big = t.polys.reduce((a, b) => (area(ringPts(b[0])) > area(ringPts(a[0])) ? b : a))
  const ring = big[0], s = shape(ringPts(ring)), { runs, mouth } = shoreRuns(ring, t.S)
  const shore = runs.flat(), fit = circleFit(resample(runs.reduce((a, b) => (plen(b) > plen(a) ? b : a)), 40))
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]), maxExtent = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
  return { seed, sizeKm, polys: t.polys.length, waterPct: r1((100 * t.polys.reduce((a, p) => a + area(ringPts(p[0])), 0)) / (t.S * t.S), 1), closedLake: mouth === 0, mouthM: r1(mouth, 0), maxExtentM: r1(maxExtent, 0),
    mouthPerExtent: r1(mouth / maxExtent), iq: r1(s.iq), convexity: r1(s.convexity), fitR: r1(fit.r, 0), fitRmsRel: r1(fit.rmsRel, 3), fitArcDeg: r1(fit.arcDeg, 0), shoreKm: r1(plen(shore) / 1000, 1) }
}
const bay4 = SEEDS.map((s) => bayRow(s, 4)); table('bay: 4 km window', bay4)
const bay6 = SEEDS.map((s) => bayRow(s, 6)); table('bay: 6 km window', bay6)
const bay2 = SEEDS.map((s) => bayRow(s, 2)); table('bay: 2 km window', bay2)
const bayMetro = SEEDS.slice(0, 20).map((seed) => {
  const metroSeed = hashSeed(seed, 'metro-ctx'), fld = makeTerrainField(metroSeed, 'bay' as never, { river: false, lakes: false, islands: false }, 4000)
  const W = 12000, { water } = contourWater(fld.height, { x: METRO_SIZE / 2 - W / 2, y: METRO_SIZE / 2 - W / 2, w: W, h: W }, 240)
  const polys = water as Ring[][], big = polys.reduce((a, b) => (area(ringPts(b[0])) > area(ringPts(a[0])) ? b : a)), s = shape(ringPts(big[0]))
  // any sea anywhere on the 32 km metro? sample the border ring of the whole metro
  let seaOnBorder = 0
  for (let i = 0; i <= 200; i++) { const u = (i / 200) * METRO_SIZE; for (const p of [[u, 0], [u, METRO_SIZE], [0, u], [METRO_SIZE, u]]) if (fld.height(p[0], p[1]) < 0) seaOnBorder++ }
  return { seed, polysIn12km: polys.length, bigTouchesEdge: big[0].some((p) => onEdge(p, W)), bigAreaKm2: r1(s.A / 1e6, 1), bigREqM: r1(s.rEq, 0), iq: r1(s.iq), sdi: r1(s.sdi), convexity: r1(s.convexity), metroBorderWetSamples: seaOnBorder }
})
table('bay at metro scale: 12 km window on the metro centre (is the "bay" connected to any sea?)', bayMetro)

function coastRow(seed: number, sizeKm: number, gridN = 128) {
  const t = terrainOf(seed, 'coastal', {}, sizeKm, gridN)
  const open = t.polys.filter((p) => p[0].some((v) => onEdge(v, t.S))), closed = t.polys.length - open.length
  if (!open.length) return { seed, sizeKm, polys: t.polys.length }
  const big = open.reduce((a, b) => (area(ringPts(b[0])) > area(ringPts(a[0])) ? b : a))
  const { runs } = shoreRuns(big[0], t.S), main = runs.reduce((a, b) => (plen(b) > plen(a) ? b : a))
  const L = plen(main), chord = hyp(main[0], main.at(-1)!)
  const rulers = [50, 100, 200, 400, 800], Ls = rulers.map((r) => divider(main, r))
  const D = 1 - slope(rulers.map(Math.log), Ls.map(Math.log))
  // rms offset from the straight chord
  const ux = (main.at(-1)!.x - main[0].x) / chord, uy = (main.at(-1)!.y - main[0].y) / chord
  const off = resample(main, 25).map((p) => (p.x - main[0].x) * -uy + (p.y - main[0].y) * ux), rms = Math.sqrt(mean(off.map((o) => o * o)))
  return { seed, sizeKm, waterPct: r1((100 * t.polys.reduce((a, p) => a + area(ringPts(p[0])), 0)) / (t.S * t.S), 1), seaPolys: open.length, closedPonds: closed, islandsHoles: t.polys.reduce((a, p) => a + p.length - 1, 0),
    shoreKm: r1(L / 1000, 2), chordKm: r1(chord / 1000, 2), sinuosity: r1(L / chord), L50: r1(Ls[0] / 1000, 2), L200: r1(Ls[2] / 1000, 2), L800: r1(Ls[4] / 1000, 2), fractalD: r1(D, 3), rmsOffChordM: r1(rms, 0), maxOffChordM: r1(Math.max(...off.map(Math.abs)), 0) }
}
const coast4 = SEEDS.map((s) => coastRow(s, 4)); table('coast: coastal, 4 km window', coast4)
const coast6 = SEEDS.map((s) => coastRow(s, 6)); table('coast: coastal, 6 km window', coast6)
const coastMetro = SEEDS.slice(0, 20).map((seed) => {
  const metroSeed = hashSeed(seed, 'metro-ctx'), fld = makeTerrainField(metroSeed, 'coastal' as never, { river: false, lakes: false, islands: false }, 4000)
  const { water } = contourWater(fld.height, { x: 0, y: 0, w: METRO_SIZE, h: METRO_SIZE }, 200)
  const polys = water as Ring[][], big = polys.reduce((a, b) => (area(ringPts(b[0])) > area(ringPts(a[0])) ? b : a))
  const { runs } = shoreRuns(big[0], METRO_SIZE), main = runs.reduce((a, b) => (plen(b) > plen(a) ? b : a)), chord = hyp(main[0], main.at(-1)!)
  const ux = (main.at(-1)!.x - main[0].x) / chord, uy = (main.at(-1)!.y - main[0].y) / chord
  const off = resample(main, 100).map((p) => (p.x - main[0].x) * -uy + (p.y - main[0].y) * ux)
  return { seed, polys: polys.length, shoreKm: r1(plen(main) / 1000, 1), chordKm: r1(chord / 1000, 1), sinuosity: r1(plen(main) / chord), maxOffChordKm: r1(Math.max(...off.map(Math.abs)) / 1000, 2), waterPct: r1((100 * polys.reduce((a, p) => a + area(ringPts(p[0])), 0)) / METRO_SIZE ** 2, 1) }
})
table('coast at metro scale: whole 32 km metro', coastMetro)

const res = [2, 4, 6].map((sizeKm) => ({ sizeKm, cellM: r1((sizeKm * 1000) / 128, 1), riverNominalWidthM: '30..90 (x0.6..1.6)', cellsAcrossRiver: `${r1(18 / ((sizeKm * 1000) / 128), 1)}..${r1(144 / ((sizeKm * 1000) / 128), 1)}` }))
table('contour grid resolution (GRID_N = 128 per window, src/gen/terrain/index.ts:35)', res)

const col = <T,>(rows: T[], k: keyof T) => rows.map((r) => r[k] as unknown as number).filter((v) => typeof v === 'number' && Number.isFinite(v))
const pct = (rows: unknown[], pred: (r: never) => boolean) => `${f((100 * rows.filter(pred as never).length) / rows.length, 0)} %`
console.log('\n================ AGGREGATES (seeds 1..' + N + ') ================')
for (const [name, rows] of [['inland+river 4 km', rivInland], ['coastal+river 4 km', rivCoast], ['bay+river 4 km', rivBay]] as const) {
  console.log(`\n[river ${name}]`)
  console.log('  sinuosity in window      ', stats(col(rows, 'sinuWin')))
  console.log('  sinuosity whole course   ', stats(col(rows, 'sinuAll')))
  console.log('  turn deg per 100 m       ', stats(col(rows, 'turnDegPer100m'), 1))
  console.log('  bends >= 15 deg in window', stats(col(rows, 'bends'), 1))
  console.log('  meander wavelength m     ', stats(col(rows, 'wavelenM'), 0), ' | per nominal width', stats(col(rows, 'wavelenPerWidth'), 1))
  console.log('  width measured m         ', stats(col(rows, 'widthMeas'), 0), ' | CV', stats(col(rows, 'widthCV')))
  console.log('  width min m', stats(col(rows, 'widthMin'), 0), ' || p90 m', stats(col(rows, 'widthP90'), 0), ' || max m', stats(col(rows, 'widthMax'), 0), ' || measured / nominal', stats(rows.map((r) => (r.widthMeas ?? NaN) / (r.widthNominal ?? NaN)).filter(Number.isFinite)))
  console.log('  course stations dry (field)', stats(col(rows, 'dryPct'), 1), '% | dry in contoured polygon', stats(col(rows, 'polyDryPct'), 1), '%')
  console.log('  water polygons in window ', stats(col(rows, 'waterPolys'), 1))
  console.log('  source inside window     ', pct(rows, (r: { srcInWindow: boolean }) => r.srcInWindow), '| mouth/end inside window', pct(rows, (r: { endInWindow: boolean }) => r.endInWindow))
  console.log('  self-approach < 250 m    ', pct(rows, (r: { selfMinM: number }) => r.selfMinM < 250), '| min', stats(col(rows, 'selfMinM'), 0))
  console.log('  course length km         ', stats(col(rows, 'courseKm'), 1))
}
console.log('\n[river window dependence] mean dist 2 km vs 4 km course (m):', stats(col(dep, 'meanDist_2km_vs_4km_m'), 0), '| 2 vs 6:', stats(col(dep, 'meanDist_2km_vs_6km_m'), 0), '| identical source:', pct(dep, (r: { sameSource_2_4: boolean }) => r.sameSource_2_4))
console.log('\n[lakes inland+lakes 4 km]')
console.log('  polygons per seed  ', stats(lakesPerSeed, 1))
const mainLakes = SEEDS.map((seed) => lakeRows.filter((r) => r.seed === seed).sort((a, b) => b.areaHa! - a.areaHa!)[0]).filter(Boolean)
console.log('  largest lake: area ha', stats(col(mainLakes, 'areaHa'), 1), '| rEq m', stats(col(mainLakes, 'rEqM'), 0))
console.log('  largest lake: IQ    ', stats(col(mainLakes, 'iq')), '| SDI', stats(col(mainLakes, 'sdi')), '| convexity', stats(col(mainLakes, 'convexity')))
console.log('  largest lake: star-shaped fraction', stats(col(mainLakes, 'star')), '| radial CV', stats(col(mainLakes, 'radialCV')), '| centroid off window centre m', stats(col(mainLakes, 'offCentreM'), 0))
console.log('  all polygons: IQ    ', stats(col(lakeRows, 'iq')), '| SDI', stats(col(lakeRows, 'sdi')), '| convexity', stats(col(lakeRows, 'convexity')), '| with an island:', pct(lakeRows, (r: { islands: number }) => r.islands > 0))
for (const [name, rows] of [['4 km', bay4], ['6 km', bay6], ['2 km', bay2]] as const) {
  console.log(`\n[bay ${name}]`)
  console.log('  closed (no window contact = reads as a lake)', pct(rows, (r: { closedLake: boolean }) => r.closedLake), '| mouth/extent < 0.5', pct(rows, (r: { mouthPerExtent: number }) => r.mouthPerExtent < 0.5))
  console.log('  mouth m', stats(col(rows, 'mouthM'), 0), '| mouth/extent', stats(col(rows, 'mouthPerExtent')))
  console.log('  circle fit: R m', stats(col(rows, 'fitR'), 0), '| rms residual / R', stats(col(rows, 'fitRmsRel'), 3), '| arc deg', stats(col(rows, 'fitArcDeg'), 0))
  console.log('  IQ', stats(col(rows, 'iq')), '| convexity', stats(col(rows, 'convexity')), '| water %', stats(col(rows, 'waterPct'), 1))
}
console.log('\n[bay at metro scale, 12 km window] big polygon touches the 12 km edge:', pct(bayMetro, (r: { bigTouchesEdge: boolean }) => r.bigTouchesEdge), '| IQ', stats(col(bayMetro, 'iq')), '| SDI', stats(col(bayMetro, 'sdi')), '| convexity', stats(col(bayMetro, 'convexity')), '| rEq m', stats(col(bayMetro, 'bigREqM'), 0), '| wet samples on the 32 km metro border:', stats(col(bayMetro, 'metroBorderWetSamples'), 0))
for (const [name, rows] of [['4 km', coast4], ['6 km', coast6]] as const) {
  console.log(`\n[coast ${name}]`)
  console.log('  sinuosity (shore / chord)', stats(col(rows, 'sinuosity')), '| fractal D (divider 50..800 m)', stats(col(rows, 'fractalD'), 3))
  console.log('  rms off chord m', stats(col(rows, 'rmsOffChordM'), 0), '| max off chord m', stats(col(rows, 'maxOffChordM'), 0), '| water %', stats(col(rows, 'waterPct'), 1))
  console.log('  sea polygons', stats(col(rows, 'seaPolys'), 1), '| closed ponds/lagoons', stats(col(rows, 'closedPonds'), 1), '| islands (holes)', stats(col(rows, 'islandsHoles'), 1))
}
console.log('\n[coast at metro scale 32 km] sinuosity', stats(col(coastMetro, 'sinuosity')), '| max off chord km', stats(col(coastMetro, 'maxOffChordKm')), '| chord km', stats(col(coastMetro, 'chordKm'), 1))

writeFileSync(`${OUT}metrics.json`, JSON.stringify(out, null, 1))
console.log("\nwrote temp/water-sheet/metrics.json")

}
{

const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1)
const edgeProfile = (polys: Ring[][], S: number, side: 'E' | 'W') => Array.from({ length: S / 10 }, (_, i) => inPolys({ x: side === 'E' ? S - 0.5 : 0.5, y: i * 10 + 5 }, polys))
const agree = (a: boolean[], b: boolean[]) => a.filter((v, i) => v === b[i]).length / a.length

const seam = SEEDS.map((s) => {
  const A = sampleTerrain({ ...G, seed: hashSeed(s, 'D07'), size: 4, landform: 'coastal', river: true } as never, 4000), B = sampleTerrain({ ...G, seed: hashSeed(s, 'D08'), size: 4, landform: 'coastal', river: true } as never, 4000)
  const a = edgeProfile(A.water as Ring[][], 4000, 'E'), b = edgeProfile(B.water as Ring[][], 4000, 'W')
  const cross = (p: boolean[]) => p.slice(1).filter((v, i) => v !== p[i]).length
  return { agree: agree(a, b), wetA: mean(a.map(Number)), wetB: mean(b.map(Number)), shoreCrossA: cross(a), shoreCrossB: cross(b), riverA: !!A.riverSlice, riverB: !!B.riverSlice }
})
console.log('[seam: sibling sector seeds hash(metro,"D07") | hash(metro,"D08"), coastal+river 4 km, east edge of A vs west edge of B]')
console.log('  wet/dry agreement along the shared edge:', stats(seam.map((r) => r.agree)), '| seeds with identical shoreline crossings count:', seam.filter((r) => r.shoreCrossA === r.shoreCrossB).length, '/ 40', '| pairs whose edge profiles match >= 99 %:', seam.filter((r) => r.agree >= 0.99).length, '/ 40')
const ctl = SEEDS.slice(0, 10).map((s) => {
  const t = terrainOf(s, 'coastal', { river: true }, 4), east = contourWater(t.field.height, { ...t.win, x: t.win.x + 4000 }, 128).water as Ring[][]
  return agree(edgeProfile(t.polys, 4000, 'E'), edgeProfile(east, 4000, 'W'))
})
console.log('  control (same field object, window shifted 4 km east by hand):', stats(ctl), '-> the field is seamless; the missing piece is addressing: no API takes a window position')

const hair = SEEDS.map((s) => {
  const t = terrainOf(s, 'inland', { river: true }, 4), r = resample(t.field.river!.course, 50).filter((p) => p.x > t.win.x && p.y > t.win.y && p.x < t.win.x + 4000 && p.y < t.win.y + 4000)
  let mx = 0
  for (let i = 3; i + 3 < r.length; i++) { const a = Math.atan2(r[i].y - r[i - 3].y, r[i].x - r[i - 3].x), b = Math.atan2(r[i + 3].y - r[i].y, r[i + 3].x - r[i].x); let d = Math.abs(b - a); if (d > Math.PI) d = 2 * Math.PI - d; if (hyp(r[i - 3], r[i + 3]) < 400) mx = Math.max(mx, (d * 180) / Math.PI) }
  return { seed: s, maxTurn300m: Math.round(mx) }
})
console.log('\n[hairpins, inland+river 4 km] max heading change within 300 m of path, deg:', stats(hair.map((h) => h.maxTurn300m), 0), '| seeds >= 120 deg (spur / reversal):', hair.filter((h) => h.maxTurn300m >= 120).map((h) => h.seed).join(','), `(${hair.filter((h) => h.maxTurn300m >= 120).length}/40)`, '| >= 90 deg:', hair.filter((h) => h.maxTurn300m >= 90).length, '/ 40')
console.log('  per seed:', hair.map((h) => `${h.seed}:${h.maxTurn300m}`).join(' '))

const lr = SEEDS.map((s) => { const t = terrainOf(s, 'inland', { river: true, lakes: true }, 4); const closed = t.polys.filter((p) => !p[0].some((v) => v[0] < 1 || v[1] < 1 || v[0] > 3999 || v[1] > 3999)).length; return { seed: s, polys: t.polys.length, closedBasins: closed } })
console.log('\n[lakes vs river, inland+river+lakes 4 km] water polygons:', stats(lr.map((r) => r.polys), 1), '| closed basins with no inflow/outflow per map:', stats(lr.map((r) => r.closedBasins), 1), '| maps where every lake is on the river:', lr.filter((r) => r.closedBasins === 0).length, '/ 40', '| per seed closed basins:', lr.map((r) => `${r.seed}:${r.closedBasins}`).join(' '))

const mix: Record<string, number> = {}
for (let s = 1; s <= 2000; s++) { const r = resolveTerrain({ ...G, seed: s, size: 4, landform: 'auto' } as never); const k = `${r.landform}${r.river ? '+river' : ''}${r.lakes ? '+lakes' : ''}${r.islands ? '+islands' : ''}`; mix[k] = (mix[k] ?? 0) + 1 }
console.log('\n[auto roll, 2000 seeds] %:', Object.entries(mix).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${f(v / 20, 1)}`).join(' | '))

const sp = SEEDS.slice(0, 10).flatMap((s) => { const t = terrainOf(s, 'coastal', { river: true }, 4); return t.polys.flatMap((p) => p[0].map((v, i) => Math.hypot(v[0] - p[0][(i + 1) % p[0].length][0], v[1] - p[0][(i + 1) % p[0].length][1])).filter((d) => d < 200)) })
console.log('\n[shore vertex spacing, coastal+river 4 km, m]', stats(sp, 1), '| grid cell 31.25 m')
const fld = makeTerrainField(hashSeed(1, 'metro-ctx'), 'coastal' as never, { river: true, lakes: false, islands: false }, 4000), c = resample(fld.river!.course, 200)
console.log('\n[carve width vs bank height, metro of seed 1 coastal+river] station km : heightSea : wet width m')
console.log('  ' + c.map((p: P, i: number) => { if (i === 0 || i === c.length - 1) return ''; const tx = c[i + 1].x - c[i - 1].x, ty = c[i + 1].y - c[i - 1].y, l = Math.hypot(tx, ty); let w = 0; for (const sg of [-1, 1]) for (let d = 2; d < 800; d += 2) { if (fld.height(p.x + (sg * -ty * d) / l, p.y + (sg * tx * d) / l) >= 0) break; w += 2 } return `${(i * 0.2).toFixed(1)}:${fld.heightSea(p.x, p.y).toFixed(2)}:${w}` }).filter(Boolean).join('  '))

}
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
