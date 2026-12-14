// Run: npm run validate -- --seed 42 --size 4 --tags coastal,river | --seeds 30
import { randomInt } from 'node:crypto'
import { resolveTags } from '../src/app/tags'
import { generateSector } from '../src/gen/sector/generate'
import { RULES, validate } from '../src/gen/validate'
import { randomParams, replayLine } from '../src/gen/validate/randomParams'
import type { SectorParams } from '../src/gen/types'

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? undefined : process.argv[i + 1] }
const runs: (SectorParams & { tags?: string[] })[] = []
if (arg('seeds')) for (let i = 0; i < Number(arg('seeds')); i++) runs.push(randomParams(randomInt(2 ** 31), i % 2 ? 4 : 2))
else if (arg('seed') || arg('tags')) {
  const tags = (arg('tags') ?? '').split(',').filter(Boolean)
  const size = arg('size') ? { size: Number(arg('size')) } : {}
  runs.push({ ...resolveTags(tags), ...size, seed: Number(arg('seed') ?? randomInt(2 ** 31)), pack: 'generic', theme: 'print', tags })
} else runs.push(randomParams(randomInt(2 ** 31)))

const tally: Record<string, { error: number; warn: number }> = Object.fromEntries(RULES.map((r) => [r.id, { error: 0, warn: 0 }]))
let failed = false
for (const p of runs) {
  const t0 = performance.now()
  const m = generateSector(p)
  const t1 = performance.now()
  const vs = validate(m)
  console.log(`\n== ${replayLine(p)}  (gen ${((t1 - t0) / 1000).toFixed(1)} s, validate ${(performance.now() - t1).toFixed(0)} ms)`)
  const by = new Map<string, typeof vs>()
  for (const v of vs) { by.set(v.rule, [...(by.get(v.rule) ?? []), v]); (tally[v.rule] ??= { error: 0, warn: 0 })[v.severity]++ }
  for (const [r, l] of by) for (const v of l) console.log(`${r} ${v.severity} @${v.at.x.toFixed(0)},${v.at.y.toFixed(0)} ${v.msg}`)
  if (vs.some((v) => v.severity === 'error')) failed = true
}
console.log('\nrule  error  warn')
for (const [r, c] of Object.entries(tally)) console.log(`${r.padEnd(5)} ${String(c.error).padStart(5)} ${String(c.warn).padStart(5)}`)
process.exit(failed ? 1 : 0)
