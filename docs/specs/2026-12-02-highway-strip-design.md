# Highway strip rework — design

Status: implemented (branch `spec/highway-strip`, GENERATOR_VERSION 14; see "As built" at the end). Branch `spec/highway-strip`. Closes the ROADMAP item
"Highway strip rework" (user, 2026-10-16: "very boring"; wanted: mixed depths, service roads,
gaps and yards, drive-ins, occasional big boxes or tower blocks facing the highway).
Builds on cyberpunk-part2 §2 (frontage roads, strip blocks), buildings §3.2-3.4 (strip fabric),
parking v1/v2 (`band`, `parkLot`, `ParkPlan`).

House rules this round follows (user, 2026-10-30): variety = 4-6 distinct programmes per
generated element, drawn per element, a showpiece optional; jitter is not variety. A correction
keeps what worked: today's row stays, as one programme among five. Metric only.

## 1. Problem and measurements

The strip fabric lays one row of slabs (width 15-60 skewed wide, depth 14-30, gap 2-6) behind
the frontage road. Every strip block of a seed looks the same.

Measured on the current main (643d64f), pack generic, 4 km, scratch script
`temp/hs-round/measure.ts` (instrumented `lay()` in `src/gen/lots/index.ts`, reverted). Depth =
the shorter side of the piece's fit box taken on its longest side (what `fitBox` hands the
lots); strip pieces = pieces of blocks `isStripBlock` flags.

| seed (tags) | highway | strip pieces | depth min / q25 / median / q75 / max | >= 45 m | >= 80 m | lots per piece min / median / max |
|---|---|---|---|---|---|---|
| 42 (coastal,medium,dense,fringe,lively,mixed,river,arcology) | 4246 m | 21 | 5.1 / 10.4 / 13.0 / 17.7 / 18.5 | 0 | 0 | 1 / 10 / 25 |
| 3 (coastal,medium,dense,balanced,normal,mixed,river) | 4483 m | 15 | 8.1 / 11.1 / 13.6 / 16.1 / 18.9 | 0 | 0 | 1 / 10 / 61 |
| 23 (same tags as 3) | 4284 m | 10 | 8.5 / 12.6 / 14.7 / 16.0 / 18.6 | 0 | 0 | 1 / 11 / 16 |

- All 46 pieces are under 20 m deep (median 13-15 m, a quarter 16-18 m, none past 18.9 m).
  Cause: the band between the highway no-build strip (`STRIP_HALF` = 26 m from the centreline)
  and the frontage road (`FRONTAGE_OFF` = 52 m, side setback 7.5 m) is 18.5 m deep at most.
  Left as is, every programme would have to fit 8-18.5 m; §2.0 changes the geometry instead.
- Piece length (longest side) median 115-126 m, max 350 m; 10-25 lots per piece (a 61-lot piece
  is a long curved run).
- Fabric drawn: 41 of 46 are `strip`; 5 are sparse-block-guard fallbacks (perimeter, rows,
  sheds). The `deep` draw (fit box >= 80 m: strip / sheds / bigbox) never fires on a strip piece.
- Neighbours across the frontage road (non-strip blocks with a side within 9 m of a frontage
  road): 59 / 40 / 31 pieces, median fit depth 77 / 62 / 53 m. They are left alone (§8): the
  strip itself gets the variety.

Ruling (coordinator, after these measurements): the frontage road geometry is **in scope**. The
variety comes from the band depth itself: §2.0 gives each side's frontage road a drawn depth
profile, so strip pieces range from 8 m to about 90 m. Programmes (§2) are keyed by that depth.

Prototype (scratch patch kept at `temp/hs-round/frontage-profile.patch`, code reverted, not
committed): `frontageRoads` with the §2.0 profile and `isStripBlock` per §2.0, same three seeds:

