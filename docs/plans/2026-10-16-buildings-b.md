# Buildings Phase B (Grounds and Landmarks) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Arcologies own a round, square or district ground with annexes, the `podium` fabric fills its block, 22 civic landmarks (church to droneport) sit on their own grounds with names and POIs, and a click on any of them says what it is.

**Architecture:** Ground type, access and the square shift are drawn in `src/gen/landmarks/place.ts`; the district claim (blocks merged, streets removed) is a new `src/gen/landmarks/grounds.ts` called in `generateSector` between `toBlocks` and `markWetSpans`; ground contents (annexes, plaza, green, walkways) are `src/gen/lots/arcology.ts`. Landmarks are data (`src/gen/lots/landmark-table.ts`: table + one contents function per kind in a local ground frame) plus a site picker (`src/gen/lots/landmark-sites.ts`) that `fillLots` runs before its block loop; landmark blocks become style `landmark`. Names, POIs and the click popover hang off `SectorModel.landmarks`.

**Tech Stack:** TypeScript, vitest, clipper2-js via `src/gen/clip.ts`, Playwright uicheck (`tools/uicheck/check.mjs`).

**Spec:** `docs/specs/2026-10-15-buildings-design.md` §4 (R35–R46), §5 "Phase B" (T18–T22, uicheck B), §6. §3.11 "As built (phase A)" describes the code this plan starts from. House style: `docs/plans/2026-10-15-buildings-a.md`.

## Global Constraints

