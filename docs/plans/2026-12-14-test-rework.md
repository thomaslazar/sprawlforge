# Test Rework Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tests go red only for structural bugs on any map: one `validate(map)` rule checker run on fresh random seeds, in the browser overlay and a CLI; map pins and looks tests deleted; uicheck reduced to "does the app work".

**Architecture:** `src/gen/validate/` holds one file per rule plus an index and a grid index; every consumer (random-seed test, CLI, debug overlay, uicheck) calls `validate(model)`. Old tests are kept, folded into rules or deleted per the audit csv, read test by test.

**Tech Stack:** TypeScript 7 (`npx tsc -b`), vitest, tsx, React 19 app, Playwright (uicheck), GitHub Actions.

**Spec:** `docs/specs/2026-12-14-test-rework-design.md` (with its "Builder questions settled" section). Audit: `docs/specs/2026-12-14-test-rework-audit.md` and `.csv` (columns include file, name, class, verdict, rule_candidate).

## Global Constraints

- CLAUDE.md applies: Conventional Commits, no Co-Authored-By / "Generated with" lines, metric only, never amend/force-push/commit to main, no PRs.
- No new pin: no id, exact count, hash, coordinate or feature-chosen seed in any test or rule. Tolerances are geometric constants in the rule file.
- No looks tests. A test asserting an aesthetic property is deleted.
- `src/gen/validate/` imports only from `src/gen/`, never `src/render/`.
- `validate` on a 4 km map runs in < 1 s.
- Error rules must pass 100 % of two fresh 30-map sweeps (2 and 4 km, mixed tags) at merge; otherwise they ship as `warn` with a ROADMAP line.
- A generator fix in this round stays inside one generator stage and one dispatch (fix + fixture test).
- One heavy run (vitest, uicheck, sweep) at a time in the devcontainer.
- Read each test before acting on its audit verdict; disagreements follow the spec's rules and go in the task report.

## Review Focus

1. A random seed hits a map with no water / no highway / no landmarks: every rule must pass trivially, not throw. → Task 1 and 3 fixtures include an empty map (no roads, no water) and assert `validate` returns `[]`.
2. A violation on a bridge or ramp over water is a false positive for R01. → Task 1 fixture: a bridge road over water gives no R01 violation.
3. The overlay runs validate on a 6 km map in the main thread and freezes the app. → Task 6 measures validate on a 6 km map (< 1.5 s) and runs it only with `?debug=1`.
4. A failing random seed is not reproducible because the tags were not printed. → Task 4 test: the failure message contains `--seed`, `--size` and `--tags`.
5. Deleting a test file's last test leaves a file with only imports and a `describe` (vitest fails "no test found"). → Tasks 7–8 delete emptied files; `npm test` green is the gate.

---

### Task 1: validate core, grid index, R01 water

**Files:**
- Create: `src/gen/validate/index.ts`, `src/gen/validate/types.ts`, `src/gen/validate/grid.ts`, `src/gen/validate/r01-water.ts`, `src/gen/validate/fixture.ts`
- Test: `src/gen/validate/r01-water.test.ts`, `src/gen/validate/grid.test.ts`

**Interfaces:**
- Produces:
  - `type Severity = 'error' | 'warn'`
  - `interface Violation { rule: string; severity: Severity; at: Pt; ids: string[]; msg: string }`
  - `type Rule = { id: string; severity: Severity; check(m: SectorModel, ctx: Ctx): Violation[] }` (a rule with mixed severities sets it per violation)
  - `interface Ctx { grid: GridIndex; sizeM: number }` built once per call
  - `validate(m: SectorModel, opts?: { rules?: string[] }): Violation[]` in `index.ts`; `RULES: Rule[]` registry
  - `GridIndex` in `grid.ts`: `new GridIndex(cellM: number)`, `add(id: string, bbox: Rect)`, `query(bbox: Rect): string[]`
  - `fixture.ts`: `emptyModel(sizeM = 500): SectorModel` and small builders (`withWater(poly)`, `withBuilding(id, poly)`, `withRoad(...)`, `withBlock(...)`) for hand-built fixtures

