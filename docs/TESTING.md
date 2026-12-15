# Testing guide

Binding for every change, human or agent. Read before writing or fixing a
test. Why it is this way: `docs/specs/2026-12-14-test-rework-design.md`.

## The one principle

SprawlForge is a map generator; how a map *looks* is judged by eye (the user
checks seed 42 and a few random rolls in the browser). Tests catch only
**structural bugs that are wrong on every map**: buildings on water, a road
through a block, overlapping lots, things outside the frame. Generator
changes will keep reshaping every map, so **no test may depend on what a
particular map looks like today**.

## Forbidden in any test or rule

- Block, lot, road or landmark ids (`B0202`, `LOT02786`, `A002`, …).
- Exact counts, areas, hashes or coordinates from a generated map.
- A seed chosen because it happens to contain a feature. Force the feature
  with params (`arcology: true`, `megablock: true`, a tag) or hand-build it.
- "Looks" assertions (spacing feels right, enough parks, nice variety).
- Re-pinning a value because a generator change moved it. If a test goes red
  after a generator change, either a real rule broke (fix the generator) or
  the test was a pin (delete or rewrite it to this guide).

## Where a check goes

| What you want to guard | Where | How |
|---|---|---|
| Something wrong on any map | a rule in `src/gen/validate/` | one file `rNN-name.ts` + `rNN-name.test.ts`, register in `RULES` (`index.ts`) |
| A fixed generator bug | a fixture test next to the stage | hand-built minimal input (one block, one shore stretch), run only that stage |
| Lot-stage bug on a real block | `replay(params, ['B…'])` in `src/test/sector.mjs` | while debugging only; the committed test is a fixture |
| Same seed gives same map | `src/gen/determinism.test.ts` | already there; don't add per-stage copies |
| The app works (load, pan, zoom, popover, export, phone tap, debug overlay) | `tools/uicheck/check.mjs` | targets from the DOM, never map coordinates or ids |

Tests that need a generated map use `sector()` and the `REF` maps from
`src/test/sector.mjs` (disk-cached), never `generateSector` (except
determinism). Assertions over `REF` must hold on every map: loop and check
an invariant, and if presence matters, assert it over the whole loop
(sum > 0), not on one map.

## Writing a validate rule

- `Rule = { id, severity, check(m, ctx) }` returns `Violation[]`
  (`{ rule, severity, at, ids, msg }`); severity may be set per violation.
- Import only from `src/gen/` (the browser debug overlay bundles it).
- Tolerances are named geometric constants in the rule file (e.g.
  `BLOCK_SLACK_M = 1`), never per seed or id.
- Tests use `emptyModel`, `withWater`, `withRoad`, `withBlock`, `withLot`,
  `withBuilding` from `src/gen/validate/fixture.ts`. Each rule test has an
  empty-map case (`validate(emptyModel())` is `[]`), a hit, and a near-miss
  just inside the tolerance.
- Budget: `validate` on a 4 km map stays around 1 s (`perf.test.ts` gates at
  3 s and prints per-rule times).

## Error or warn

- `error` fails `npm test` and CI when it hits a `REF` map
  (`src/gen/validate/ref.test.ts`, the blocking gate). Make a check an error
  only if every `REF` map passes it; random maps never block (below).
- `warn` never fails a test; it shows in the CLI and in the app with
  `?debug=1`. Use it for a sub-check that still hits real maps and whose
  generator bug is not fixed in this change. Every warn sub-check has one
  line under "validate warn rules" in `docs/ROADMAP.md`: rule, sub-check,
  replay line, suspected cause. Demote the narrow sub-check, never a whole
  rule or a core invariant.
- Fixing a warn's generator bug: fix it, then promote the sub-check back to
  `error` and delete its ROADMAP line.

## Random maps report, they don't block

`npm test` validates 1 fresh random 2 km map, CI 12 (2 and 4 km). Their
errors **print** with a replay line (a GitHub warning on CI) and never fail
the run: a random map can hit a bug this change didn't cause, and that must
not block a merge or deploy (user, 2026-12-15). `VALIDATE_STRICT=1` makes
them fail, for local checks.

    npm run validate -- --seed N --size S --tags a,b,c

**Post-cycle sweep.** After every dev cycle (a merged feature branch), run
`npm run validate -- --seeds 30` and list what it finds. Each error hit gets
triaged (rule false positive or generator bug) and either fixed in a small
follow-up (fixture test, never the seed in a test) or logged in
`docs/ROADMAP.md` under "validate sweep finds" with its replay line. Open a
map in the app with `?debug=1` to see the markers. Over time the list
shrinks and warns get promoted back to errors.

## Running things

- `npm test`: dev loop, about 4 min warm in the devcontainer. One heavy run
  (vitest, sweep, uicheck) at a time.
- `npx tsc -b`: seconds.
- `tools/uicheck/run.sh`: about 2 min; once per branch before the merge ask
  and when a scene is added. Look at the screenshots in
  `tools/uicheck/shots/`.
- There is no FULL tier and no `test:all`.
