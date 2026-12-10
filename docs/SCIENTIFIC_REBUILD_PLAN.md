# Paradigm Shift — Scientific Rebuild Plan

**Status:** Research and engineering plan; no scientific claims or new measurements are implied by this document.  
**Working branch:** `scientific-rebuild`  
**Baseline:** existing `main` branch preserved unchanged.

## 1. Research question and scope

Paradigm Shift will investigate **environmental analogs**: Earth locations whose measured or modelled environmental characteristics resemble explicitly defined conditions at selected lunar or Martian regions.

It will not claim that an Earth location is equivalent to a planetary site, safe for landing, suitable for a permanent base, or a validated mission analog. Environmental similarity is only one input to those much broader decisions.

Every result must answer:
- Which target region and target dataset were used?
- Which Earth datasets and exact versions were used?
- What spatial and temporal support do the values represent?
- Which transformations and calculations were applied?
- Which variables were unavailable, excluded, or incomparable?
- How sensitive is the ranking to resolution, uncertainty, and researcher-selected weights?

## 2. Baseline audit — see the detailed source review

The detailed source-by-source review is maintained in [`SCIENTIFIC_AUDIT.md`](./SCIENTIFIC_AUDIT.md). It corrects and expands the initial README-only assessment: the monolithic application already embeds substantial pure scientific modules and real-data workflows. The audit identifies which capabilities exist, which remain unverified, and the concrete high-priority defects that must be repaired before scientific claims are made.

## 2A. Baseline repository facts — confirmed from the current repository

The current repository contains only four root entries: `.nojekyll`, `README.md`, `SHA256SUMS.txt`, and a 2.19 MB `index.html`. The README references `docs/DEVELOPMENT_HANDOFF.md` and `tests/`, but those paths are **not present in the current Git tree**. The checksum manifest still lists those missing historical files, so it is stale and must not be treated as proof that the files exist.

The current application is a monolithic HTML document with embedded JavaScript modules. Its own code and user-facing explanations disclose these limitations:

- The default global candidate scan uses illustrative/simulated candidate profiles.
- The prototype schema has 11 features, but the simulation provider supplies mock values for those features.
- A separate real-data mode can load a NASA POWER-derived climate grid. Its own provenance notes say it evaluates only a small subset of features (temperature and precipitation-derived aridity), not all 11.
- NASA POWER is a gridded reanalysis/climatology product, not a point weather-station observation or a direct satellite measurement at each candidate.
- The climate-grid workflow depends on a separately built data file; the repository does not currently contain the referenced build tools or dataset.
- NASADEM terrain analysis depends on user-imported elevation tiles and has limited latitude coverage.
- Numeric MOLA and LOLA reference grids are not bundled; map imagery is visual context and cannot substitute for numeric terrain measurements.
- The existing reference profiles, weights, and parts of the score methodology are explicitly labelled illustrative or prototype values.
- Existing internal consistency checks and synthetic fixtures are not independent scientific validation.

**Consequence:** the current app is a useful interface/prototype and a source of requirements, but its present rankings must not be represented as validated discoveries.

## 3. Non-negotiable scientific rules

1. **No synthetic-to-real substitution.** Synthetic fixtures may be used in automated tests only and must never enter a production analysis.
2. **Missing is not zero.** Missing, masked, invalid, out-of-range, or unsupported measurements remain missing with an explicit reason.
3. **No hidden fallback.** A failed network request or absent dataset must not silently switch to simulated values.
4. **Trace every value.** Each observation records provider, product/dataset identifier, version, source URL, retrieval time, units, spatial support, temporal support, processing history, and quality flags where available.
5. **Keep data types distinct.** Observations, model/reanalysis outputs, derived measurements, reference targets, assumptions, and test fixtures must be distinguishable in both schema and UI.
6. **Comparable support before comparison.** Do not compare values as though they share a resolution, projection, vertical datum, temporal window, or physical meaning when they do not.
7. **No arbitrary scientific thresholds.** Every target, tolerance, exclusion, and weight needs a source or must be explicitly labelled as a researcher-selected scenario parameter. Show sensitivity to those choices.
8. **No probability language for similarity scores.** A score is not a probability, confidence interval, safety rating, or validation result.
9. **Preserve uncertainty and coverage.** Report uncertainty where supported, data coverage, effective resolution, missingness, and the effect of resampling.
10. **Reproducibility.** A result must be regenerable from a saved analysis configuration and immutable dataset identifiers/checksums.

