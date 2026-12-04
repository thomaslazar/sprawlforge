# Highway Strip Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Highway strips stop being one row of slabs: each side's frontage road gets a drawn depth profile (band 18 to about 90 m deep), and every strip piece draws one of five programmes keyed by that depth (row, kiosks and yards, mixed row, drive-ins, big box / tower block / yards and sheds), coherent per stretch.

**Architecture:** `src/gen/streets/highway.ts` gains the per-side stretch profile (`frontageProfile`, `stretchOf`) and `frontageRoads(..., seed)` offsets by it. `isStripBlock` compares against the local offset. `src/gen/lots/strip-programmes.ts` (new) holds the draw (R8-R9), `programmeParams`, the thin, mid and deep programmes and `frontPark`; `layoutBase`'s strip branch calls it when `ctx.programme` is set (absent = today's code path), and `ctx.front` steers `bigbox` / `tower-park`. `fillLots` (`src/gen/lots/index.ts`) measures each strip piece's depth, draws the programme and stores it on `block.flags`. `uses.ts` reads the flag.

**Tech Stack:** TypeScript, vitest, clipper2-js via `src/gen/clip.ts`, Playwright uicheck (`tools/uicheck/check.mjs`).

**Spec:** `docs/specs/2026-12-02-highway-strip-design.md` (R1-R20, R24, T1-T14, uicheck, pins). It builds on cyberpunk-part2 §2, buildings §3.2-3.4 and parking v1/v2 (`band`, `parkLot`, `ParkPlan`). Prototype notes (not code to apply): scratch patch `temp/hs-round/frontage-profile.patch`, report `temp/hs-round/spec-report.md`.

## Global Constraints

- Branch `spec/highway-strip` (worktree `temp/hs`). No PR, no push. Scratch files go in `temp/` (gitignored).
- Metric only (km, m) in code, UI, docs and exports. No imperial unit anywhere.
- All randomness goes through seeded streams: `mulberry32(hashSeed(seed, '<name>', ...))`, never `Math.random`. New streams: `'frontage-depth'` (per side, streets stage), `'strip-programme'` (R8-R9, R11-R19; block stream plus per-stretch cell stream), re-seeded per lay so pass 0 and pass 1 draw identically. Programme code never draws from `ctx.rng.*` except through `buildLot` / `stripLots` shape draws. `programme` undefined or `row` is today's code path, untouched (R10).
- Every loop provably terminates: fixed candidate lists, stretch lists bounded by the highway length, runs counted down.
- Vitest: **one invocation at a time and never the whole suite.** Always `npx vitest run --dir <dir> -t '<name>'` or `npx vitest run --dir <dir>`; never a bare file path (`temp/` holds copies). A stale `vite-node` is killed by PID, never `pkill`.
- `npx tsc --noEmit -p .` before every commit (every step that changes code).
- Ratchet tests that this re-roll moves are re-pinned in the task that moves them, at the measured value with a `// highway strip re-roll (v14): old -> new` comment (rising or falling), and listed in that task's report so the user sees the list. `FACE_LAP` and `NONRECT` must stay 0: a rise is a bug, not a re-pin. The acceptance ratchet of Task 2 is **not** a pin: a miss is a bug to fix (see Task 2).
- `GENERATOR_VERSION` 13 -> 14 in the last task only.
- uicheck (`bash tools/uicheck/run.sh`, then look at the screenshots, not the exit code) runs **once**, in Task 7 after the scene is written, and once more at the end of the branch before the merge ask. Not in fix rounds. Implementers of Tasks 1-6 never run it.
- Never `git stash`, never amend, never commit to `main`. Conventional Commits, no `Co-Authored-By` and no "Generated with" lines (check with `git log -1 --format=%B`). `temp/` is scratch.
- Whole seeds re-roll on every map with a highway: that is intended (spec §7, no compatibility mode).

Decisions this plan pins (the spec leaves them open):
- **Strip piece depth** = the shorter side of the fit box of the piece on its longest strip side (`fitBox(piece, chord)`, as measured in spec §1). `fillLots` stores one number per strip piece of the block in `block.flags.stripDepths?: number[]` (metres, 1 decimal), main piece first. This flag is a plan addition to spec §3; it feeds the draw, the acceptance ratchet and the uicheck probe.
- **Programme draw home:** `drawProgramme(seed, side, k, d, zone, blockRng, avail)` in `strip-programmes.ts`, a pure function. `side` and `k` come from `stretchOf(seed, side, arc)` for the block centroid's foot on the nearest frontage road of the block (side = `'L' | 'R'`, from the road id suffix `F<n><L|R>`, a trimmed road `F<n><L|R><a-z>` keeps its side).
- **Depth class:** `thin` d <= 20, `mid` 20 < d <= 45, `deep` d > 45.
- **ctx.front** (R17/R18) is the chord of the piece's strip side (setback 7.5 side with the longest chord).
- Scene point and seeds: S42Q as in spec §6; seeds 3 and 23 use tags `coastal,medium,dense,balanced,normal,mixed,river`, pack generic, theme print.

## Review Focus

1. A highway that ends at the shore mid-stretch: the last stretch is cut by the water, the frontage road stops there, no throw, no dangling street. Task 1 test `a highway that ends at the shore mid-stretch`.
2. A stretch that crosses an interchange ramp: the offset ramps over 40 m, the road is not cut at the ramp, the strip block spanning it is still flagged. Task 1 test `ramps do not cut the road`, Task 2 test `a block spanning a ramp is a strip block`.
3. A 2 km map with a short highway: fewer than two stretches, the dropped-short-stretch rule, programme draw still deterministic. Task 1 test `a short highway has one stretch`, Task 3 test `a 2 km map draws a programme per strip block`.
4. A sunken stretch next to a deepened one: no frontage on the sunken part, the neighbour keeps its depth, no strip block on the sunken side. Task 1 test `a sunken stretch keeps no frontage`, Task 2 test `a block beside a sunken stretch is not a strip block`.
5. A strip piece that is deep but very short along the road (for example 90 x 25 m): `MIN_FIT` fails, the programme falls back to `row`, the flag stores `row`. Task 5 test `a deep but short piece falls back to row`.