- [ ] Step 1: Tests in `r01-water.test.ts`: `validate(emptyModel())` → `[]`; a building fully on a water polygon → one `R01` error naming its id; a lot, a POI, a landmark centre on water → one error each; a building on land → `[]`; a bridge road over water → `[]`; a non-bridge street point on water → error; a road end inside the shore-symbol gap (`SHORE_GAP_M` from `src/gen/sector/shoreclear.ts`) → error. `grid.test.ts`: query returns exactly the ids whose bbox intersects.
- [ ] Step 2: `npx vitest run src/gen/validate` → FAIL (modules missing).
- [ ] Step 3: Implement. Water geometry comes from `m.terrain` (read `Terrain` in `src/gen/types.ts` and how `src/gen/sector` tests do water tests today, e.g. `inWater`). A building counts as on water when > 1 m² of its footprint overlaps water (clipper2 is already a dependency).
- [ ] Step 4: `npx vitest run src/gen/validate` → PASS; `npx tsc -b` clean.
- [ ] Step 5: Commit `feat: validate core with grid index and the water rule`.

### Task 2: rules R02, R03, R04, R05, R07, R08

**Files:** Create `src/gen/validate/r02-roads-blocks.ts`, `r03-overlap.ts`, `r04-frame.ts`, `r05-containment.ts`, `r07-road-geometry.ts`, `r08-references.ts`, each with a `.test.ts`; register in `RULES`.

**Interfaces:** Consumes Task 1 (`Rule`, `Ctx`, `fixture.ts`). Produces rule ids `R02`…`R08` as listed.

- [ ] Step 1: Per rule, fixture tests: one break → one violation with the right rule id and severity (spec table; R02 block-part is `warn`, building-in-road is `error`), one clean case → `[]`, `emptyModel()` → `[]`. Tolerances from the spec table (R02 width/2 + 1 m; R03 0.5 m² / 50 m²; R04 within `OVERSCAN` of the window, `OVERSCAN` from `src/gen/sector/overscan.ts`; R05 0.5 m and 0.05 m; R07 turn ≤ 100°).
- [ ] Step 2: run → FAIL.
- [ ] Step 3: Implement. Port the checks from the audit rows whose `rule_candidate` is R02–R08 (`generate.test.ts`, `buildings.test.ts` and others): read each, move its geometric check into the rule, drop its seed/bound/id. Remove the ported tests from their files in this task.
- [ ] Step 4: `npx vitest run src/gen/validate` PASS; `npx tsc -b`; `npm test` green.
- [ ] Step 5: Commit `feat: validate rules for roads, overlap, frame, containment, road geometry, references`.

### Task 3: rules R06, R10, R11, R12, R14, R15, R16 and leftovers

**Files:** Create `r06-forbidden-roads.ts`, `r10-bridges.ts`, `r11-dangling.ts`, `r12-junctions.ts`, `r14-sizes.ts`, `r15-tags.ts`, `r16-parking.ts` (+ tests), and `r18-*.ts` on for audit "keep as rule" tests that fit no listed rule but are structural and map-agnostic.

**Interfaces:** as Task 2. Severities per spec: R11, R12, R15 `warn`; R14 sizes `error`, R14 empty big blocks `warn`; others `error`. R11 counts shore-cut ends as anchored (reuse `atShoreCut` from the existing tests or `src/gen/sector/shoreclear.ts`).

- [ ] Step 1: fixture tests per rule as in Task 2, plus `emptyModel()` → `[]`.
- [ ] Step 2: run → FAIL.
- [ ] Step 3: implement; port and remove the matching audit tests; delete coordinate/id exemptions (seed-20 frontage gap, S42 B4207, S782 B0328, S426 B3312, LMK ids). Highway levels from `HighwaySegment`/`HighwayLevel` in `src/gen/types.ts`.
- [ ] Step 4: `npx vitest run src/gen/validate` PASS; `npx tsc -b`; `npm test` green.
- [ ] Step 5: Commit `feat: validate rules for forbidden roads, bridges, ends, junctions, sizes, tags, parking`.

### Task 4: CLI, random-seed test, first sweep

**Files:** Create `tools/validate.ts`, `src/gen/validate/random.test.ts`, `src/gen/validate/randomParams.ts`. Modify `package.json` (`"validate": "tsx tools/validate.ts"`).

