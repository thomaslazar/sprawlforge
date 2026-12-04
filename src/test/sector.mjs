// Test-only generateSector with a cache shared by every test file and run.
// Key: the content of every non-test file under src/gen (so any generator
// edit invalidates everything) + the params. A warm hit loads a model in
// ~10 ms instead of generating it in 3-30 s. SPRAWL_NOCACHE=1 bypasses it.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deserialize, serialize } from 'node:v8'
import { generateSector } from '../gen/sector/generate'

const ROOT = new URL('../..', import.meta.url).pathname
const genHash = () => {
  const h = createHash('md5')
  const walk = (d) => readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).forEach((e) => {
    const p = join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)) h.update(p).update(readFileSync(p))
  })
  walk(join(ROOT, 'src/gen'))
  h.update(readFileSync(join(ROOT, 'package-lock.json')))
  return h.digest('hex').slice(0, 12)
}
const DIR = join(ROOT, 'node_modules/.cache/sprawlforge-sectors', genHash())
const off = !!process.env.SPRAWL_NOCACHE
const mem = new Map()

/** generateSector(params), cached; callers must not mutate the result */
export function sector(params) {
  const key = createHash('md5').update(JSON.stringify(params)).digest('hex')
  if (mem.has(key)) return mem.get(key)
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
  mem.set(key, m)
  return m
}

/** the full tier (CI, pre-merge): `npm run test:all` sets VITEST_ALL; multi-seed sweeps run only there */
export const FULL = !!process.env.VITEST_ALL
