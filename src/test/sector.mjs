// Test-only generateSector: a cache shared by every test file and run, and
// the fast tier's map budget.
//
// Cache key: the content of every non-test file under src/gen (any
// generator edit invalidates everything) + package-lock + the params minus
// theme (a render concern; the geometry is the same for every theme). A warm
// hit loads a model in ~10 ms instead of generating it in 3-45 s.
//
// Env: VITEST_ALL=1 full tier (CI, pre-merge) · SPRAWL_NOCACHE=1 bypass the
// cache · SPRAWL_CACHE_LOG=<file> log which test uses which map (jsonl).
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deserialize, serialize } from 'node:v8'
import { expect } from 'vitest'
import { generateSector, lotStage, lotStageInputs } from '../gen/sector/generate'
import { OVERSCAN, shiftBy } from '../gen/sector/overscan'

/** the full tier (CI, pre-merge): `npm run test:all` sets VITEST_ALL; sweeps and pinned maps run only there */
export const FULL = !!process.env.VITEST_ALL

const g = { density: 0.5, corpDominance: 0.5, poiDensity: 0.5, irregularity: 0.5, landform: 'inland', river: false, lakes: false, islands: false, piers: false, arcology: false, megablock: false, pack: 'generic', theme: 'neon' }
/**
 * The fast tier's map budget: npm test generates only these (a cold run is these generations).
 * A test on any other map runs only in the full tier. Universal invariants run over REF maps in
 * the fast tier: a map pinned where a bug once showed no longer reproduces it after a generator
 * re-roll (14 so far), so the invariant, not the seed, carries the information.
 */
export const REF = {
  inland: { ...g, seed: 42, size: 4 }, // v19 water: none in the window
  corp: { ...g, seed: 42, size: 4, corpDominance: 0.85 }, // v19 water: none in the window
  arcology: { ...g, seed: 42, size: 4, landform: 'coastal', river: true, density: 0.6, corpDominance: 0.15, poiDensity: 0.7, arcology: true, theme: 'print' }, // v19 water: sea + 2 estuary + 2 river bodies, 2 river reaches, quay/marsh/beach/rock shores, 5 bridges (decks)
  bay: { ...g, seed: 7, size: 4, landform: 'bay', corpDominance: 0.15 }, // v19 water: 2 sea + 1 basin, quay/basin/cliff shores, no river, no bridges
  planned: { ...g, seed: 2268324149, size: 4, landform: 'coastal', density: 0.9, poiDensity: 0.25, irregularity: 0.15, theme: 'print' }, // v19 water: one sea, quay shore all along, no river
  sprawl: { ...g, seed: 2982258224, size: 2, landform: 'bay', density: 0.25, corpDominance: 0.15, irregularity: 0.85 }, // v19 water: 2 sea bodies, rock and quay shores, no river
  river: { ...g, seed: 426750495, size: 2, river: true, density: 0.6, poiDensity: 0.25, irregularity: 0.85, theme: 'print' }, // v19 water: one canal (7 ha) crossed by 6 bridges, quay banks
  small: { ...g, seed: 42, size: 2 }, // v19 water: 2 canal bodies (4 ha), quay banks, 7 bridges
  water: { ...g, seed: 782008753, size: 2, density: 0.6, river: true, lakes: true, islands: true, piers: true, arcology: true, megablock: true, theme: 'print' }, // v19 water: 2 lakes + 8 canals + 6 river bodies, marsh/rock/quay shores, 11 bridges
}

