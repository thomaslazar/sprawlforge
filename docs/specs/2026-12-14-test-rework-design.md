# Test rework: one rule checker, no map pins

Status: design, 2026-12-14. Evidence: Fable audit,
`docs/specs/2026-12-14-test-rework-audit.md` and
`docs/specs/2026-12-14-test-rework-audit.csv` (one row per test and
uicheck check, with class and verdict).

## Why

SprawlForge is a map generator whose output is judged by looks, and the
looks are judged by the user's eye: seed 42 (the map they know) plus a few
random rolls in the browser. Nitpicks ("this spot is wrong") get fixed and
never become tests. The ROADMAP holds many features that will regenerate
every map (the water rework changed seed 42 completely), so any test that
depends on how one map looks today breaks with every feature.

Measured (audit):
- 141 pin-class tests (ids, exact counts, hashes, coordinates, chosen
  seeds); 67 tests re-pinned 137 times; 67 more commits only moved pinned
  constants. 55 re-pin/ratchet commits in Oct–Dec.
- CI: 15 of 33 runs green in 60 days; red runs take a median 22 min.
- The pinned svg hash: 14 re-pins in six weeks, red in 12 CI runs, never
  led to a fix.
- uicheck: 28.5 min, 37 pinned scene calls; one bug on record in 111
  commits (an app check, 9890e02); 36 of today's 37 FAIL lines are pinned
  scenes.
- Gap: no test checks that a building stands on land.
- Water round: about 20 re-pin commits, 3.3 M tokens and 4 h of test repair.

## Goal

Tests go red only when a structural bug is present, on any map, and stay
green through a generator redesign that has no such bug.

A structural bug is wrong on every map: a building or lot on water, a road
through a block or into a forbidden place, overlapping buildings, geometry
outside the frame, a broken reference, a crash, nondeterminism, the app
not working. The phone crash causes are guarded by "no map DOM rewrite on
pan" (the real cause, d815304) and the windowed render.

Targets, measured before and after (record in the final report):

| measure | before | target |
|---|---|---|
| re-pin / re-point commits per feature round | ~20 | 0 |
| red CI runs without a real bug | ~10 of 14 (water branch) | < 1 in 20 |
| tokens on test repair per round | 3.3 M | < 50 k |
| `npm test` wall, devcontainer warm | 240 s | ≤ 120 s |
| CI run | 5 min green, 22 min red median | ≤ 8 min |
| uicheck | 28.5 min | ≤ 2 min |

## Non-goals and anti-goals

- No looks tests. A test asserting an aesthetic property (counts of a
  feature, shape, variety, "has two bank kinds") is deleted, even if it
  once caught a bug; the user's eye covers looks.
- No new pin of any kind: no id, exact count, hash, coordinate, or seed
  chosen because it shows a feature today. A fixture builds its own input.
- No generator redesign in this round, except fixing hard rule breaks the
  new checker finds (see Rules that fail today).
- Anti-goal: a rule with a per-map or per-seed allowance (a ratchet). That
  is a pin in disguise.

## Design

### 1. `validate(map)` — the single rule checker

`src/gen/validate/` (new). `validate(map: SectorMap): Violation[]`, pure,
no rendering. `Violation = { rule: string, severity: 'error' | 'warn',
at: Pt, ids: string[], msg: string }`. Each rule is one small function in
its own file with a fixture test (hand-built tiny map that breaks it once
and passes once). Spatial checks use a grid index (12 000+ buildings on a
4 km map; the naive block × road loop timed out at 90 s). Budget: under
1 s for a 4 km map.

Rules (audit §4 numbering):

