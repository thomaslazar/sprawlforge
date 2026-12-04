import type { generateSector, lotStage } from '../gen/sector/generate'
import type { SectorParams } from '../gen/types'
/** generateSector(params), cached across test files and runs; callers must not mutate the result */
export declare const sector: typeof generateSector
/** the full tier (CI, pre-merge): `npm run test:all` sets VITEST_ALL; sweeps and pinned maps run only there */
export declare const FULL: boolean
/** the fast tier's map budget (see sector.mjs) */
export declare const REF: Record<'inland' | 'corp' | 'arcology' | 'bay' | 'planned' | 'sprawl' | 'river' | 'small' | 'water', SectorParams>
/** re-run only the lot stage for these blocks (see sector.mjs); ids are numbered within the replay */
export declare function replay(params: SectorParams, blockIds: string[]): ReturnType<typeof lotStage>
