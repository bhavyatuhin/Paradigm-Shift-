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


## Real-data MOLA pipeline verification (2026-12-08)

The GitHub Actions real-data integration workflow downloaded the PDS MEGT44N180HB and MEGC44N180HB products, converted the Olympus Mons crop, and independently reconstructed every exported grid cell from the original binary elevation and count samples. The crop contains 26,422 valid cells out of 81,920 (0.322534 valid fraction). The four source label/image files have recorded SHA-256 hashes.

The common metric-grid resampler was then exercised on the real MOLA crop at 18.65°N, 226.2°E, using a 10 km footprint, 500 m output spacing and 500 m derivative baseline. With deliberately permissive 0.2 source/footprint coverage thresholds (pipeline smoke test only), 702 of 1,257 output cells were valid (0.55847), mean source-cell area coverage among accepted bins was 0.71194, and the analysis produced 203 slope and 203 TRI samples. The nearest sample at the exact site centre was void, so no centre elevation was reported.

A separate diagnostic with the application's strict 0.9 thresholds returned `insufficient_coverage`: only 220 of 1,257 footprint cells were valid (0.17502), and no slope or TRI distribution was reported. This is a real source-data limitation, not a reason to lower the threshold silently. This MOLA crop/site is therefore not eligible for a strict 90%-coverage analog comparison at the tested support. The 0.2 run verifies that the resampling implementation operates on real data; it is not an analog score or validated acceptance threshold.

The live NASA POWER monthly endpoint also returned HTTP 200 for a 2015–2024 test request and the production parser read all ten years. The test point at 0°N, 0°E is an API/parser validation point, not an analog candidate.

## Terrain distribution evidence in candidate analysis

The real-data discovery workspace now passes each candidate's independently computed slope and Riley TRI distribution comparisons into the matching engine as `terrainDistributionEvidence`. The engine (v0.2.0, result schema 1.1) retains these diagnostics on the candidate result and includes them in the input fingerprint, JSON report, and dedicated terrain-distribution CSV export. The report module is versioned 0.2.0. The UI also displays their physical Wasserstein-1 distances and comparability states alongside the candidate's feature evidence.

**These distances are not scores.** They are explicitly marked `independent_diagnostic_not_scored`; they do not enter weighted similarity, feature weights, evidence coverage, uncertainty intervals, scientific ranking, or scenario ordering. The scalar-mean target workflow remains a separate researcher-specified comparison and is not silently replaced by distribution matching. A future validated normalization/decision rule would be required before any combined terrain score could be justified.

The distance remains an approximation based on 21 equally spaced empirical quantiles. Sample counts are reported, but no confidence interval is inferred: spatial autocorrelation, effective sample size and unequal-sample uncertainty are not yet modelled. A successful comparison means only that the declared source-quality and physical-support gates passed and a physical distance was calculated; it does not validate the site as a planetary analog.


## NASADEM source acquisition boundary

`tools/fetch_nasadem.py` retrieves NASADEM_HGT V001 granules for an explicitly researcher-selected WGS84 bounding box using NASA CMR and the optional `earthaccess` client. It preserves downloaded granule archives, extracts paired HGT/NUM source files without modifying their raster bytes, verifies the 3601 × 3601 dimensions and tile-corner pairing, computes SHA-256 hashes, and writes schema v1.1 with exact CMR collection identity, unique granule metadata, the researcher-selected bbox, complete expected tile inventory, NUM class counts and independently decoded big-endian HGT samples. The Python verifier independently reconciles CMR records, bbox/tile completeness, archive checksums, HGT/NUM bytes and quality statistics. The browser import gate enforces the same schema v1.1 selection contract before accepting imported source bytes.

The conservative source policy admits only NUM classes 1–23 with non-void HGT values. Water, all other source/fill classes, interpolation, quad-edge averaging, ERROR and missing quality classes are excluded from this comparison subset but remain visible in the quality histogram. HGT merged elevations are metres relative to EGM96. The acquisition utility does not select the research footprint, reproject, resample or calculate terrain metrics; paired source tiles are imported into the existing `EAETerrain` parser and common-scale analysis workflow.

A real NASA Earthdata-authenticated retrieval and footprint-level integration check remain outstanding. Unit tests of the acquisition utility use small synthetic byte fixtures only.

## NASADEM browser import verification

The browser importer computes the NUM class histogram directly from each imported NUM byte array and recomputes the SRTM-source, non-void and void counts from the paired HGT/NUM arrays. It compares those byte-derived values and fractions with the acquisition manifest before marking a tile's source files as manifest-verified. A matching SHA-256 digest alone is not treated as proof that the manifest's quality statistics are correct.

The separate Python verifier also reopens the original downloaded granule files and independently checks archive checksums, HGT/NUM bytes, class histograms, source counts, fractions and selected sample values. These checks establish internal consistency and file integrity; they do not provide a digital signature or independently authenticate who created a manifest. Preserve the original NASA Earthdata/LP DAAC granule identifiers and source records with any research output.