| seed | strip pieces (before -> after) | depth <= 20 m | 20-45 m | >= 45 m | depth median / q75 / max |
|---|---|---|---|---|---|
| 42 | 21 -> 18 | 10 | 5 | 3 | 18.8 / 25.2 / 50.0 |
| 3 | 15 -> 20 | 9 | 9 | 2 | 20.6 / 35.2 / 72.7 |
| 23 | 10 -> 11 | 6 | 4 | 1 | 19.4 / 37.1 / 74.3 |
| total | 46 -> 49 | 25 (51 %) | 18 (37 %) | 6 (12 %) | |

Both sides drew independently. Piece counts move because blocks in a deepened band are larger
and the profile changes which faces the street tracer closes. The >= 45 m bucket only comes from
the 70 m stretches (10 % of stretches): expect 1-3 big-box / tower pieces per 4 km map.

## 2. Frontage depth profile and programmes

### 2.0 Frontage depth profile (streets stage)

`frontageRoads(highway, terrain, sizeM, obstacles, seed)` in `src/gen/streets/highway.ts` (new
`seed` argument, passed from `src/gen/sector/streets.ts`: `params.seed`). The offset of a
frontage road from the highway centreline is `FRONTAGE_OFF + extra(s)`, `s` = arc length along
the highway at the sample (10 m sampling as today).

- R1. Per side (`L`, `R`) a stream `mulberry32(hashSeed(seed, 'frontage-depth', tag))`. The side
  is cut into stretches: stretch length `200 + 200 * next()` m (200-400), each followed by its
  `extra` draw `u = next()`: 0 m when u < 0.35, 20 m when u < 0.60, 40 m when u < 0.85, else
  70 m (35 / 25 / 25 / 15 %; the prototype's 45 / 25 / 20 / 10 left the >= 45 m bucket at 1-3
  pieces per map, ruling 2026-12-02). A last stretch shorter than 120 m is dropped (the previous
  stretch's value runs to the end). The two sides draw independently.
- R2. Between two stretches the offset ramps linearly over 40 m, centred on the boundary
  (from 20 m before it to 20 m after). Within a stretch the offset is constant.
- R3. The offset of sample `i` is `offAt[i]`; the point is `sample + normal * offAt[i] * sign`.
  The fold test `distToPolyline(p, hp) >= FRONTAGE_OFF - 2` becomes `>= offAt[i] - 2` for the
  sample's own point (a bisected cut point, which has no sample, keeps the old
  `FRONTAGE_OFF - 2`). Prototype finding: looking the offset up by the nearest highway sample
  instead cuts the road at every ramp (a ramp moves the offset 17 m per 10 m sample, past the
  2 m tolerance); the per-sample lookup does not.
