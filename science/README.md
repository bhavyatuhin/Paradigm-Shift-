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


## Terrain distribution comparison — first implementation

The shared terrain analysis now retains empirical quantile summaries (21 equally spaced quantiles) for footprint elevation, slope and Riley-style terrain ruggedness. `compareTerrainDistributions(a, b, metric, options)` can calculate a one-dimensional empirical Wasserstein-1 distance for slope or ruggedness when both analyses are valid and have the same physical footprint radius, derivative baseline in both axes, and output sample spacing in both axes.

The function returns a distance in the metric's physical unit. It does not convert that distance into a similarity score, probability or validation claim. A nonzero relative support mismatch is accepted only when the caller explicitly supplies `maxRelativeSupportMismatch`; the default is exact equality.

**Important current limitation:** the existing terrain analysis still emits samples on each input grid's native spacing. NASADEM and MOLA/LOLA therefore will generally fail the output-sampling compatibility check even when their derivative baselines are similar. The comparison function is a fail-closed contract, not yet a complete common-grid resampling implementation. Proper area aggregation/anti-aliasing and matched-grid output sampling remain required before cross-product terrain distributions can be compared.

## Ranking eligibility

The engine now separates verified scientific rankings from preliminary scenario orderings. A candidate is included in `ranking` only when the profile status is `verified`, every scored feature has a `verified` target status, and every scored tolerance has basis `verified`. Researcher-supplied or illustrative assumptions remain visible in `scenarioRanking`, not mixed into the scientific ranking.

Multiple mutually consistent observations with aligned support are not automatically reduced to one preferred record. Without an explicit aggregation model and covariance information, they remain unresolved and are not scored or used for hard constraints.


## Common physical terrain grid

The terrain module now supports `analyseSiteAtScale` and `analysePlanetSiteAtScale`. Both first aggregate source DEM elevations onto a local metric grid, then calculate Horn 3×3 slope and Riley-style 8-neighbour terrain ruggedness on that common grid. The aggregation is an area-weighted mean of source-cell elevation values using rectangular cell overlap in a local tangent plane. It is not nearest-neighbour interpolation. A source-coverage threshold must be supplied; cells below that threshold are marked missing. Upsampling is rejected, and the local equirectangular approximation is refused within 5° of a pole.

For cross-world terrain-distribution distances, both sites must have the same physical footprint radius, derivative baseline, output sample spacing, area-aggregation method and source-coverage threshold. The comparison returns an empirical Wasserstein-1 distance for slope (degrees) or Riley TRI (metres), not a similarity score. Elevation itself is not compared across bodies because vertical datums differ.

The resampled output does not report the aggregated centre cell as a raw dataset-value observation. Source-native resolution, common output spacing, aggregation method, coverage threshold, input datasets and processing are retained in provenance.

## Climate evidence safeguards

NASA POWER meteorology uses a 0.5° latitude × 0.625° longitude grid, not a single isotropic 0.625° cell. Observation metadata now preserves both angular axis increments. Multi-year sample standard deviation is retained as between-year temporal variability in quality metadata; it is not misrepresented as measurement uncertainty or standard error of a mean. The real-data workspace defaults to the explicit 2015–2024 monthly product. Climate features require explicit time-period start and end dates; a climatology with an unknown averaging period cannot be scored.

The former real-data Mars climate benchmark was removed. The project did not contain a matched, traceable Mars climate target, and Earth 2 m air temperature / precipitation are not automatically comparable with Mars surface climate. Earth climate retrieval is context only until a scientifically matched Mars product is integrated.


## Source-quality masks and reproducible inputs

Common-scale Earth terrain comparison requires a paired NASADEM HGT and NUM tile for every imported tile, with SHA-256 recorded at upload. Only NUM classes 1–23 (SRTM-source cells) contribute elevation to the common grid. Water class 0, PRISM/GDEM/NED/other fill classes, interpolation 250, quad-edge averaging 251, ERROR 255, and cells without a NUM class are excluded. The full contributing class histogram is retained. This is intentionally conservative: it may make some sites unassessable rather than silently mixing different DEM sources.

Planetary terrain comparison requires a manifest with a positive MEGC/quality count-mask valid fraction, minimum observations per bin, and checksums for all source files. A planetary grid without this manifest can still be inspected, but it cannot pass the cross-world distribution-comparison gate.

The NASADEM HGT product's merged integer elevations use the EGM96 geoid; the SRTM-only floating-point product uses the WGS84 ellipsoid. The cross-world distribution comparison therefore excludes absolute elevation and compares only scale-matched slope and TRI, while retaining each product's vertical datum in provenance. The NASADEM NUM source-class definitions are documented in the official user guide.
