# Highway strip rework — design

Status: draft for the user's review. Branch `spec/highway-strip`. Closes the ROADMAP item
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
  Frontage geometry is out of scope (§8), so **every programme must fit 8-18.5 m**.
- Piece length (longest side) median 115-126 m, max 350 m; 10-25 lots per piece (a 61-lot piece
  is a long curved run).
- Fabric drawn: 41 of 46 are `strip`; 5 are sparse-block-guard fallbacks (perimeter, rows,
  sheds). The `deep` draw (fit box >= 80 m: strip / sheds / bigbox) never fires on a strip piece.
- Neighbours across the frontage road (non-strip blocks with a side whose midpoint lies within 9 m
  of a frontage road): 59 / 40 / 31 pieces on seeds 42 / 3 / 23, fit depth median 77 / 62 / 53 m,
  >= 45 m deep: 49 / 29 / 19, >= 60 m: 45 / 22 / 13. **The showpiece (P5) therefore always goes
  across the frontage road**; the brief's "strip piece >= 45 m deep" branch is unreachable and is
  dropped.

Consequences for the numbers (changed from the coordinator's draft, which assumed depths to 30 m):
a front apron (12-18 m) plus a building (>= 8 m) needs >= 20 m: it does not fit. Aprons are
**side aprons** (a bay module beside the building, opening to the frontage road, as `stripPark`
already does). Deep bands are capped by the piece depth; every programme has a depth gate and
falls back to the row.

## 2. Programmes

A strip piece draws one programme; a block has one programme (its main piece; other pieces take
the row). Programmes: `row`, `mixed`, `yards`, `drivein` for strip pieces; `showpiece` for the
neighbour across the frontage road.

### Draw (R1-R4)

- R1. `ctx.programme?: StripProgramme` on `BlockCtx` (absent = row, today's code path
  untouched). Stored as `block.flags.stripProgramme` (§3).
- R2. Spatial coherence. For a strip block, `arc` = arc length along the highway polyline of
  the foot of the footprint centroid (`nearestT`), `side` = sign of the cross product of the
  highway tangent and (centroid - foot) (0 or 1). `cell = floor(arc / 250)`. The cell's
  programme: `mulberry32(hashSeed(seed, 'strip-programme', side, cell))` picks by R3. The block's
  own draw `stream('strip-programme', block)`: first `next() < 0.6` takes the cell's programme,
  else a fresh pick by R3 (second draw). 250 m is about two blocks (median piece 115-126 m), so
  neighbours share a programme more often than chance.
- R3. Weights (row / mixed / yards / drivein): default 30 / 25 / 20 / 25; industrial and docks
  20 / 20 / 40 / 20; corp 40 / 30 / 20 / 10. Zone = the block's district zone.
- R4. Gates, by the piece's fit depth `d` (the table's measure) and the plan: `mixed` needs
  d >= 12, `drivein` needs d >= 11, `yards` and `row` none. A programme that fails its gate
  becomes `row`; the flag stores the effective programme. Strip pieces are never empty: the
  existing fallbacks stay (`built()` check in `lay`: the strip layout, then the longest-side
  lots), and any programme that builds nothing re-lays as `row`.

### Programmes (R5-R12)

All lots come from `stripLots` on the piece's chosen sides (setback 7.5, unchanged); the
programme only changes its `StripParams`, draws on `stream('strip-programme', block)` re-seeded
per lay (pass 0 and pass 1 identical), and how a lot is built. Depth cannot exceed the piece
(`stripLots` already cuts a sliver at its own depth when 8 <= thin < D).

- R5. **Row**: `STRIP_PARAMS.strip` as today (depth 14-30 drawn from `ctx.rng.lots`, width 15-60
  wide-skewed, gap 2-6). No draw moves: seeds that draw `row` everywhere reproduce today's map.
- R6. **Mixed row**: params depth = min(18, d), width [15, 45] wide-skewed, gap 2-6. Lots are
  taken in runs of 1-3 (`int(1, 3)`) alternating deep and shallow, first kind drawn. A shallow
  lot is cut to its front `int(8, 10)` m with `band(fit, 'front', s)`; the remainder behind it
  (toward the highway) is a `yard` lot (`fillerOf('strip', zone, 'apron')`). A deep lot keeps the
  full depth. Result: a ragged back edge along the highway side.
