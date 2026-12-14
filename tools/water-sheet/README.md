# water-sheet

Measures and draws the hydrography pipeline (`buildHydrography`, `hydrographyFor`, `sectorWater`) for the rebuild's before/after numbers.
Run one command at a time (2 cores, 3 GB). Output goes to `temp/water-sheet/` (gitignored).

```
npx vite-node tools/water-sheet/measure.mts --new                # metrics + programme mix (~4 min) + 5 full sectors (~3 min)
npx vite-node tools/water-sheet/measure.mts --new --no-sector    # skip the full sectors
SEEDS=20 npx vite-node tools/water-sheet/measure.mts --new       # fewer seeds
npx vite-node tools/water-sheet/sheet.mts --new                  # contact sheets + metro views as PNG (~4 min)
```

`baseline-v18.txt` is the committed output of the old terrain-field pipeline (spec section 10.1, the before numbers); `after-v19.txt` is `measure.mts --new` on the rebuilt one. The legacy `--old` path is gone.
