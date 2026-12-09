# water-sheet

Measures and draws the current water pipeline (terrain field + contour) for the rebuild's before/after numbers.
Run one command at a time (2 cores, 3 GB). Output goes to `temp/water-sheet/` (gitignored).

```
npx vite-node tools/water-sheet/measure.mts --old                # metrics + extras (~2 min) + 5 full sectors (~3 min)
npx vite-node tools/water-sheet/measure.mts --old --no-sector    # skip the full sectors
SEEDS=20 npx vite-node tools/water-sheet/measure.mts --old       # fewer seeds
npx vite-node tools/water-sheet/sheet.mts --old                  # contact sheets + metro views as PNG
```

`--new` (buildHydrography) is not available yet. `baseline-v18.txt` is the committed `measure.mts --old` output (the before numbers; spec section 10.1).
