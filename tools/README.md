# MOLA MEGDR regional crop preparation

The first real planetary terrain adapter is intentionally narrow: it accepts the **MOLA MEGDR 128 px/degree PDS3 median-topography image (MEGT)** together with its matching **observations-per-bin image (MEGC)**.

## Verified source product

NASA PDS Geosciences Node directory:

https://pds-geosciences.wustl.edu/mgs/mgs-m-mola-5-megdr-l3-v1/mgsl_300x/meg128/

For example, the paired north-polar tile:
- **MEGT88N000HB.LBL** + **MEGT88N000HB.IMG**
- **MEGC88N000HB.LBL** + **MEGC88N000HB.IMG**

The MEGT label identifies a 5632 × 11520 simple-cylindrical grid at 128 pixels/degree, with planetocentric latitude, east-positive longitude, a 3396 km spherical reference radius, signed big-endian 16-bit integer samples in metres, and median observed topography per bin. The label explicitly states that values are interpolated where no observations fall in a bin. The paired MEGC label identifies an unsigned 8-bit number-of-observations-per-bin raster with matching dimensions and map geometry.

The converter uses MEGC to mask cells below the chosen observation-count threshold (default 1). A positive count means at least one MOLA shot contributed; it does not imply dense or uniform sampling. The manifest preserves the count histogram and valid-cell fraction.

## Download and run

Download the four files for the same tile from the PDS directory. Keep the labels paired with the images.

Example crop command (bounds are latitude-min, latitude-max, east-longitude-min, east-longitude-max):

~~~powershell
python tools/mola_megdr_to_ascii.py --dem-label MEGT88N000HB.LBL --dem-image MEGT88N000HB.IMG --count-label MEGC88N000HB.LBL --count-image MEGC88N000HB.IMG --bounds 58 60 30 32 --min-count 1 --output data/processed/mola/MEGT88N000HB_58_60N_30_32E.asc
~~~

The command creates:
- an ESRI ASCII elevation crop in metres, with count-masked cells set to -9999;
- a JSON manifest containing product IDs, versions, coordinate system, vertical datum, body radius, temporal support, crop geometry, count coverage, source-file SHA-256 checksums and output checksum.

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

It does not yet support PDS4 XML labels, LOLA products, projected polar rasters, longitude-wrapping crops, or automatic manifest import in the browser. It does not download the data. Software tests use synthetic fixtures only; a real PDS tile still needs to be processed and independently checked before any scientific result is claimed.