const ROOT = new URL('../..', import.meta.url).pathname
const genHash = (skip) => {
  const h = createHash('md5')
  const walk = (d) => readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).forEach((e) => {
    const p = join(d, e.name)
    if (e.isDirectory()) { if (p !== skip) walk(p) }
    else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)) h.update(p.slice(ROOT.length)).update(readFileSync(p))
  })
  walk(join(ROOT, 'src/gen'))
  h.update(readFileSync(join(ROOT, 'package-lock.json')))
  return h.digest('hex').slice(0, 12)
}
const BASE_DIR = join(ROOT, 'node_modules/.cache/sprawlforge-sectors')
const DIR = join(BASE_DIR, genHash())
// the lot stage's inputs (replay): everything upstream of src/gen/lots, which only the lot stage reaches, so a lot edit keeps them
const STAGE_BASE = join(ROOT, 'node_modules/.cache/sprawlforge-stages')
const STAGE_DIR = join(STAGE_BASE, genHash(join(ROOT, 'src/gen/lots')))
// every generator edit starts a new directory (a full-tier run writes hundreds of maps): keep the newest 3
for (const [base, dir] of [[BASE_DIR, DIR], [STAGE_BASE, STAGE_DIR]]) try {
  readdirSync(base).map((d) => [d, statSync(join(base, d)).mtimeMs]).sort((a, b) => b[1] - a[1]).slice(3)
    .forEach(([d]) => { if (join(base, d) !== dir) rmSync(join(base, d), { recursive: true, force: true }) })
} catch { /* no cache yet */ }
const off = !!process.env.SPRAWL_NOCACHE
const LOG = process.env.SPRAWL_CACHE_LOG
const mem = new Map(), MEM_MAX = 6

const keyOf = (params) => {
  const p = { ...params, theme: '' }
  return createHash('md5').update(JSON.stringify(p, Object.keys(p).sort())).digest('hex')
}
const REF_KEYS = new Set(Object.values(REF).map(keyOf))
const withTheme = (m, theme) => (m.meta.params.theme === theme ? m : { ...m, meta: { ...m.meta, params: { ...m.meta.params, theme } } })
const log = (key, params, ms) => {
  if (!LOG) return
  const s = expect.getState()
  appendFileSync(LOG, JSON.stringify({ key, ms, params, test: `${s.testPath?.replace(/.*src\//, '')} > ${s.currentTestName ?? '(setup)'}` }) + '\n')
}

/** generateSector(params), cached; callers must not mutate the result */
export function sector(params) {
  const key = keyOf(params)
  if (!FULL && !REF_KEYS.has(key)) throw new Error(`fast tier: not a REF map ${JSON.stringify(params)} — use REF.* or skip the test unless FULL (src/test/sector.mjs)`)
  if (mem.has(key)) { const m = mem.get(key); mem.delete(key); mem.set(key, m); log(key, params, 0); return withTheme(m, params.theme) } // LRU order
  const t0 = performance.now()
  const file = join(DIR, `${key}.v8`)
  let m
  if (!off) try { m = deserialize(readFileSync(file)) } catch { /* miss */ }
  if (!m) {
    m = generateSector(params)
    if (!off) {
      mkdirSync(DIR, { recursive: true })
      const tmp = `${file}.${process.pid}`
      writeFileSync(tmp, serialize(m)); renameSync(tmp, file) // atomic: parallel workers may race
    }
  }
  log(key, params, Math.round(performance.now() - t0))
  mem.set(key, m)
  if (mem.size > MEM_MAX) mem.delete(mem.keys().next().value) // a 4 km map is ~100+ MB on the heap; full-tier sweeps OOMed the 4 GB worker (CI 2026-12-04)
  return withTheme(m, params.theme)
}

const cached = (dir, key, make) => {
  const file = join(dir, `${key}.v8`)
  if (!off) try { return deserialize(readFileSync(file)) } catch { /* miss */ }
  const v = make()
  if (!off) {
    mkdirSync(dir, { recursive: true })
    const tmp = `${file}.${process.pid}`
    writeFileSync(tmp, serialize(v)); renameSync(tmp, file)
  }
  return v
}

/**
 * Re-run only the lot stage for a few blocks of a map: milliseconds instead of a whole generation.
 * The stage's inputs are cached keyed on the code upstream of src/gen/lots, so a lot-code fix replays
 * against them at once. Site picks (landmarks, clinic, supermarkets, parks) still see every block;
 * pass neighbouring blocks too when a bug spans them (V5 garage pooling). Lot and building ids are
 * numbered within the replay, so compare by block, not by id; confirm a fix once on the full map.
 */
export function replay(params, blockIds) {
  const key = keyOf(params)
  if (!FULL && !REF_KEYS.has(key)) throw new Error(`fast tier: not a REF map ${JSON.stringify(params)} — replay REF.* or skip the test unless FULL`)
  const input = cached(STAGE_DIR, key, () => lotStageInputs(params).lots)
  return shiftBy(lotStage(params, input, new Set(blockIds)), OVERSCAN) // into window coordinates, like the map
}