## 4. Proposed data architecture

Separate the application into four layers, even if the first deployment remains static:

### A. Source adapters
Independent adapters for each selected data product. Each adapter documents API/format, spatial and temporal coverage, units, resolution, licensing, limitations, retry policy, and validation rules.

### B. Normalized observation store
A versioned, documented schema. Minimum observation fields:

- `observation_id`, `candidate_id`, `feature_id`
- `value`, `unit`, `validity_status`, `quality_flags`
- `source_dataset_id`, `source_product_version`, `source_url`
- `retrieved_at`, `time_start`, `time_end`, `temporal_statistic`
- `native_resolution`, `effective_resolution`, `crs`, `vertical_datum`
- `processing_steps`, `uncertainty_value`, `uncertainty_method`

### C. Analysis engine
Pure, deterministic functions for unit conversion, spatial aggregation, feature derivation, missing-data handling, normalization, distance/similarity, coverage, uncertainty, and sensitivity analysis. The engine must not fetch data or invent defaults.

### D. Evidence and reporting
Every candidate result links back to its observations and transformations. Export a machine-readable JSON/CSV bundle plus a human-readable report with methods, dataset versions, limitations, and configuration.

## 5. Candidate scientific work packages

### WP1 — Data inventory and provenance
Create a machine-readable catalogue of candidate datasets. For every product, record what it can and cannot support. Verify product documentation and access before implementation. Do not infer availability from a map layer or a dataset name.

### WP2 — Earth terrain
Select an appropriate Earth DEM product with documented coverage and vertical reference. NASADEM is not global to the poles; candidate locations outside its valid coverage must be excluded from that data product or served by a separately documented alternative. Derive elevation, slope, and terrain ruggedness from actual raster data using documented algorithms, nodata masks, and physical distance calculations. Preserve native and effective resolutions.

### WP3 — Lunar and Martian terrain references
Acquire numerical gridded elevation products, not rendered map tiles. Candidate products include LOLA gridded topography for the Moon and MOLA MEGDR topography for Mars. Verify exact product IDs, versions, grid spacing, coordinate systems, radii/shape conventions, vertical references, masks, and download access before processing. Do not assume the two planetary products have interchangeable vertical datums or effective resolution.

### WP4 — Climate and thermal context
Use NASA POWER for Earth meteorological context with exact parameters, temporal range, climatology/period definition, and native grid resolution recorded. Clearly label it as gridded model/reanalysis-derived data. Planetary climate targets must come from a traceable planetary dataset/model or remain unavailable; do not manufacture Mars/Moon climate values from Earth values or generic factsheets.

### WP5 — Comparable terrain metrics
Define a defensible comparison scale and common metrics. Compare distributions and terrain morphology at matched effective support, not raw pixel-by-pixel values from incompatible grids. Explicitly handle projection, planetary radius, latitude-dependent cell dimensions, nodata, edge effects, and resampling. Document why each metric is physically meaningful for the stated research question.

### WP6 — Similarity method and uncertainty
Begin with transparent feature-level distances and unweighted or explicitly scenario-weighted summaries. Use feature-specific scaling based on documented physical ranges or robust empirical distributions. Report per-feature distance, data coverage, and sensitivity to weights and tolerances. Avoid arbitrary feature scores such as mineral, ice, or accessibility indices unless supported by actual products and validated derivations.

### WP7 — Validation
Separate software tests from scientific validation:
- Unit tests for units, coordinate transforms, masks, aggregation, missing data, and metric calculations.
- Integration tests using small real source-data samples with known provenance.
- Synthetic fixtures only for deterministic test cases, visibly marked as fixtures.
- Independent checks against published terrain statistics or established analog sites where appropriate.
- Negative controls and sensitivity experiments.
- A written validation report with failures and unresolved limitations.

## 6. First implementation sequence

