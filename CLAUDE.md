# CLAUDE.md

## Main rule
- Be brief.
- Every answer to the user must start by addressing them as **Mr. Johnson**.
  (Shadowrun wink; doubles as a context-rot canary — if answers stop starting
  with "Mr. Johnson", context has degraded.)

## What this is
SprawlForge — free, static web toolkit for cyberpunk TTRPGs (system-agnostic,
Shadowrun-friendly via flavor packs). Core: procedural map generators
(metroplex → sector → battlemap, plus node maps) with deterministic
hierarchical seeding. Client-side only, no backend, no accounts.
See `docs/specs/` for design docs.

## Git conventions
- **Ask before committing** after ad-hoc or exploratory changes — report what
  changed, then ask. Exception: when executing a pre-approved implementation
  plan whose tasks specify commit messages, commit per the plan without
  pausing each task (the plan is the approval). Never autonomous for amends,
  force pushes, or commits to `main`.
- **Conventional Commits**: `type: subject` — `feat`, `fix`, `docs`, `test`,
  `ci`, `refactor`, `chore`.
- Subject: imperative, lowercase, no period, max ~72 chars.
- Body (optional): explain *why*, not *what*. Wrap at 72 chars.
- Do NOT add `Co-Authored-By:` or "Generated with Claude Code" lines to any
  commit message or PR body.
- After `gh pr create`, present the PR URL as a clickable link.
- **Never auto-open PRs.** For insignificant changes (roadmap lines, typo
  fixes), ask whether a PR is really needed before opening one — a direct
  commit to `main` may be fine, but that's the user's call each time.
- **Specs and implementation go on a dedicated branch**, merged into `main`
  via PR — never committed to `main` directly. Keep a spec's follow-up edits
  and its implementation on that branch so design and delivery are reviewed
  as one unit. Never autonomous for amends, force pushes, or commits to
  `main`.

## Testing
- **Read `docs/TESTING.md` before writing, fixing or deleting any test.**
  It is binding: what may be tested, where a check goes, error vs warn,
  what to do when a random map fails. Never re-pin a value a generator
  change moved.
- **UI feature testing is part of development, not an afterthought.** Any
  change that adds or alters UI behavior extends `tools/uicheck/`
  (headless Playwright pass) in the same task. Unit tests alone never
  verify a UI feature.
- **uicheck is "does the app work"** (loads, controls, export, phone tap),
  not map looks. Run it once per branch, right before asking for the merge,
  and once whenever a new scene is written; not for fix rounds. Look at the
  screenshots; don't just trust the exit code.
- **Tests assert structural rules or logic, never pins or looks.** Map-wide
  rules live in `src/gen/validate/` (`validate(map)`, one file per rule);
  bug fixes get a fixture test on a hand-built minimal input. No block/lot
  ids, exact counts, hashes or feature-chosen seeds in tests. `npm test`
  (~4 min) gates on the `REF` maps (`ref.test.ts`); 1 fresh random map (CI: 12) only reports
  errors with a replay line (never blocks). After each merged feature, run a
  30-map sweep and fix or ROADMAP what it finds. Replay: `npm run validate -- --seed N --size S
  --tags a,b` (or `--seeds 30` for a sweep). `?debug=1` marks violations in
  the app. There is no FULL tier and no `test:all`.
- Tests get maps through `src/test/sector.mjs` `sector()` and its `REF`
  maps, never `generateSector` (except determinism checks).
- **Lot-stage bugs: replay the block.** `replay(params, ['B0202', ...])`
  (`src/test/sector.mjs`) re-runs only the lot stage for those blocks
  (~1 s) on cached stage inputs that survive edits under `src/gen/lots`.
  Pass neighbours when a bug spans blocks; ids differ from the full map.
  Confirm a fix once on the full map.
- Typecheck is TypeScript 7 (native): `npx tsc -b` takes seconds.
- Full e2e testing (multi-page flows, export file contents) is a separate
  topic — see ROADMAP when it becomes real.

## Docs conventions
- **Specs** go in `docs/specs/YYYY-MM-DD-<topic>-design.md`, **plans** in
  `docs/plans/YYYY-MM-DD-<topic>.md` — never `docs/superpowers/…`, whatever a
  skill defaults to.
- `docs/ROADMAP.md` holds deferred features and explicit v1 excludes so they
  don't get lost.
- When an `ARCHITECTURE.md` exists, keep it a **map, not a diary**: bird's-eye
  structure, code map, invariants, deliberate exceptions. No per-feature
  entries, no implementation walkthroughs — those belong in code comments,
  ROADMAP, or the changelog.

## Hard rules
- **Metric only.** Real-world measurements everywhere (km, m). No imperial
  units in code, UI, docs, or exports. Ever.

## Repo layout
- `temp/` is gitignored — put ephemeral/scratch files there, never in the
  repo tree.
