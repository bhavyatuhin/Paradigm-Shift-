# NASADEM real-data pilot runbook

This workflow creates the first authenticated, reproducible Earth-terrain acquisition for the scientific rebuild. It does not choose an Earth location, invent a bounding box, or claim that a downloaded footprint is a planetary analog.

## One-time account setup

1. Use a NASA Earthdata Login account with access to NASA LP DAAC data.
2. In the GitHub repository, open **Settings → Secrets and variables → Actions**.
3. Add two repository secrets:
   - `NASA_EARTHDATA_USERNAME`
   - `NASA_EARTHDATA_PASSWORD`
4. Never paste these credentials into a workflow input, issue, commit, notebook, or chat message.

The workflow writes a short-lived `~/.netrc` file on its hosted runner with restrictive permissions and deletes it in an `always()` step. The secrets are not printed or uploaded as artifacts.

## Choose the research footprint

A researcher must decide and document the WGS84 bounding box before acquisition. The workflow requires four decimal-degree inputs in this order:

- `west`
- `south`
- `east`
- `north`

The current NASADEM_HGT V001 pipeline supports longitudes from -180 to 180 and latitudes from 56°S to 60°N. Antimeridian-crossing boxes must be split into separate acquisitions. Keep the pilot small: the downloader retrieves whole 1° HGT/NUM source tiles intersecting the selected box, not a clipped raster.

For a Bangladesh pilot, a researcher could evaluate a small footprint around a selected field site, but this runbook intentionally does not select Savar, Dhaka, or any other location on the researcher's behalf. Record why the chosen site is relevant before running the workflow.

## Run it

1. Open **Actions → NASADEM real-data pilot**.
2. Choose the `feat/nasadem-real-data-pilot` branch (or the branch carrying this workflow).
3. Select **Run workflow** and enter the four bounding-box values.
4. The first step runs the existing credential-free dry-run and prints the expected 1° tile inventory and estimated HGT+NUM bytes.
5. The workflow authenticates with the configured secrets, downloads the NASADEM HGT/NUM source products, creates the provenance manifest, and runs the independent verifier.
6. Download the `nasadem-real-data-pilot` artifact from the completed workflow run.

## Acceptance conditions

The workflow fails if the footprint is outside NASADEM coverage, credentials are missing, CMR returns no valid granules, HGT/NUM pairs are incomplete or inconsistent, the source manifest is incomplete, any checksum changes, or the manifest does not cover the complete expected tile inventory.

A green run means the downloaded source files and manifest passed the repository's independent integrity checks. It does **not** establish that the footprint is a suitable Earth analog, that NASADEM is bare-earth terrain, or that its terrain is comparable to the current Olympus Mons crop. Cross-world analysis remains blocked until the same physical footprint, effective support, source-quality rules and coverage requirements are satisfied for both bodies.

## After a successful run

Keep the original downloaded granules, extracted HGT/NUM tiles, `nasadem-source-manifest.json`, workflow URL and verification output together. Do not edit the source rasters. Import the paired HGT/NUM bytes and manifest into the browser terrain workflow; the app's manifest gate independently checks the provenance and source quality before analysis.