**Interfaces:** Produces `randomParams(seed: number): SectorParams` (size 2 or 4 km, random tags covering every tag group over a few draws; read `src/app/tags.ts` and `SectorParams`), and `replayLine(p: SectorParams): string` → `npm run validate -- --seed <n> --size <km> --tags <a,b,..>`.

- [ ] Step 1: Test: `replayLine` contains `--seed`, `--size`, `--tags`; `randomParams` is deterministic per seed and, over 200 seeds, every tag appears at least once.
- [ ] Step 2: run → FAIL.
- [ ] Step 3: Implement. `random.test.ts` draws seeds with `crypto.randomInt`, count from `VALIDATE_MAPS` (default 2, size forced to 2 km by default), or `VALIDATE_SEEDS=a,b`; generates with `generateSector` (not the disk cache: random maps); asserts zero `error` violations, failure message = violations grouped by rule + `replayLine`. CLI: `--seed`, `--size`, `--tags`, `--seeds N` (random sweep), prints violations grouped by rule with coordinates and a summary table rule × error/warn count; exit 1 on any error.
- [ ] Step 4: tests PASS. Then run the sweep: `npm run validate -- --seeds 30` (2 and 4 km mixed) and write `temp/test-rework/sweep1.md`: per rule, maps failing / total violations / three replay lines.
- [ ] Step 5: Commit `feat: validate cli and random-seed test`. Report the sweep table.

### Task 5: rule rulings and local generator fixes (controller-driven)

Controller step after Task 4: for each error rule that failed in sweep 1, rule "fix now" (local per Global Constraints) or "ship as warn" and ledger it. Each "fix now" is one dispatch:

- [ ] Step 1: Fixture test reproducing the violation (or `replay()` of the block, CLAUDE.md), from a replay line.
- [ ] Step 2: run → FAIL.
- [ ] Step 3: fix the generator stage.
- [ ] Step 4: fixture PASS; `npm run validate -- --seed <the failing ones>` clean for that rule; `npm test` green.
- [ ] Step 5: Commit `fix: <what>`. Rules ruled "warn": change severity, add a ROADMAP line under Cross-cutting "validate warn rules" naming the rule and its sweep count; commit `refactor: ship <rule> as warn until <bug> is fixed`.

### Task 6: browser debug overlay

**Files:** Modify `src/app/MapView.tsx` / `src/app/App.tsx` / `src/app/DebugOverlay.tsx` (read how `debugEnabled` and the debug log work), `src/app/strings.ts`.

- [ ] Step 1: Test (vitest, pure): a `violationMarkers(v: Violation[]): {x, y, rule, severity}[]` helper sorts errors first; plus a timing test: `validate` on a 6 km generated map (`sector(REF...)` with size 6 if a REF exists, else generate) < 1.5 s.
- [ ] Step 2: run → FAIL.
- [ ] Step 3: With `?debug=1` only: after generation, run `validate` (in the generator worker, `src/app/genWorker.ts`, so the main thread never blocks), send violations with the model, draw a marker per violation (red error, amber warn, label rule id) in a top SVG layer, log `validate: N errors, M warns (R01 2, …)` to the debug log. No cost when debug is off.
- [ ] Step 4: tests PASS; `npx tsc -b`; manual check deferred to Task 9's uicheck.
- [ ] Step 5: Commit `feat: debug overlay marks validate violations`.

### Task 7: delete pins and looks — sector and lots tests

**Files:** Modify `src/gen/sector/*.test.ts`, `src/gen/lots/*.test.ts`, `src/gen/landmarks/*.test.ts`, `src/test/sector.mjs`.

- [ ] Step 1: For every audit row in these files with verdict `delete` (or `keep as rule` already ported in Tasks 2–3 but still present), read the test and delete it; keep `keep as fixture` tests but remove map-specific assertions (ids, exact counts) from them, keeping their logic. Delete emptied files.
- [ ] Step 2: `src/test/sector.mjs`: drop `FULL` and the REF-only guard; keep the cache, `REF`, `replay()`. Remove every `it.skipIf(!FULL)`: such a test either goes (pin) or runs always on a REF map (structural, fast) or becomes a fixture.
- [ ] Step 3: `npx tsc -b`; `npm test` green. Record `npm test` wall time.
- [ ] Step 4: Commit `test: drop map pins and looks tests from sector, lots and landmark suites`.

