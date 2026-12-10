# NASADEM HGT/NUM acquisition and verification

The NASADEM acquisition utility retrieves real **NASADEM_HGT V001** granules through NASA's Common Metadata Repository (CMR) using the `earthaccess` client. The requested bounding box must be selected and documented by the researcher; the tool does not choose a location or generate terrain data.

## Product contract

- Product: NASADEM Merged DEM Global 1 arc second V001 (`NASADEM_HGT`), DOI [10.5067/MEaSUREs/NASADEM/NASADEM_HGT.001](https://doi.org/10.5067/MEaSUREs/NASADEM/NASADEM_HGT.001).
- Collection concept ID: `C2763264762-LPCLOUD`.
- HGT: 3601 × 3601 headerless signed 16-bit big-endian integers, north-to-south rows; merged DEM elevations are metres relative to the EGM96 geoid; `-32768` is the void sentinel.
- NUM: 3601 × 3601 headerless unsigned 8-bit source/quality classes, spatially paired with HGT.
- Coverage: land from 56°S to 60°N; 1° × 1° tiles at 1 arc-second posting.
- Official interpretation: [NASADEM User Guide V13](https://lpdaac.usgs.gov/documents/2237/NASADEM_User_Guide_V13.pdf).

The conservative comparison path admits only NUM classes **1–23** (SRTM-source cells) with non-void HGT values. NUM 0 is water; classes 41–246 identify other source/fill families; 250 is interpolation; 251 is quad-edge averaging; 255 is ERROR. These classes are retained in the manifest histogram but excluded from the conservative source set. The tool does not treat unknown or absent NUM values as SRTM.

## Retrieve and verify a researcher-selected footprint

Install the optional NASA Earthdata client and authenticate with your own NASA Earthdata Login. `earthaccess` uses the configured Earthdata authentication; do not place credentials in command-line arguments, source files or GitHub commits.

```sh
python -m pip install -r requirements-data.txt
python tools/fetch_nasadem.py \
  --bbox WEST SOUTH EAST NORTH \
  --output-dir data/raw/nasadem
```

Before authenticating or downloading, run the same command with `--dry-run` to validate the researcher-selected bbox and list the complete expected 1° tile inventory with an estimated HGT+NUM byte count. Dry-run uses only the Python standard library and performs no Earthdata login, CMR query or download. The normal command below performs the real acquisition only after the bbox is selected.

The bounding box is WGS84 longitude/latitude in decimal degrees, with `west south east north` order. It must be inside the product's spatial coverage. Antimeridian-crossing requests must be split into two requests. The tool searches CMR using the exact collection concept ID `C2763264762-LPCLOUD` (rather than relying only on a product-name/version match), then independently checks that every returned granule declares that same collection ID before downloading. Missing or conflicting collection provenance fails closed. CMR returns granules whose footprints intersect the requested bounding box; the downloaded source tiles remain whole 1° tiles and are not automatically cropped to the bounding box. The tool safely extracts HGT/NUM/SWB files when packaged in ZIP archives and requires complete HGT/NUM pairs for each reported tile.

Outputs:
- `downloads/` — untouched downloaded granule files/archives;
- extracted `.hgt`, `.num` and optional `.swb` source files;
- `nasadem-source-manifest.json` — schema v1.1.0 with dataset identity, exact CMR collection identity, unique granule concept IDs and available granule metadata, researcher-selected bounding box, raw archive checksums, HGT/NUM SHA-256 checksums, dimensions, NUM class counts, conservative valid-cell fractions and independently decoded source samples.

The verification pass independently decodes HGT bytes as big-endian signed 16-bit integers and pairs each cell with its NUM byte. It checks exact dimensions, matching tile corners and complete sample counts. It does not alter source rasters, resample them or claim that a particular footprint is scientifically appropriate.

After acquisition, run the separate verifier against the saved manifest and its containing directory:

```sh
python tools/verify_nasadem.py --manifest data/raw/nasadem/nasadem-source-manifest.json
```

The verifier reopens the original HGT/NUM bytes, recomputes SHA-256 digests, independently decodes the paired rasters, and reconciles every NUM histogram, conservative SRTM-valid count, void count, valid-cell fraction and selected source sample against the manifest. It also reconciles each unique CMR granule record with the concept-ID list, checks the exact collection identity, validates the saved WGS84 bbox, and requires the complete 1° tile inventory implied by that bbox (not merely a nonempty subset). It rejects missing files, path escapes, duplicate tile records, changed bytes and inconsistent metadata. A successful check verifies source integrity and manifest consistency; it does not validate the scientific suitability of the chosen footprint.

The downloader fails closed if CMR returns duplicate HGT/NUM files for the same tile or if any returned tile has only one member of the pair. It does not silently overwrite an earlier source file or omit a partially retrieved tile; resolve the source ambiguity or retry the acquisition before using the manifest.

## Connect to the existing terrain engine

The browser terrain module validates schema v1.1.0, the exact CMR collection and granule records, the researcher-selected bbox and its complete expected tile inventory before checking imported HGT/NUM bytes. Older v1.0.0 manifests are intentionally rejected because they do not carry the new required CMR and coverage provenance; reacquire the source manifest with the current downloader. The browser applies the conservative NUM 1–23 source mask during common-scale terrain analysis. Import the paired source files into the existing NASADEM tile workflow; retain the generated manifest with the analysis export. The acquisition utility deliberately does not rewrite or pre-process the HGT/NUM grids.

A successful download and byte-level verification establish source-file integrity and format consistency, not scientific validation of an Earth–Mars comparison. A selected footprint still needs adequate coverage, documented research rationale, matched physical support and independent terrain-analysis checks.

# MOLA MEGDR regional crop preparation

The first real planetary terrain adapter is intentionally narrow: it accepts the **MOLA MEGDR 128 px/degree PDS3 median-topography image (MEGT)** together with its matching **observations-per-bin image (MEGC)**.

## Verified source product

NASA PDS Geosciences Node directory:

https://pds-geosciences.wustl.edu/mgs/mgs-m-mola-5-megdr-l3-v1/mgsl_300x/meg128/

For example, the paired north-polar tile:
- **MEGT88N000HB.LBL** + **MEGT88N000HB.IMG**
- **MEGC88N000HB.LBL** + **MEGC88N000HB.IMG**

The MEGT label identifies a 5632 × 11520 simple-cylindrical grid at 128 pixels/degree, with planetocentric latitude, east-positive longitude, a 3396 km spherical reference radius, signed big-endian 16-bit integer samples in metres, and median observed topography per bin. The label explicitly states that values are interpolated where no observations fall in a bin. The paired MEGC label identifies an unsigned 8-bit number-of-observations-per-bin raster with matching dimensions and map geometry.

The converter uses MEGC to mask cells below the chosen observation-count threshold (default 1). A positive count means at least one MOLA shot contributed; it does not imply dense or uniform sampling. The manifest preserves the count histogram, valid-cell fraction, and a descriptive coverage-sensitivity curve at every positive MEGC count class actually present in the crop. These are observed data classes, not recommended or scientifically validated thresholds.

## Download and run

Download the four files for the same tile from the PDS directory. Keep the labels paired with the images.

Example crop command (bounds are latitude-min, latitude-max, east-longitude-min, east-longitude-max):

~~~powershell
python tools/mola_megdr_to_ascii.py --dem-label MEGT88N000HB.LBL --dem-image MEGT88N000HB.IMG --count-label MEGC88N000HB.LBL --count-image MEGC88N000HB.IMG --bounds 58 60 30 32 --min-count 1 --output data/processed/mola/MEGT88N000HB_58_60N_30_32E.asc
~~~

The command creates:
- an ESRI ASCII elevation crop in metres, with count-masked cells set to -9999;
- a JSON manifest containing product IDs, versions, coordinate system, vertical datum, body radius, temporal support, crop geometry, count coverage, source-file SHA-256 checksums, output checksum and an explicit `not_provided` per-bin vertical-uncertainty status (MEGC observation counts are not an uncertainty estimate).

If the requested crop has no cells meeting the count threshold, the converter stops rather than creating an empty dataset.

## Import into the application

The current planetary-grid importer accepts only preconverted geographic ASCII grids with explicit metadata. Copy the following values from the generated manifest into the grid-import fields:
- body, dataset, dataset ID, version and source URL;
- coordinate-system name, latitude type and longitude direction;
- vertical datum and body reference radius;
- elevation units (metres).

The importer currently requires planetocentric latitude and east-positive longitude. The metadata in the manifest is user-supplied to the browser application; it is not independently re-verified there. The source hashes remain in the manifest and should be retained alongside every analysis export.

## Deliberate limits

This adapter supports only the verified MOLA MEGT/MEGC 128 px/degree PDS3 product version described above. It rejects different sample encodings, non-identity scaling/offset, mismatched MEGT/MEGC geometry, nonzero image record pointers, unsupported projections, and crops outside the source tile.

It does not yet support PDS4 XML labels, LOLA products, projected polar rasters, longitude-wrapping crops, or automatic manifest import in the browser. The converter itself does not download the data.

## Real-data integration evidence

A genuine Olympus Mons-region MOLA tile pair (MEGT44N180HB / MEGC44N180HB) has now been downloaded in GitHub Actions, converted and independently checked against every source binary cell. The resulting crop contains 81,920 cells, of which 26,422 meet the minimum one-observation mask. Source and output checksums, count histogram, and crop geometry were independently reconciled.

The crop was also passed through the common metric-grid terrain pipeline. A permissive 20% coverage configuration succeeded as a software integration smoke test, while the strict 90% diagnostic returned `insufficient_coverage` and withheld terrain distributions. The permissive threshold is not a scientific acceptance criterion. This one crop does not establish a validated Earth–Mars analog result.

See [the complete real-data validation record](../docs/REAL_DATA_VALIDATION.md) and [the workflow artifact](https://github.com/bhavyatuhin/Paradigm-Shift-/actions/runs/48608768575). The real source binaries are retained as a workflow artifact rather than committed to the repository.

Software unit tests still use synthetic fixtures to verify code paths; they are not scientific observations.