| rule | checks | severity |
|---|---|---|
| R01 water | buildings, lots, POIs, landmark centres, non-bridge road points not on water; road ends off the shore symbol | error |
| R02 roads vs blocks | no building inside a road's paved width (error); no road point inside a block beyond width/2 + 1 m (warn until fixed) | error / warn |
| R03 overlap | buildings > 0.5 m², blocks > 50 m², landmark grounds, lakes | error |
| R04 frame | every point within OVERSCAN of the window; every block reaches into it | error |
| R05 containment | lot and building in their block (0.5 m), lot edge mids 0.05 m, block centroid in its district | error |
| R06 forbidden roads | arcology plaza, megablock core, ring band, alley in plaza, street ending on the highway, frontage along sunken stretches, arterial flank on a shore symbol | error |
| R07 road geometry | ≥ 2 points, length > 0, turn ≤ 100° per segment, no street with both ends on one ring | error |
| R08 references | ids resolve, block id carries its district, names present, one POI per landmark | error |
| R10 bridges | deck over water plus ≤ 26 m landing, both ends on a road within 1 m, no deck crossing the highway bridge | error |
| R11 dangling ends | arterial and frontage ends anchored (shore-cut ends count as anchored) | warn |
| R12 junction angles | tee ≥ 45°, interchange ≥ 44°, merge ≥ 25° (existing exemptions that are geometric stay) | warn |
| R14 sizes | building edge ≥ 3 m, width ≥ 6 m, area ≥ 60 m²; land block street-sized (error); big strip/shed/bigbox blocks not empty (warn) | error / warn |
| R15 tags | the window holds the water its tags ask for | warn (1 % of rolls miss by design) |
| R16 parking | stalls counted = drawn, every lot has an entry, lot beside its building | error |

Tolerances are geometric constants in the rule file, never per seed or
id. Exemptions by coordinate or id are removed (seed-20 frontage gap,
S42 B4207, S782 B0328, S426 B3312, LMK ids).

Not in validate: determinism (R09, its own test: generate twice, compare
the model; window independence of water), "does not throw" (implicit in
generating), svg well-formedness and the detail subpath budget (R13, a
renderer test on generated maps). The svg character caps (460 000 /
1 000 000) are deleted: they followed the map (f0062d8) and are not a
device limit.

**Rules that fail today.** Build every rule, run it over 30 random maps,
and record counts. An error rule that fails gets its generator bug fixed
in this round if the cause is local (e.g. buildings on water); otherwise it
ships as warn with a ROADMAP line naming the rule. A warn rule never fails
a test; it shows in the overlay and the CLI, and a ROADMAP entry tracks
making it an error.

### 2. Where validate runs

- **Random-seed test** (`src/gen/validate/random.test.ts`): each run draws
  fresh seeds (crypto random), generates 2 maps of 2 km with random tags
  in `npm test`, asserts no error. On failure it prints a replay line:
  `npm run validate -- --seed <n> --size 2 --tags <...>`. Seeds are never
  stored in the test. `VALIDATE_SEEDS=a,b` replays given seeds;
  `VALIDATE_MAPS=n` raises the count.
- **CI**: `npm test` plus a sweep step `VALIDATE_MAPS=12` with mixed sizes
  (2/4 km) and tags. A red sweep is a real bug by definition; the job log
  carries the replay line. The `VITEST_ALL` full tier is removed.
- **CLI**: `npm run validate -- --seed 42 --size 4 --tags coastal,river`
  (tsx script in `tools/validate.ts`), prints violations grouped by rule
  with coordinates; `--seeds 20` for a random sweep; exit code 1 on error.
- **Browser**: with `?debug=1`, the app runs validate after each
  generation and draws a marker per violation (red error, amber warn) with
  the rule id; the debug log lists counts. So every map the user rolls is
  checked too.

### 3. Existing tests

Apply the audit verdicts (`tests.csv`):
- **delete** 191 (107 pins, 84 looks), including the svg hash, every
  `REF`-pinned count, the id-pinned exception tables, ratchets.
- **keep as rule** 143: fold into validate rules (the check moves into a
  rule; the test file entry goes). 31 of them were pins whose seed, bound
  or id is dropped.
- **keep as fixture** 856: stay where they are. Where a kept test uses a
  real map only to get input, it may keep using `sector(REF.x)`; it must
  not assert map-specific values.

The audit's class is heuristic (~1 in 10 wrong at the margins). Each
implementer reads the test before acting on its verdict; a disagreement
follows the rules above (structural and map-agnostic stays, looks or pin
goes) and is listed in the task report.

`src/test/sector.mjs`: drop `FULL` and the fast-tier REF-only guard;
keep the disk cache and `replay()`. Keep `REF` as the small set of maps
that fixtures may use for input.

