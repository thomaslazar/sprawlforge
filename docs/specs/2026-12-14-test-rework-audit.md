# Test suite and uicheck audit

Date 2026-12-14, HEAD ccb70fc (main). Read-only: nothing in the repo was edited. Everything here was produced by the scripts in this folder (`inventory.py`, `history.py`, `classify.py`, `ci.py`, `uicheck.py`, `build.py`); the per-test detail is in `tests.csv` (1190 vitest rows, 186 uicheck checks, 37 uicheck scene calls).

## Summary

| | count |
|---|---|
| `it(...)` declarations in 73 test files | 1190 (expand to 1401 at run time: 1234 run in the fast tier, 167 skipped) |
| class rule / pin / logic / looks | 154 / 141 / 811 / 84 |
| tier fast / fast with wider seeds in the full tier / full-only / perf-only | 1019 / 30 / 139 / 2 |
| verdict keep as rule / keep as fixture / delete | 143 / 856 / 191 |
| uicheck `fail()` checks | 186: 126 app behaviour, 9 rule, 49 pinned scene, 2 dead |
| uicheck verdict keep (app) / keep as rule / delete | 126 / 9 / 51, plus all 37 pinned scene calls deleted |
| distinct rule families for `validate(map)` | 17 (section 4), fed by 97 of the kept tests |
| tests with evidence of red -> fix in src | 23 of 1190 (12 pin, 5 rule, 3 looks, 3 logic) |
| tests ever re-pinned (value-only change in the body) | 67 tests, 137 re-pins; 88 of the 137 on pin-class tests |
| commits that only changed pinned constants outside test bodies | 67 (buildings.test.ts 32, generate.test.ts 13, streets/lots.test.ts 6) |

Verdict by class: rule 112 keep as rule + 42 keep as fixture (renderer contracts in svg.test.ts and canvas.test.ts); pin 107 delete + 31 keep as rule (the invariant without the pinned seed, bound or id) + 3 keep as fixture; logic 811 keep as fixture; looks 84 delete.

## Baseline numbers

- `npm test`, warm map cache, devcontainer (2 cores, 3 GB): **240 s** wall alone (244 s with startup); 288 s with a second process on the box. vitest: tests 347 s summed, collect 61 s, prepare 32 s, transform 10 s. 70 files run, 3 skipped whole.
- Slowest files (test time, run 2): generate 48.8 s, hydro/waterfront 43.5 s, render/svg 39.7 s, hydro/window 25.5 s, hydro/coast 18.5 s, streets/highway 14.4 s, streets/trace 13.9 s, lots/layout 13.2 s, lots/parks 12.9 s, hydro/lakes 11.5 s, hydro/clip 10.4 s, buildings 8.9 s. The six hydro files take 127 s, 37 % of all test time.
- Slowest 15 tests: window "every tag combination returns a window" 14.5 s; waterfront "basins are 80-400 m deep" 13.0 s; waterfront "a basin mouth opens onto water" 12.7 s; lakes "deterministic; ids unique" 11.5 s; waterfront "built shores have no land wedge" 6.1 s; waterfront "character field" 6.0 s; window "is deterministic" 5.1 s; hydro/index "T25 deterministic and within budget" 5.0 s; svg "open streams are drawn after the lots" 5.0 s; svg "a quay wall ... return inland" 4.8 s; coast "a natural bay" 4.7 s; svg "each shore type draws in its own style" 4.5 s; parks "lake ponds are not round" 4.4 s; waterfront "no straight 300 m run" 4.3 s; clip "T1" 4.2 s. The top 15 are 32 % of test time, the top 100 are 77 %; 83 tests take over 1 s.
- Generating a map with no cache (node, this container, v19): 2 km 8.7-11.2 s (3 seeds), 4 km 19.4-19.9 s (2 seeds), 6 km 28.5 s.
- CI, last 60 days (since 2026-10-15): 33 finished runs, **15 green, 18 red (45 % green)**. Median duration green 307 s (121-1561 s), red 1349 s (148-2278 s). All 18 red runs carry 2-9 `[vitest-worker]: Timeout calling "onTaskUpdate"` errors; one died of heap OOM (04b1631). `main` is red now: 4dea087 fails on a 60 s timeout in `window.test.ts > every tag combination returns a window` (77.6 s on the runner). Logs of the 8 red runs from August are gone (HTTP 410).
- uicheck: 96 s on 2026-10-02 (a3f53cb report), 1369 s then 676 s on 2026-12-04 (ca63227), **1709 s (28.5 min)** for the last run on 2026-12-14 (preview start 13:20:10, log end 13:48:39 in `temp/uicheck-r3.log`), ending with 37 FAIL lines. Not re-run for this audit.
- Re-pin / re-point commits per month:

| month | commits | subject says re-pin, re-point or ratchet | commits with a value-only test change | uicheck commits with a re-point hunk |
|---|---|---|---|---|
| 2026-08 | 145 | 0 | 9 | 5 |
| 2026-09 | 54 | 0 | 5 | 2 |
| 2026-10 | 513 | 32 | 79 | 13 |
| 2026-11 | 51 | 0 | 1 | 8 |
| 2026-12 (to the 14th) | 248 | 23 | 41 | 13 |

