# Paradigm Shift — Scientific Baseline Audit

**Audit branch:** `scientific-rebuild`  
**Baseline branch inspected:** `main` at `81c5627326d6269c834f87c5c5c236183edab2fd`  
**Audit type:** Static source inspection plus external documentation review. No live API request or numerical validation is claimed in this report.

## Executive finding

The existing application is not merely a visual mock-up. It contains substantial, carefully written scientific infrastructure: an observation schema, unit conversion, temporal and uncertainty modules, provenance graph, deterministic matching engine, terrain processing, live climate adapters, and a real-discovery workflow.

However, these modules are embedded in one large HTML file, have no tracked automated test suite in the repository, and several important parts of the Earth-to-planet comparison pipeline are incomplete or scientifically under-specified. The right strategy is to recover and test the existing work, then repair the scientific contracts and data adapters—not throw the project away or assume the current results are validated.

## 1. Repository and history recovery

The current Git tree has four files at its root: `.nojekyll`, `README.md`, `SHA256SUMS.txt`, and `index.html` (about 2.19 MB).

The README links to `docs/DEVELOPMENT_HANDOFF.md` and a `tests/` directory. Neither path exists in the current tree. Inspection of the repository's available commit history and historical trees found no tracked commit containing either path. The checksum manifest lists several of those missing files, but that does not recover their contents. They must be treated as unavailable from this repository history unless found in another user-owned copy or local working directory.

The application has 26 inline script blocks, including substantial independent modules. The source should be extracted into separately testable files only after a baseline test harness exists; do not rewrite or reformat the application first.

## 2. Existing scientific infrastructure found

| Embedded module / layer | Existing capability | Audit status |
|---|---|---|
| `AnalogDataCore` | Observation validation, explicit unit conversion, dataset registry, provenance, coverage | Exists; needs tests |
| `AnalogUncertainty` | Standard uncertainty classification and propagation rules | Exists; needs tests |
| `AnalogTemporal` | Time windows, aggregation metadata, staleness and coverage | Exists; needs tests |
| `AnalogProvenance` | Lineage graph and deterministic SHA-256 fingerprints | Exists; needs tests |
| `AnalogMatching` | Deterministic feature matching, missing-data gates, similarity, evidence coverage, data quality, constraints and sensitivity | Exists; needs tests and method review |
| `AnalogMissionProfiles` | Versioned illustrative profiles with target-status distinctions | Exists; target sources need verification |
| `AnalogReport` | Reproducible JSON/CSV report construction | Exists; needs tests |
| `EAEReal` | Optional imported NASA POWER-derived climate grid; currently only two real-data features in that adapter | Exists; build tool and grid absent |
| `EAELive` | Browser-side NASA POWER and Open-Meteo historical weather requests | Exists; live responses not verified by this static audit |
| `EAETerrain` | NASADEM HGT/NUM parsing and terrain metrics; generic ASCII grid terrain calculations | Exists; important comparison issues below |
| `EAEDiscovery` | Candidate CSV/manual/local lattice, live climate retrieval, imported terrain, planetary reference grid, evidence-based evaluation and exports | Exists; candidate scope and planetary import are limited |

The matching engine explicitly separates similarity, evidence coverage, data quality and mission suitability. It also refuses to score missing or invalid observations as zero and can return `insufficient_evidence`. These are valuable foundations to preserve.

## 3. High-priority scientific defects and gaps

### P0 — Planetary DEM import is not yet a real MOLA/LOLA adapter

The current planetary path accepts **ESRI ASCII grids in geographic latitude/longitude only**. It assumes cell values are already elevation values in metres and uses a user-supplied or hard-coded spherical body radius.

It does not parse PDS labels, PDS image data, sample types, byte order, scaling factors, offsets, map-projection metadata, coordinate-frame metadata, or product-specific nodata conventions. It cannot ingest the standard MOLA MEGDR or LOLA GDRDEM products directly. It rejects projected grids, so high-resolution LOLA polar stereographic products cannot be used.

This is not a minor file-format inconvenience. If a user converts a PDS image to ASCII incorrectly, raw digital numbers, planetary radius, or scaled values could be mistaken for topographic elevation.