### 4. Speed

`npm test` is dominated by hydro seed sweeps (127 s) and renderer tests on
real maps (40 s), not by the deleted tests (65 s). Cut: hydro sweeps from 6
seeds to 2; the top 15 slow tests (32 % of time, list in the audit) each get
a look — smaller map, fixture input, or merge with a sibling that builds
the same map. Measure after each change; stop at the ≤ 120 s target.

### 5. uicheck

Keep the 126 app-behaviour checks and 9 rule checks (the latter move to
validate where they are map rules). Delete the 37 pinned scene calls and
their 49 checks. Scenes use one 2 km map, seed fixed for speed only, and
pick targets from the DOM (first building, first lot popover) rather than
by id or coordinate. Add: "no map DOM rewrite on pan" (MutationObserver on
the map root during a drag: zero innerHTML replacements). Desktop and
phone viewport (iPhone UA). Target ≤ 2 min. Look at the screenshots once.

### 6. Docs

- CLAUDE.md Testing section rewritten: what a test may assert (structural
  rules, fixtures), what it may not (pins, looks), validate/CLI/overlay,
  replay, no FULL tier, uicheck scope.
- ROADMAP: one line per warn rule; remove the done test-rework entry.

## Approaches considered

- **A. Sort every test in place.** Thorough, slowest, keeps today's
  structure and spreads rules across files.
- **B. One rule checker plus an evidence audit** (chosen by the user).
  Rules live in one place and also check every map the user rolls;
  deletions rest on the audit.
- **C. Start over.** Fastest; would drop guards nobody remembers.

## Left to the builder

File layout inside `src/gen/validate/`, the grid index, overlay styling,
how CI runs the sweep (step or job), how to split the 1 400 tests across
tasks, the exact random-tag distribution (it must cover every tag at least
sometimes over a few runs).

## Builder questions settled (calls, 2026-12-14)

1. **Data sources.** `validate` lives in `src/gen/validate/` and imports
   only from `src/gen/` (never `src/render/`). Shore lines are on the map
   (`terrain.shores`, typed `ShoreSlice`); the symbol widths and the gap
   come from `src/gen/sector/shoreclear.ts` (`SHORE_GAP_M`, the per-type
   symbol width it uses — export it if needed). Highway levels are on the
   road model (`HighwayLevel`). The frame is `meta.sizeM` plus `OVERSCAN`
   from `src/gen/sector`. No render refactor is in scope; a check that
   would need render-only data is dropped and listed in the report.
2. **"Local" fix.** A failing error rule is fixed in this round when the
   fix stays inside one generator stage and fits one implementer dispatch
   (one fix plus its fixture test). Otherwise the rule ships as warn with
   a ROADMAP line. The controller decides per rule after the 30-map sweep
   and records the ruling in the ledger; no stop for the user.
3. **Merge bar.** Every rule shipped as error passes 100 % of a 30-map
   sweep (fresh random seeds, 2 and 4 km, mixed tags) at merge, and a
   second fresh 30-map sweep. A rule that fails on any of those maps ships
   as warn. `npm test` and CI must be green at merge.
4. **Tests with no matching rule.** The csv's `rule_candidate` is a guide,
   not authoritative. A "keep as rule" test that fits no R-rule becomes a
   new rule (R18 on) if it is structural and map-agnostic, else a fixture
   in its own file.
5. **uicheck stays local**, run once before the merge ask (CLAUDE.md), not
   in CI. The ≤ 2 min target wins over "keep all 126": duplicate or
   redundant app checks may be merged or cut, listed in the report.
6. **uicheck rule checks** move into validate rules. uicheck keeps one
   rule-related check: load with `?debug=1` and assert the overlay reports
   zero error violations.

## Calls made without the user (correct if wrong)

- Looks tests that once caught real bugs (courtyard wedge 3e03e70, two
  bank kinds c8ff68e, natural bay c30a072) are deleted with the rest.
- The svg character caps go; crash protection is the DOM-rewrite check.
- Rules failing today ship as warn unless the fix is local.
- 2 random maps per `npm test`, 12 in CI.
