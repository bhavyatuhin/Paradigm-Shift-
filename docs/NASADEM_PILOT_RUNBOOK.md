# NASADEM real-data pilot runbook

This workflow creates an authenticated, reproducible Earth-terrain acquisition. It does not choose an Earth location, invent a bounding box, or claim that a downloaded footprint is a planetary analog.

## One-time account setup

1. Use a NASA Earthdata Login account with access to NASA LP DAAC data.
2. In the GitHub repository, open **Settings → Secrets and variables → Actions**.
3. Add repository secrets named `NASA_EARTHDATA_USERNAME` and `NASA_EARTHDATA_PASSWORD`.
4. Never paste credentials into workflow inputs, issues, commits, notebooks or chat messages.

The workflow writes a short-lived `~/.netrc` file on its hosted runner with restrictive permissions and removes it in an `always()` step. Credentials are not printed or uploaded as artifacts.

## Choose the research footprint

The researcher must choose and document a WGS84 bounding box. Inputs are decimal degrees in this order: `west`, `south`, `east`, `north`.

NASADEM_HGT V001 covers longitudes -180° to 180° and latitudes 56°S to 60°N. Antimeridian-crossing boxes must be split into separate acquisitions. Keep the pilot small: the downloader retrieves complete 1° HGT/NUM source tiles intersecting the box, not a clipped raster.

This workflow intentionally does not choose Savar, Dhaka, or another site on the researcher's behalf. Record the scientific reason for the selected footprint before acquisition.

## Run it

1. Open **Actions → NASADEM real-data pilot**.
2. Select the branch containing the acquisition code, `feat/nasadem-real-data-pilot`.
3. Select **Run workflow** and enter the four bounding-box values.
4. The dry-run prints the exact expected 1° tile inventory and estimated HGT+NUM bytes before authentication.
5. The workflow downloads NASADEM HGT/NUM granules, creates the provenance manifest and independently verifies source checksums and coverage.
6. Download the `nasadem-real-data-pilot` artifact from the completed run.

## Acceptance conditions and interpretation

The workflow fails for invalid/out-of-coverage bounds, missing credentials, absent or conflicting CMR provenance, incomplete HGT/NUM pairs, checksum mismatches, or an incomplete tile inventory.

A green run means the source files and manifest passed integrity checks. It does **not** establish that the footprint is a suitable Earth analog, that NASADEM is bare-earth terrain, or that the terrain is comparable to the current Olympus Mons crop. Cross-world analysis remains blocked until both bodies meet compatible physical-support, source-quality and coverage requirements.

Keep the original granules, extracted HGT/NUM tiles, manifest and workflow URL together. Do not edit the source rasters. Import the paired bytes and manifest into the browser terrain workflow; its manifest gate independently checks provenance and source quality.
