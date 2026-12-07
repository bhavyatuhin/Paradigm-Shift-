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


## Observation support alignment

The matching engine compares two observations for numerical conflict only when their declared support signatures match exactly. The signature currently requires:

- the same planetary body;
- the same latitude and longitude in the same explicitly named coordinate system;
- identical, explicit time-period start and end values;
- the same measurement method (case-normalized text);
- the same native spatial resolution, with km normalized to m (degree units remain angular and are not equated with linear units).

A difference in any known support field makes the observations incomparable for conflict testing. Missing required support metadata makes comparability unknown. In either case, the engine does not average the records or select one by recency, resolution or evidence-status preference: the feature is marked `incomparable_observations`, is not scored, and cannot support a hard-constraint decision.

This is a conservative alignment gate, not a complete spatial-temporal harmonization system. It does not yet establish equivalent pixel footprints, perform reprojection/resampling, normalize measurement methods semantically, aggregate time series, or propagate uncertainty through such operations. Exact coordinate equality is intentionally used rather than an invented distance tolerance. A future harmonization module must make those transformations explicit and preserve their provenance.