## Five most surprising findings

1. **No test checks that a building stands on land.** The first rule on the list has no direct assertion anywhere. Water is checked for POIs, landmark centres, alley and street points, block centroids in lakes and lot centres near river bars; buildings are only held inside their block footprint (generate.test.ts:1507), and a block may reach into water.
2. **"No road runs through a block" is not true on today's maps.** It exists only as a full-tier ratchet on two pinned seeds that allows 2 and 20 offenders (generate.test.ts:681), with ramps and shore-cut roads exempt since d4f2f0a. It was changed 15 times (9 value re-pins), and it also caught a real bug (9886d2d). As a zero-tolerance `validate` rule it fails on seed 42 from the first run. The same holds for dangling ends (bounds 3-16 per seed) and near-setback buildings (bound 835-4092 buildings per seed).
3. **The pinned SVG hash is the costliest test and never led to a fix.** 14 value re-pins in 6 weeks, red in 12 CI runs, every one answered by a `test: re-pin`. The one run where the CI hash differed from the local one (260f8ba) coincides with a `Math.hypot` -> `trig.hypot` fix, so its only real job was cross-engine determinism, which a "generate twice, compare" test does without a pin.
4. **Deleting pins and looks barely shortens the suite.** The 191 deleted tests are 65 s of 347 s test time. The slow part is seed sweeps over the hydro stage (127 s) and renderer tests on real maps (40 s), most of which are kept. A random-seed `validate` test also gives back about 10 s per 2 km map, since random maps cannot be cached. The gain is in CI and churn, not in `npm test` wall time.
5. **uicheck caught one bug on record in 111 commits, and it was an app check.** Export PNG failed because of a bare `data-frontage` attribute (fix 9890e02, ledger 2026-10-06). 41 commits changed a seed, coordinate, id or threshold in place, the 37 pinned scenes produced no fix; today 36 of the 37 FAIL lines come from them. The 37th is the phone budget (509 066 chars against a cap of 460 000), and that cap has itself been raised to follow the map (f0062d8: "just under 400000 to 440616; cap re-pinned"), so it is not a device limit.

Also worth knowing: the full tier found most of the real bugs. Of 59 distinct tests red in CI since October, 11 were fixed in src according to the fix reports, about 40 were re-pinned or had their tolerance edited, and 1 is still red. Three of the fixes came from looks-class tests (courtyard wedge 3e03e70, two bank kinds c8ff68e, natural bay c30a072).

## 1. Inventory

Full list: `tests.csv`. Columns: suite, file, line, describe, name, tier, cls, pin_kind, asserts (first `expect`), instances_fast, ms_fast, created, created_in, created_type, n_repin, n_edit, n_mod_*_commits, repin_commits, ci_red_runs, ci_resolution, caught_evidence, rule_candidate, verdict, reason.

Class rules used:
- **rule**: an invariant with no value taken from one map. Map-level (generate, buildings, svg) or stage-level over a seed sweep (hydro).
- **pin**: block, lot or road ids (28 tests), a ratchet bound or per-seed table (61 + 13), an exact count (15), a hash (9), a comment that records a re-pin (46), a seed picked because a feature shows there (28), or an assertion that only says "this map has at least one X" (30). A test can carry several.
- **logic**: hand-built input, or a unit of the app (gestures, params, tags, popover text).
- **looks**: shares, medians, variety, "not round", "at least three kinds".

Per file:

| file | tests | fast / full-only | rule | pin | logic | looks | keep rule | keep fixture | delete | body re-pins | const re-pin commits | fast s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| app/debugLog.test.ts | 7 | 7 / 0 | 0 | 0 | 7 | 0 | 0 | 7 | 0 | 0 | 0 | 0.1 |
| app/gesture.test.ts | 25 | 25 / 0 | 0 | 0 | 25 | 0 | 0 | 25 | 0 | 2 | 0 | 0.0 |
| app/inspect.test.ts | 19 | 19 / 0 | 0 | 0 | 19 | 0 | 0 | 19 | 0 | 0 | 0 | 0.6 |
| app/params.test.ts | 10 | 10 / 0 | 0 | 0 | 10 | 0 | 0 | 10 | 0 | 3 | 0 | 0.0 |
| app/platform.test.ts | 3 | 3 / 0 | 0 | 0 | 3 | 0 | 0 | 3 | 0 | 0 | 0 | 0.0 |
| app/scale.test.ts | 5 | 5 / 0 | 0 | 0 | 5 | 0 | 0 | 5 | 0 | 0 | 0 | 0.0 |
| app/tags.test.ts | 20 | 19 / 1 | 1 | 0 | 19 | 0 | 1 | 19 | 0 | 0 | 1 | 0.0 |
| gen/clip.test.ts | 11 | 11 / 0 | 0 | 0 | 11 | 0 | 0 | 11 | 0 | 0 | 0 | 0.1 |
| gen/geometry.test.ts | 27 | 27 / 0 | 0 | 0 | 27 | 0 | 0 | 27 | 0 | 0 | 0 | 0.1 |
| gen/hydro/banks.test.ts | 10 | 10 / 0 | 0 | 0 | 10 | 0 | 0 | 10 | 0 | 0 | 0 | 1.7 |
| gen/hydro/clip.test.ts | 13 | 13 / 0 | 9 | 2 | 2 | 0 | 9 | 2 | 2 | 1 | 0 | 10.4 |
| gen/hydro/coast.test.ts | 21 | 21 / 0 | 7 | 0 | 2 | 12 | 7 | 2 | 12 | 0 | 0 | 18.5 |
| gen/hydro/detail.test.ts | 6 | 6 / 0 | 0 | 0 | 6 | 0 | 0 | 6 | 0 | 0 | 0 | 0.0 |
| gen/hydro/drainage.test.ts | 9 | 9 / 0 | 2 | 0 | 5 | 2 | 2 | 5 | 2 | 0 | 0 | 1.1 |
| gen/hydro/elevation.test.ts | 7 | 5 / 2 | 0 | 0 | 7 | 0 | 0 | 7 | 0 | 0 | 0 | 2.2 |
| gen/hydro/index.test.ts | 8 | 4 / 4 | 3 | 2 | 2 | 1 | 4 | 2 | 2 | 0 | 0 | 6.1 |
| gen/hydro/lakes.test.ts | 9 | 8 / 1 | 4 | 0 | 0 | 5 | 4 | 0 | 5 | 0 | 0 | 11.5 |
| gen/hydro/metrics.test.ts | 7 | 7 / 0 | 0 | 0 | 7 | 0 | 0 | 7 | 0 | 0 | 0 | 0.1 |
| gen/hydro/mix.test.ts | 7 | 7 / 0 | 1 | 0 | 0 | 6 | 1 | 0 | 6 | 0 | 0 | 7.0 |
| gen/hydro/reach.test.ts | 13 | 12 / 1 | 0 | 0 | 12 | 1 | 0 | 12 | 1 | 0 | 0 | 2.9 |
| gen/hydro/returns.test.ts | 3 | 3 / 0 | 0 | 0 | 3 | 0 | 0 | 3 | 0 | 0 | 0 | 0.0 |
| gen/hydro/shorejoin.test.ts | 3 | 3 / 0 | 2 | 0 | 0 | 1 | 2 | 0 | 1 | 0 | 0 | 2.0 |
| gen/hydro/streams.test.ts | 7 | 7 / 0 | 0 | 0 | 7 | 0 | 0 | 7 | 0 | 0 | 0 | 0.0 |
| gen/hydro/variety.test.ts | 2 | 0 / 2 | 0 | 0 | 1 | 1 | 0 | 1 | 1 | 0 | 0 | 0.0 |
| gen/hydro/waterfront.test.ts | 12 | 11 / 1 | 7 | 0 | 0 | 5 | 7 | 0 | 5 | 0 | 0 | 43.5 |
| gen/hydro/window.test.ts | 10 | 8 / 2 | 5 | 2 | 1 | 2 | 6 | 1 | 3 | 2 | 0 | 22.6 |
| gen/landmarks/grounds.test.ts | 5 | 5 / 0 | 0 | 0 | 5 | 0 | 0 | 5 | 0 | 0 | 0 | 0.0 |
| gen/landmarks/place.test.ts | 18 | 11 / 7 | 0 | 2 | 14 | 2 | 0 | 14 | 4 | 1 | 1 | 6.2 |
| gen/lots/arcology.test.ts | 6 | 5 / 1 | 0 | 0 | 6 | 0 | 0 | 6 | 0 | 0 | 1 | 1.4 |
| gen/lots/composites.test.ts | 6 | 5 / 1 | 0 | 1 | 5 | 0 | 0 | 5 | 1 | 0 | 0 | 0.4 |
| gen/lots/entrance.test.ts | 30 | 26 / 4 | 0 | 4 | 24 | 2 | 0 | 24 | 6 | 0 | 1 | 2.7 |
| gen/lots/fabrics.test.ts | 7 | 7 / 0 | 0 | 0 | 5 | 2 | 0 | 5 | 2 | 3 | 0 | 0.1 |
| gen/lots/fitbox.test.ts | 9 | 9 / 0 | 0 | 0 | 9 | 0 | 0 | 9 | 0 | 0 | 0 | 0.0 |
| gen/lots/index.test.ts | 24 | 18 / 6 | 0 | 4 | 19 | 1 | 0 | 19 | 5 | 0 | 0 | 6.0 |
| gen/lots/landmark-sites.test.ts | 18 | 18 / 0 | 0 | 0 | 18 | 0 | 0 | 18 | 0 | 0 | 0 | 2.3 |
| gen/lots/landmark-table.test.ts | 15 | 13 / 2 | 0 | 9 | 6 | 0 | 0 | 6 | 9 | 1 | 0 | 1.5 |
| gen/lots/landmarks.test.ts | 6 | 6 / 0 | 0 | 1 | 5 | 0 | 0 | 5 | 1 | 0 | 0 | 1.9 |
| gen/lots/layout.test.ts | 75 | 61 / 14 | 0 | 4 | 66 | 5 | 0 | 66 | 9 | 3 | 1 | 13.2 |
| gen/lots/parking.test.ts | 33 | 33 / 0 | 0 | 2 | 31 | 0 | 0 | 31 | 2 | 1 | 0 | 0.4 |
| gen/lots/parks.test.ts | 34 | 10 / 24 | 0 | 4 | 26 | 4 | 0 | 26 | 8 | 15 | 0 | 12.9 |
| gen/lots/setback.test.ts | 12 | 12 / 0 | 0 | 0 | 12 | 0 | 0 | 12 | 0 | 0 | 1 | 0.1 |
| gen/lots/shapes.test.ts | 12 | 12 / 0 | 0 | 3 | 9 | 0 | 0 | 9 | 3 | 0 | 0 | 1.0 |
| gen/lots/strip-programmes.test.ts | 16 | 15 / 1 | 0 | 4 | 9 | 3 | 0 | 9 | 7 | 0 | 0 | 2.8 |
| gen/lots/strips.test.ts | 15 | 14 / 1 | 0 | 1 | 14 | 0 | 0 | 14 | 1 | 0 | 0 | 1.0 |
| gen/lots/uses.test.ts | 10 | 10 / 0 | 0 | 0 | 10 | 0 | 0 | 10 | 0 | 0 | 0 | 0.0 |
| gen/lots/zeilen.test.ts | 15 | 11 / 4 | 0 | 2 | 13 | 0 | 0 | 13 | 2 | 0 | 1 | 5.8 |
| gen/math.test.ts | 2 | 2 / 0 | 0 | 0 | 2 | 0 | 0 | 2 | 0 | 0 | 0 | 0.8 |
| gen/names/names.test.ts | 12 | 12 / 0 | 0 | 0 | 11 | 1 | 0 | 11 | 1 | 0 | 0 | 0.1 |
| gen/noise.test.ts | 6 | 6 / 0 | 0 | 1 | 5 | 0 | 1 | 5 | 0 | 0 | 0 | 0.2 |
| gen/rng.test.ts | 7 | 7 / 0 | 0 | 0 | 7 | 0 | 0 | 7 | 0 | 0 | 0 | 0.1 |
| gen/sector/bars.test.ts | 1 | 0 / 1 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0.0 |
| gen/sector/bridges.test.ts | 24 | 24 / 0 | 0 | 0 | 24 | 0 | 0 | 24 | 0 | 0 | 0 | 0.1 |
| gen/sector/buildings.test.ts | 64 | 48 / 16 | 21 | 32 | 0 | 11 | 32 | 3 | 29 | 20 | 32 | 8.9 |
| gen/sector/generate.test.ts | 94 | 72 / 22 | 42 | 33 | 10 | 9 | 57 | 10 | 27 | 50 | 13 | 48.3 |
| gen/sector/perf.test.ts | 2 | 0 / 2 | 0 | 2 | 0 | 0 | 0 | 0 | 2 | 2 | 2 | 0.0 |
| gen/sector/piers.test.ts | 6 | 6 / 0 | 0 | 0 | 6 | 0 | 0 | 6 | 0 | 0 | 1 | 0.1 |
| gen/sector/pois.test.ts | 12 | 12 / 0 | 1 | 0 | 11 | 0 | 1 | 11 | 0 | 0 | 0 | 0.8 |
| gen/sector/shoreclear.test.ts | 11 | 11 / 0 | 0 | 0 | 11 | 0 | 0 | 11 | 0 | 0 | 0 | 0.0 |
| gen/sector/zoning.test.ts | 18 | 18 / 0 | 0 | 0 | 18 | 0 | 0 | 18 | 0 | 0 | 0 | 0.4 |
| gen/streets/cleanup.test.ts | 19 | 19 / 0 | 0 | 0 | 19 | 0 | 0 | 19 | 0 | 1 | 1 | 0.0 |
| gen/streets/field.test.ts | 14 | 12 / 2 | 0 | 0 | 13 | 1 | 0 | 13 | 1 | 1 | 1 | 5.5 |
| gen/streets/graph.test.ts | 17 | 17 / 0 | 0 | 0 | 17 | 0 | 0 | 17 | 0 | 1 | 1 | 2.3 |
| gen/streets/highway.test.ts | 51 | 49 / 2 | 0 | 5 | 42 | 4 | 0 | 42 | 9 | 4 | 1 | 14.4 |
| gen/streets/irregularity.test.ts | 4 | 4 / 0 | 0 | 0 | 4 | 0 | 0 | 4 | 0 | 0 | 0 | 0.3 |
| gen/streets/join.test.ts | 32 | 31 / 1 | 0 | 0 | 32 | 0 | 0 | 32 | 0 | 0 | 1 | 0.2 |
| gen/streets/lots.test.ts | 15 | 15 / 0 | 0 | 1 | 14 | 0 | 0 | 14 | 1 | 0 | 6 | 0.2 |
| gen/streets/smooth.test.ts | 4 | 4 / 0 | 0 | 0 | 4 | 0 | 0 | 4 | 0 | 0 | 0 | 0.0 |
| gen/streets/trace.test.ts | 62 | 60 / 2 | 1 | 8 | 53 | 0 | 1 | 53 | 8 | 4 | 1 | 13.9 |
| render/canvas.test.ts | 3 | 3 / 0 | 3 | 0 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0.2 |
| render/highway.test.ts | 3 | 3 / 0 | 0 | 0 | 3 | 0 | 0 | 3 | 0 | 0 | 0 | 0.0 |
| render/svg.test.ts | 58 | 44 / 14 | 43 | 12 | 0 | 3 | 6 | 39 | 13 | 22 | 0 | 39.7 |
| render/theme.test.ts | 8 | 8 / 0 | 0 | 0 | 8 | 0 | 0 | 8 | 0 | 0 | 0 | 0.0 |
| test/replay.test.ts | 1 | 1 / 0 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2.5 |