- R7. **Mixed-row aprons**: only when `ctx.park?.form.kind === 'retail'` (pass 1; a deck, hidden
  or none form draws none, T2 of parking). One lot in four (`chance(0.25)`, never a corner lot,
  never a shallow one) gets a side apron by R11.
- R8. **Yards**: params depth = min(18, d), width [30, 80] (not skewed), gap [8, 20]; the gaps
  are `yard` lots (existing gap filler of `strip`). Each lot: `chance(0.4)` an open yard, else a
  shed lot.
  - open yard: lot kind `yard`, no building; `chance(0.5)` one shed at the back: A1 hall,
    width `int(10, 20)`, depth `min(8, lot depth - 2)` (none when that is < 6), flush with the
    back edge (`band(fit, 'back', ...)`), x at a drawn offset; the lot stays kind `yard`
    (`lotKind` keeps the filler below 85 % built). The A18 tooth lines (every 8 m) apply to a
    shed >= 14 m wide in industrial and docks zones.
  - shed lot: `buildLot(l, 'strip', ctx, ['A1', 'A3'] + ['A18' in industrial/docks])`, i.e.
    plain halls: the shed look.
- R9. **Drive-ins**: params depth = min(14, d) (a building is 10-14 m deep, d >= 11), width
  [40, 70], gap [4, 10]. Pass 0 (no plan): each lot builds one A1 15-30 m wide x 10-14 m deep
  with `buildLot(..., fitOver)` on a sub-box, the rest of the lot `yard`.
- R10. Drive-in aprons, pass 1 only (`form.kind === 'retail'`): every lot reserves a side apron
  by R11 (`at` start or end by `chance(0.5)`) and builds in the rest, as `stripPark` does
  (`band(fit, at, W).rest` must hold 15 x 10). Aprons spend `plan.area`: a lot whose apron
  would exceed the remaining budget is built without one (the first lot always gets its apron
  when it fits). A lot whose apron fails stays a plain building. Canopy: each lot with an apron
  box >= 14 m wide and >= 12 m deep draws `chance(1/3)` for a canopy: a 12 x 8 m ring (long
  side along the frontage), centred in the apron box, pushed to the building's `details`, and
  `canopy: true` on the `Bld`.
- R11. Side apron (new `sidePark`, modelled on `stripPark`): box W x len on the lot's fit box,
  W = 16 when `lot.w - 15 >= 16` else 11, len = min(floor(fit.d), floor(budget / W)) >= 11.
  `parkLot(subBox(...), edge facing away from the building, 'front', 'none', [b], rng, true)`
  (single bays allowed: 11 m is a single bay row); kept only when `onStreet(lot.poly, sides)` and
  `opensOnStreet` hold (the apron opens to the frontage road); `carve(l.poly, [lot], [b],
  fillerOf('strip', zone, 'interior'))` for the rest.
- R12. **Showpiece**, across the frontage road. Pre-pass over all blocks before the block loop
  (like `pool`): a candidate is a non-strip, non-mega, non-landmark, non-arcology, non-compound
  block whose largest piece has a side with chord >= 40 m whose midpoint lies <= 9 m from a
  frontage road (`frontage`, ids starting `FRONTAGE_ID_PREFIX`) and whose fit box on that side
  holds `MIN_FIT` of the showpiece fabric (bigbox 50 x 40, tower-park 50 x 50; in practice
  depth >= 45 m, 70 % of the neighbours). The side is the piece's **front**. Cap: bucket =
  (side of the highway as R2, `floor(arc / 300)` of the side midpoint). Per bucket,
  `mulberry32(hashSeed(seed, 'strip-showpiece', side, bucket))`: `chance(0.5)` opens the bucket,
  and the candidate with the lowest `hashSeed(seed, 'strip-showpiece', block.id)` wins. At most
  one showpiece per 300 m of highway per side. A winner draws fabric `tower-park` when its
  district zone is corp or entertainment, else `bigbox`, instead of its ordinary `chooseFabric`
  draw, with `ctx.front` = that side's chord: `layoutBase` takes it in place of the longest side
  (and of `frontSide(sides)`) so the parking lot lies toward the frontage road and the building
  behind. Tagged `flags.stripProgramme = 'showpiece'`. The sparse-block guard and the parking
  pass run unchanged (a block that falls back keeps the tag only if it keeps the fabric).

### Uses (R13)