---

### Task 1: frontage depth profile (R1-R4, T1, T2)

**Files:**
- Modify: `src/gen/streets/highway.ts`, `src/gen/streets/highway.test.ts`, `src/gen/sector/streets.ts` (pass `params.seed`)

**Interfaces:**
- Produces (highway.ts):
  - `export const FRONTAGE_EXTRAS = [0, 20, 40, 70] as const`
  - `export interface Stretch { s0: number; s1: number; extra: number }` (arc interval and offset beyond `FRONTAGE_OFF`)
  - `export function frontageStretches(seed: number, side: 'L' | 'R', lengthM: number): Stretch[]`: stream `mulberry32(hashSeed(seed, 'frontage-depth', side))`; per stretch `len = 200 + 200 * next()`, then `u = next()`, extra 0 when u < 0.35, 20 when u < 0.60, 40 when u < 0.85, else 70; a last stretch under 120 m is dropped (the previous one runs to `lengthM`); a highway shorter than 120 m gets one stretch `[0, lengthM]`. Stretches tile `[0, lengthM]` without gaps.
  - `export function stretchOf(seed: number, side: 'L' | 'R', arc: number, lengthM: number): { k: number; stretch: Stretch }`: re-derives the list, returns the stretch holding `arc` (clamped to `[0, lengthM]`).
  - `export function offsetAt(stretches: Stretch[], s: number): number`: `FRONTAGE_OFF + extra`, ramping linearly over 40 m centred on each boundary (20 m before to 20 m after), constant elsewhere.
  - `frontageRoads(highway, terrain, sizeM, obstacles, seed = 0)`: the point of sample `i` is `sample + normal * offAt[i] * sign`, `offAt[i] = offsetAt(stretches, arc_i)` with `arc_i` the sample's arc along the highway (extension samples past the window clamp to the ends). The fold test `ok` becomes `distToPolyline(p, hp) >= offAt[i] - 2` for the sample's own point; a bisected cut point (no sample) keeps `FRONTAGE_OFF - 2`. Implementation hint: build the keep predicate over the sample index (a `Map<Pt, number>` or parallel array), not over the nearest highway sample (prototype finding: a nearest-sample lookup cuts the road at every ramp, 17 m offset change per 10 m sample against 2 m tolerance).
  - `trimFrontage`, water / obstacle / window cuts, `FRONTAGE_MIN_M` and the ids `F<n><L|R>` unchanged (R4).
- streets.ts: `frontageRoads(highway, terrain, sizeM, [...plazas, ...cores], params.seed)`.

