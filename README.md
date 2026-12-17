# Paradigm Shift

**A scientific research instrument for reproducibly evaluating environmental analogs between real terrestrial environments and explicitly defined lunar or Martian regions.**

## Branch and deployment status

- `main` remains the original public-facing prototype and is intentionally preserved.
- `scientific-rebuild` is the isolated engineering and validation branch.
- The scientific rebuild has **not** been promoted to `main` or deployed. Do not treat experimental workflows as a validated public discovery system.

## What is implemented on `scientific-rebuild`

- A manual NASADEM real-data pilot workflow that accepts a researcher-selected WGS84 footprint, authenticates with repository secrets, downloads genuine HGT/NUM granules, independently verifies the manifest and publishes a 30-day artifact. See [the pilot runbook](docs/NASADEM_PILOT_RUNBOOK.md).

- Independently testable observation, unit-normalization, temporal, uncertainty, provenance, matching, profile, reporting and NASADEM terrain modules under `science/`.
- A deterministic matching engine that distinguishes similarity, evidence coverage, data quality and mission-suitability constraints. Missing, invalid, incompatible and synthetic observations are not silently scored as zero.
- Terrain derivatives that record native cell spacing, requested physical baseline, achieved directional baselines and output sampling spacing.
- Explicit metadata gates for imported planetary geographic grids.
- A label-driven MOLA MEGDR 128 px/degree PDS3 crop converter using paired MEGT elevation and MEGC observation-count products, with source/output checksums, an observed-count coverage-sensitivity curve and explicit unavailable per-bin vertical uncertainty.
- A NASADEM_HGT V001 acquisition and verification utility using NASA CMR via `earthaccess`. Its credential-free `--dry-run` preflight lists the expected 1° tile inventory and estimates HGT+NUM bytes. Real acquisition records schema v1.1 CMR granule metadata, exact collection identity and the researcher-selected bbox, then checks paired HGT/NUM dimensions and checksums. ZIP extraction rejects path traversal and oversized rasters.
- A separate NASADEM source verifier that reopens the downloaded HGT/NUM bytes and independently recomputes checksums, NUM histograms, valid/void counts, CMR granule identity and complete bbox tile coverage before terrain analysis.
- A browser-side NASADEM import gate that recomputes NUM histograms and paired HGT/NUM valid/void counts from the actual imported bytes before accepting manifest provenance.
- Browser-side NASA POWER and Open-Meteo climate adapters with strict unit checks. Open-Meteo is pinned to ERA5; monthly/daily candidate comparisons require the same complete 2015–2024 window, and missing daily precipitation is not prorated.
- Regression tests and GitHub Actions for the scientific modules, inline application syntax, climate-source contracts, MOLA converter and NASADEM ingestion utilities.

## Scientific scope and limitations

This is **not** a validated planetary site-selection system.

- The default global scan remains illustrative/simulated. Its candidate scores and highlighted cells are not real discoveries.
- Real-data discovery is a separate workflow. NASA POWER and Open-Meteo values are reanalysis/model outputs, not direct station or satellite measurements at each requested coordinate.
- The production NASA POWER monthly parser has passed a live endpoint smoke check in GitHub Actions. Browser-side climate integration and live Open-Meteo response validation remain outstanding; the source adapters reject responses that do not meet their current contracts.
- A real MOLA MEGDR/MEGC crop has been processed and independently checked against every source binary cell. Its MEGC count-sensitivity curve shows 32.25% coverage at the one-observation class and 17.67% at two observations; these are descriptive coverage figures, not acceptance thresholds. The tested Olympus Mons footprint fails the strict 90% valid-coverage requirement; no strict footprint terrain metric is reported. Per-bin vertical uncertainty is not provided.
- The NASADEM acquisition utility has automated synthetic-fixture tests, but a real Earthdata-authenticated HGT/NUM retrieval and independent verification for a research-selected footprint remain outstanding. The utility admits only NUM classes 1–23 with non-void elevations to the conservative SRTM-source comparison subset; other classes remain counted but excluded.
- The MOLA converter supports only the documented MOLA MEGDR 128 px/degree PDS3 MEGT/MEGC product form. It does not yet support PDS4 labels, LOLA products, projected polar grids or automatic browser import of manifests.
- Numeric LOLA terrain ingestion is not implemented. Planetary map layers are visual context, not numeric elevation.
- Earth and Mars temperature are not scored against each other until the measurands and temporal/spatial support are compatible. A terrestrial UNEP aridity index is not treated as a validated Mars dryness measure.
- Planetary terrain distributions still need further validation, including spatial autocorrelation, effective sample size, uncertainty and sensitivity analysis.
- Similarity is not a probability, confidence estimate, landing-safety assessment or mission-suitability determination. No result should be described as proof that an Earth location is equivalent to a planetary site.

Read:
- [Scientific baseline audit](docs/SCIENTIFIC_AUDIT.md)
- [Scientific rebuild plan](docs/SCIENTIFIC_REBUILD_PLAN.md)
- [Real-data validation record](docs/REAL_DATA_VALIDATION.md)
- [Science module notes](science/README.md)
- [NASADEM acquisition and MOLA converter instructions](tools/README.md)

## Run the tests

Requirements: Node.js 20+ and Python 3.12+.

```sh
npm run test:science
python -m unittest discover -s tests -p 'test_*.py'
```

GitHub Actions runs both commands on pushes to `scientific-rebuild` and on pull requests targeting `main` or `scientific-rebuild`.

All numeric fixtures in the tests are synthetic and are labelled as test-only. They are not project evidence. Real NASADEM retrieval requires a NASA Earthdata Login; credentials must never be committed to the repository.

## Project files

- `index.html` — browser application and its UI workflows.
- `science/` — pure scientific modules used by the application.
- `tests/` — Node and Python regression tests.
- `tools/` — data acquisition, verification and conversion utilities.
- `docs/` — audit findings and rebuild plan.

## Attribution and third-party services

The application uses third-party libraries, fonts, map resources and scientific data services. Preserve the source attribution and applicable licenses for each product. NASADEM source HGT/NUM and MOLA converter outputs retain SHA-256 checksums in their manifests. Check current product-specific license and attribution requirements before redistributing any downloaded data.

## License

No project license has been selected. Do not describe this repository as open source under a specific license until an appropriate license file is added and checked against the challenge/submission terms.