Pinned tables in buildings.test.ts, all keyed by seed: FACE_LAP, NONRECT, SIMPLIFIED_NEAR, SPARSE, OPEN_SHARE, MIN_LOTS, COURT_FREE, VISIBLE, P90_RATIO, IND_SHARE, ROWRES_SHARE, CORP_SURF, PARK_COUNT, F24_COUNT, OFFICEPARKS, STRIP_MIN, DEEP_MIN. Their comment lines hold the re-pin history (PARK_COUNT: 5 values changed in the last round alone).

uicheck (`tools/uicheck/check.mjs`, 1084 lines): 186 checks.
- 126 app behaviour: fit on load, wheel and pinch zoom, right-drag pan, POI toggle, chips, Update / Reroll / dice, themes, PNG and SVG export, piers chip rules, bare URL, link preview, popover closes, and the mobile scene (sheet, pinch, double tap, hand-over, pointercancel, rotation, 360 px layout).
- 9 rule: svg node survives a drag (l.287, 289), frame clip present (l.441), phone raster and size budget (l.999, 1000, 1004, 1029, 1030, 1032).
- 49 pinned scene checks: terrain bridge seeds, 5 water scenes, feature presence on seed 42 tag sets, popover text at pinned coordinates, park B6406 contents, highway strip, highway levels and coast, desktop lod size > 2 000 000 chars.
- 2 dead: l.558-559, which the file's own comment says cannot fail.
- 37 scene calls (`zoomShot`, `popShot`, `parkShot`) with seed and coordinates in the source; their comments list up to 3 former positions each.

