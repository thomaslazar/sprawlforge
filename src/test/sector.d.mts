import type { generateSector } from '../gen/sector/generate'
/** generateSector(params), cached across test files and runs; callers must not mutate the result */
export declare const sector: typeof generateSector
/** the full tier (CI, pre-merge): `npm run test:all` sets VITEST_ALL; multi-seed sweeps run only there */
export declare const FULL: boolean