**Required repair:** build explicit, label-driven import adapters for selected MOLA and LOLA products. Validate label/image consistency, sample type, endianness, scale/offset, map projection, latitude convention, longitude domain, radius/datum, nodata, and product/version. Start with global equirectangular products; add polar stereographic support as a separate, properly projected implementation. Keep raw product values and transformed elevation values traceable.

### P0 — Earth and planetary terrain are not compared at a matched physical scale

The terrain engine uses a single integer `stride` for the Earth NASADEM grid and the imported planetary grid. NASADEM is 1 arc-second (about 30 m); MOLA MEGDR 128 pixels/degree and LOLA LDEM_64 are each roughly 0.46–0.47 km per pixel at the equator. A single shared stride cannot make both grids use the same physical derivative baseline.

The code reports a `slopeBaselineM`, but `stride` changes the finite-difference stencil while slope samples are still calculated at every valid native cell. It therefore needs to distinguish:
- native input cell spacing;
- derivative baseline / terrain support scale;
- output sampling interval;
- footprint size and effective coverage.

The current observation adapter reports a fixed 30 m spatial resolution for every NASADEM-derived metric, including slope and terrain ruggedness, even when the derivative stencil uses a larger baseline.

**Required repair:** specify a physical analysis scale in metres. Derive an independent integer stencil for each grid at the candidate latitude; record the achieved baseline and its mismatch from the requested baseline. Sample/aggregate output cells in a documented way. Put native resolution, output spacing and derivative support in separate metadata fields. Do not compare slope or roughness metrics when achieved support scales differ beyond an explicit tolerance.

### P0 — Planetary reference target tolerance is an unvalidated heuristic

The current `useRefTargets()` converts a planetary reference site's mean slope into a target value and uses the within-site standard deviation as a tolerance, with an arbitrary minimum tolerance of 0.5 degrees. The same pattern is used for terrain ruggedness with a minimum tolerance of 1 m.

Within-site spatial variability is not automatically a scientifically justified tolerance for a candidate match. It depends on footprint size, sampling, resolution, autocorrelation, and the terrain distribution. A point mean ± spatial standard deviation is also not equivalent to comparing two terrain distributions.

**Required repair:** first compare distributions at matched scale (e.g. predeclared quantiles or a documented distribution-distance method), or require the researcher to specify a tolerance and justify it. Keep within-site variability as a descriptive statistic, not an automatically authoritative match tolerance. Run sensitivity analysis for all researcher-selected tolerances and weights.

### P1 — NASA POWER spatial resolution is recorded incorrectly

The live adapter records NASA POWER meteorological resolution as `0.5°` without distinguishing latitude and longitude. NASA's MERRA-2 meteorological source grid is 0.5° latitude by 0.625° longitude. The POWER documentation also warns users to request data no higher than native resolution.

**Required repair:** record the actual grid support as 0.5° latitude × 0.625° longitude (and product-specific resolution if it differs), rather than one isotropic 0.5° value. Report the source grid-cell support and the requested coordinate separately; a point API response is not a point observation at the exact coordinate.

### P1 — Climate parser unit metadata is optional

The POWER and Open-Meteo parsers reject a unit when it is present and unexpected, but accept a response when unit metadata is absent. They return a `unitsStated` flag, but the observations can still be emitted without requiring that flag.

**Required repair:** require the documented unit fields (or a separately verified API contract version) before emitting a usable observation. Missing units must be an explicit rejected/unknown result, not an assumed unit.

### P1 — Open-Meteo source identity is not pinned

The Open-Meteo URL requests the Historical Weather API but does not explicitly select `models=era5`, while the source metadata labels the result ERA5. The API supports multiple historical model products and a best-match selection. The requested model must be pinned or the actual returned model must be captured in provenance.

**Required repair:** pin the intended model explicitly (e.g. ERA5) and record returned model, grid cell, elevation, units and API metadata. If the service cannot return a stable product identity, do not label the result as a single fixed model.

### P1 — Missing daily precipitation is silently prorated

The Open-Meteo parser accepts years with at least 90% valid daily values and scales precipitation by `n / pn` to compensate for missing days. That is an imputation, not an observed annual total, and no imputation method/uncertainty is reported.

**Required repair:** either require complete annual coverage for precipitation, or implement a named, predeclared imputation method that records missing days, assumptions and uncertainty. Do not silently prorate.

### P1 — Climate windows and temporal support need to be explicit