- R13. `uses.ts`: `STRIP_USES` by programme, read when `block.flags.stripProgramme` is set (the
  popover names the programme's use): `row` as today (`USES.strip`: roadside store, motel,
  drive-in, filling station); `mixed`: roadside store, trade counter, tyre shop, motel; `yards`:
  scrap yard (open yard with a shed), plant hire, timber yard, workshop, storage (sheds);
  `drivein`: diner, motel, car wash, tyre shop, and with a canopy (`Building.canopy`) fuel
  station or drive-through. Picked by `mulberry32(hashSeed(0, 'use', b.id))` as today. `showpiece`
  keeps `USES[block.style]` (superstore, office tower, ...).

## 3. Data and types

- `LandmarkFlags` gains `stripProgramme: 'row' | 'mixed' | 'yards' | 'drivein' | 'showpiece'`
  (`block.flags`, set on every strip block and every showpiece neighbour; absent elsewhere).
- `BlockCtx` gains `programme?: StripProgramme` and `front?: [Pt, Pt]`. `Bld` gains `canopy?: true`;
  `Building` gains `canopy?: true` (copied by `emit`).
- New streams: `'strip-programme'` (R2-R4, R6-R11 draws) and `'strip-showpiece'` (R12), both
  `mulberry32(hashSeed(seed, name, ...key))`, never `ctx.rng.*`. Programmes other than `row`
  consume `ctx.rng.lots` only through `buildLot`'s shape draws, so later blocks' draws shift
  whenever a strip block leaves the row: whole seeds re-roll (§7).
- New code: `src/gen/lots/strip-programmes.ts` (draw R2-R4, `programmeParams`, run/depth cutting
  R6, yard/shed lots R8, `sidePark` R11, canopy R10, showpiece pre-pass R12), called from
  `layoutBase`'s strip branch when `ctx.programme` is set and from `index.ts` (draw + pre-pass).

## 4. Render

None new. Lots render by kind (`yard`, `building`, `parking` with stall ticks and aprons), details
(canopy ring) go into the existing `data-details` path. Exports are unchanged in mechanism.

## 5. Tests

Unit tests in `src/gen/lots/strip-programmes.test.ts` unless named; fixtures: `rectPoly(0, 0,
200, d)` pieces with `sidesOf(pc, [7.5, 5, 7.5, 7.5])` (edge 0 the front), `ctxF` as in
`layout.test.ts`, 40 seeds each.

- T1 (R2). Coherence: with 200 synthetic strip blocks on one polyline highway, blocks sharing a
  (side, cell) have the same programme in >= 55 % of pairs; blocks in different cells in <= 35 %
  (chance level about 26 %). The draw is deterministic: same seed, same programmes.
- T2 (R3/R4). 4000 draws: weights within 3 points of the table for the three zone rows; a
  piece d = 9 never yields `mixed` or `drivein`; d = 11.5 never `mixed`.
- T3 (R5). `programme` undefined or `row` gives the same lots as `layoutPiece(..., 'strip')`
  today (deep equality, 40 seeds); the existing strip tests in `layout.test.ts` pass unedited.
- T4 (R6). `rectPoly(0,0,200,18)`, 40 seeds: lots (non-filler) depths take two values bands: some
  8-10, some >= 14; every run of equal band has length 1-3 (except the last); each shallow lot
  has a `yard` lot behind it; gaps 2-6.
- T5 (R7). Mixed with form retail: <= 1 in 3 lots has an apron over 40 seeds x 8 lots (mean about
  0.25, within 0.15-0.35); form deck / hidden / none: zero `parking` lots; no lot overlaps
  (`pairOverlapMax <= 0.5`); every apron lot `onStreet`.
- T6 (R8). `rectPoly(0,0,300,14)`, 40 seeds: lot widths 30-80, gaps 8-20; share of open-yard lots
  (kind `yard`, no building or one shed <= 20 x 8) in 0.3-0.5, rest building lots whose
  footprint shape is A1/A3/A18; every shed on a yard lot touches the back edge, `w` 10-20.
- T7 (R9/R10). `rectPoly(0,0,240,14)` form retail, `plan.area` large: every lot has `parking` with
  stalls and one building 15-30 x 10-14 m; apron box 11 or 16 wide; the apron is beside the
  building (no overlap, `ringGap` 0) and opens on edge 0. With `plan.area` = 400: aprons <= 400
  / 25 stalls' area, the rest plain.