- R4. Sunken stretches keep no frontage: `trimFrontage` is unchanged (it cuts by the nearest
  highway point's level). Water, obstacle and window cuts, `FRONTAGE_MIN_M` and the road ids
  (`F<n><L|R>`) are unchanged.
- R5. `isStripBlock` (`src/gen/streets/lots.ts`) compares against the **local offset**
  `off` = the largest highway distance (`distToPolyline(v, highway.points)`) of the frontage
  vertices within 80 m of the block centroid, `FRONTAGE_OFF` when none: `far <= off + 10`,
  `hwDist <= off + 6`, `hwDist > STRIP_HALF`, and the centroid's distance to the nearest frontage
  road `<= off + 10`. (The `+ 1` tolerance became `+ 6`: the nearest-foot offset of the centroid
  failed on blocks that span a ramp, the largest in 80 m does not; the 3 prototype seeds flag
  18 / 20 / 11 blocks, baseline 21 / 15 / 10.) The alternative, constants `FRONTAGE_OFF + 80`,
  flags normal blocks behind the road (25 / 27 / 15 pieces on the three seeds) and is rejected.
- R6. Effect on neighbours: the normal blocks across a deepened frontage road lose up to 70 m of
  depth (the road moved toward them by `extra`); where the stretch is shorter than the block's
  frontage a block may end up thinner or be cut by a new crossing street. Crossing streets still
  end on the frontage road (they stop at the nearest road; the road index holds the displaced
  line), so a deeper band means longer crossing streets inside it, none left dangling. Blocks that
  fall under the usual minimums go through the existing sparse-block fallbacks.
- R7. **Stretch = coherence unit.** The stretch index `k` of a side (the stretch holding the
  arc position of the block's centroid foot; `stretchOf(seed, side, arc)` re-derives the same
  stretch list from the same stream) keys the programme draw (R8). The `fabricCell` hashing is
  not used.

### 2.1 Programme draw

A strip piece draws one programme from those allowed at its depth `d` (the fit box depth on its
longest strip side, as measured in §1); a block has one programme (its main piece; other pieces
take the row). `ctx.programme?: StripProgramme` on `BlockCtx` (absent = row, today's code path
untouched) and `block.flags.stripProgramme` (§3).

| band `d` | programmes (weights) |
|---|---|
| d <= 20 | `row` 50, `kiosks` 50 |
| 20 < d <= 45 | `mixed` 50, `drivein` 50 |
| d > 45 | `bigbox` 40, `tower` 30 (corp, entertainment zones only; else its weight goes to `bigbox`), `yards` 30 (industrial, docks, slum zones only; else its weight goes to `bigbox`) |

- R8. Coherence per stretch: `cellRng = mulberry32(hashSeed(seed, 'strip-programme', side, k))`
  draws `u1`; the block's own stream `stream('strip-programme', block)` draws `u2`. The piece
  takes the programme picked by `u1` over the weights of its own depth class when `u2 < 0.7`,
  else a fresh pick (a further draw on the block stream). Pieces in one stretch share a depth
  class (a stretch's depth is constant), so they mostly share a programme; a stretch of 200-400 m
  is about 2-4 blocks.
- R9. A programme whose fabric builds nothing or fails to fit (`MIN_FIT`) falls back to `row`;
  the flag stores the effective programme. Strip blocks never come out empty: the existing
  fallbacks stay (`built()` check in `lay`, then the longest-side lots).

All lots come from `stripLots` on the piece's chosen sides (setback 7.5, unchanged); programmes
change its `StripParams`, draw on `stream('strip-programme', block)` re-seeded per lay (pass 0
and pass 1 identical), and decide how a lot is built.

### 2.2 d <= 20 m

- R10. **Row**: `STRIP_PARAMS.strip` as today (depth 14-30 drawn from `ctx.rng.lots`, capped by
  the piece as today, width 15-60 wide-skewed, gap 2-6). No draw moves: a map where every strip
  block draws `row` reproduces today's lots.
- R11. **Kiosks and yards**: params depth = min(d, 18), width [30, 80] (not skewed), gap [8, 20];
  the gaps are `yard` lots (the strip's gap filler). Each lot `chance(0.4)` open yard, else shed:
  - open yard: lot kind `yard`, no building; `chance(0.5)` one shed at the back: A1 hall, width
    `int(10, 20)`, depth `min(8, lot depth - 2)` (none when < 6), flush with the back edge
    (`band(fit, 'back', ...)`), drawn x offset; the lot stays `yard` (`lotKind`).
  - shed lot: `buildLot(l, 'strip', ctx, ['A1', 'A3'] + ['A18' in industrial, docks])`: plain
    halls; a shed >= 14 m wide in industrial and docks gets the A18 tooth lines.

### 2.3 20 < d <= 45 m

Front aprons fit here: an apron (12-18 m) plus a building (>= 8 m) needs >= 20 m.

- R12. **Mixed row**: params depth = min(d, 30), width [15, 45] wide-skewed, gap 2-6. Lots in runs
  of 1-3 (`int(1, 3)`) alternating shallow and deep, first kind drawn. A shallow lot is cut to a
  front `int(12, 16)` m (`band(fit, 'front', s)`); a deep lot to `int(22, min(30, d - 2))` m. What
  lies behind a lot (toward the highway) is a `yard` lot (`fillerOf('strip', zone, 'apron')`).
- R13. **Mixed-row aprons**: pass 1 only, `ctx.park?.form.kind === 'retail'` (a deck, hidden or
  none form draws none; parking T2 stays). One lot in four (`chance(0.25)`; never a corner lot,
  never a shallow one) gets a **front apron** by R16 and the building behind it.
- R14. **Drive-ins**: params depth = min(d, 32), width [40, 70], gap [4, 10]. Pass 0 (no plan):
  each lot a building 15-30 m wide x 10-14 m deep (A1, `buildLot(..., fitOver)` on a sub-box) at
  the back of the lot, the rest `yard`. Pass 1 (retail form): every lot reserves a front apron
  by R16 and builds behind it; aprons spend `plan.area` (a lot whose apron would exceed the
  remaining budget is built without one; the first lot always gets its apron when it fits).
  A failed apron leaves a plain building. Canopy: each apron box >= 14 m wide and >= 12 m deep
  draws `chance(1/3)`: a 12 x 8 m ring (long side along the frontage) centred in the apron box,
  pushed to the building's `details`, `canopy: true` on the `Bld`.
- R15. Uses (`uses.ts`, R24).
- R16. Front apron (new `frontPark`, modelled on `stripPark` with `d.front`): `band(fit, 'front',
  W)` with W = `int(12, 16)` (mixed) or `int(12, 18)` (drive-in); the building's box is the
  rest (must hold 15 x 10); the apron spans the building's frontage widened to `min(lot width,
  ...)` as `stripPark` (`w >= max(13, ceil(0.4 F))`); `parkLot(subBox(...), 'back', 'front',
  'none', [b], rng)` (double module when W >= 16 and the width allows, else single bays);
  kept only when `onStreet` and `opensOnStreet` hold (it opens to the frontage road);
  `carve(l.poly, [lot], [b], fillerOf('strip', zone, 'interior'))` for the rest.

### 2.4 d > 45 m

- R17. **Big box**: fabric `bigbox` for the piece (it is a whole-block-style fabric: the piece is
  laid by `layoutPiece(..., 'bigbox', ctx)`), hall 40-80 x 25-40 m at the rear
  (`layoutBase`'s bigbox hall fraction, clamped to those sizes), the parking lot in front
  toward the frontage road. `ctx.front` = the chord of the piece's strip side (the frontage
  side, the side with setback 7.5): `layoutBase` takes `ctx.front` instead of the longest side
  and of `frontSide(sides)`. The parking pass runs unchanged (its plan, `strategyFor`
  retail).
- R18. **Tower block**: only in corp and entertainment zones (else `bigbox`): fabric
  `tower-park` with one tower 24-36 m on a plinth and its parking in front; `ctx.front` as
  R17; tower count forced to 1 (`towerSide` sizes clamped to 24-36). Needs `MIN_FIT` 50 x 50.
- R19. **Yards and sheds**: industrial, docks and slum zones: the kiosks-and-yards programme
  (R11) at this depth: lots 30-80 wide, sheds 30-80 m wide x min(d - 4, 40) deep (halls A1, A3,
  A18 in industrial, docks), yards 40 %, gaps 8-20 m.
- R20. A piece failing `MIN_FIT` of its fabric falls back by R9 (to `row`).

### 2.5 Uses

- R24. `uses.ts`: `STRIP_USES` by programme, read when `block.flags.stripProgramme` is set (the
  popover names the programme's use): `row` as today (`USES.strip`); `kiosks`: kiosk row,
  roadside store, scrap yard (open yard with a shed), plant hire, timber yard, workshop, storage;
  `mixed`: roadside store, trade counter, tyre shop, motel; `drivein`: diner, motel, car wash,
  tyre shop, and with a canopy (`Building.canopy`) fuel station or drive-through; `bigbox`,
  `tower`, `yards`: `USES[fabric]` of the fabric laid (superstore, office tower, ... ; sheds
  list for yards). Picked by `mulberry32(hashSeed(0, 'use', b.id))` as today.

## 3. Data and types

- `LandmarkFlags` gains `stripProgramme: 'row' | 'kiosks' | 'mixed' | 'drivein' | 'bigbox' |
  'tower' | 'yards'` (`block.flags`, set on every strip block).
- `BlockCtx` gains `programme?: StripProgramme` and `front?: [Pt, Pt]`. `Bld` and `Building`
  gain `canopy?: true` (`emit` copies it).
- New streams: `'frontage-depth'` (streets stage, per side), `'strip-programme'` (R8-R9, R11-R19
  draws: block stream plus the per-stretch cell stream), never `ctx.rng.*`. A strip block that
  leaves `row` consumes `ctx.rng.lots` only through `buildLot` shape draws, and the new frontage
  geometry changes the street fabric itself: whole seeds re-roll (§7).
- `frontageRoads` gains `seed`; `isStripBlock` stays pure on (block, highway, frontage).
- New code: the profile in `highway.ts`; `src/gen/lots/strip-programmes.ts` (draw R8-R9,
  `programmeParams`, R11-R16, canopy) called from `layoutBase`'s strip branch when `ctx.programme`
  is set and from `index.ts` (draw; fabric `bigbox` / `tower-park` for the deep classes, with
  `ctx.front`).

## 4. Render

None new. Lots render by kind (`yard`, `building`, `parking` with stall ticks and aprons); the
canopy ring goes into the existing `data-details` path. A deeper band is more frontage road and
street fabric, rendered as before. Exports unchanged in mechanism.

## 5. Tests

Unit tests in `src/gen/lots/strip-programmes.test.ts` and `src/gen/streets/highway.test.ts`
(profile); fixtures: `rectPoly(0, 0, 200, d)` pieces with `sidesOf(pc, [7.5, 5, 7.5, 7.5])` (edge 0
the front), `ctxF` as in `layout.test.ts`, 40 seeds each.

- T1 (R1-R3, `highway.test.ts`). A straight synthetic highway 4000 m long (the file's existing
  `hw` fixture, dry terrain): `frontageRoads(hw, dry, 4000, [], seed)` per side; the distance of
  each frontage point to the highway equals `52 + extra(s)`: stretches 200-400 m long (the last
  >= 120 m), `extra` in {0, 20, 40, 70}, constant inside a stretch except within 20 m of a
  boundary, where it moves linearly (slope <= 70 / 40); the two sides' stretch lists differ over
  20 seeds; over 400 stretches the `extra` shares are within 6 points of 35 / 25 / 25 / 15 (R1);
  deterministic per (seed, side); no offset below 52 m.
- T2 (R4). A highway with a sunken segment: no frontage point whose nearest highway point is
  sunken (existing `trimFrontage` test still passes unedited); water / obstacle / window cuts as
  before (existing tests at lines 365-381 pass unedited with `seed` defaulted).
- T3 (R5). Synthetic blocks (rectangles between the highway and a profiled frontage road, depth
  8-90 m, one spanning a ramp) are `isStripBlock`; a normal block 40 m deep just behind a
  standard (extra 0) frontage road is not; a block beside a sunken stretch is not (as before).
  On seeds 42, 3, 23 (S42Q tags) the flagged blocks are >= 10 per seed and every flagged block's
  centroid lies between the highway and its nearest frontage road.
- T4 (R8). Coherence: with 200 synthetic strip blocks keyed by (side, stretch), blocks in the same
  stretch share a programme in >= 60 % of pairs; blocks in different stretches in <= 50 %
  (two independent 50/50 picks agree about half the time, so the coherence shows in the same-stretch share); deterministic per seed.
- T5 (R8/R9). The weights per depth class over 4000 draws are within 3 points of the table;
  a piece d = 15 never yields a programme of another class; zones without `tower` or `yards`
  give `bigbox` its weight.
- T6 (R10). `programme` undefined or `row` gives the same lots as `layoutPiece(..., 'strip')`
  today (deep equality, 40 seeds); the existing strip tests in `layout.test.ts` pass unedited.
- T7 (R11). `rectPoly(0,0,300,14)`: lot widths 30-80, gaps 8-20; open-yard share (kind `yard`,
  no building or one shed <= 20 x 8) in 0.3-0.5, rest building lots of shape A1/A3/A18; each
  shed on a yard lot touches the back edge, width 10-20.
- T8 (R12/R13). `rectPoly(0,0,300,32)`: non-filler lot depths fall in two bands (12-16 and
  22-30), every run of one band has length 1-3 (except the last), a `yard` lot lies behind each
  shallow lot; gaps 2-6; with form retail the apron share is within 0.15-0.35 over 40 seeds x 8
  lots, each apron `onStreet`, lots do not overlap (`pairOverlapMax <= 0.5`); form deck / hidden
  / none: zero `parking` lots.
- T9 (R14/R16). `rectPoly(0,0,240,30)` form retail, large `plan.area`: every lot has a `parking`
  lot with stalls, 12-18 m deep, in front (edge 0 side), one building 15-30 x 10-14 m behind it
  (no overlap, `ringGap` <= 0.5, the apron opens on edge 0); with `plan.area` 400 the aprons'
  total area <= 400 and the other lots plain.
- T10 (R14). Over 40 seeds: a canopy ring 12 x 8 m inside its apron lot (every vertex
  `pointInRings`), `Bld.canopy` true; canopied share of aprons >= 14 x 12 in 0.2-0.45; none where
  the apron is narrower than 14 m or shallower than 12 m.
- T11 (R17-R19). `rectPoly(0,0,200,60)` with `ctx.front` = edge 0: bigbox hall 40-80 x 25-40 m,
  its parking lot between the hall and edge 0 (the lot's centroid nearer edge 0 than the hall's);
  tower: exactly one building, a 24-36 m tower footprint, parking toward edge 0; zones without
  `tower` get a bigbox; industrial: the yards programme (sheds 30-80 m wide, 40 % yards); a
  piece 40 x 40 (under `MIN_FIT`) falls back to row.
- T12 (R24, `uses.test.ts`). A drive-in building with `canopy` names `fuel station` or
  `drive-through`, without one of diner / motel / car wash / tyre shop; kiosks from their list;
  `row` as before.
- T13 (sector, seeds 42, 3, 23, `buildings.test.ts`): strip blocks carry a programme flag; >= 3
  distinct programmes over the three seeds, and each seed has strip pieces in >= 2 depth
  classes; every strip, sheds and bigbox block >= 3000 m2 is still built (existing never-empty
  test, extended to all three seeds); no lot touches a road strip (existing); no new overlaps
  (`FACE_LAP` stays 0).
- T14 (sector). Crossing streets: on the three seeds no frontage road end or street end within
  the band dangles (every street end inside 60 m of a frontage road lies on it, within the
  existing dangling-end tolerance of `generate.test.ts`).

## 6. uicheck

One new scene `highway-strip` in `tools/uicheck/check.mjs` (once per branch before the merge
ask and once now that the scene is written; CLAUDE.md cadence). Seed S42Q (`seed=42&tags=coastal,
medium,dense,fringe,lively,mixed,river,arcology&pack=generic&theme=print`), `zoomShot` 300 m at
(3450, 1990): in the prototype this holds a deepened stretch (strip blocks B0805, 45 m deep,
B0806 and B0811, 25 m, B0813, 50 m at (3202, 2016)); the implementer confirms the point with
`tools/uicheck/probe.mts` after the build (the programmes are drawn then) and may move it to the
nearest deepened run on S42Q showing a drive-in or a mixed row; the scene comment names the
block ids. Asserts, in the window: the band is deeper than a row (a strip block whose
footprint extends >= 20 m beyond the standard 52 m offset, read from the model path), a `yard`
lot ring (`svg path[data-lots="yard"]`), a `parking` lot with stall ticks next to a strip
building, and a 12 x 8 m canopy detail ring (`svg path[data-details]` has a five-vertex ring
12 x 8 within 0.5 m). Screenshot `highway-strip.png`, looked at: a deeper strip with an apron,
not one row; a popover click on a canopy building matches `/fuel station|drive-through/i`.
If S42Q's deepened runs carry no canopy at the pinned point, a second `zoomShot` on another
run of the same seed carries it.

## 7. Pins

The profile moves every frontage road and the street fabric near the highway, and strip blocks
leave the row: every re-rolling ratchet moves, on every seed with a highway. Re-pin them in the
same commit as the code and report after (feedback: ratchets re-pin, report after; flag only
significant rises):

- `src/gen/sector/buildings.test.ts`: `MIN_LOTS`, `VISIBLE`, `SIMPLIFIED_NEAR`, `FACE_LAP` (stays
  0: a rise is a bug), `SPARSE`, `NONRECT` (stays 0).
- `src/gen/sector/buildings.test.ts` "S42 strip-block buildings read as sheds: median long side
  >= 28 m": drive-ins and mixed rows lower it; re-pin to the measured value, the intent (halls
  longer than deep) stays. The one rule edit.
- `src/gen/sector/generate.test.ts` lines 733-736 (a strip block's area says nothing about street
  spacing) and 1143 (`STRIP_HALF + 22` probe off the highway) read `STRIP_HALF` and the band:
  re-check; the 1143 probe point may now fall inside a deepened band, so it is moved to
  `STRIP_HALF + 22` measured from the profile's local offset or kept only on `extra = 0`
  stretches.
- `src/gen/streets/highway.test.ts` frontage tests (lines 365-381) assume `FRONTAGE_OFF`
  everywhere: they pass `seed` defaulted to 0 and assert `>= FRONTAGE_OFF - 2`; extend, do not
  edit, with T1.
- `src/gen/lots/index.test.ts` holds no strip ratchet; `src/gen/lots/layout.test.ts` strip
  parking tests (no programme in `ctxF`) are unchanged by construction (R10).

## 8. Out of scope

- Sunken highway stretches: no frontage, no strip blocks, no programme (R4).
- The normal blocks across the frontage road are not touched beyond losing depth (R6): no
  showpiece-across-the-road rule, no per-neighbour programme.
- Frontage road width, `STRIP_HALF` and the no-build strip, ramps, the number of frontage roads
  per side; a second service lane behind the lots; elevated-highway-specific looks; new
  building shapes (a canopy is a detail ring, not a shape); a stretch-length or `extra`
  setting in the UI.
- Whole-map re-roll compatibility: the profile changes every highway seed; there is no
  compatibility mode.

## 9. As built

Decisions the plan pinned while building, and what the re-roll moved.

- **Depth flag.** `LandmarkFlags.stripDepths` (one depth per piece, main piece first) is the plan's
  addition to §3; `stripProgramme` stores the programme that was laid (the effective one, after a
  fallback to the row), not the drawn one.
- **Lost strip blocks (Task 2).** Strip blocks vanished because their frontage polylines were
  simplified: `isStripBlock` resamples every 10 m and `localOffset` reads the profile per sample.
  Infill fixes (`c68700d`): the anchor sits on a non-highway ring edge, and the 95 % land rule.
- **Programme rules.** T4 share bound <= 50 % (two 50/50 picks); T5 corp bigbox 0.7; T7 widths come
  from `stripLots`' remainder merge (28-110 m, not 30-80); zone folding: tower in corp + commerce,
  yards in industrial + fringe (`SheetZone` has no entertainment, docks or slum); T8 apron-share
  denominator is the deep lots; the R14 hall comes from `fitShape` A1, not `buildLot(fitOver)`;
  strip bigbox `MIN_FIT` [40, 48]; the tower lot is laid front-first and the tower plinth is not
  modelled (ROADMAP); the dead `rear` draw stays so the stream stays aligned.
- **Frontage ends.** T13 exempts verges under 8 m; T14 covers frontage-related ends only
  (tolerance half width + 2); `joinFrontageEnds` joins within 12 m; the frontage reaches the
  window edge at a kinked exit (`EXTEND_N` 10, tangent from a 30 m chord).
- **Window exit.** On the extension and the last `EXIT_SLACK_N` (5) core samples at a window exit
  the proximity bound drops to `STRIP_HALF + FRONTAGE_WIDTH / 2` (plus the shared 2 m tolerance),
  not to nothing: a bent exit may sit nearer than its offset, never inside the no-build strip.
  Folded samples there are dropped from the line, not cut (seed 42 F2R).
- **Streams.** The programme pick uses `stream('strip-programme', block)`; the programme layouts
  (both passes) use their own `stream('strip-layout', block)`, so the coherence draw u2 and the
  first layout draws are independent. The mixed apron and the drive-in canopy are drawn in every
  pass, so pass 1 keeps pass 0's runs and depths.
- **Zeilen open ground.** A zeilen secondary piece no slab fits is open ground; if it is ever the
  largest piece the parking pass keeps it open (no pass-1 re-lay with the plan). Not reached on
  the five phase A seeds (probe: no zeilen block with an open-ground main piece).
- **Render.** An invisible `<path data-strip data-depths>` per strip block (interactive detail mode
  only) is the DOM hook the uicheck scene reads; the canopy scene runs on seed 10.
- **Re-roll (v14).** Every block id near and far moved on the highway seeds (P1 and S42 included),
  so uicheck scene ids and P1's "user blocks" were re-derived (P1: B4804 -> B0503, B4801 -> B1905).
- **Fixed on the way.** A podium whose corner cut left a triangle now falls back to the plain
  podium (triangles are A16 only, T10). Late fixes that also touch seeds far from the highway:
  the infill `carries` rule (`1f2168e`), the landmark ground ring mend (`d408680`), zeilen
  secondary pieces as slabs or open ground (`f06741d`), the emit `snapWindow`.
- **Pins moved.** Task 2: SPARSE S782 54 -> 58; VISIBLE S782 0.2567 -> 0.2596, S426 0.1743 ->
  0.2219, S2268 0.2243 -> 0.2278; ROWRES_SHARE P1 0.049 -> 0.0543, S42 0.0958 -> 0.125, S782 0.046
  -> 0.0617; CORP_SURF S782 0.0098 -> 0.0107; PARK_COUNT P1 22 -> 23; F24_COUNT P1 14 -> 15, S782
  46 -> 47, S2268 21 -> 20; OFFICEPARKS S42 4 -> 3, S782 10 -> 7. Task 8: ROWRES_SHARE P1 0.0543 ->
  0.072 (a 47 % rise over the pre-round 0.049, flagged).
- **Sheds median.** `S42 strip-block buildings read as sheds` measured a median long side of
  28.0 m over 35 buildings after Task 3, and 24.0 m after the layout-stream re-roll (final fix
  round: row 22 buildings at a median 30.0 m, mixed 12 at 20.5 m, yards 1). The bound is re-pinned
  to >= 24 m: the mixed programme's 15-45 m shop units are shorter by design (flagged).
- **Scenes.** The uicheck strip scenes were re-probed after the layout-stream re-roll in Chromium,
  not node: the two engines roll different lots on the same seed (seed 10: 12 831 vs 12 580
  buildings, on main's code too), so a node probe gives the wrong scene point.
- **Open at close (see the task report):** the phase A failures that sit on blocks far from the
  highway (S42 R61.8e stubs, S782 zeilen details, P1 and arcology-seed T34 network faults, S782
  B6003 clinic ground) are zeilen / landmark robustness cases the re-roll surfaced, not strip
  defects.