The live historical adapters use 2015–2024 (ten years), not a standard 30-year climate-normal period. A ten-year recent-period analysis can be useful, but it must be named as such and not presented as a climatological normal. The separate POWER climatology path does not record the period represented in its result.

**Required repair:** distinguish a long-term climate normal from a recent decadal period. Use an explicit, documented date window; record exact years, complete-year coverage, daily/monthly aggregation method, leap-year handling, and data version. A candidate climate variable must not be compared with a planetary target until an appropriate planetary climate dataset and compatible temporal/physical meaning are identified.

### P1 — The NASA POWER-derived global grid build is not recoverable here

The `EAEReal` layer references `tools/build_climate_grid.py` and a separate `eae-grid/1` JSON file. Neither the build tool nor the generated grid is present in the repository history. The browser-side `EAELive` adapter is separate and should be audited independently; it does not prove that the missing global grid builder exists.

**Required repair:** either recover the original tool and dataset from a local copy, or replace it with a newly documented, tested and reproducible pipeline. Do not silently treat the older fine-grid workflow as available.

### P1 — NASADEM NUM metadata needs exact interpretation

The code assumes a byte-per-pixel `.num` raster and flags values 250, 251 and 255 as interpolated. NASADEM's user guide confirms the NUM layer is byte-valued, but its complete class mapping must be implemented from the current guide rather than relying on an unverified subset. The SRTM HGT file dimensions, big-endian integer storage and EGM96 vertical reference are documented; the product guide must remain the canonical source for NASADEM-specific details.

**Required repair:** parse the NUM class mapping from the product guide, preserve raw class counts, and separate observed/merged/fill categories exactly as documented. Never label all HGT values as direct observations.

### P2 — Global candidate discovery is not implemented with global real data

The real-discovery workflow accepts manually entered candidates, CSVs, candidates copied from the illustrative scan, and a user-defined local lattice. It does not run a globally exhaustive, real-data candidate search. The demo scan remains illustrative and must remain separate.

**Required repair:** after a validated source pipeline exists, implement a spatially explicit candidate-generation strategy with documented land mask, sampling density, exclusions, data availability and compute limits. A global scan should report its actual evaluated coverage and excluded regions; never infer global completeness from a sample.

### P2 — No automated test suite is tracked

The repository currently has no tracked `tests/` directory despite the README and checksum manifest mentioning one.

**Required repair:** add Node's built-in test runner for the pure JavaScript modules, synthetic fixtures for algorithmic unit tests, small real-data samples for integration tests, and reproducible CI. Synthetic fixtures must be labelled test-only and must never be admitted into production evidence.

## 4. Source product facts to preserve in adapters

### Earth — NASADEM

- Product: NASADEM Merged DEM Global 1 arc second V001 (`NASADEM_HGT`), DOI `10.5067/MEaSUREs/NASADEM/NASADEM_HGT.001`.
- Nominal posting: 1 arc-second, approximately 30 m.
- Coverage: land from 60°N to 56°S.
- Merged integer HGT elevations are relative to EGM96 geoid.
- Product files are flat binary, big-endian, 3601 rows × 3601 columns.
- The NUM product is byte-valued; class mapping must follow the product guide.
- This product is a 2000-era surface model and includes canopy/building heights; it is not a current bare-earth DEM.

Canonical documentation:
- https://lpdaac.usgs.gov/products/nasadem_hgtv001/
- https://lpdaac.usgs.gov/documents/2237/NASADEM_User_Guide_V13.pdf
- https://doi.org/10.5067/MEaSUREs/NASADEM/NASADEM_HGT.001

### Mars — MOLA MEGDR

- PDS Geosciences Node identifies MEGDR as global topographic maps derived by binning MOLA altimetry profiles.
- Published resolutions include 4, 16, 32, 64 and 128 pixels per degree.
- The maintained archive is now PDS4; image data must be interpreted with its PDS label and coordinate-system metadata.
- The final MOLA PEDR/MEGDR products use the IAU 2000 coordinate system.

Canonical documentation:
- https://pds-geosciences.wustl.edu/missions/mgs/megdr.html
- https://pds-geosciences.wustl.edu/missions/mgs/mola.html

### Moon — LOLA GDRDEM