- T8 (R10). Over 40 seeds with a 16 x 13 apron: canopy ring 12 x 8 m inside the apron lot (every
  vertex `pointInRings` of the lot), `Bld.canopy` true; share of canopied lots in 0.2-0.45; none
  where the apron is 11 m wide.
- T9 (R12, in `src/gen/sector/buildings.test.ts`, seed 42 with the S42Q tags): every showpiece block
  has a side <= 9 m from a frontage road, fabric `tower-park` (corp, entertainment) or `bigbox`;
  per (side, 300 m bucket) at most one; the buckets with a showpiece are 30-70 % of the buckets
  that have a candidate; its parking lot (if any) touches that side; seeds 42, 3 and 23 each
  have >= 1 showpiece.
- T10 (R13, `uses.test.ts`). A drive-in building with `canopy` names `fuel station` or
  `drive-through`; without, one of diner / motel / car wash / tyre shop; a yards shed an element
  of the yards list; `row` as before.
- T11 (sector, seeds 42, 3, 23, `buildings.test.ts`): strip blocks carry a programme flag; >= 3
  distinct programmes appear per seed; every strip, sheds and bigbox block >= 3000 m2 is still
  built (existing never-empty test T-never, extended to all three seeds); no lot touches a road
  strip (existing test); no new overlaps (existing `FACE_LAP`).
- T12 (R2). Coherence on the real seeds: over seeds 42, 3, 23, the share of consecutive strip
  blocks on one side (by arc order) sharing a programme >= 0.5.

## 6. uicheck

One new scene `highway-strip` in `tools/uicheck/check.mjs` (once per branch before the merge
ask, and once now that the scene is written; CLAUDE.md cadence): S42Q (`seed=42&tags=coastal,
medium,dense,fringe,lively,mixed,river,arcology&pack=generic&theme=print`), `zoomShot` 300 m on
the strip run of B1509 / B1904 / B0813 (strip blocks at about (941, 1986), (3155, 2081), (3170,
2028) before the round). The implementer fixes the final point with `tools/uicheck/probe.mts`:
the first of those where all three hold; the scene comment names the block ids. Asserts, within
the window: `svg path[data-lots="yard"]` has a ring along the highway (a yard lot of a yards or
mixed programme); `svg path[data-truck-aprons]` or a `parking` lot with stall ticks next to a
strip building; a detail ring of 12 x 8 m (a canopy: ringD of five vertices, 12 x 8 within
0.5 m) in `svg path[data-details]`. Then screenshot `highway-strip.png`; read it: mixed depths
and yard gaps visible, not one row. A popover click on a canopy building asserts the first
line matches `/fuel station|drive-through/i`.

## 7. Pins

Strip blocks leave the row, which shifts `ctx.rng.lots` and the parking streams: all re-rolling
ratchets move. Re-pin them in the same commit and report after (feedback: ratchets re-pin,
report after; flag only significant rises):

- `src/gen/sector/buildings.test.ts`: `MIN_LOTS` (parked-lot lower bounds; rises: aprons),
  `VISIBLE` (visible share), `SIMPLIFIED_NEAR`, `FACE_LAP` (stays 0: a rise is a bug), `SPARSE`
  (counts of sparse-guard blocks).
- `src/gen/sector/buildings.test.ts` "S42 strip-block buildings read as sheds: median long side
  >= 28 m": drive-ins (15-30 m) and mixed rows lower it. Re-pin to the measured value (about 24
  m); the intent, strip halls longer than they are deep, stays. This is the one rule edit.
- `src/gen/lots/index.test.ts` and `src/gen/sector/generate.test.ts` hold no strip ratchet (grep
  `strip` / `STRIP_HALF` finds only the frontage geometry checks, unchanged).
- `src/gen/lots/layout.test.ts` strip parking tests (`ctxF` without a programme): unchanged by
  construction (R1).

## 8. Out of scope

- Frontage road geometry and its offset (`FRONTAGE_OFF`, `STRIP_HALF`): the 18.5 m band is a
  given. A deeper strip (a wider band, front aprons of 12-18 m, 22-30 m deep lots, a showpiece
  inside the strip) needs a wider band: ROADMAP.
- Sunken highway stretches: no strip blocks there (`isStripBlock`), so no programme.
- Service roads inside the strip (the user's "service roads"): the frontage road is the service
  road; a second lane behind the lots is out.
- Elevated-highway-specific looks, a programme per zone beyond the weights of R3, new building
  shapes (a canopy is a detail ring, not a shape).