1. Freeze `main`; work only on `scientific-rebuild` until the scientific pipeline passes review.
2. Extract the current embedded modules and identify the actual data contracts and dependencies before changing the UI.
3. Reconstruct the missing historical handoff/tests only if they can be recovered from Git history; otherwise document them as unavailable rather than inventing their contents.
4. Build a source catalogue and a reproducible, offline-capable data-processing pipeline before reconnecting it to the browser app.
5. Implement and validate one end-to-end vertical slice: a small set of Earth candidate regions, real Earth DEM-derived terrain metrics, and one numerical planetary DEM reference.
6. Add climate only after the terrain slice is reproducible; add more variables only when a defensible target product exists.
7. Replace the simulated global ranking with explicit data-coverage states. Until a real global pipeline exists, the app must not label the global scan as a real discovery.

## 7. Definition of done for a scientific result

A candidate cannot be called a ranked analog unless:
- all required features have valid, traceable observations;
- the source products and versions are recorded;
- measurements are physically comparable at stated effective resolution;
- missing-data and coverage rules are satisfied;
- the score can be independently reproduced from exported inputs/configuration;
- sensitivity and uncertainty are reported;
- the result is described as environmental similarity, not mission suitability.

## 8. Current implementation status and next validation

The initial repository recovery and baseline audit are complete on `scientific-rebuild`. The branch now contains extracted scientific modules, a deterministic test suite, CI, physical terrain-baseline handling, global longitude seam handling, explicit planetary import metadata, a narrow MOLA PDS3 crop converter, provenance manifests, and climate-source acceptance safeguards. See [SCIENTIFIC_AUDIT.md](./SCIENTIFIC_AUDIT.md) for the baseline findings.

**New real-data evidence (2026-12-10):** the MOLA MEGT/MEGC workflow has now downloaded and processed a genuine Olympus Mons-region PDS3 product, independently reconstructed every output crop cell, and verified the source and output checksums. The 20% terrain-pipeline threshold was only a permissive integration smoke test; the 90% diagnostic correctly returned `insufficient_coverage` and withheld footprint metrics. This is a real planetary-data integration success, not a validated analog result. The complete source identity, crop geometry, masks, checksums, coverage diagnostics and limitations are recorded in [REAL_DATA_VALIDATION.md](./REAL_DATA_VALIDATION.md).

The highest-priority remaining work is no longer interface development. It is genuine Earth acquisition and cross-world validation:

1. **Real Earth terrain fixture (blocking):** a researcher-selected WGS84 footprint still needs a genuine NASADEM retrieval. The downloader now has a credential-free `--dry-run` preflight, schema v1.1 CMR granule provenance, exact bbox/tile-inventory checks, and independent HGT/NUM verification. After acquisition, compare derived terrain metrics with an independent GIS calculation. No Earth footprint has been silently selected.
2. **Climate integration beyond the smoke test:** the production NASA POWER monthly parser has passed a live endpoint check in GitHub Actions. Browser-side integration, Open-Meteo live validation, ERA5 product selection, caching, rate-limit and failure behaviour remain outstanding. Parsers reject missing units, incomplete 2015–2024 windows and missing daily precipitation.
3. **Real Mars terrain fixture:** the first real MOLA MEGT/MEGC Olympus Mons-region crop is now processed and independently reconstructed cell-by-cell. Its MEGC coverage sensitivity is recorded, per-bin vertical uncertainty is explicitly marked `not_provided`, and the 90% footprint diagnostic correctly withholds metrics because coverage is insufficient. Independent GIS cross-checks and a scientifically acceptable reference footprint remain outstanding.
4. **Lunar terrain adapter:** implement a separate LOLA product adapter after selecting and verifying a specific GDRDEM product, its projection, sample type, scaling, coordinate frame and nodata rules. Do not reuse the MOLA parser by assumption.
5. **Matched-scale terrain comparison:** compare Earth and planetary terrain distributions at equivalent physical support, with explicit resampling, footprint, projection, mask and uncertainty rules. Means and standard deviations alone are not a validated analog metric.
6. **Scientific validation:** pre-register target variables and tolerances, use independent reference calculations and known analog regions, run negative controls and sensitivity experiments, and publish a limitations report.

`main` remains unchanged. Do not merge or deploy `scientific-rebuild` until real-data integration tests and independent validation are complete. Synthetic fixtures remain software tests only and must never be included in production evidence.