- LOLA GDRDEM products are gridded, binned/interpolated altimetry products.
- Global standard products use equirectangular/simple cylindrical projection; high-resolution polar products use polar stereographic projection.
- Global equirectangular LDEM products include 4, 16, 64, 128, 256, 512 and 1024 pixels per degree; higher-resolution polar products are separate products.
- PDS labels and scaling/offset metadata are essential to converting digital numbers to height or planetary radius correctly.

Canonical documentation:
- https://pds-geosciences.wustl.edu/missions/lro/lola.htm
- https://ode.rsl.wustl.edu/moon/pagehelp/Content/Missions_Instruments/Lunar%20Reconnaissance%20Orbiter%20%28LRO%29/LOLA/GDR/GDRDEM.htm
- https://pds-geosciences.wustl.edu/missions/lro/lola_faq.htm

### Earth climate — NASA POWER / MERRA-2

- NASA POWER meteorological source data are primarily MERRA-2 at 0.5° latitude × 0.625° longitude.
- MERRA-2 is a reanalysis/assimilation product, not a point weather-station observation or direct satellite measurement at each requested coordinate.
- POWER temporal products are processed through a hierarchy; monthly, annual and climatology values are aggregates, not independent source model runs.
- The selected POWER community and temporal product must be recorded because user-community output units/availability may differ.

Canonical documentation:
- https://power.larc.nasa.gov/docs/methodology/data/sources_meteorology/
- https://power.larc.nasa.gov/docs/methodology/communities/
- https://power.larc.nasa.gov/docs/methodology/data/processing/
- https://power.larc.nasa.gov/docs/services/api/temporal/climatology/
- https://power.larc.nasa.gov/docs/services/api/temporal/monthly/

### Earth climate — Open-Meteo Historical Weather

- Historical Weather API serves ERA5 at about 0.25° and ERA5-Land at about 0.1°, among other model products.
- Explicitly select the intended model; do not call a best-match result ERA5 unless the model is pinned or the returned metadata proves it.
- Record API response model/grid/elevation and exact time window.

Canonical documentation:
- https://open-meteo.com/en/docs/historical-weather-api
- https://github.com/open-meteo/open-meteo/blob/main/openapi/historical-weather.yml

## 5. Recommended implementation order

1. Recover baseline modules from the current HTML into a testable working tree without changing application behavior.
2. Add deterministic unit tests for data core, uncertainty, temporal, provenance, matching and terrain modules.
3. Fix the physical-scale contract: native resolution, derivative baseline, output spacing, footprint and coverage.
4. Implement label-driven MOLA/LOLA import for one selected global equirectangular product per body, with product-specific tests and provenance.
5. Build a small, fully reproducible terrain comparison experiment using a limited set of real Earth and planetary tiles at a matched physical scale.
6. Compare terrain distributions and test sensitivity; do not automatically convert within-site standard deviation to matching tolerance.
7. Repair climate provenance, model selection, units, missing-data rules and time-window handling.
8. Add broader Earth datasets and global candidate generation only after the pilot passes validation.

## 6. What this audit does not claim

- No NASA POWER or Open-Meteo live API response was successfully verified in this audit.
- No MOLA, LOLA or NASADEM binary data tile was downloaded and processed in this audit.
- No current candidate ranking has been independently validated.
- No mission-site suitability, safety or probability claim is supported.
- Static source inspection identifies risks and requirements; it is not a substitute for unit, integration and scientific validation tests.


## 7. Additional cross-checks from the first executable test run

The first GitHub Actions run executed 16 deterministic tests. Fifteen passed; the initial matching-engine test fixture failed because it marked a value as `derived` without supplying `processingHistory`. The data core correctly rejected it with `DERIVED_WITHOUT_HISTORY`. The fixture was corrected to include an explicit synthetic derivation record. This is evidence that the validator enforces provenance requirements; it is not a production-code defect.

The synthetic planar DEM test passed: the current terrain engine's Horn-style slope calculation returned the analytical slope expected from the specified planetary radius and grid spacing. This is a narrow algorithmic unit test only; it does not validate real raster orientation, PDS import, edge handling, or cross-body comparability.

### P0 — The Mars climate profile compares unlike physical quantities

