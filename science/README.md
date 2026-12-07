# Scientific modules

These files were extracted from the original inline application scripts and are now the authoritative runtime source for the scientific core. `index.html` loads them as ordered classic scripts from `science/`; the duplicate inline copies have been removed.

Modules:
- `analog-data-core.js`
- `analog-uncertainty.js`
- `analog-temporal.js`
- `analog-provenance.js`
- `analog-matching-engine.js`
- `analog-mission-profiles.js`
- `analog-report.js`
- `terrain-nasadem.js`

The browser-side live climate adapter and discovery orchestration are still embedded in `index.html`; their pure parsers and orchestration contracts will be extracted and tested in a later phase.

Run the dependency-free deterministic tests with:

```sh
npm run test:science
```

The GitHub Actions workflow runs these tests on pushes to `scientific-rebuild` and pull requests. Current tests use synthetic fixtures only to verify software behavior; these fixtures are not scientific observations and must never be exported as project evidence.

The terrain module now:
- accepts a requested physical derivative baseline and selects independent east-west/north-south strides for each grid;
- records native input spacing, output sampling spacing, and achieved derivative support separately;
- wraps longitude neighbours only for verified 360-degree global geographic grids;
- requires explicit planetary body, product radius, coordinate frame, longitude direction, vertical datum, product ID/version, source, and elevation units;
- preserves the body, source dataset, coordinate frame, time support and physical scale in emitted observations.

The current planetary importer still accepts only preconverted geographic ESRI ASCII grids whose elevations are already metres. It does **not** yet parse native PDS IMG/LBL products, apply PDS scaling/offsets, or support projected polar grids. Never assume a raw PDS raster is already in metres.