- Branch `spec/buildings-b` (HEAD ef745f5 = main with parking v1 and v2 merged in); spec edits and implementation land here; no PR, no push.
- Parking v2 is in: every landmark and arcology ground lot comes from `layoutParking(area, front, stream, opts?)` (`src/gen/lots/parking.ts`), areas and `front` edges per spec R48; no drawn parking rectangles (Tasks 1–10 read "parking 90 × 40" and similar through R48).
- Metric only (m, m², ha). No imperial units anywhere.
- No `process.env` (or any Node-only global) in `src/`, not even uncommitted.
- Math at German Realschule level: distances, angles, chances, weights, dot/cross products. No linear algebra beyond dot/cross, no calculus.
- All randomness through seeded streams: per block `stream(name, block)` = `mulberry32(hashSeed(params.seed, name, block.id))`, per sector or landmark `mulberry32(hashSeed(...))`. Never `Math.random`. New streams: `('landmarks', 'ground')`, `'arcology-annex'` (per arcology id), `'landmark-grounds'` (sector), `'landmark-contents'` (per block); the podium variant draws on the block's existing `'fabric'` stream.
- Every loop that places, retries or clips must provably terminate: fixed try counts (40 per box), fixed walks (≤ 3 steps), loops over finite arrays only; no `while` on a clipper result. Clipping goes through `src/gen/clip.ts` (it wraps the clipper2-js `getIntersectPoint` fix).
- `GENERATOR_VERSION` 12 → 13 in Task 11 (parking v2 shipped 12). Re-pins in Task 11 carry the comment `// buildings re-roll (v13): old -> new`.
- Spec amendment 2026-10-20: R35 weights are now round 30 / square 25 / district 20 / park 25 (Task 1's T18 numbers follow the spec, not the old 40/35/25); new rules R47–R60 and tests T23–T33. **Tasks for §4.5/§4.6 (and the C4 park ground, R47, and the `officepark` fabric, R60) are written after the user's sheet pick** on `temp/sheet/zeilen.html`; the tasks below are not rewritten.
- Ratchets in `src/gen/sector/buildings.test.ts` only tighten. A ratchet that would rise is reported with old/new values and left red for the user, never raised. A test dodge is never a fix.
- Vitest: one process at a time, always `npx vitest run --dir <dir> -t '<name>'` (never a bare file path: `temp/` holds copies; never the full suite inside Tasks 1–10). Kill stale `vite-node` by PID, never `pkill -f`. Never `git stash`.
- `npx tsc -b --noEmit` clean before every commit. Conventional Commits, no `Co-Authored-By` / "Generated with" lines (check `git log -1 --format=%B`).
- Implementers do not run uicheck; the controller runs `PORT=4174 tools/uicheck/run.sh` once for the branch and opens every new shot. A task that adds a scene writes it in `check.mjs` with coordinates measured by a scratch script in `temp/buildings/` (gitignored). All scene maps are 4 km (`zoomShot` assumes 4000 m).
- Perf is not a gate.
- Road, block and district tests may move only on sectors with an arcology (R35 changes access and ring shape, R38 removes streets); a move elsewhere is a bug in this branch.
- Reference seeds as in `buildings.test.ts`: S42, S782, S426, S2268 (`SEEDS`).

Decisions this plan pins (the spec leaves them open):
- **Access stream alignment:** the access stream draws for every arcology exactly as today (access, then ring shape if the drawn access is `ring`, then side if `half`/`boulevard`); a `square` ground then overrides to `ring` / `square` / no side, a `district` ground to `embedded` / no ring shape / no side. Round with `ring` maps the ring-shape draw to `circle` (< 0.5) or `octagon`. The `(design, access)` walk and its `used` set apply to round grounds only.
- **Square shift:** side `s = groundRng.chance(0.5) ? 1 : -1`, drawn right after that arcology's ground draw, square only. `Arcology.towerAt = center + s * min(0.25 r, 30) * (cos angle, sin angle)`; `center` stays the ground and ring centre; `footprint` is the design at `towerAt`.
- **Tower circle:** centre `towerAt`, radius = the largest distance from `towerAt` to a `footprint` vertex.
- **Annex sizes (m, 2 m grid):** A11 side `2 * int(9, 15)`; A3 `w = 2 * int(15, 30)`, `d = max(10, 2 * round(w * (0.15 + 0.25 u) / 2))`; A21 `w = 2 * int(15, 25)`, `d = max(18, 2 * round(w * (0.45 + 0.30 u) / 2))`; A22 `w = 2 * int(25, 40)`, `d = max(18, 2 * round(w * (0.25 + 0.20 u) / 2))`. Long side along the frame x. Weights by rarity: A11 1, A3 0.35, A21 0.08, A22 0.08.
- **Square annexes (C2):** 1–2, area = the ground square, frame angle = `angle`, margin 6, apart 10, ≥ 10 m from the tower circle, the whole box in the half of the ground opposite the shift.
- **District ground (C3):** the face = the `District` whose `poly` holds the centre; claimed = its blocks with centroid ≤ r + 200 m from the centre; ground = largest outer ring of their union; only blocks whose centroid lies in that ring are claimed. The merged block keeps the id of the claimed block holding the centre (else the first claimed) and its array position, `style: 'arcology'`, `flags.arcology`. No claimed block → the arcology becomes `round` (embedded, octagon plaza). The octagon r + 40 stays the obstacle during tracing; `plaza` becomes the ground after the claim.
- **District contents:** "≥ 6 m inside the edge" is measured from the ground's R2 buildable (the ground ring's street edges are centrelines); annexes 3–6, margin 6, apart 20, ≥ 20 m from the tower circle, frame angle = `longestEdgeAngle(ground)`. Plaza = main piece ∩ 24-gon of radius r + 60 round `center`; walkways = 4 m wide rectangles from `center` to each annex centroid, minus plaza and annexes; green = the rest; other buildable pieces green. Every annex is its own lot (kind `building`, poly = footprint) cut out of the others.
- **Landmark sites:** a block's ground goes in its largest buildable piece; fit box on the piece's longest side chord (as whole-block fabrics); ground first number along the chord, second inward; else rotated 90°; centred. `Landmark.center` = ground centre, `angle` = ground x axis.
- **Landmark lots:** ground lot (kind = the kind's filler) = ground − sub-lots; sub-lots in table order = (sub ∩ ground) − buildings − earlier sub-lots (so a building may reach into a forecourt); a sub whose kind equals the filler is skipped; rest of every piece = `yard`. All landmark buildings sit in the ground lot. Elements < 60 m² move to `Landmark.details`.
- **Detail split:** roof marks (dome, pitch, inner rings) are `Building.details`; ground marks (fences, walls, paths, pads, trees, wheel, star, chimney, minaret, courtyard wall, base ring, guard hut) are `Landmark.details`; both render in the R32 details path.
- **Annex use names (R46 "corp column"):** A11 `office tower`, A3 `office block`, A21 `conference hall`, A22 `atrium hall`.
- **POI exclusion:** lottery candidates exclude buildings with shape `F1`–`F23` except `F14` (a landmark block holds no others) and, as today, buildings in an arcology `plaza` (now the ground).

## Review Focus

1. A district arcology whose face holds no block within r + 200 m (drowned, at the window edge) must fall back to a round ground, not crash or leave an empty ground: Task 3 test `a district ground with no block in reach falls back to round`.
2. A landmark block split into two buildable pieces (a river, a road strip) keeps the ground in the larger piece and lots the rest as yard without overlaps: Task 5 test `a two-piece block keeps the ground in the larger piece`.
3. A small sector with no block big enough for any ground gives zero landmarks and no error: Task 5 test `no eligible block gives no landmark`.
4. A block-form podium on an L-shaped piece must stay one A19 with every tower inside it, or fall back to the box: Task 4 test `an L-shaped piece gives one podium with towers inside`.
5. Square annexes near the rounded corners of the K ring stay inside both the ground and the ring block: Task 2 test `square annexes sit in the far band` (asserts both rings).

---

### Task 1: arcology ground draw, square ground and ring (R35–R37)

**Files:**
- Modify: `src/gen/types.ts` (`ArcologyGround`, `Arcology.ground`, `Arcology.towerAt`), `src/gen/landmarks/place.ts`, `src/render/landmarks.ts` (design drawn at `towerAt`), every `Arcology` literal in tests (tsc lists them)
- Test: `src/gen/landmarks/place.test.ts`

**Interfaces:**
- Produces: `export type ArcologyGround = 'round' | 'square' | 'district'`; `Arcology` gains `ground: ArcologyGround; towerAt: Pt`. `plaza`: round → `octagon(center, r + 40, angle)`; square → the 4-point square of half side r + 40 rotated by `angle`, counter-clockwise; district → the octagon (replaced in Task 3). `ringRoad` square: half side r + 60, corner radius 30 (was 0.3 r).

- [ ] **Step 1: Write the failing tests** (`describe('arcology grounds')`)

```ts
it('ground types', () => {                                        // T18
  const n = { round: 0, square: 0, district: 0 }
  for (let seed = 1; seed <= 200; seed++) {
    const as = run(mk({ seed, arcology: true })).out.arcologies
    const pairs = as.map((a) => `${a.design}/${a.ground}`); expect(new Set(pairs).size, `seed ${seed}`).toBe(pairs.length)
    for (const a of as) n[a.ground]++
  }
  const t = n.round + n.square + n.district
  expect(Math.abs(n.round / t - 0.40)).toBeLessThanOrEqual(0.06); expect(Math.abs(n.square / t - 0.35)).toBeLessThanOrEqual(0.06); expect(Math.abs(n.district / t - 0.25)).toBeLessThanOrEqual(0.06)
}, 1_800_000)
it('access follows the ground', () => {
  for (let seed = 1; seed <= 60; seed++) for (const a of run(mk({ seed, arcology: true })).out.arcologies) {
    if (a.ground === 'square') { expect(a.access).toBe('ring'); expect(a.ringShape).toBe('square'); expect(a.side).toBeUndefined()
      const sh = Math.min(0.25 * a.radius, 30), dx = a.towerAt.x - a.center.x, dy = a.towerAt.y - a.center.y
      expect(Math.abs(Math.abs(dx * Math.cos(a.angle) + dy * Math.sin(a.angle)) - sh)).toBeLessThan(0.01); expect(Math.abs(-dx * Math.sin(a.angle) + dy * Math.cos(a.angle))).toBeLessThan(0.01)
      expect(a.plaza).toHaveLength(4); for (const p of a.plaza) expect(Math.abs(d(p, a.center) - (a.radius + 40) * Math.SQRT2)).toBeLessThan(0.01) }
    else { expect(a.towerAt).toEqual(a.center) }
    if (a.ground === 'district') { expect(a.access).toBe('embedded'); expect(a.ringShape).toBeUndefined() }
    if (a.ground === 'round' && a.access === 'ring') expect(['circle', 'octagon']).toContain(a.ringShape)
  }
}, 1_800_000)
it('square ring has 30 m corners and holds the ground', () => {
  const a = { ...someSquareArcology }                            // from the seeds above: first with ground 'square'
  const ring = ringRoad(a)!.points, r = a.radius
  expect(Math.max(...ring.map((p) => d(p, a.center)))).toBeCloseTo((r + 30) * Math.SQRT2 + 30, 1)
  for (const p of a.plaza) expect(pointInRings(p, [ring])).toBe(true)
})
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/landmarks -t 'arcology grounds'`. Expected: FAIL (`ground` undefined).
- [ ] **Step 3: Implement** in `place.ts`: `groundRng = mulberry32(hashSeed(params.seed, 'landmarks', 'ground'))`; per arcology in order: `u = groundRng.next()`, `k = u < 0.4 ? 0 : u < 0.75 ? 1 : 2` over `['round', 'square', 'district']`, walk `k = (k + 1) % 3` while `${design}/${GROUNDS[k]}` is used (≤ 3 steps), then the square side draw; access per the pinned alignment; `towerAt`, `plaza`, footprint per Interfaces; `ringRoad` corner radius 30. `renderLandmarks` calls `designShape(a.design, a.towerAt, …)`.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/landmarks -t 'placeLandmarks'`. Expected: PASS (no pin in `place.test.ts` should move).
- [ ] **Step 5: Commit** `feat: arcologies draw a round, square or district ground`

### Task 2: square ground annexes, ground edges build a front (R37, R39, T20, T22)

**Files:**
- Create: `src/gen/lots/arcology.ts`, `src/gen/lots/arcology.test.ts`
- Modify: `src/gen/lots/shapes.ts` (`placeBoxes` gains `ok`), `src/gen/lots/index.ts` (ring branch, R39 rule), `src/gen/sector/generate.test.ts` (T22), `src/gen/sector/buildings.test.ts` (new `describe('buildings phase B')`, T20), `tools/uicheck/check.mjs`

**Interfaces:**
- Consumes: `Arcology.ground`, `towerAt`, `plaza` (Task 1); `fitShape`, `placeBoxes`; `LotOut`, `Bld` (layout.ts).
- Produces:
  - `placeBoxes(base, n, size, margin, apart, rng, ok?: (x: number, y: number, w: number, d: number) => boolean)` (extra acceptance test per candidate; existing callers unchanged)
  - `export const ANNEX_SIZE: Record<'A3' | 'A11' | 'A21' | 'A22', (rng: Rng) => [number, number]>` (pinned sizes)
  - `export function towerCircle(a: Arcology): { c: Pt; r: number }`
  - `export function placeAnnexes(area: Pt[], angle: number, tower: { c: Pt; r: number }, n: number, ids: ReadonlyArray<readonly [string, number]>, o: { margin: number; apart: number; towerGap: number; far?: Pt }, rng: Rng): Bld[]` (`area` rotated by −angle into its frame, `placeBoxes` with `ok` = tower gap (distance from `tower.c` to the box ≥ r + towerGap) and, with `far` (unit vector toward the shift), every box corner `c` with `dot(c − centre of area, far) ≤ 0`; shape id drawn per try by weight; footprint `fitShape(id, box)`)
  - `export function squareGroundLots(a: Arcology, footprint: Pt[], rng: Rng): LotOut[]` (annex lots + one `plaza` lot = footprint − annexes)
  - `index.ts`: ring branch calls `squareGroundLots(arc, block.footprint, mulberry32(hashSeed(params.seed, 'arcology-annex', arc.id)))` when `arc.ground === 'square'` (style stays `plaza`); R39: a piece with an edge setback equal to `SETBACK.ground` turns a whole-block fabric (or `terrace`) into `perimeter`, for every block (generalises today's `home && rim` rule; `!strip && !forceStyle` kept).

- [ ] **Step 1: Write the failing tests**

`arcology.test.ts` (synthetic square arcology: radius 120, angle 0.3, centre (500, 500), `towerAt` shifted +30 along the angle, ring block = `ringRoad(a)!.points`):
```ts
it('square annexes sit in the far band', () => {
  for (let s = 0; s < 50; s++) {
    const out = squareGroundLots(arc, ringBlock, mulberry32(s)), annex = out.flatMap((l) => l.buildings), t = towerCircle(arc)
    expect(annex.length).toBeGreaterThanOrEqual(1); expect(annex.length).toBeLessThanOrEqual(2)
    for (const b of annex) {
      expect(['A3', 'A11']).toContain(b.shape)
      for (const p of b.footprint) {
        expect(insideOrOn(p, arc.plaza, 0.05)).toBe(true); expect(insideOrOn(p, ringBlock, 0.05)).toBe(true)
        expect(distToRing(p, arc.plaza)).toBeGreaterThanOrEqual(6 - 0.05); expect(dist(p, t.c)).toBeGreaterThanOrEqual(t.r + 10 - 0.05)
        expect((p.x - arc.center.x) * Math.cos(arc.angle) + (p.y - arc.center.y) * Math.sin(arc.angle)).toBeLessThanOrEqual(0.05)
      }
    }
    expect(pairOverlapMax(out.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
    for (const l of out.filter((x) => x.buildings.length)) expect(l.kind).toBe('building')
  }
})
it('placeBoxes honours ok', () => { expect(placeBoxes(rectPoly(0, 0, 100, 100), 3, () => [10, 10], 0, 2, mulberry32(1), (x) => x >= 50).every(([x]) => x >= 50)).toBe(true) })
```
`index.test.ts`:
```ts
it('a block cut by an arcology ground takes perimeter, not a whole-block fabric', () => {
  for (let seed = 1; seed <= 20; seed++) {   // corp district, a 300 × 200 block whose east part an embedded round plaza (octagon r 160) covers
    const st = fillLots([corpDistrict], [blockBeside], { ...base, seed }, dryTerrain, [], { arcologies: [embeddedRound], megablocks: [] }).blocks[0].style
    expect(['zeilen', 'tower-park', 'podium', 'bigbox', 'sheds', 'plaza', 'garage', 'blockfill', 'terrace']).not.toContain(st)
  }
})
```
`buildings.test.ts` (`describe('buildings phase B')` → `describe.each(SEEDS)`, `GROUND_NEAR: Record<number, number>` all 0 to start):
```ts
it('ground edge', () => {                                          // T20
  const near: string[] = [], tri: string[] = []
  for (const a of m.arcologies.filter((x) => x.ground !== 'district')) for (const b of m.buildings) {
    if (b.footprint.some((p) => pointInRings(p, [a.plaza]))) continue
    const dmin = Math.min(...b.footprint.map((p) => distToPolyline(p, [...a.plaza, a.plaza[0]])))
    if (dmin < 5.5) near.push(`${b.id}/${a.id} ${dmin.toFixed(1)} m`); if (b.footprint.length === 3 && dmin < 50) tri.push(b.id)
  }
  none('3-vertex footprints within 50 m of a ground', tri); expect(near.length, near.slice(0, 6).join(', ')).toBeLessThanOrEqual(GROUND_NEAR[params.seed])
})
```
`generate.test.ts` T22: both loops of `non-ring arcology blocks keep lots outside the plaza` filter `a.ground === 'round'` (comment: `// phase B: square and district grounds hold annexes (R37, R38); the rule holds for round grounds (T22)`).
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'far band|honours ok|cut by an arcology ground'`. Expected: FAIL.
- [ ] **Step 3: Implement** `arcology.ts`, the `placeBoxes` parameter and the two `index.ts` changes.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/sector -t 'buildings phase B'`, then `npx vitest run --dir src/gen/sector -t 'keep lots outside the plaza'`. Expected: PASS. If `ground edge` finds buildings within 5.5 m (phase A's R22 outset fallback 6 → 4 → 2 → 0 m allows 2 m), pin `GROUND_NEAR` at the measured count with `// measured: R22 outset fallback (phase A ruling) vs T20 5.5 m` and report it; triangles must be 0.
- [ ] **Step 5: Add uicheck scenes** `arcology-round` and `arcology-square` (`zoomShot(url, x, y, 600, name)`, the arcology centre, 4 km seeds with the arcology tag found by `temp/buildings/scenes-b.mts`; comment names seed, arcology id, ground, access).
- [ ] **Step 6: Commit** `feat: square arcology grounds hold annexes; ground edges get a built front`

### Task 3: district grounds (R38, T19)

**Files:**
- Create: `src/gen/landmarks/grounds.ts`, `src/gen/landmarks/grounds.test.ts`
- Modify: `src/gen/types.ts` (`BlockStyle` gains `'arcology'`), `src/gen/sector/generate.ts`, `src/gen/lots/arcology.ts` (+ test), `src/gen/lots/index.ts`, `src/gen/lots/uses.ts` + `uses.test.ts` (`arcology: { _: ['arcology annex'] }`, STYLES list), `src/gen/sector/buildings.test.ts`, `tools/uicheck/check.mjs`

**Interfaces:**
- Consumes: `placeAnnexes`, `towerCircle`, `ANNEX_SIZE` (Task 2); `clipSegmentToRing`, `longestEdgeAngle` (streets/lots.ts); `clip.union/intersection/difference`; `simpleParts`.
- Produces:
  - `export function claimDistrictGround(a: Arcology, blocks: Block[], districts: District[], streets: Road[]): { arcology: Arcology; blocks: Block[]; streets: Road[] }` (pinned claim; streets with ≥ 50 % of their length inside the ground removed; crossing streets keep their outside runs, split exactly at the ground edge, ids `<id>-g<k>`, runs < 30 m dropped; no claimed block → `{ ...a, ground: 'round' }` and inputs unchanged)
  - `generateSector`: after `rawBlocks`, fold `claimDistrictGround` over the `district` arcologies with `[...minor, ...infillKept]`; the results feed `markWetSpans`, `fillLots` and the model.
  - `export function districtGroundLots(a: Arcology, ground: Pt[], pieces: Pt[][], rng: Rng): LotOut[]` (pinned contents; annex ids `[['A11', 1], ['A3', 0.35], ['A21', 0.08], ['A22', 0.08]]`, n = `rng.int(3, 6)`)
  - `index.ts`: a block with `style === 'arcology'` input is forced first: pieces = `buildable` of its R1-simplified footprint (no R22 cut), `districtGroundLots(arc, block.footprint, pieces, mulberry32(hashSeed(params.seed, 'arcology-annex', arc.id)))`, output style `arcology`; the R22 `plazas` list skips `ground === 'district'`.

- [ ] **Step 1: Write the failing tests**

`grounds.test.ts` (a 5 × 5 grid of 100 m blocks with 9 m streets between them in one 600 × 600 m district; arcology r 100 at the grid centre):
```ts
it('a district ground claims the blocks in reach', () => {
  const r = claimDistrictGround(arc, blocks, [district], streets)
  expect(r.arcology.ground).toBe('district'); expect(r.blocks.filter((b) => b.style === 'arcology')).toHaveLength(1)
  const g = r.blocks.find((b) => b.style === 'arcology')!
  expect(g.footprint).toEqual(r.arcology.plaza); expect(pointInRings(arc.center, [g.footprint])).toBe(true)
  expect(r.blocks.length).toBe(blocks.length - claimedCount + 1)  // claimedCount = blocks with centroid within 300 m
  for (const s of r.streets) for (const p of s.points) if (pointInRings(p, [g.footprint])) expect(distToRing(p, g.footprint)).toBeLessThanOrEqual(1)   // T19
  for (const s of r.streets) expect(polylineLength(s.points)).toBeGreaterThanOrEqual(30)
})
it('a district ground with no block in reach falls back to round', () => {
  const r = claimDistrictGround({ ...arc, center: { x: 5000, y: 5000 } }, blocks, [district], streets)
  expect(r.arcology.ground).toBe('round'); expect(r.blocks).toBe(blocks); expect(r.streets).toBe(streets)
})
```
`arcology.test.ts`:
```ts
it('district ground holds 3-6 annexes, plaza within r + 60, green beyond', () => {
  const ground = rectPoly(0, 0, 800, 700), pieces = [insetRing(ground, 7.5)!]   // arcology r 120 at (400, 350)
  for (let s = 0; s < 30; s++) {
    const out = districtGroundLots(arc, ground, pieces, mulberry32(s)), annex = out.flatMap((l) => l.buildings), t = towerCircle(arc)
    expect(annex.length).toBeGreaterThanOrEqual(3); expect(annex.length).toBeLessThanOrEqual(6)
    for (const b of annex) { expect(['A3', 'A11', 'A21', 'A22']).toContain(b.shape)
      for (const p of b.footprint) { expect(distToRing(p, pieces[0])).toBeGreaterThanOrEqual(6 - 0.05); expect(insideOrOn(p, pieces[0], 0)).toBe(true); expect(dist(p, t.c)).toBeGreaterThanOrEqual(t.r + 20 - 0.05) } }
    for (let i = 0; i < annex.length; i++) for (let j = i + 1; j < annex.length; j++) expect(polyDist(annex[i].footprint, annex[j].footprint)).toBeGreaterThanOrEqual(20 - 0.05)
    expect(pairOverlapMax(out.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
    expect(Math.abs(out.reduce((a, l) => a + Math.abs(ringArea(l.poly)), 0) - Math.abs(ringArea(pieces[0])))).toBeLessThan(1)
    expect(out.some((l) => l.kind === 'green')).toBe(true)
  }
})
```
(`polyDist` = smallest vertex-to-ring distance either way, a local helper.) `buildings.test.ts`: `const C3: SectorParams = tagged([...], <seed>, 4)` — the first 4 km seed with the S42 tags whose model has a `district` arcology (found by the scratch script, comment names it); `it('district ground')` (T19): no street point inside the ground farther than 1 m from its edge, every building of that block inside the ground (0.05 m), ≥ 3 of them. Restrict `arcologies without a ring road mostly get open grounds` to `a.ground === 'round'`.
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/landmarks -t 'district ground'`, then `npx vitest run --dir src/gen/lots -t 'district ground holds'`. Expected: FAIL.
- [ ] **Step 3: Implement** `grounds.ts`, `districtGroundLots`, the `generate.ts` fold and the `index.ts` branch.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/lots -t 'use'`, then `npx vitest run --dir src/gen/sector -t 'district ground|open grounds|is deterministic'`. Expected: PASS.
- [ ] **Step 5: Add uicheck scene** `arcology-district` (`zoomShot(C3 url, centre, 800, 'arcology-district')`).
- [ ] **Step 6: Commit** `feat: district arcology grounds claim their blocks and streets`

### Task 4: podium follows the block form (R45)

**Files:**
- Modify: `src/gen/lots/layout.ts` (`BlockCtx.rng.fabric?`, `podium` case), `src/gen/lots/setback.ts` (gains `simplifyR1`, moved from `index.ts`'s private `simplified`), `src/gen/lots/index.ts` (passes `fabric: fabricRng` in `ctx.rng`; imports `simplifyR1`), `src/gen/lots/layout.test.ts`, `tools/uicheck/check.mjs`

**Interfaces:**
- Produces: `BlockCtx.rng.fabric?: Rng` (absent → the `box` variant, so existing unit tests keep the box); `export function simplifyR1(fp: Pt[]): Pt[]`. `podium`: `variant = ctx.rng.fabric?.chance(0.8) ? 'blockform' : 'box'`; blockform footprint = `simplifyR1(insetOrLargest(piece, 2))`; falls back to `box` when the fit box exceeds 120 m on a side, the area exceeds 20 000 m², the footprint fails `accepted()`, or no tower is placed. Towers: n = clamp(round(area / 4000), 1, 3), per try kind `['A11', 'A12', 'A13'][rng.shapes.int(0, 2)]`, side `rng.shapes.int(20, 30)` (A13 depth round(0.65 side)), `placeBoxes(podium in the fit-box frame, n, size, 4, 6, ctx.rng.shapes)`, tower ring = `fitShape(kind, box)`; one `A19` building, towers as `details`; filler as phase A.

- [ ] **Step 1: Write the failing tests**

```ts
const withFabric = (s: number, zone: SheetZone): BlockCtx => ({ ...ctx(s, zone), rng: { ...ctx(s, zone).rng, fabric: mulberry32(s + 5000) } })
it('podium follows the block form', () => {
  const pc = rectPoly(0, 0, 100, 80), inner = insetRing(pc, 2)!, area = Math.abs(ringArea(inner)) // 96 × 76: 2 towers
  let form = 0
  for (let s = 0; s < 200; s++) {
    const b = layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'podium', withFabric(s, 'corp'))[0].buildings[0]
    expect(b.shape).toBe('A19')
    if (Math.abs(ringArea(b.footprint)) < 0.95 * area) continue
    form++; expect(insideRing(b.footprint, pc, 0.05)).toBe(true)
    expect(b.details!.length).toBeGreaterThanOrEqual(1); expect(b.details!.length).toBeLessThanOrEqual(2)
    for (const t of b.details!) for (const p of t) expect(distToRing(p, b.footprint)).toBeGreaterThanOrEqual(4 - 0.05)
  }
  expect(Math.abs(form / 200 - 0.8)).toBeLessThanOrEqual(0.06)
})
it('a piece over 120 m or 2 ha takes the box podium', () => {
  const pc = rectPoly(0, 0, 200, 150)
  for (let s = 0; s < 50; s++) { const x = boxOf(layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'podium', withFabric(s, 'corp'))[0].buildings[0].footprint); expect(Math.max(x.x1 - x.x0, x.y1 - x.y0)).toBeLessThanOrEqual(90 + 0.05) }
})
it('an L-shaped piece gives one podium with towers inside', () => {
  const L = lShape(110, 110, 50)
  for (let s = 0; s < 50; s++) { const out = layoutPiece(L, sidesOf(L, L.map(() => 7.5)), 'podium', withFabric(s, 'corp')); const bs = out.flatMap((l) => l.buildings)
    expect(bs).toHaveLength(1); expect(insideRing(bs[0].footprint, L, 0.05)).toBe(true); for (const t of bs[0].details!) expect(insideRing(t, bs[0].footprint, 0.05)).toBe(true) }
})
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'block form|takes the box podium|L-shaped piece'`. Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/lots -t 'podium|every fabric keeps|forceStyle drives'`. Expected: PASS.
- [ ] **Step 5: Re-pin uicheck scene** `podium` to a block-form podium block (S42 if it has one, else the first 4 km seed with the S42 tags; comment says "block form").
- [ ] **Step 6: Commit** `feat: podiums fill their block (block-form variant)`

### Task 5: landmark model, sites and lots (R40–R43), watertower as the pilot kind

**Files:**
- Create: `src/gen/lots/landmark-table.ts`, `src/gen/lots/landmark-table.test.ts`, `src/gen/lots/landmark-sites.ts`, `src/gen/lots/landmark-sites.test.ts`
- Modify: `src/gen/types.ts`, `src/gen/lots/index.ts`, `src/gen/sector/generate.ts`, `src/gen/lots/shapes.ts` (`CURVED_OR_SLANTED` gains `F1`–`F23`), `src/gen/lots/uses.ts` + `uses.test.ts` (`landmark: { _: ['landmark'] }`), every `SectorModel` literal in tests (`landmarks: []`), `src/gen/sector/buildings.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  - `export const LANDMARK_KINDS = ['church', 'cathedral', 'temple', 'mosque', 'cityhall', 'theatre', 'museum', 'campus', 'prison', 'powerplant', 'waterworks', 'watertower', 'tvtower', 'mall', 'stadium', 'arena', 'fairground', 'cemetery', 'fortress', 'datafort', 'biodome', 'droneport'] as const`; `export type LandmarkKind = (typeof LANDMARK_KINDS)[number]`
  - `export interface Landmark { id: string; kind: LandmarkKind; name: string; blockId: string; districtId: string; center: Pt; angle: number; ground: Pt[]; details: Pt[][] }` (id `LMK1`, `LMK2`, …); `SectorModel.landmarks: Landmark[]`; `BlockStyle` gains `'landmark'`
- Produces (`landmark-table.ts`):
  - `export type LandmarkZone = 'residential' | 'mixed' | 'commerce' | 'corp' | 'industrial' | 'fringe' | 'centre' | 'any'`
  - `export const LANDMARK_DEFS: Record<LandmarkKind, { id: string; ground: [number, number]; zones: LandmarkZone[]; rarity: number; label: string }>` — the R42 table verbatim (ids F1–F13, F15–F23 in kind order; uncommon 0.35, rare 0.08, very rare 0.02); labels `church, cathedral, temple, mosque, city hall, theatre, museum, campus, prison, power plant, waterworks, water tower, TV tower, mall, stadium, arena, fairground, cemetery, fortress, data fort, biodome, droneport`
  - `export interface Contents { buildings: Array<{ footprint: Pt[]; details: Pt[][] }>; details: Pt[][]; subs: Array<{ poly: Pt[]; kind: LotKind }>; filler: LotKind }` (ground frame: x 0..gw along the front, y 0..gd inward, front at y = 0)
  - `export const CONTENTS: Partial<Record<LandmarkKind, (gw: number, gd: number, rng: Rng) => Contents>>` (this task: `watertower` = circle Ø 30 at (20, 20), details: the ground ring as fence, filler `yard`)
  - `export function landmarkLots(id: string, c: Contents, ground: FitBox, pieces: Pt[][]): { lots: LotOut[]; details: Pt[][] }` (pinned lot rule; buildings `shape: id`; < 60 m² → details; arcs per R25: circles 24, semicircles 12)
- Produces (`landmark-sites.ts`):
  - `export const slotsFor = (sizeM: number): number => (sizeM <= 2000 ? 1 : sizeM <= 4000 ? 2 : 3)`
  - `export function zoneHit(z: LandmarkZone, zone: ZoneType, at: Pt, sizeM: number): boolean` (R41: residential → residential; mixed → slum, entertainment; commerce → entertainment; corp → corp; industrial → industrial, docks; fringe → slum, residential; centre → `at` within 0.15 × sizeM of the sector centre; any → true)
  - `export interface Site { kind: LandmarkKind; block: Block; ground: FitBox; pieces: Pt[][] }`
  - `export function pickLandmarks(blocks: Block[], districts: District[], sizeM: number, kinds: LandmarkKind[], rng: Rng, o: { excluded: (b: Block) => boolean; centres: Pt[]; fit: (b: Block) => { pieces: Pt[][]; box: FitBox } | null }): Site[]` (per slot: kinds not yet used with an eligible block, `rng.weighted` by rarity; block = the eligible one nearest the area-weighted centroid of all blocks hitting any of the kind's zones; eligible = not excluded, centroid ≥ 300 m from `o.centres` and earlier sites, fit box holds the ground either way)
- `fillLots`: memoised `piecesOf(block)` (today's R22 cut + R1 + R2 + R3 code, unchanged), a pre-pass `pickLandmarks(blocks, districts, sizeM, keys of CONTENTS, mulberry32(hashSeed(params.seed, 'landmark-grounds')), { excluded: ring arcology, megablock, compound pick, strip block, `flags.arcology`, home arcology block; centres: all arcology centres; fit: largest piece, fit box on its longest side chord })`, then site blocks are forced (after the arcology branches): `landmarkLots(def.id, CONTENTS[kind](gw, gd, stream('landmark-contents', block)), ground, pieces)`, style `landmark`. Returns `landmarks: Landmark[]` (`name: ''`). `generateSector` puts them on the model.

- [ ] **Step 1: Write the failing tests**

`landmark-table.test.ts`:
```ts
it('landmark table', () => {
  expect(LANDMARK_KINDS).toHaveLength(22); expect(LANDMARK_KINDS.map((k) => LANDMARK_DEFS[k].id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'F13', 'F15', 'F16', 'F17', 'F18', 'F19', 'F20', 'F21', 'F22', 'F23'])
  expect(LANDMARK_DEFS.stadium).toMatchObject({ ground: [160, 120], zones: ['fringe'], rarity: 0.08 }); expect(LANDMARK_DEFS.fortress.rarity).toBe(0.02); expect(LANDMARK_DEFS.church.zones).toEqual(['mixed', 'residential'])
})
it('landmark contents stay in their ground', () => {                // every kind in CONTENTS; later tasks extend it for free
  for (const [k, fn] of Object.entries(CONTENTS)) for (let s = 0; s < 20; s++) {
    const [gw, gd] = LANDMARK_DEFS[k as LandmarkKind].ground, c = fn!(gw, gd, mulberry32(s)), g = rectPoly(0, 0, gw, gd)
    for (const p of [...c.buildings.flatMap((b) => [...b.footprint, ...b.details.flat()]), ...c.details.flat(), ...c.subs.flatMap((x) => x.poly)]) expect(insideOrOn(p, g, 0.05), k).toBe(true)
    for (const b of c.buildings) expect(Math.abs(ringArea(b.footprint)) < 60 || accepted(ccw(b.footprint)), `${k} building`).toBe(true)
    expect(pairOverlapMax(c.buildings.map((b) => b.footprint)), k).toBeLessThanOrEqual(0.5)
  }
})
it('landmark lots tile the piece and keep buildings in the ground lot', () => {
  const piece = rectPoly(0, 0, 200, 160), ground = { origin: { x: 80, y: 60 }, angle: 0, w: 40, d: 40 }
  const c: Contents = { buildings: [{ footprint: rectPoly(0, 4, 30, 30), details: [] }], details: [], subs: [{ poly: rectPoly(0, 0, 40, 14), kind: 'plaza' }], filler: 'green' }
  const { lots } = landmarkLots('F1', c, ground, [piece])
  expect(pairOverlapMax(lots.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
  expect(Math.abs(lots.reduce((a, l) => a + Math.abs(ringArea(l.poly)), 0) - 200 * 160)).toBeLessThan(1)
  const home = lots.find((l) => l.buildings.length)!; expect(home.kind).toBe('green'); expect(insideRing(home.buildings[0].footprint, home.poly, 0.05)).toBe(true)
  expect(lots.filter((l) => l.kind === 'plaza')).toHaveLength(1); expect(lots.filter((l) => l.kind === 'yard').length).toBeGreaterThanOrEqual(1)
})
```
`landmark-sites.test.ts` (a 20 × 20 grid of 180 m blocks, 6 districts one per zone, all 22 kinds, `fit` = the block inset 7.5 m):
```ts
it('one site per slot, kinds unique, 300 m apart', () => {
  for (const sizeM of [2000, 4000, 6000]) { const s = pickLandmarks(grid, districts, sizeM, [...LANDMARK_KINDS], mulberry32(1), opts)
    expect(s).toHaveLength(slotsFor(sizeM)); expect(new Set(s.map((x) => x.kind)).size).toBe(s.length)
    for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) expect(dist(centreOf(s[i].ground), centreOf(s[j].ground))).toBeGreaterThanOrEqual(300) }
})
it('the site is the eligible block nearest its zone centroid', () => { /* only 'watertower' allowed, industrial district in one corner: the site block is the industrial block nearest the industrial blocks' area-weighted centroid */ })
it('no eligible block gives no landmark', () => { expect(pickLandmarks(tinyBlocks /* 50 m */, districts, 4000, [...LANDMARK_KINDS], mulberry32(1), opts)).toEqual([]) })
it('a two-piece block keeps the ground in the larger piece', () => { /* fit returns pieces [120 × 100, 60 × 60]: ground inside the first, and landmarkLots over both pieces gives yard in the second, overlaps ≤ 0.5 */ })
it('excluded blocks and arcology centres are respected', () => { /* excluded → never picked; a centre on a block → no site within 300 m */ })
```
`buildings.test.ts` phase B `describe.each(SEEDS)`: `it('landmarks')` (T21 part): `m.landmarks.length ≤ slotsFor(sizeM)`, unique kinds, ground inside one of the block's recomputed buildable pieces (0.05 m, as the `lots` test computes them), block style `landmark`, no `arcology`/`megablock`/`compound` flag, not `isStripBlock`.
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'landmark table|landmark contents|landmark lots tile|one site per slot|nearest its zone|no eligible block|two-piece block|are respected'`. Expected: FAIL.
- [ ] **Step 3: Implement** the types, the table, `landmarkLots`, `pickLandmarks`, the `fillLots` pre-pass and branch, the model field.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/lots`, then `npx vitest run --dir src/gen/sector -t 'buildings phase B'`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: landmark sites and grounds, the water tower first`

### Task 6: landmark layouts, boxes and circles (F3, F5, F13, F15, F17, F18, F22, F23)

**Files:** Modify `src/gen/lots/landmark-table.ts`, `src/gen/lots/landmark-table.test.ts`

**Interfaces:**
- Consumes: `Contents`, `CONTENTS` (Task 5). Produces eight `CONTENTS` entries, ground frame in m; rect `[x0, x1] × [y0, y1]`, circle (cx, cy, Ø), 24 points per circle. Positions may move ≤ 2 m to pass the gate; sizes never.

| kind (ground) | buildings | building details | landmark details | subs | filler |
|---|---|---|---|---|---|
| temple F3 (50 × 50) | octagon across flats 30 (circumradius 16.24, edges axis-parallel) at (25, 25) | — | — | — | green |
| cityhall F5 (80 × 80) | U = [5, 75] × [15, 65] minus [19, 61] × [15, 51] (legs 14, base 14, open to y = 0) | — | — | — | plaza |
| tvtower F13 (50 × 50) | shaft (25, 25, Ø 9); annex [15, 35] × [38, 50] | — | base ring (25, 25, Ø 30) | — | plaza |
| mall F15 (130 × 130) | box [5, 125] × [45, 125] | — | — | parking [20, 110] × [2, 42] | yard |
| arena F17 (110 × 110) | (55, 55, Ø 90) | inner ring (55, 55, Ø 50) | — | — | plaza |
| fairground F18 (100 × 80) | up to 6 rides: `placeBoxes([56, 100] × [0, 80], 6, () => { const s = rng.int(10, 15); return [s, s] }, 3, 4, rng)`, each the inscribed circle | — | wheel (28, 40, Ø 50) + 8 spokes (2-point rings from the centre at k × 45°) | — | plaza |
| biodome F22 (100 × 100) | (50, 50, Ø 80) | inner ring (50, 50, Ø 50) | — | — | green |
| droneport F23 (90 × 80) | control [30, 60] × [4, 24] | — | 12 pads 12 × 12 at x0 ∈ {6, 27, 48, 69}, y0 ∈ {32, 48, 64} | — | plaza |

(F13: a 12 m annex cannot clear a Ø 30 base ring in a 50 m ground; it crosses the ring by 2 m.)

- [ ] **Step 1: Write the failing test**

```ts
const circleArea = (dia: number) => 12 * (dia / 2) ** 2 * Math.sin(Math.PI / 12)   // 24-gon
it('landmark layouts: boxes and circles', () => {
  const c = (k: LandmarkKind, s = 1) => CONTENTS[k]!(...LANDMARK_DEFS[k].ground, mulberry32(s)), area = (p: Pt[]) => Math.abs(ringArea(p))
  expect(area(c('temple').buildings[0].footprint)).toBeCloseTo(2 * Math.SQRT2 * 16.24 ** 2, 0)
  expect(area(c('cityhall').buildings[0].footprint)).toBeCloseTo(70 * 50 - 42 * 36, 3)
  expect(c('tvtower').buildings.map((b) => area(b.footprint)).sort((a, b) => a - b)).toEqual([expect.closeTo(circleArea(9), 2), 240])
  expect(area(c('mall').buildings[0].footprint)).toBe(9600); expect(c('mall').subs).toEqual([{ poly: expect.anything(), kind: 'parking' }])
  expect(area(c('arena').buildings[0].footprint)).toBeCloseTo(circleArea(90), 1); expect(c('arena').buildings[0].details).toHaveLength(1)
  for (let s = 0; s < 20; s++) { const f = c('fairground', s); expect(f.buildings.length).toBeGreaterThanOrEqual(1); expect(f.buildings.length).toBeLessThanOrEqual(6); expect(f.details).toHaveLength(9) }
  expect(area(c('biodome').buildings[0].footprint)).toBeCloseTo(circleArea(80), 1)
  expect(c('droneport').buildings).toHaveLength(1); expect(c('droneport').details).toHaveLength(12)
})
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'boxes and circles'`. Expected: FAIL.
- [ ] **Step 3: Implement** the eight entries per the table.
- [ ] **Step 4: Run** `npx vitest run --dir src/gen/lots -t 'boxes and circles|landmark contents'`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: landmark layouts for temple, city hall, tv tower, mall, arena, fairground, biodome, droneport`

### Task 7: landmark layouts, unions (F1, F2, F4, F6, F7, F8, F16)

**Files:** Modify `src/gen/lots/landmark-table.ts`, `src/gen/lots/landmark-table.test.ts`

**Interfaces:**
- Consumes: `CONTENTS`; `clip.union` (one footprint per "one union" row), `fitShape` (A8, A22). Same frame and ≤ 2 m rule as Task 6. A semicircle is 12 segments.

| kind (ground) | buildings | building details | landmark details | subs | filler |
|---|---|---|---|---|---|
| church F1 (40 × 70) | one union: nave [11, 29] × [11, 61], transept [3, 37] × [41, 53], apse semicircle r 9 on (20, 61) toward +y, tower [15, 25] × [5, 15] | — | — | plaza forecourt [0, 40] × [0, 14] | green |
| cathedral F2 (60 × 120) | one union: nave [16.5, 43.5] × [31.5, 106.5], transept [4.5, 55.5] × [76.5, 94.5], apse r 13.5 on (30, 106.5) toward +y, towers [9, 24] × [24, 39] and [36, 51] × [24, 39] | — | — | plaza forecourt [0, 60] × [0, 40] (= filler, skipped) | plaza |
| mosque F4 (50 × 80) | hall [5, 45] × [35, 75] | dome (25, 55, Ø 20) | courtyard wall [5, 45] × [5, 35]; minaret (46, 6, Ø 6) | — | plaza |
| theatre F6 (60 × 100) | one union: foyer [10, 50] × [30, 42], auditorium semicircle r 20 on (30, 60) toward −y plus [10, 50] × [60, 70], stage house [15, 45] × [70, 100] | — | — | plaza [0, 60] × [0, 30] (= filler, skipped) | plaza |
| museum F7 (90 × 60) | one union: slab [5, 85] × [16, 36], wings [5, 25] × [36, 56] and [65, 85] × [36, 56] | — | trees (10 + 10k, 8, Ø 2), k = 0..7 | — | plaza |
| campus F8 (120 × 100) | comb `fitShape('A8', box [15, 105] × [10, 60])`; pavilions [15, 35], [50, 70], [85, 105] × [72, 92] | — | paths [23, 27], [58, 62], [93, 97] × [60, 72] | — | green |
| stadium F16 (160 × 120) | `fitShape('A22', box [5, 155] × [5, 115])` (r 55) | pitch [27.5, 132.5] × [26, 94], centre line (80, 26)–(80, 94), centre circle (80, 60, Ø 18) | — | — | yard |

(F1 and F2: the table's nave + apse + forecourt runs 73 m / 128.5 m in a 70 m / 120 m ground; the nave starts 3 m / 8.5 m inside the forecourt, which the lot rule cuts around.)

- [ ] **Step 1: Write the failing test**

```ts
it('landmark layouts: unions', () => {
  const c = (k: LandmarkKind, s = 1) => CONTENTS[k]!(...LANDMARK_DEFS[k].ground, mulberry32(s))
  for (const k of ['church', 'cathedral', 'theatre', 'museum'] as const) { expect(c(k).buildings, k).toHaveLength(1); expect(accepted(ccw(c(k).buildings[0].footprint)), k).toBe(true) }
  expect(c('church').subs).toEqual([{ poly: expect.anything(), kind: 'plaza' }]); expect(c('cathedral').subs).toEqual([])
  expect(Math.abs(ringArea(c('museum').buildings[0].footprint))).toBeCloseTo(80 * 20 + 2 * 20 * 20, 3)
  expect(c('mosque').buildings[0].details).toHaveLength(1); expect(c('mosque').details).toHaveLength(2)
  expect(c('campus').buildings).toHaveLength(4); expect(c('campus').details).toHaveLength(3)
  expect(c('stadium').buildings[0].details).toHaveLength(3); expect(c('museum').details).toHaveLength(8)
})
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'unions'`. Expected: FAIL.
- [ ] **Step 3: Implement** the seven entries per the table.
- [ ] **Step 4: Run** `npx vitest run --dir src/gen/lots -t 'unions|landmark contents'`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: landmark layouts for church, cathedral, mosque, theatre, museum, campus, stadium`

### Task 8: landmark layouts, fenced and walled grounds (F9, F10, F11, F19, F20, F21)

**Files:** Modify `src/gen/lots/landmark-table.ts`, `src/gen/lots/landmark-table.test.ts`

**Interfaces:**
- Consumes: `CONTENTS`, `clip.union`. Same frame and ≤ 2 m rule. "fence"/"wall" = the ground ring `[0, gw] × [0, gd]` as a landmark detail.

| kind (ground) | buildings | landmark details | subs | filler |
|---|---|---|---|---|
| prison F9 (130 × 100) | one union: hub [55, 75] × [40, 60]; five wings 12 wide from the hub centre (65, 50) to 38 m out, at −90° + k × 72° (k = 0..4; −90° points to the front) | walls [5, 125] × [5, 95] and [11, 119] × [11, 89] | — | yard |
| powerplant F10 (120 × 80) | box [10, 70] × [30, 70]; cooling towers (92, 22, Ø 35), (92, 58, Ø 35) | chimney (20, 15, Ø 6); fence | — | yard |
| waterworks F11 (100 × 80) | tanks Ø 20 at (20, 45), (50, 45), (80, 45), (35, 68), (65, 68); control [75, 95] × [8, 20] | fence | pool [5, 35] × [5, 25], pool [40, 70] × [5, 25] | yard |
| cemetery F19 (150 × 110) | chapel [82, 97] × [2, 27] | wall | plaza lanes [0, 150] × [27, 33], [0, 150] × [57, 63], [0, 150] × [87, 93], [72, 78] × [0, 110] | green |
| fortress F20 (130 × 130) | keep [53, 77] × [53, 77] | star: 10 points round (65, 65), radius alternating 60 (bastion tips, the first at −90°) and 40 | plaza courtyard [40, 90] × [40, 90] | yard |
| datafort F21 (100 × 80) | box [15, 85] × [15, 65] | fence; inner fence [10, 90] × [10, 70]; guard hut [47, 53] × [2, 8] | — | yard |

(F9: a 40 m wing from a centred hub crosses the inner wall, half-depth 39 m; wings reach 38 m.)

- [ ] **Step 1: Write the failing test**

```ts
it('landmark layouts: fenced grounds', () => {
  const c = (k: LandmarkKind, s = 1) => CONTENTS[k]!(...LANDMARK_DEFS[k].ground, mulberry32(s))
  const p = c('prison'); expect(p.buildings).toHaveLength(1); expect(accepted(ccw(p.buildings[0].footprint))).toBe(true); expect(p.details).toHaveLength(2)
  for (const q of p.buildings[0].footprint) expect(insideOrOn(q, rectPoly(11, 11, 108, 78), 0.05)).toBe(true)
  expect(c('powerplant').buildings).toHaveLength(3); expect(c('powerplant').details).toHaveLength(2)
  expect(c('waterworks').buildings).toHaveLength(6); expect(c('waterworks').subs.map((s) => s.kind)).toEqual(['pool', 'pool'])
  expect(c('cemetery').subs).toHaveLength(4); expect(c('cemetery').subs.every((s) => s.kind === 'plaza')).toBe(true)
  expect(c('fortress').details[0]).toHaveLength(10); expect(c('datafort').details).toHaveLength(3)
})
```
`landmark-table.test.ts` also gains `it('every kind has contents', () => { expect(Object.keys(CONTENTS).sort()).toEqual([...LANDMARK_KINDS].sort()) })`.
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'fenced grounds|every kind has contents'`. Expected: FAIL.
- [ ] **Step 3: Implement** the six entries per the table.
- [ ] **Step 4: Run** `npx vitest run --dir src/gen/lots -t 'fenced grounds|every kind has contents|landmark contents|landmark lots tile'`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: landmark layouts for prison, power plant, waterworks, cemetery, fortress, data fort`

### Task 9: landmark names, POIs and drawing (R44, T21)

**Files:**
- Modify: `src/gen/names/names.ts` (`FlavorPack.landmarkPatterns`), `src/gen/names/packs/generic.ts`, `src/gen/names/packs/shadowrunish.ts`, `src/gen/names/names.test.ts`, `src/gen/sector/generate.ts`, `src/gen/sector/pois.ts`, `src/render/svg.ts`, `src/render/svg.test.ts`, `src/gen/sector/buildings.test.ts`, `tools/uicheck/check.mjs`

**Interfaces:**
- Consumes: `Landmark`, `LANDMARK_KINDS`, `LANDMARK_DEFS` (Task 5).
- Produces:
  - `FlavorPack.landmarkPatterns: Record<LandmarkKind, string[]>`, ≥ 2 patterns per kind in both packs, placeholders from the pack's own tables (e.g. generic `'{place} Church'`, `'St. {street} Church'`; shadowrunish may use its corp names for datafort, droneport, powerplant).
  - `generateSector`: landmark names drawn on `nameRng` after the compound names, `generateName(nameRng.pick(pack.landmarkPatterns[l.kind]), pack.tables, nameRng)`.
  - `placePois(districts, buildings, pack, params, landmarks, compounds, sites: Landmark[] = [])`: after the compound POIs, before the lottery, one POI per site `{ type: kind, name, buildingId, at }` where the building is the site's largest-area building (its block, shape `F*`), `at` its centroid (none: `''` and `center`); lottery candidates exclude per the pinned rule.
  - `svg.ts`: `model.landmarks.flatMap((l) => l.details)` join the `data-details` path.

- [ ] **Step 1: Write the failing tests**

`names.test.ts`: add `...LANDMARK_KINDS.flatMap((k) => pack.landmarkPatterns[k])` to the resolve list; `it(\`${pack.id}: every landmark kind has two name patterns\`, () => { for (const k of LANDMARK_KINDS) expect(pack.landmarkPatterns[k].length, k).toBeGreaterThanOrEqual(2) })`.
`buildings.test.ts` phase B, per seed (extends T21):
```ts
it('landmark POIs and names', () => {
  expect(m.landmarks.length, 'slots').toBe(slotsFor(params.size * 1000))       // short of the slots: report the seed and the missing count
  for (const l of m.landmarks) { expect(l.name.length).toBeGreaterThan(0)
    expect(m.pois.filter((p) => p.type === l.kind && p.name === l.name)).toHaveLength(1)
    expect(m.pois.filter((p) => p.buildingId && m.buildings.find((b) => b.id === p.buildingId)?.blockId === l.blockId && p.type !== l.kind)).toEqual([]) }
})
```
plus one `it('landmark names in shadowrunish')` on S426 with `pack: 'shadowrunish'`: every landmark name non-empty; and the phase A `deterministic` test also compares `landmarks`.
`svg.test.ts`: `it('landmark details are drawn')` on the first reference seed with a landmark: the `data-details` path contains the first point of `m.landmarks[0].details[0]` (formatted as `svg.ts` formats points), and `data-count` sums over `data-buildings` still equal the non-hive, non-strip, non-A19 building count in interactive mode.
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/names -t 'landmark'`, then `npx vitest run --dir src/render -t 'landmark details'`. Expected: FAIL.
- [ ] **Step 3: Implement** patterns, naming, POIs, the details join.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/sector -t 'buildings phase B'`, then `npx vitest run --dir src/gen/sector -t 'pois'`. Expected: PASS except POI pins moved by the new POIs and lottery candidates: list them for Task 11, do not re-pin here.
- [ ] **Step 5: Add uicheck scene** `landmark`: a stadium or cemetery on a 4 km seed (scratch script scans seeds 1–200 with the S42 tags), `zoomShot(url, ground centre, 400, 'landmark')`, plus `if ((await page.locator('svg [data-details]').count()) < 1) fail('landmark: no details path')`.
- [ ] **Step 6: Commit** `feat: landmarks get names, a POI each and their details drawn`

### Task 10: click hooks for landmarks and annexes (R46)

**Files:** Modify `src/gen/lots/uses.ts`, `src/gen/lots/uses.test.ts`, `src/app/inspect.ts`, `src/app/inspect.test.ts`, `src/app/App.tsx`, `tools/uicheck/check.mjs`

**Interfaces:**
- Consumes: `LANDMARK_DEFS`, `Landmark`, `SectorModel.landmarks`.
- Produces:
  - `useName`: shape `F<n>` (not `F14`) → `LANDMARK_DEFS[kind].label` for the kind with that id; a building in a block with `flags.arcology` and shape A3/A11/A21/A22 → the pinned annex name; everything else unchanged.
  - `Pick` gains `landmark?: Landmark`; `describeAt`: `landmark = model.landmarks.find((l) => hit(l.ground, p))` after the building lookup; arcology and megablock only when neither a building nor a landmark is hit; lot/block/district as today.
  - Popover: with `pick.landmark`: line 1 bold `cap(LANDMARK_DEFS[kind].label)`, line 2 the landmark's name, then the district line (no fabric/shape lines).

- [ ] **Step 1: Write the failing tests**

```ts
it('landmark shapes name their kind', () => {
  expect(useName(bld('x', 'F10'), blk('landmark'), dis('industrial'))).toBe('power plant'); expect(useName(bld('x', 'F21'), blk('landmark'), dis('corp'))).toBe('data fort')
  expect(useName(bld('x', 'F14'), blk('garage'), dis('corp'))).toBe('parking garage')
  expect(useName(bld('x', 'A11'), { style: 'plaza', flags: { arcology: 'ARC1' } } as Block, dis('corp'))).toBe('office tower')
})
```
`inspect.test.ts`: `it('a point in a landmark ground picks the landmark')` on a generated model with a landmark: `describeAt(model, l.center)` has `landmark.id === l.id` and no `arcology`; a point on its main building also carries the `building`.
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'name their kind'`, then `npx vitest run --dir src/app -t 'landmark ground'`. Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/app -t 'describeAt|inspect'`. Expected: PASS.
- [ ] **Step 5: Add uicheck scene** `click-landmark`: on the Task 9 `landmark` view, click the main building's centroid (via `getScreenCTM`, as `click-building`), wait for `[data-popover]`, fail unless line 1 equals the kind label (case-insensitive) and line 2 is non-empty; screenshot `click-landmark.png`; Escape closes it.
- [ ] **Step 6: Commit** `feat: clicking a landmark names its kind and title`

### Task 11: re-pins, measurement, docs

**Files:** Modify any test with a moved pin, `docs/specs/2026-10-15-buildings-design.md` (§4 "As built (phase B)"), `docs/ROADMAP.md`

- [ ] **Step 1: Full suite** `npx vitest run --dir src` (about 10 min, alone). Expected moves: POI ids/names, svg counts, building/lot counts, arcology-seed road and block pins, `fabric mix` (podium). Every re-pin carries `// buildings re-roll (v12): old -> new` with the cause. A ratchet in `buildings.test.ts` that would rise (`FACE_LAP`, `SIMPLIFIED_NEAR`, `SPARSE`, `NONRECT`, `GROUND_NEAR`) is not raised: report old/new and the cause. A road/block/district move on a sector without an arcology is a defect: fix it in this branch.
- [ ] **Step 2: Measurement** (§6). `temp/buildings/an-b.mts` prints per reference seed, before (main worktree `git worktree add temp/buildings/main-b main`, removed afterwards) and after: building count, cover %, non-rectilinear share, < 60 m², gate rejections, lots per kind; per arcology the ground type, buildings in the r + 210 m band and buildings cut by the ground edge (expected 0); landmarks placed per seed (kind, block, name).
- [ ] **Step 3: Docs.** Spec §4 gains "As built (phase B)": this plan's pinned decisions, one line each, the spec gaps resolved in Tasks 7–8 (church/cathedral depth, prison wings, tv tower annex over the base ring), the T20 outcome, and the measurement table. ROADMAP: landmark layouts are fixed per kind (variants by flavour pack stay listed); any ratchet left red. Then `npx tsc -b --noEmit`.
- [ ] **Step 4: Commit** in two:
  - `test: phase B re-pins (buildings re-roll v12)`
  - `docs: spec records buildings phase B as built`