The existing `mars-cold-arid-terrain-ops` profile uses a Mars average-temperature target near 214 K, cited from a Mars factsheet. The Earth live climate adapter supplies 2 m air temperature from reanalysis. The profile's own caveat acknowledges that Mars factsheet values are surface/near-surface averages and Earth values are generally 2 m air temperature, but the temperature feature remains required and is not programmatically blocked from scoring.

A caveat alone is not a sufficient safeguard when the engine can still produce a numerical match. The Mars target and Earth observation must share a defined measurand: surface skin temperature versus air temperature, measurement/model height, local time, season, averaging period, spatial support, and coordinate convention. Until a compatible Mars dataset and comparison definition are available, this feature must be informational/unavailable for cross-world scoring. The same principle applies to any variable whose physical definition differs across bodies.

The profile's aridity feature is safer: it requires a UNEP-style precipitation/potential-evapotranspiration method, while the older `EAEReal` adapter explicitly creates a different project-defined precipitation index. The matching engine's `methodMustMatch: 'UNEP'` should reject that index. Preserve this distinction; do not relabel the project index as UNEP aridity.

### P1 — Candidate climate records need common temporal support

Both the POWER monthly parser and Open-Meteo parser accept a subset of complete years (at least eight of ten). Different candidate coordinates may therefore be evaluated over different actual years. Even when each individual record reports coverage, comparing their averages can confound spatial differences with different temporal windows.

**Required repair:** for a multi-candidate comparison, establish one common temporal window and common valid-year set before ranking. Either require the same complete years at every candidate, or compute and report a documented common intersection. Do not compare candidate means across different periods without an explicit temporal-comparability warning and a sensitivity analysis.

### P1 — Planetary/global raster edge handling needs periodic longitude support

The generic planetary grid sampler converts the requested centre longitude into the grid's 0–360 or -180–180 domain, but the sampler does not wrap neighbour indices across a global longitude seam. Footprints near the prime meridian or antimeridian can therefore count valid global raster cells as outside-grid/missing and fail coverage or distort slope/roughness metrics.

**Required repair:** add explicit periodic-longitude metadata and wrap neighbour sampling only for verified global periodic grids. Regional tiles must not wrap. Add deterministic tests at both longitude seams, including footprints crossing 0° and 180°.

### P1 — DEM metric semantics must distinguish source values from derived products

NASADEM is a merged/reprocessed DEM product, not a raw pointwise elevation instrument reading. The current observation adapter labels the nearest NASADEM raster sample `observed`, while other footprint metrics are `derived`. The interface's phrase "dataset value" is more precise than "direct observation".

**Required repair:** define evidence classes precisely. Preserve the fact that a cell value is taken directly from a named raster, while describing the raster itself as a processed elevation product. Do not let `observed` imply an in-situ ground survey or raw altimetry shot. Derived metrics must include their processing history and scale metadata.


## 8. Implemented on `scientific-rebuild` after the audit

The following repairs are now present in the branch and are covered by deterministic automated tests:

1. **Scientific modules separated from the HTML.** The data core, uncertainty, temporal, provenance, matching, mission-profile, report and terrain modules now live under `science/` and are loaded directly by `index.html`. The application no longer runs duplicate inline copies of those eight modules.
2. **Automated test baseline.** A dependency-free Node test suite and GitHub Actions workflow are tracked. The completed CI run for the Mars climate comparability regression passed; the latest strict climate-adapter changes and their new source-contract tests are committed but their GitHub Actions runs are still queued, so those newest changes are not yet reported as CI-verified. The workflow also syntax-checks all remaining inline application scripts and runs the Python PDS converter tests.
3. **Physical terrain scale.** The terrain engine now accepts a requested baseline in metres and independently chooses east-west and north-south cell strides for each raster at the site's latitude. It records requested baseline, achieved x/y baselines, native cell spacing and output sampling spacing separately. The discovery tab defaults to a 500 m analysis baseline (a practical initial scale near the native spacing of global MOLA 128 px/degree and LOLA LDEM_64 grids; it is not a universal scientific constant and remains configurable).
4. **Global longitude seam.** Verified 360-degree global geographic grids now wrap neighbour columns across their longitude seam. Regional grids do not wrap. A regression test covers a footprint crossing the 0/360-degree seam.
5. **Observation provenance.** Terrain observations now preserve the actual body, dataset ID, coordinate frame, time support and scale. DEM cell values are no longer labelled as in-situ observations; all terrain values are classified as derived from a processed raster product, with processing history.
6. **Planetary metadata gate.** The generic planetary grid path no longer silently falls back to a default body radius. It requires explicit Mars/Moon identity, product-specific radius, planetocentric latitude, east-positive longitude, elevation units already converted to metres, coordinate-system name, vertical datum, product ID/version and source URL/DOI. The UI asks for these values and refuses incomplete or unsupported metadata. This does not replace a native PDS importer; it prevents incomplete ASCII imports from entering the comparison workflow.
7. **No automatic tolerance from site spread.** Importing a planetary reference site's means now creates targets with blank tolerances. The within-site standard deviation is descriptive only. A researcher must provide a separately justified tolerance before the target can be evaluated.
8. **Climate labels and grid spacing.** The discovery heading no longer calls reanalysis "measured data". NASA POWER's MERRA-2 native angular grid is recorded as 0.5° latitude × 0.625° longitude; local candidate lattice spacing uses a conservative 0.625° minimum and warns that this does not guarantee distinct grid cells at high latitudes.
9. **Cross-world climate comparability gate.** Mars profile temperature is informational/unavailable until Mars surface or near-surface temperatures can be compared with an explicitly matched Earth measurand. The terrestrial UNEP aridity index is also informational/unavailable as a Mars dryness proxy. The incompatible temperature hard constraints were removed, so those values cannot silently exclude candidates.
10. **Strict live-climate acceptance rules.** NASA POWER and Open-Meteo responses must include the documented units. Open-Meteo requests explicitly pin ERA5. POWER monthly and Open-Meteo daily comparisons require the full common 2015–2024 window at every candidate; incomplete years or daily values are rejected rather than prorated. The local climate cache key was versioned to invalidate records accepted under the old rules. Source-contract tests guard these rules; they do not constitute a live-service integration test.

### Still open after these repairs

- Native PDS3/PDS4 MOLA and LOLA import with label-driven decoding, scaling/offset and product-specific projection/coordinate metadata.
- Polar stereographic terrain support for lunar and Martian polar products.
- A common physically comparable terrain-distribution method (not only means and standard deviations).
- Live-service integration verification for NASA POWER and Open-Meteo, including current response shape, unit metadata, rate-limit behaviour and cache/provenance round trips. The stricter parsers are covered by source-contract tests, but live API responses have not yet been independently verified.
- A matched planetary/Earth climate measurand. The current Mars average-temperature target and Earth 2 m air temperature must not be scored as if they were the same quantity.
- Real-data integration tests using small, checksum-verified NASADEM, MOLA and LOLA samples.
- Independent scientific validation and sensitivity analysis.

The application has **not** yet been promoted to `main` or deployed from this branch. No real NASADEM/MOLA/LOLA tile was processed during these software tests; the terrain tests are synthetic algorithm fixtures only.


## 9. Further engine and terrain safeguards added after the baseline audit

- **Replicate handling:** the matching engine no longer selects one record merely because multiple same-support observations are mutually consistent. Without an explicit aggregation model and covariance information, replicate sets remain unresolved and cannot drive scores or hard constraints.
- **Ranking eligibility:** only verified profiles with verified target statuses and verified tolerance bases enter the scientific `ranking`. Researcher-supplied and illustrative analyses are exposed separately as `scenarioRanking`.
- **Terrain distributions:** terrain analyses now retain 21-quantile summaries for elevation, slope and Riley-style ruggedness. A new distribution-distance function computes an empirical Wasserstein-1 distance for slope/ruggedness only when physical footprint, derivative baselines and output sampling match. It returns physical distance, not a similarity probability.

These changes do **not** close the major terrain gap: output samples remain on each raster's native spacing. A common-scale resampling/aggregation method with anti-aliasing and explicit uncertainty/quality propagation is still required before NASADEM and MOLA/LOLA distributions can be compared. Nor do they supply verified planetary targets or global candidate data.


## 10. Cross-scale terrain and climate audit findings / repairs