- [ ] **Step 1: Write the failing tests** (`highway.test.ts`, new `describe('frontage depth profile')`, using the file's `hw` (straight, x = 2000, y 0..4000), `dry`, `wet`, `seg`, `line` fixtures; `extraOf(p) = Math.abs(p.x - 2000) - FRONTAGE_OFF`)

```ts
it('stretches tile the highway, 200-400 m long, extras from the table', () => {
  for (let seed = 0; seed < 40; seed++) for (const side of ['L', 'R'] as const) {
    const st = frontageStretches(seed, side, 4000)
    expect(st[0].s0).toBe(0); expect(st.at(-1)!.s1).toBe(4000)
    st.forEach((s, i) => { if (i) expect(s.s0).toBe(st[i - 1].s1); expect(FRONTAGE_EXTRAS).toContain(s.extra); if (i < st.length - 1) { expect(s.s1 - s.s0).toBeGreaterThanOrEqual(200); expect(s.s1 - s.s0).toBeLessThanOrEqual(400) } })
    expect(st.at(-1)!.s1 - st.at(-1)!.s0).toBeGreaterThanOrEqual(120)
    expect(frontageStretches(seed, side, 4000)).toEqual(st)
  }
})
it('the two sides differ and the shares follow 35 / 25 / 25 / 15', () => {
  expect(Array.from({ length: 20 }, (_, s) => JSON.stringify(frontageStretches(s, 'L', 4000)) !== JSON.stringify(frontageStretches(s, 'R', 4000))).filter(Boolean).length).toBeGreaterThanOrEqual(19)
  const all = Array.from({ length: 60 }, (_, s) => frontageStretches(s, 'L', 4000)).flat(), n = all.length // > 400 stretches
  expect(n).toBeGreaterThan(400)
  for (const [e, share] of [[0, 0.35], [20, 0.25], [40, 0.25], [70, 0.15]] as const) expect(Math.abs(all.filter((s) => s.extra === e).length / n - share)).toBeLessThan(0.06)
})
it('a short highway has one stretch', () => {
  const st = frontageStretches(5, 'L', 110); expect(st).toHaveLength(1); expect(st[0]).toMatchObject({ s0: 0, s1: 110 })
})
it('offsetAt is constant inside a stretch and ramps 40 m linearly across a boundary', () => {
  const st: Stretch[] = [{ s0: 0, s1: 300, extra: 0 }, { s0: 300, s1: 600, extra: 40 }]
  expect(offsetAt(st, 100)).toBe(FRONTAGE_OFF); expect(offsetAt(st, 280)).toBe(FRONTAGE_OFF); expect(offsetAt(st, 320)).toBe(FRONTAGE_OFF + 40); expect(offsetAt(st, 500)).toBe(FRONTAGE_OFF + 40)
  expect(offsetAt(st, 300)).toBeCloseTo(FRONTAGE_OFF + 20, 9); expect(offsetAt(st, 290)).toBeCloseTo(FRONTAGE_OFF + 10, 9)
})
it('stretchOf finds the stretch of an arc', () => {
  const st = frontageStretches(7, 'R', 4000), a = (st[2].s0 + st[2].s1) / 2
  expect(stretchOf(7, 'R', a, 4000)).toEqual({ k: 2, stretch: st[2] }); expect(stretchOf(7, 'R', -5, 4000).k).toBe(0); expect(stretchOf(7, 'R', 9999, 4000).k).toBe(st.length - 1)
})
it('T1: frontage points lie at 52 + extra(s), ramps slope <= 70 / 40, never below 52', () => {
  for (let seed = 0; seed < 20; seed++) {
    const fr = frontageRoads(hw, dry, 4000, [], seed)
    for (const r of fr) {
      const side = r.points[0].x < 2000 ? 'R' : 'L' // normal sign: L = +normal; check with the fixture's orientation
      const st = frontageStretches(seed, side, 4000)
      for (const p of r.points) { expect(Math.abs(p.x - 2000)).toBeGreaterThanOrEqual(FRONTAGE_OFF - 1e-6); expect(Math.abs(Math.abs(p.x - 2000) - offsetAt(st, p.y))).toBeLessThan(1.5) }
      for (let i = 1; i < r.points.length; i++) { const a = r.points[i - 1], b = r.points[i], dy = Math.abs(b.y - a.y); if (dy > 1e-6) expect(Math.abs(Math.abs(b.x - 2000) - Math.abs(a.x - 2000)) / dy).toBeLessThanOrEqual(70 / 40 + 0.05) }
    }
    expect(frontageRoads(hw, dry, 4000, [], seed)).toEqual(fr)
  }
})
it('ramps do not cut the road', () => {
  for (let seed = 0; seed < 20; seed++) expect(frontageRoads(hw, dry, 4000, [], seed).map((r) => r.id).sort()).toEqual([FRONTAGE_ID_PREFIX + '1L', FRONTAGE_ID_PREFIX + '1R'])
})
it('a highway that ends at the shore mid-stretch', () => {
  for (let seed = 0; seed < 10; seed++) { const fr = frontageRoads(hw, wet(2500, 4000), 4000, [], seed); expect(fr.length).toBeGreaterThan(0); for (const r of fr) for (const p of r.points) expect(p.y).toBeLessThanOrEqual(2500) }
})
it('a sunken stretch keeps no frontage (T2)', () => {
  const fr = frontageRoads(hw, dry, 4000, [], 3), out = trimFrontage(fr, hw, [seg(0, 0.4, 'elevated'), seg(0.4, 0.6, 'sunken', true), seg(0.6, 1, 'ground', true)])
  for (const r of out) for (const p of r.points) expect(p.y <= 1600.5 || p.y >= 2399.5).toBe(true)
})
```
  The existing `frontage roads` tests (lines 363-381) assume `FRONTAGE_OFF` everywhere: change `it('offsets both sides and skips water')` to assert `Math.abs(p.x - 2000) >= OFF - 1.5` per point instead of `|… - OFF| < 1` (a `// highway strip (v14)` comment); the `toHaveLength(4)` cut counts and the obstacle test stay and must pass with the default seed 0.
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/streets -t 'frontage depth profile'`. Expected: FAIL (exports missing).
- [ ] **Step 3: Implement** the interfaces. Fix the side-sign mapping in the T1 test to the real orientation once (L = `sign 1`).
- [ ] **Step 4: Run** `npx vitest run --dir src/gen/streets -t 'frontage'`, then `npx vitest run --dir src/gen/streets`, then `npx tsc --noEmit -p .`. Expected: PASS. If the 4-road cut tests fail, a ramp is cutting the road: the per-sample lookup is wrong.
- [ ] **Step 5: Commit** `feat: frontage road depth profile per side and stretch`

### Task 2: `isStripBlock` on the local offset, the strip-depth flag, the acceptance ratchet (R5, T3)

**Files:**
- Modify: `src/gen/streets/lots.ts`, `src/gen/streets/lots.test.ts`, `src/gen/types.ts` (`LandmarkFlags.stripDepths?: number[]`), `src/gen/lots/index.ts` (set the flag), `src/gen/sector/buildings.test.ts`
- Create: `temp/hs-round/strip-diag.mts` (scratch, not committed)

**Interfaces:**
- `isStripBlock(block, highway, frontage)` (still pure): `off` = the largest `distToPolyline(v, highway.points)` over frontage-road vertices within 80 m of the block centroid, `FRONTAGE_OFF` when none; the test is `far <= off + 10 && hwDist <= off + 6 && hwDist > STRIP_HALF && distToPolyline(cc, nearest frontage) <= off + 10` (`far`, `hwDist` as today).
- `fillLots`: for each block with `strip` true, `flags.stripDepths` = the fit depth of every strip piece of the block as laid (`Math.min(box.w, box.d)` of `fitBox(piece, longest strip chord)`, rounded to 0.1).

- [ ] **Step 1: Write the failing unit tests** (`lots.test.ts`, extend `describe('isStripBlock')`; fixtures: a straight highway x = 2000, frontage roads built by `frontageRoads(hw, dry, 4000, [], seed)` from `highway.ts`)

```ts
it('blocks between the highway and a profiled frontage road, 8-90 m deep, are strip blocks', () => {
  for (const seed of [1, 2, 3, 4, 5]) { const fr = frontageRoads(hw, dry, 4000, [], seed); for (const r of fr) { /* a rectangle from STRIP_HALF + 1 to the road's local offset - 7.5, 200 m long inside one stretch */ expect(isStripBlock(blockBetween(r), hw, fr)).toBe(true) } }
})
it('a block spanning a ramp is a strip block', () => { /* a stretch boundary: extra 0 -> 40; a block 100 m long centred on it */ })
it('a normal block 40 m deep behind a standard frontage road is not', () => { /* extra 0 stretch, block from FRONTAGE_OFF + 9 outward */ })
it('a block beside a sunken stretch is not a strip block', () => { /* no frontage there (trimFrontage) */ })
```
  Fill the bodies with the file's existing block fixture (`wedge`); the assertions are the ones in the `it` names.
- [ ] **Step 2: Write the diagnostic first (no test).** The spec writer's prototype lost blocks against the baseline (18 / 20 / 11 flagged against 21 / 15 / 10, seed 42 three short) with an **unexplained cause**. Write `temp/hs-round/strip-diag.mts` (run with `npx vite-node temp/hs-round/strip-diag.mts`): for seeds 42, 3, 23 (tags in the Global Constraints), generate the sector and print, per highway side, each strip stretch (`frontageStretches`) with its `extra`, and for every block whose centroid foot lies in it: id, `isStripBlock` result, `hwDist`, `far`, local `off`, area, and the number of strip pieces found. Also print blocks in the 80 m neighbourhood of a stretch boundary that are **not** flagged. Find the cause (candidates: ramp-spanning blocks, `far > off + 10` on a block whose far vertices lie on the next, deeper stretch; a block whose centroid distance to its nearest frontage road exceeds `off + 10` because the nearest road is the other side; blocks that the new geometry cuts differently so the piece count drops legitimately).
- [ ] **Step 3: Implement** `isStripBlock` per the interface and **fix the cause the diagnostic names**. Do not re-pin lower: the acceptance bound below is the acceptance criterion. If the cause is a legitimate geometry change (a block that no longer exists), say so with the block ids and make the count up elsewhere only if the bound is still reachable; if it is not, report BLOCKED with the diagnostic table, do not weaken the bound.
- [ ] **Step 4: Set `flags.stripDepths`** in `fillLots` for strip blocks (one entry per piece).
- [ ] **Step 5: Write the acceptance ratchet** (`buildings.test.ts`, new `describe('highway strip acceptance')`; `gen` and `SECTOR_PARAMS` helpers as the file's `P1` definition, three params `H42 = P1`, `H3`, `H23` from `stateFromSearch('?seed=3&tags=coastal,medium,dense,balanced,normal,mixed,river&pack=generic&theme=print', 3)` and `seed=23`)

```ts
const STRIP_MIN: Record<number, number> = { 42: 20, 3: 15, 23: 10 } // baseline 21 / 15 / 10 on 643d64f; spec §1 (the prototype's 18 / 20 / 11 is not an acceptance level)
const DEEP_MIN = 3 // pieces >= 45 m deep per seed
it.each([['H42', H42], ['H3', H3], ['H23', H23]] as const)('%s strip pieces are not below the baseline and 3 or more are 45 m deep', (_, p) => {
  const m = gen(p), depths = m.blocks.flatMap((b) => b.flags.stripDepths ?? [])
  expect(depths.length).toBeGreaterThanOrEqual(STRIP_MIN[p.seed])
  expect(depths.filter((d) => d >= 45).length).toBeGreaterThanOrEqual(DEEP_MIN)
})
it('every flagged strip block carries its centroid between the highway and its frontage road (T3)', () => { /* centroid hwDist > STRIP_HALF and <= local offset + 6 on the three seeds; >= 10 flagged blocks per seed */ })
```
  If the `>= 45 m` bound misses on a seed, the tuning knob is the profile weights (35 / 25 / 25 / 15 already ruled): report BLOCKED with the per-seed depth list, do not lower `DEEP_MIN`.
- [ ] **Step 6: Run** `npx vitest run --dir src/gen/streets -t 'isStripBlock'`, `npx vitest run --dir src/gen/sector -t 'highway strip acceptance'`, `npx tsc --noEmit -p .`. Expected: PASS.
- [ ] **Step 7: Re-pin** what the geometry moved so far, one `--dir` at a time: `npx vitest run --dir src/gen/sector -t 'buildings phase A'`, then `npx vitest run --dir src/gen/sector -t 'sector'` for `generate.test.ts` (the lines 733-736 and 1143 `STRIP_HALF + 22` probe: move the probe to the profile's local offset or keep it on an `extra = 0` stretch). Re-pin ratchets with `// highway strip re-roll (v14): old -> new` and list them in the report. The final re-derivation is Task 8; here only what blocks the commit.
- [ ] **Step 8: Commit** `feat: strip blocks on the local frontage offset, strip depth flag, acceptance ratchet`

### Task 3: the programme draw, coherence, the row and the thin programme (R7-R11, R20 fallback, T4-T7)

**Files:**
- Create: `src/gen/lots/strip-programmes.ts`, `src/gen/lots/strip-programmes.test.ts`
- Modify: `src/gen/types.ts` (`LandmarkFlags.stripProgramme`, `Bld.canopy?`, `Building.canopy?` come in Task 4; here `StripProgramme` and the flag), `src/gen/lots/layout.ts` (`BlockCtx.programme?`, `BlockCtx.front?`; strip branch dispatch), `src/gen/lots/index.ts` (draw, flag, fallback), `src/gen/lots/layout.test.ts`

**Interfaces:**
- types.ts: `export type StripProgramme = 'row' | 'kiosks' | 'mixed' | 'drivein' | 'bigbox' | 'tower' | 'yards'`; `LandmarkFlags.stripProgramme?: StripProgramme`.
- layout.ts: `BlockCtx` gains `programme?: StripProgramme` and `front?: [Pt, Pt]`; `layoutBase`'s strip branch: `if (ctx.programme && ctx.programme !== 'row') return layStripProgramme(piece, sides, ctx)` before today's code.
- strip-programmes.ts:
  - `export type DepthClass = 'thin' | 'mid' | 'deep'`; `export const depthClass = (d: number): DepthClass`
  - `export const WEIGHTS: Record<DepthClass, Array<[StripProgramme, number]>>`: thin row 50 / kiosks 50; mid mixed 50 / drivein 50; deep bigbox 40 / tower 30 / yards 30.
  - `export function weightsFor(cls: DepthClass, zone: SheetZone): Array<[StripProgramme, number]>`: tower only in corp and entertainment, yards only in industrial, docks, slum; a missing programme's weight goes to `bigbox`.
  - `export function drawProgramme(seed: number, side: 'L' | 'R', k: number, d: number, zone: SheetZone, blockRng: Rng): StripProgramme`: `u1` from `mulberry32(hashSeed(seed, 'strip-programme', side, k)).next()`, `u2 = blockRng.next()`; the class's weights pick by `u1` when `u2 < 0.7`, else `blockRng.weighted(...)` (a further draw).
  - `export function programmeParams(p: StripProgramme, d: number, r: Rng): StripParams` for `row` (`STRIP_PARAMS.strip(r)`, R10), `kiosks` (R11: depth `min(d, 18)`, width [30, 80] not wide, gap [8, 20], `sides` as strip) and the later programmes' entries (filled in Tasks 4-5).
  - `export function layKiosks(piece, sides, ctx): LotOut[]` (R11, R19 shape with the deep depth in Task 5).
  - `export function layStripProgramme(piece, sides, ctx): LotOut[]`: switch on `ctx.programme`; unimplemented programmes return `layoutBase`-row output (fallback R9) until their task.
- index.ts: per strip block (`strip` true), per piece: depth `d` (Task 2's number), `{ k }` from `stretchOf` on the road side, `programme = drawProgramme(...)` from `stream('strip-programme', block)` re-seeded per lay; the **main piece** takes it, other pieces `row`. R9: after laying, if the result is not `built()` or `layoutPiece` returned nothing for the programme (fit failure) lay `row` and store `row`. `block.flags.stripProgramme` = the effective programme on every strip block.

- [ ] **Step 1: Write the failing tests** (`strip-programmes.test.ts`; fixtures: `rectPoly(0, 0, 200, d)`, `sidesOf(pc, [7.5, 5, 7.5, 7.5])` (edge 0 = front), `ctxF` copied from `layout.test.ts`, 40 seeds)

```ts
it('T5 weights per class within 3 points, no cross-class programme, zones without tower or yards give bigbox the weight', () => {
  const N = 4000, count = (cls: number, zone: SheetZone) => { const m: Record<string, number> = {}; for (let s = 0; s < N; s++) { const p = drawProgramme(s, 'L', s % 7, cls, zone, mulberry32(s * 31 + 1)); m[p] = (m[p] ?? 0) + 1 } return m }
  const t = count(15, 'commerce'); expect(Math.abs(t.row / N - 0.5)).toBeLessThan(0.03); expect(Object.keys(t).sort()).toEqual(['kiosks', 'row'])
  const d = count(60, 'corp'); expect(Math.abs(d.bigbox / N - 0.4)).toBeLessThan(0.03); expect(Math.abs(d.tower / N - 0.3)).toBeLessThan(0.03); expect(d.yards).toBeUndefined()
  const e = count(60, 'residential'); expect(e.tower).toBeUndefined(); expect(e.yards).toBeUndefined(); expect(e.bigbox).toBe(N)
  expect(Math.abs(count(60, 'industrial').yards / N - 0.3)).toBeLessThan(0.03)
})
it('T4 coherence: same stretch >= 60 % of pairs, different stretches <= 40 %', () => {
  const draws = Array.from({ length: 200 }, (_, i) => ({ k: i % 8, p: drawProgramme(9, 'L', i % 8, 15, 'commerce', mulberry32(1000 + i)) }))
  let same = 0, sameN = 0, diff = 0, diffN = 0
  for (let i = 0; i < draws.length; i++) for (let j = i + 1; j < draws.length; j++) { const eq = draws[i].p === draws[j].p; if (draws[i].k === draws[j].k) { sameN++; if (eq) same++ } else { diffN++; if (eq) diff++ } }
  expect(same / sameN).toBeGreaterThanOrEqual(0.6); expect(diff / diffN).toBeLessThanOrEqual(0.4)
  expect(drawProgramme(9, 'L', 3, 15, 'commerce', mulberry32(5))).toBe(drawProgramme(9, 'L', 3, 15, 'commerce', mulberry32(5)))
})
it('T6 row (or no programme) is today: deep equality over 40 seeds', () => {
  const pc = rectPoly(0, 0, 200, 22), sd = sidesOf(pc, [7.5, 5, 7.5, 7.5])
  for (let s = 0; s < 40; s++) { const a = layoutPiece(pc, sd, 'strip', ctxF(s)), b = layoutPiece(pc, sd, 'strip', { ...ctxF(s), programme: 'row' }); expect(b).toEqual(a) }
})
it('T7 kiosks: widths 30-80, gaps 8-20, 0.3-0.5 open yards, sheds on yards flush to the back and 10-20 wide', () => { /* rectPoly(0,0,300,14); count over 40 seeds; yard lots kind yard with no building or one shed <= 20 x 8 touching the back edge; building lots shapes A1 / A3 / A18 */ })
it('a piece failing MIN_FIT falls back to row (R9)', () => { /* a 30 x 12 piece with programme 'kiosks' gives the row output (deep equality) */ })
```
  Plus in `index.test.ts`-style fillLots test (or the sector acceptance describe): `it('a 2 km map draws a programme per strip block')` on a 2 km seed with a highway: every `block.flags.stripProgramme` is set on every strip block (`stripDepths` present) and deterministic across two `gen` calls.
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'strip programmes'`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces (R8 draw, R9 fallback, R11 kiosks: open yard `chance(0.4)`, one back shed `chance(0.5)` A1 hall width `int(10, 20)`, depth `min(8, lot depth - 2)` none under 6, flush via `band(fit, 'back', ...)`; shed lots `buildLot(l, 'strip', ctx, ['A1', 'A3'] + ['A18' in industrial, docks])`; gaps are `yard` lots). Draw order comment at the top of the new file.
- [ ] **Step 4: Run** `npx vitest run --dir src/gen/lots -t 'strip programmes'`, then `npx vitest run --dir src/gen/lots -t 'strip'` (the existing strip tests in `layout.test.ts` and `strips.test.ts` pass **unedited**), `npx tsc --noEmit -p .`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: strip programme draw per stretch, row and kiosks programmes`

### Task 4: the mid programmes, mixed row and drive-ins (R12-R16, T8-T10)

**Files:**
- Modify: `src/gen/lots/strip-programmes.ts`, `src/gen/lots/strip-programmes.test.ts`, `src/gen/lots/layout.ts` (`frontPark`, export what it needs from `stripPark` / `band`), `src/gen/types.ts` (`Bld.canopy?: true`, `Building.canopy?: true`), `src/gen/lots/index.ts` (`emit` copies `canopy`)

**Interfaces:**
- `layMixed(piece, sides, ctx)`: params depth `min(d, 30)`, width [15, 45] wide, gap 2-6; lots in runs of `int(1, 3)` alternating shallow and deep (first kind drawn from the programme stream); shallow = `band(fit, 'front', int(12, 16))`, deep = `int(22, min(30, d - 2))` deep; what lies behind a lot toward the highway is `yard` (`fillerOf('strip', zone, 'apron')`). Pass 1 (`ctx.park?.form.kind === 'retail'`): one lot in four (`chance(0.25)`, never a corner lot, never shallow) gets a front apron by `frontPark`.
- `layDriveIn(piece, sides, ctx)`: params depth `min(d, 32)`, width [40, 70], gap [4, 10]. Pass 0: a building 15-30 wide x 10-14 deep (A1, `buildLot(..., fitOver)` on a sub-box) at the back of each lot, the rest `yard`. Pass 1 retail form: every lot reserves an apron by `frontPark` (W = `int(12, 18)`), budget `plan.area` (a lot whose apron would exceed the remaining budget is built without one; the first lot gets its apron when it fits). Canopy: apron box >= 14 wide and >= 12 deep draws `chance(1/3)`: a 12 x 8 m ring (long side along the frontage) centred in the apron box pushed to the building's `details`, `canopy: true` on the `Bld`.
- `frontPark(l: StripLot, ctx, sides, W: number, rng): { out: LotOut[]; b: Bld } | null` (R16, modelled on `stripPark` with `d.front`): `band(fit, 'front', W)`, building box = the rest (holds 15 x 10); apron spans the building's frontage widened as `stripPark` (`w >= max(13, ceil(0.4 F))`); `parkLot(subBox(...), 'back', 'front', 'none', [b], rng)`; double module when W >= 16 and the width allows; kept only when `onStreet` and `opensOnStreet` hold; `carve(l.poly, [lot], [b], fillerOf('strip', zone, 'interior'))` for the rest.
- `programmeParams` gets the `mixed` and `drivein` entries; `layStripProgramme` dispatches them.

- [ ] **Step 1: Write the failing tests** (T8-T10; `rectPoly(0,0,300,32)` and `rectPoly(0,0,240,30)`, `ctxF` with `park` set per form as in `layout.test.ts`)

```ts
it('T8 mixed row: two depth bands, runs of 1-3, a yard behind each shallow lot, gaps 2-6', () => { /* non-filler depths in 12-16 or 22-30; run lengths 1-3 except the last; a yard lot behind each shallow lot */ })
it('T8 mixed aprons: share 0.15-0.35 over 40 seeds x 8 lots with form retail, each apron onStreet, no overlaps; form deck, hidden or none: zero parking lots', () => { /* pairOverlapMax <= 0.5 */ })
it('T9 drive-ins: with large plan.area every lot has an apron 12-18 deep in front, one building 15-30 x 10-14 behind it, ringGap <= 0.5; plan.area 400 caps the total apron area, the other lots plain', () => { })
it('T10 canopies: a 12 x 8 ring inside its apron lot (pointInRings), Bld.canopy true, share of aprons >= 14 x 12 in 0.2-0.45, none on a narrower or shallower apron', () => { })
it('an apron that does not open on the street leaves a plain building', () => { /* piece whose front side is the 5 m setback side: no parking lot */ })
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'strip programmes'`. Expected: FAIL (the new tests).
- [ ] **Step 3: Implement.** Mixed and drive-in draws all on the programme stream (`stream('strip-programme', block)` re-seeded per lay). `emit` copies `canopy` onto the `Building`.
- [ ] **Step 4: Run** `npx vitest run --dir src/gen/lots -t 'strip programmes'`, `npx vitest run --dir src/gen/lots -t 'strip'`, `npx tsc --noEmit -p .`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: mixed row and drive-in strip programmes with front aprons and canopies`

### Task 5: the deep programmes, big box, tower block, yards and sheds (R17-R20, T11)

**Files:**
- Modify: `src/gen/lots/layout.ts` (`layoutBase` takes `ctx.front`), `src/gen/lots/strip-programmes.ts`, `src/gen/lots/strip-programmes.test.ts`, `src/gen/lots/index.ts` (deep draw replaces the one-in-three `deep` pick for strip pieces)

**Interfaces:**
- `layoutBase`: when `ctx.front` is set, `bigbox` and `tower-park` take `ctx.front` as their chord instead of the longest side and of `frontSide(sides)`.
- Deep dispatch (`index.ts`): programme `bigbox` lays the piece with `layoutPiece(piece, sides, 'bigbox', { ...ctx, front })` (hall 40-80 x 25-40 m at the rear via `layoutBase`'s bigbox hall fraction clamped to those sizes, parking in front, the parking pass unchanged, `strategyFor` retail); `tower` lays `'tower-park'` with `front`, tower count forced to 1, `towerSide` clamped to 24-36, needs `MIN_FIT` 50 x 50; `yards` = `layKiosks` at the deep depth (R19: lots 30-80 wide, sheds 30-80 wide x `min(d - 4, 40)` deep, halls A1, A3, A18 in industrial and docks, yards 40 %, gaps 8-20). The fabric of the block for its use lookup and parking strategy is the fabric laid (`bigbox` / `tower-park` / `strip` for yards, see Task 6).
- R20 / R9: a piece failing `MIN_FIT` of its fabric (bigbox 40 x 25 hall plus parking; tower 50 x 50) falls back to `row`; the flag stores `row`. The old `deep` branch (`Math.min(box.w, box.d) >= 80`, `fabricRng.pick`) is deleted for strip pieces: no second draw path.

- [ ] **Step 1: Write the failing tests** (T11; `rectPoly(0,0,200,60)`, `ctx.front` = edge 0 chord)

```ts
it('T11 bigbox: hall 40-80 x 25-40, parking lot between the hall and edge 0', () => { /* the parking lot centroid is nearer edge 0 than the hall centroid, 40 seeds */ })
it('T11 tower: exactly one building, a 24-36 m tower footprint, parking toward edge 0; a zone without tower gets a bigbox', () => { })
it('T11 yards in industrial: sheds 30-80 m wide, 40 % yards', () => { })
it('a deep but short piece falls back to row', () => { /* rectPoly(0,0,90,25) with programme bigbox / tower: row output (deep equality), flag row via fillLots on a synthetic block */ })
it('a piece 40 x 40 (under MIN_FIT) falls back to row', () => { })
it('ctx.front steers bigbox away from the longest side', () => { /* front = a short edge: the parking lot lies toward that edge */ })
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'strip programmes'`, expected FAIL; **Step 3: Implement**; **Step 4: Run** `npx vitest run --dir src/gen/lots -t 'strip programmes'`, `npx vitest run --dir src/gen/lots -t 'layoutPiece|parking|strip'`, `npx vitest run --dir src/gen/lots -t 'fillLots'` (the parking pass and `sparse` guard see big boxes now), `npx tsc --noEmit -p .`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: big box, tower block and yards programmes for deep strip bands`

### Task 6: uses by programme (R15, R24, T12, T13, T14)

**Files:**
- Modify: `src/gen/lots/uses.ts`, `src/gen/lots/uses.test.ts`, `src/gen/sector/buildings.test.ts`, `src/gen/sector/generate.test.ts`

**Interfaces:**
- `STRIP_USES: Record<StripProgramme, ...>` read when `block.flags.stripProgramme` is set; `row` = `USES.strip` (today); `kiosks`: kiosk row, roadside store, scrap yard (open yard with a shed), plant hire, timber yard, workshop, storage; `mixed`: roadside store, trade counter, tyre shop, motel; `drivein`: diner, motel, car wash, tyre shop, and with `Building.canopy` fuel station or drive-through; `bigbox`, `tower`, `yards`: `USES[fabric]` of the fabric laid (yards: the sheds list). Picked by `mulberry32(hashSeed(0, 'use', b.id))` as today. The use function takes the building's block flags and the building's `canopy`.

- [ ] **Step 1: Write the failing tests**

```ts
it('T12 a canopy drive-in names fuel station or drive-through, a plain one diner / motel / car wash / tyre shop, kiosks their list, row as before', () => { })
// buildings.test.ts, in 'highway strip acceptance'
it.each(three)('%s strip blocks carry a programme, >= 2 depth classes per seed, >= 3 programmes over the three seeds (T13)', () => { })
it.each(three)('%s every strip, sheds and bigbox block >= 3000 m2 is still built (T13)', () => { })
it.each(three)('%s no strip lot touches a road strip, FACE_LAP stays 0 (T13)', () => { })
// generate.test.ts
it.each(three)('%s no street end within 60 m of a frontage road dangles (T14)', () => { /* every end lies on a road within the existing dangling tolerance */ })
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'use'`, then `npx vitest run --dir src/gen/sector -t 'highway strip acceptance'`, then `npx vitest run --dir src/gen/sector -t 'dangling'`. Expected: FAIL (uses) / PASS or FAIL on real defects (T13, T14: a failure is a defect to fix, not to re-pin; the likely one is T14 dangling ends of crossing streets on the displaced frontage road, R6).
- [ ] **Step 3: Implement** `STRIP_USES` and the lookup branch; fix whatever T13 / T14 expose.
- [ ] **Step 4: Run** the three commands again and `npx tsc --noEmit -p .`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: uses by strip programme`

### Task 7: uicheck scene `highway-strip` (§6)

**Files:**
- Modify: `tools/uicheck/check.mjs`
- Create: `temp/hs-round/probe.mts` (scratch, not committed; model on `tools/uicheck/probe.mts`)

- [ ] **Step 1: Probe** the scene point with `npx vite-node temp/hs-round/probe.mts` on S42Q (`seed=42&tags=coastal,medium,dense,fringe,lively,mixed,river,arcology&pack=generic&theme=print`): list strip blocks with `stripDepths` >= 30, their programme, centroid, and whether the block holds a canopy building, an apron `parking` lot and a `yard` lot. The spec's candidate is (3450, 1990) holding a deepened stretch from the prototype (B0805 45 m, B0806 and B0811 25 m, B0813 50 m at (3202, 2016)); programmes are drawn now, so move the point to the nearest deepened run showing a drive-in or a mixed row; a second run carries the canopy when the first has none (second `zoomShot`). Record the block ids.
- [ ] **Step 2: Write the scene** in `check.mjs` after the parking scenes: `await zoomShot(S42Q, x, y, 300, 'highway-strip') // S42 B<ids>` (and `'highway-strip-canopy'` if needed). Asserts in the window: a strip block whose footprint extends >= 20 m beyond the standard 52 m offset read from the model path; `svg path[data-lots="yard"]` exists; a `parking` lot with stall ticks next to a strip building; `svg path[data-details]` has a five-vertex ring 12 x 8 within 0.5 m; a popover click on the canopy building matches `/fuel station|drive-through/i`. Screenshot `highway-strip.png`.
- [ ] **Step 3: Run** `npx tsc --noEmit -p .`, then `bash tools/uicheck/run.sh` once (scene written). **Look at `highway-strip.png`** (and `-canopy`): a deeper strip with an apron and a yard, not one row. If the point shows only rows or the asserts fail, move the point; do not weaken an assert.
- [ ] **Step 4: Commit** `test: uicheck scene for the highway strip`

### Task 8: version, pins, close-out (§7)

**Files:**
- Modify: `src/gen/types.ts` (`GENERATOR_VERSION` 13 -> 14), `src/gen/sector/buildings.test.ts`, `src/gen/sector/generate.test.ts`, `src/gen/streets/highway.test.ts` (only if a re-pin is needed), `docs/ROADMAP.md`, `docs/specs/2026-12-02-highway-strip-design.md`, `tools/uicheck/check.mjs` (re-probed scene points of other scenes the re-roll moved)

- [ ] **Step 1: Bump** `GENERATOR_VERSION` 13 -> 14. Run `npx vitest run --dir src/render -t 'renderSector'` and `npx vitest run --dir src/app` for fixtures that read it.
- [ ] **Step 2: Re-derive the pins, one directory run at a time** (`npx vitest run --dir src/gen/sector -t 'buildings phase A'`, then `-t 'sector'` for `generate.test.ts`, then `npx vitest run --dir src/gen/lots`, `npx vitest run --dir src/gen/streets`): `MIN_LOTS`, `VISIBLE`, `SIMPLIFIED_NEAR`, `SPARSE`, `P90_RATIO`, `OPEN_SHARE` and any other ratchet that moved, each at the measured value with `// highway strip re-roll (v14): old -> new`. `FACE_LAP` and `NONRECT` stay 0 (a rise is a bug: find it). The test `S42 strip-block buildings read as sheds: median long side >= 28 m` is the one rule edit (spec §7): drive-ins and mixed rows lower it, re-pin to the measured value (the spec's "about 24 m" is a guess), the intent (halls longer than deep) stays. `generate.test.ts` lines 733-736 and 1143: finish the re-check begun in Task 2. Collect every moved pin as `name: old -> new`, flag significant rises, and list the whole set in the report.
- [ ] **Step 3: Re-probe** the other uicheck scenes the new street geometry moved (the scenes on S42Q near the highway, `click-building` point B0734 BLD6698 and the parking scenes) with `temp/hs-round/probe.mts`; edit their points. Do not run uicheck here (cadence: once per branch before the merge ask, the new scene already ran in Task 7); the controller runs it at the end of the branch and looks at the shots.
- [ ] **Step 4: ROADMAP.** Mark "Highway strip rework" done (`— *done*, docs/specs/2026-12-02-highway-strip-design.md`); add the deferred items the spec §8 excludes: a second service lane behind the lots, elevated-highway looks, showpiece across the road, stretch-length / extra setting in the UI, city-style strips.
- [ ] **Step 5: Spec follow-ups.** In the spec: status line "implemented", an "As built" section (the pinned decisions of this plan, the `stripDepths` flag, the cause of the lost blocks found in Task 2, moved pins old -> new, the measured median long side). No `ARCHITECTURE.md` entry.
- [ ] **Step 6: Run** `npx tsc --noEmit -p .`, `npx vitest run --dir src/gen/streets`, `npx vitest run --dir src/gen/lots`, `npx vitest run --dir src/gen/sector -t 'buildings phase A'`, `npx vitest run --dir src/gen/sector -t 'sector'`, `npx vitest run --dir src/render`, `npx vitest run --dir src/app`, one at a time. Expected: PASS.
- [ ] **Step 7: Commit** `docs: highway strip as built, roadmap; highway strip re-roll (v14)` (pins, version and uicheck points in this commit too; `git add` each file by name).

---

## Self-review

1. **Spec coverage.**
   - R1-R4, T1, T2 -> Task 1 (R3's per-sample fold test, R4 `trimFrontage` unchanged). R5, T3 -> Task 2. R6 (neighbours, dangling) -> Task 6 test T14 and Task 2 re-pin. R7-R9, T4-T6 -> Task 3. R10, R11, T7 -> Task 3. R12-R16, T8-T10 -> Task 4. R17-R20, T11 -> Task 5. R24, T12 -> Task 6. T13, T14 -> Task 6. §6 uicheck -> Task 7. §7 pins, version, ROADMAP -> Task 8. §3 types: `stripProgramme` Task 3, `canopy` Task 4, `ctx.programme` / `ctx.front` Tasks 3 and 5.
   - **Gaps:** (1) the brief's task list gave five items for Tasks 3-6; the draw/coherence and the thin programmes share Task 3 so that Task 7 is the uicheck and Task 8 the bump. (2) `stripDepths` is a plan addition to spec §3. (3) R15 is a pointer to R24 (Task 6). (4) spec numbering skips R21-R23; nothing to build.
2. **Step scan:** every task has failing tests with names, run commands per directory, implementation interfaces and a commit message; the unit tests whose bodies are summarised as comments name their fixture and the assertion of the spec's T-line, the implementer writes the body from it. No TBD.
3. **Type consistency:** `Stretch`, `frontageStretches`, `stretchOf(seed, side, arc, lengthM)`, `offsetAt`, `StripProgramme`, `DepthClass`, `drawProgramme`, `programmeParams`, `layStripProgramme`, `layKiosks`, `layMixed`, `layDriveIn`, `frontPark`, `BlockCtx.programme` / `front`, `Bld.canopy`, `LandmarkFlags.stripProgramme` / `stripDepths` are used with the same signatures in every task.
4. **Review Focus:** five inputs, each with a named test in Tasks 1, 2, 3 and 5.
5. **Proportion:** tests and signatures, no function bodies beyond the spec's rules.