### Task 8: delete pins and looks — hydro, streets, render, app; CI; determinism

**Files:** Modify `src/gen/hydro/*.test.ts`, `src/gen/streets/*.test.ts`, `src/render/*.test.ts`, `src/app/*.test.ts`, `package.json` (remove `test:all`), `.github/workflows/*.yml`. Create `src/gen/determinism.test.ts`.

- [ ] Step 1: Same deletion pass as Task 7 for these files. The svg hash test goes; the char caps go; the R13 renderer checks (well-formed XML, detail subpath budget 4000 iOS / 40 000 desktop) stay as renderer tests on a REF map.
- [ ] Step 2: `determinism.test.ts`: generate one random-params 2 km map twice → `JSON.stringify` equal; window independence of water as today's test does it (move it here if it lives elsewhere).
- [ ] Step 3: CI: `npm test`, then `VALIDATE_MAPS=12` sweep step running the random test with mixed sizes (env `VALIDATE_SIZES=2,4`), then build/deploy as now. Keep the sector cache step.
- [ ] Step 4: `npx tsc -b`; `npm test` green; record wall time.
- [ ] Step 5: Commit `test: drop pins and looks from hydro, streets and render suites; ci runs a validate sweep`.

### Task 9: speed

**Files:** the slow test files named in the audit's slowest-15 list and `src/gen/hydro/*.test.ts` sweeps.

- [ ] Step 1: Measure `npm test` (wall, per file) into `temp/test-rework/speed.md`.
- [ ] Step 2: Hydro sweeps 6 → 2 seeds; for each of the slowest 15 remaining tests: smaller map, fixture input, or share one map across siblings (`beforeAll`). `window.test` "every tag combination" must run < 20 s.
- [ ] Step 3: Re-measure after each change; stop at ≤ 120 s wall (warm). `npm test` green.
- [ ] Step 4: Commit `test: faster hydro sweeps and slow tests`.

### Task 10: uicheck rewrite

**Files:** Modify `tools/uicheck/check.mjs`, `tools/uicheck/run.sh` if needed.

- [ ] Step 1: Delete the 37 pinned scene calls and their checks (audit rows `uicheck` with verdict delete). Remaining scenes use one 2 km map; targets come from the DOM (first building, first parking lot popover), never ids or coordinates. Merge redundant app checks if needed to meet the time target; list cuts in the report.
- [ ] Step 2: Add: during a mouse drag pan on desktop and a touch pan on the phone viewport, a MutationObserver on the map root records zero `innerHTML` replacements of the map svg (childList replacement of the root svg = fail). Add: load with `?debug=1`, wait for generation, the debug log shows `validate: 0 errors`.
- [ ] Step 3: Run `tools/uicheck/run.sh` (foreground, long timeout): all pass, ≤ 2 min wall. Look at every screenshot.
- [ ] Step 4: Commit `test: uicheck checks the app, not map spots`.

### Task 11: docs and the final numbers

**Files:** Modify `CLAUDE.md` (Testing section), `docs/ROADMAP.md`.

- [ ] Step 1: CLAUDE.md Testing: tests assert structural rules (validate) or logic on hand-built fixtures; never pins or looks; `npm test` runs 2 random maps, CI 12; replay with `npm run validate -- --seed …`; `?debug=1` marks violations; `replay()` stays for lot-stage work; no FULL tier; uicheck scope ("does the app work", run once before the merge ask).
- [ ] Step 2: ROADMAP: remove the test-rework NEXT entry and the uicheck/mobile-budget note if present; keep one line per warn rule.
- [ ] Step 3: Two fresh 30-map sweeps (`npm run validate -- --seeds 30` twice) → zero errors; write `temp/test-rework/final.md` with the spec's targets table, before vs after (npm test wall, CI run time on the branch, uicheck time, warn counts per rule).
- [ ] Step 4: Commit `docs: testing rules for validate and fixtures`.