## 2. History

Method: every non-merge commit since 2196098 (1011 commits, 642 touch a test file) was replayed; each changed hunk was mapped to the test that contains it. A change where old and new lines are equal after masking numbers and strings counts as a re-pin, anything else as an edit. Tests are followed across file renames and in-hunk renames.

- 1190 live tests, 208 deleted over time (167 in `feat` commits). 750 tests were never touched after creation.
- Born in: feat 768, fix 341, test 52, perf 16, other 13. The 341 born in a `fix:` commit are regression tests written after the bug was found another way; 49 of them are pins.
- Body re-pins by class: pin 88, logic 25, rule 16, looks 8. Edits: logic 307, pin 259, rule 186, looks 81. Per test, a pin is changed 2.5 times on average, a logic test 0.4 times.
- Most-churned tests:

| re-pins | edits | CI red runs | class | verdict | test |
|---|---|---|---|---|---|
| 14 | 2 | 12 | pin | delete | render/svg.test.ts > export svg is byte-identical to the pinned hash |
| 11 | 2 | 0 | pin | delete | gen/sector/generate.test.ts > are drawn after the landmark names, which stay as before |
| 9 | 6 | 3 | pin | keep as rule | gen/sector/generate.test.ts > no road runs through a block |
| 8 | 4 | 0 | pin | delete | gen/lots/parks.test.ts > pins: the pond spot, the pavilion spot and the tree count follow the fixed draws |
| 8 | 2 | 0 | pin | delete | gen/sector/generate.test.ts > seed 2982258224 has no long side-by-side arterial runs |
| 5 | 1 | 3 | rule | keep as rule | gen/sector/generate.test.ts > no frontage along sunken segments |
| 4 | 4 | 0 | pin | keep as rule | gen/sector/buildings.test.ts > zeilen and estate drive mouths: no stall under a drive, every drive end on the o |
| 4 | 2 | 2 | pin | keep as rule | gen/sector/generate.test.ts > the three arterials ending on the river are bridged |
| 3 | 4 | 0 | pin | delete | gen/lots/parks.test.ts > park contents: paths, pond off the paths, pavilion and trees |
| 3 | 2 | 6 | pin | delete | gen/sector/buildings.test.ts > zeilen drive outlines |
| 3 | 1 | 0 | pin | delete | gen/sector/generate.test.ts > ring roads are closed and spoked |
| 3 | 0 | 0 | logic | keep as fixture | gen/lots/fabrics.test.ts > fallback walks down the row, finally rows |
| 2 | 7 | 12 | pin | keep as fixture | gen/sector/buildings.test.ts > zeilen parking |
| 2 | 7 | 0 | pin | delete | render/svg.test.ts > scopes the glow filter to highway/arterial road strokes only, never labels or po |
| 2 | 5 | 0 | pin | keep as rule | gen/sector/generate.test.ts > two decks land on the far-bank arterial (by a dry piece of road, or straight ont |
| 2 | 3 | 0 | rule | keep as rule | gen/sector/buildings.test.ts > underground blocks draw no lot |
| 2 | 2 | 0 | pin | delete | gen/sector/generate.test.ts > coast-aligned streets survive |
| 2 | 1 | 0 | logic | keep as fixture | gen/streets/trace.test.ts > keeps separation |
| 2 | 0 | 0 | logic | keep as fixture | app/params.test.ts > ignores legacy numeric params entirely |
| 1 | 11 | 0 | pin | delete | render/svg.test.ts > export keeps per-element detail; interactive batches and drops filters |

- CI: 59 distinct tests were red in the 19 red runs with readable logs. Between the red run and the next green one on the branch, 28 had their body edited, 25 had only file-level constants or helpers edited, 5 were untouched (src fix or flake), 1 is still red. By class of the 46 that still exist: pin 24, looks 12, rule 7, logic 3.
- Tests with evidence that going red led to a fix in src (CI logs plus the fix reports under `.superpowers/sdd/2026-12-09-water-rebuild/` and the October ledgers):

| test | class | verdict | evidence |
|---|---|---|---|
| app/inspect.test.ts > deck | logic | keep as fixture | CI red 4 runs (water rebuild), green with no test edit: src fix or flake, not traced |
| app/inspect.test.ts > a building on a deck or garage-row lot shows the lot line, not "on str | logic | keep as fixture | CI red 4 runs (water rebuild), green with no test edit: src fix or flake, not traced |
| gen/hydro/coast.test.ts > a natural bay (ria, funnel, bight, lagoon) is never built and has no s | looks | delete | c30a072 fix (beach refinement smoother than marsh) fix42-ci-report |
| gen/hydro/mix.test.ts > a side of a reach over 2 km has at least two bank kinds, slices are 20 | looks | delete | c8ff68e fix (two-kinds guarantee lost after the marsh pass) fix42-ci-report |
| gen/hydro/window.test.ts > T23: all tag constraints are met for >= 99 % of seeds per tag combinat | rule | keep as rule | 08d0d61 fix (bay window search missed the harbour basin); CI run 3f51174/260f8ba; ci-fix-21-report |
| gen/landmarks/place.test.ts > toggles guarantee a landmark | logic | keep as fixture | water-rebuild progress.md ruling: 0 landmarks is a real guarantee, not a pin |
| gen/sector/buildings.test.ts > %s strip, sheds and bigbox blocks of 3000 m2 or more are never empty | pin | keep as rule | f8cc30e fix (same) fix42-ci-report |
| gen/sector/buildings.test.ts > %s blocks of 0.5 ha or more are built (sparse-block guard) | pin | keep as rule | f8cc30e fix (onStream dropped every building in a stream corridor) fix42-ci-report |
| gen/sector/buildings.test.ts > courtyard lots leave >= 60 % of the courtyard free | looks | delete | 3e03e70 fix (cutter wedge, S782 LOT03260 42 % free) fix42-repin-report |
| gen/sector/buildings.test.ts > F25 clinic | pin | keep as fixture | CI red 3582836..ec28309 -> green after fix/generator-bugs (b79c137 merge); later re-pinned d7f2678 |
| gen/sector/buildings.test.ts > zeilen parking | pin | keep as fixture | CI red dc0eacb/ec28309 -> green after fix/generator-bugs; re-pinned later (3805c7f, d7f2678) |
| gen/sector/buildings.test.ts > parking at the entrance | pin | keep as rule | CI red 3582836..ec28309 (main, 2026-12-04) -> green after fix/generator-bugs (6f86ff1, a9128e6, f3e4fcf) |
| gen/sector/buildings.test.ts > zeilen and estate drive mouths: no stall under a drive, every drive en | pin | keep as rule | 08a801e fix (drive end 1.4 m inside the lot) ci-fix-23-report |
| gen/sector/buildings.test.ts > parking at the entrance: seed %i %s | pin | keep as rule | CI red 3582836..ec28309 (main, 2026-12-04) -> green after fix/generator-bugs (6f86ff1, a9128e6, f3e4fcf) |
| gen/sector/buildings.test.ts > parking at the entrance on the pinned arcology seeds | pin | keep as rule | CI red 3582836..ec28309 (main, 2026-12-04) -> green after fix/generator-bugs (6f86ff1, a9128e6, f3e4fcf) |
| gen/sector/buildings.test.ts > C4 park ground contents (parkground tag) | pin | keep as fixture | CI red 3582836..ec28309 -> green after 676f911 fix (park green touching itself) |
| gen/sector/generate.test.ts > every road, building, block and district point lies inside the oversca | rule | keep as rule | d379ac3 + 80106b6 fix (arterial end shifted past the frame, x = -201.56) fix42-ci-report |
| gen/sector/generate.test.ts > no acute arterial merges | pin | keep as rule | 935481a fix (duplicate point / 2 m hook in pruneDangling); 2026-10-12 ledger: joinCurve arrival angle, real not a pin |
| gen/sector/generate.test.ts > arterials and streets turn <= 100 deg per segment (seed ${seed}) | rule | keep as rule | 9886d2d fix (hairpin kinks, dropOutAndBack) ci-fix-21-report; fix-22b-report: 150 deg hairpin on S2982258224 caught before commit |
| gen/sector/generate.test.ts > no road runs through a block | pin | keep as rule | 9886d2d fix (arterial end 10.4 m off the shore pruned, A005) ci-fix-21-report; also re-pinned 9x |
| gen/sector/generate.test.ts > no street has both ends on the same K road | rule | keep as rule | arterials-3 task-5-report: S352 infill sliver, invariant (real defect) |
| gen/sector/generate.test.ts > ${name}: an arterial running along a shore keeps its flank off the sho | pin | keep as rule | fix42-reds-report commit 1 (shoreclear: arterial end 8.8 m off a cliff, 3.2 m hook) |
| render/svg.test.ts > rendered svg is well-formed xml (no bare attributes) | rule | keep as rule | written after uicheck Export PNG caught the bare data-frontage attribute (9890e02) |

- Ledgers, October rounds: the recurring reds are ratchets settled by a user ruling ("P3 prune 27 > 20 stays red", "raised the 3 noise ratchets", 2026-10-14). `src/test/sector.mjs` states it itself: a map pinned where a bug once showed stops reproducing it after a re-roll, "14 so far".

## 3. uicheck history

111 commits touch `tools/uicheck/`: test 50, feat 29, fix 23, docs 6, other 3. 41 of them contain a value-only hunk (seed, coordinate or id changed), 17 contain nothing else.

- Caught a real bug: Export PNG ("The source image cannot be decoded"), fix 9890e02. It also exposed its own flakiness twice (baba6ff wait cap, a69a440 random rolls), fixed in the check, not in src.
- Added after the user found the bug, so guards rather than catches: drag unmount (6768591), fit on load (c5f8309), theme id (46bfb3d), popover closes on pan (56337e9), debug overlay over the zoom buttons (8437c5b), innerHTML rewrite on every pointermove (d815304), mid-gesture bake (8fbb8c8), raster layer and budget (eb6b61a, 4bb2ca5, 0316da6, 23635ce).
- Only re-pointed: every pinned scene. By scene: parking-bigbox 4 re-points; clinic, landmark, parking-driveways, park, highway-strip, highway-strip-canopy 3 each; 12 more scenes 2 each. Whole-file re-point commits: ea31082, 9c8ed0e, a8a5879, d42823b, 057ba61, 4a3f19e, f0062d8.
- e12124a used a uicheck screenshot to find hooked arterial joins on the planned scene. That was the eye on a picture, not an assertion.

## 4. Candidate rules for `validate(map)`

Costs are today's test times over the fast-tier maps (9 REF maps at most), map load included. "Pinned" counts tests of the family that carry a pin today.

| rule | checks | data | tolerances and exceptions today | justified? | cost today |
|---|---|---|---|---|---|
| R01 nothing in water | POI, landmark centre, alley and street points, street ends 6 m off a lake, road ends off the shore symbol; **add building and lot polygons** | terrain.water, terrain.shores, buildings.footprint, lots.poly, pois.at, landmarks.center, roads (non-bridge) | reach centre within 1 m; shore symbol width per shore type; lots only checked near bars | tolerances are geometric and fine; the missing building check is the gap | 13.5 s, 10 tests; needs a grid index for 12 000+ buildings on 4 km |
| R02 no road through a block, nothing built on a road | road point inside a block more than width/2 + 1 m from its ring; building vertex inside a road's paved width | blocks.footprint, roads.points/width, buildings.footprint | 2 and 20 offenders allowed on two seeds; ramps and shore-cut roads exempt; setback: hard fail at setback - 2.5 m, ratchet at - 0.5 m | the building-on-road part is zero-tolerance and holds; the block part is not true today and needs a generator fix or a named exception class; the - 0.5 m ratchet is noise | 1.6 s with index; the naive block x road loop timed out at 90 s |
| R03 no overlap | buildings > 0.5 m2, blocks > 50 m2, landmark grounds > 0.5, lakes > 1 m2 | footprints, lots.poly | FACE_LAP table is 0 on all four seeds; one known lot overlap (S426 B3312) | yes, zero now | 3.8 s |
| R04 inside the frame | every point within OVERSCAN of the window, every block reaches into it; svg wrapped in the frame clip | roads, buildings, blocks, districts, meta.sizeM | 1e-6 | yes (caught d379ac3) | 7.5 s |
| R05 containment | lot and building vertices within 0.5 m of the block footprint, lot edge mids within 0.05 m, block centroid in its district | lots, buildings, blocks, districts | 0.5 m / 0.05 m | yes | 0.1 s + 7.4 s for 1507 |
| R06 no road in a forbidden place | arcology plaza, megablock core, ring band, alley in plaza, street ending on the highway, frontage along sunken stretches, arterial flank on a shore symbol | roads, arcologies, megablocks, highway segments, terrain.shores | frontage gap of seed 20 exempt by coordinate | the coordinate exemption must go | 11.5 s |
| R07 road geometry | >= 2 points, length > 0, turn <= 100 deg per segment, no street with both ends on one ring | roads | none | yes (caught 9886d2d, S352) | 1.7 s |
| R08 references and names | ids resolve, block id carries its district, names present, one POI per landmark | all id fields | none | yes | 12.5 s (mostly map load) |
| R09 determinism | same params, same model; window independence of water | two generations | none | keep as its own test, not in validate | 18.6 s |
| R10 bridges land | deck over water plus <= 26 m landing, both ends on a road within 1 m, shorter than 600 m, no deck crossing the highway bridge | roads.bridge, terrain.water | 26 m, 600 m (579 m measured) | 600 m is a pinned maximum, drop it | 0.1 s |
| R11 no dangling ends | arterial and frontage ends anchored | roads | per-seed bounds 3-16, prune <= 26, shore-cut allowance, 20 m edge band | not a rule today: every bound is a ratchet; report as a count, do not fail | 6.8 s |
| R12 junction angles | tee >= 45 deg, interchange >= 44 deg, merge >= 25 deg | roads, highway crossings | merge exemptions for window edge, water, highway, tip-on-tip | borderline looks; caught 935481a | 3.4 s |
| R13 svg output | well-formed XML, detail subpaths within the budget, size on the phone | rendered svg | iOS 4000 subpaths, desktop 40 000; uicheck caps 460 000 and 1 000 000 chars | subpath budget yes; the char caps follow the map and need a measured device limit | 2.4 s |
| R14 minimum sizes | building edge >= 3 m, width >= 6 m, area >= 60 m2; land block street-sized; big blocks not empty | buildings, blocks, lots | SPARSE table 29 / 69 empty blocks allowed | sizes yes; "not empty" is a ratchet (caught f8cc30e) | 2.9 s |
| R15 map honours its tags | the window holds the water the tags ask for | terrain, meta.params | >= 99 % of seeds per tag combination, not 100 % | a per-map failure is by design in 1 % of rolls: warn, not fail | 14.8 s |
| R16 parking | stalls counted = stalls drawn, every lot has an entry, lot beside its building | lots.layout, buildings | id-pinned exceptions (S42 B4207, S782 B0328) | exceptions must go; caught 3 bugs | 0.7 s |
| R17 does not throw | generation ends | - | seeds that once threw | covered by the random-seed test itself | 3.0 s |

Rules that fail on current maps and so need a decision before `validate` can be strict: R02 (block part), R11, R14 (empty blocks), R06 (seed 20 frontage), R16 (two blocks).

## 5. Expected suite after

- Kept fixtures: 112 s of today's test time. Kept stage rules (hydro sweeps): 95 s. Map rules today: 56 s over cached maps; as `validate` on 3 random 2 km maps about 30 s generation plus roughly 18 s of rules.
- **`npm test` estimate: about 3 min wall** (from 4 min). About 2.5 min if the hydro sweeps drop from 6 seeds to 2 and the renderer tests use one 2 km map. This is arithmetic on measured parts, not a measurement.
- CI: the full tier disappears (139 full-only tests: 52 deleted, 25 become rules, 62 are fixtures that can run every time). Red runs took a median of 1349 s; a run should cost about the same as `npm test` plus the build.
- uicheck: 135 checks stay. The pinned scenes account for most of the 28.5 min through their page loads of 4 km maps; the behaviour part ran in 96 s when it was the whole script (2026-10-02).

## 6. Limits of this audit

- Class and verdict come from heuristics on names and assertion forms plus about 100 hand overrides (`overrides.json`). Assertions were read for generate.test.ts and buildings.test.ts, names for svg.test.ts and seven hydro files; the other files carry the heuristic class unchecked. Expect roughly one in ten wrong at the margins, mainly logic against rule in stage tests.
- "Caught a bug" is only what CI logs since October and the ledgers show. A test that went red and was fixed inside one local commit left no trace, so 23 is a floor.
- Tests whose pins live in file-level tables show few body re-pins; the 67 constant-only commits are counted per file, not per test.
- Durations are from one warm run; map loads done at import time sit in "collect", not in any test.
