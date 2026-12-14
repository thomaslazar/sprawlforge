import { hashSeed, mulberry32 } from '../rng'
import { FREE_TAGS, TAG_GROUPS, resolveTags } from '../../app/tags'
import type { SectorParams } from '../types'

export type RandomParams = SectorParams & { tags: string[] }

/** random tags (one per group, free tags at 40 %) at 2 or 4 km; deterministic per seed */
export function randomParams(seed: number, size?: 2 | 4): RandomParams {
  const rng = mulberry32(hashSeed(seed, 'validate-params'))
  const km = size ?? (rng.chance(0.5) ? 2 : 4)
  const groups = Object.entries(TAG_GROUPS).filter(([g]) => g !== 'size').map(([, m]) => rng.pick(m as readonly string[]))
  const tags = [km === 2 ? 'small' : 'medium', ...groups, ...FREE_TAGS.filter(() => rng.chance(0.4))]
  return { ...resolveTags(tags), seed, pack: 'generic', theme: 'print', tags }
}

export function replayLine(p: SectorParams & { tags?: string[] }): string {
  return `npm run validate -- --seed ${p.seed} --size ${p.size} --tags ${(p.tags ?? []).join(',')}`
}