- The NASA POWER source metadata previously represented its meteorological grid with one scalar 0.625° resolution. It now records the anisotropic 0.5° latitude × 0.625° longitude increments; the observation schema validates and includes both axes in support identity.
- Between-year standard deviations from 2015–2024 annual summaries are now stored as temporal variability, not measurement uncertainty. This avoids treating annual climate variability as a standard error under an unverified independence assumption.
- Climate features require explicit time-period start and end dates. The default NASA POWER source is now the 2015–2024 monthly product; a climatology whose averaging period is not explicit is not scored.
- The unsupported Mars climate profile (Earth 2 m air temperature versus Mars surface/near-surface average, plus an illustrative precipitation target) was removed from the real-data provider. The real-data benchmark and shortlist no longer issue a cross-world climate ranking without a matched Mars dataset.
- Terrain distributions now have a common-scale route: area-weighted source DEM elevation aggregation onto a local metric output grid before calculating slope and Riley TRI. Upsampling is refused; a source-cell coverage threshold is required; near-polar use is rejected; provenance records source spacing and aggregation.
- Real-data discovery now compares imported planetary reference terrain against candidate NASADEM terrain using slope/TRI Wasserstein-1 distances when footprint, output spacing, derivative baseline and resampling policy match. These are physical distances, not a combined analog rank.

**Remaining high-priority limitations:** the common-grid terrain route still needs live MOLA/LOLA + NASADEM end-to-end verification on real tiles, including mask/void behaviour and actual achieved grid support. The local tangent-plane resampler is not a polar solution. LOLA polar stereographic products remain unsupported. No verified Mars climate target product or global geologic/mineralogical/atmospheric analog dataset is integrated. A scientifically validated overall planetary analog rank is therefore still unavailable.


## 11. Source-quality and checksum requirements

- Cross-scale NASADEM analysis now requires paired HGT + NUM tiles and SHA-256 hashes for both. The common-grid resampler includes only NUM 1–23 SRTM-source pixels; water, all auxiliary DEM fills, interpolation, quad-edge averaging, ERROR and unknown classes are excluded from the elevation aggregation.
- Planetary cross-world terrain comparison requires a checksum-backed source manifest and a positive observation-count mask (MEGC for MOLA). A user-imported DEM without this provenance can be analysed descriptively but cannot enter the distribution comparison.
- The output records the common grid, source-cell coverage, quality policy, source hashes, body, coordinate conventions and vertical datum. Absolute elevation is not compared between bodies.


## 12. End-to-end real-data evidence and current blockers

The 2026-12-08 MOLA integration run downloaded MEGT44N180HB + MEGC44N180HB and independently verified every output cell against the source binary arrays. Crop: 81,920 cells, 26,422 valid (32.2534%). All source labels/images are checksum-recorded.

At 18.65°N, 226.2°E, 10 km footprint, 500 m output spacing and 500 m derivative baseline:
- permissive pipeline smoke test (0.2 source and footprint coverage thresholds): 702/1,257 output cells valid (55.847%), mean accepted-bin source area coverage 71.194%, 203 slope samples and 203 TRI samples;
- strict 0.9 diagnostic: only 220/1,257 cells valid (17.502%), no reportable slope or TRI distribution, status `insufficient_coverage`;
- the exact site-centre sample is a void, so no centre elevation is reported.

The permissive run verifies the implementation against real planetary data; it is not evidence that the site passes a defensible comparison threshold. The strict diagnostic demonstrates that this MOLA crop/site cannot support the application's 90% coverage policy at the tested footprint and scale. Do not lower the threshold merely to obtain a score.

**Remaining blockers to a real planetary analog analysis:**
1. Import and checksum a real Earth NASADEM HGT+NUM tile covering an actual Earth analog candidate, then run the cross-world comparator against a checksum-backed MOLA reference manifest.
2. Find a pre-specified MOLA/LOLA reference footprint with sufficient observed-bin coverage at the chosen common physical scale, or select a better-supported planetary DEM product. Do not choose the site solely because it has convenient data coverage.
3. Validate source-mask/void behavior and sensitivity to output spacing, derivative baseline, footprint radius and coverage thresholds on multiple real locations.
4. Add matched planetary climate measurements with compatible measurands, time periods, local-time/season definitions and spatial scales. Earth 2 m air temperature and precipitation remain context only.
5. Add geology/mineralogy, radiation and other mission-relevant environment data with traceable sources and compatible physical definitions.
6. Only after independent validation and a justified missing-data/uncertainty model should the project produce an overall analog ranking. Until then, report per-domain physical distances and explicit non-assessable states, not a single planetary analog score.
