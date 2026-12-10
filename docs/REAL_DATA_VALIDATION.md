# Real-data validation record

**Working branch:** `scientific-rebuild`  
**Record date:** 2026-12-10  
**Scope:** First live MOLA terrain ingestion and pipeline integration check. This is not an Earth–Mars analog result.

## Mars source acquisition

The `MOLA real-data integration` GitHub Actions workflow downloaded the paired NASA PDS MEGDR 128 px/degree products and labels for the Olympus Mons-region crop:

- MEGT: `MEGT44N180HB.LBL` + `MEGT44N180HB.IMG`
- MEGC: `MEGC44N180HB.LBL` + `MEGC44N180HB.IMG`
- Product: `MGS-M-MOLA-5-MEGDR-L3-V1.0`, product version 2.0
- Crop: 17.5–19.5° planetocentric latitude, 225.0–227.5° east longitude
- Output: 256 rows × 320 columns (81,920 cells)
- Count mask: MEGC >= 1 observation per bin
- Accepted observed-bin cells: 26,422 (32.2534%); masked cells: 55,498

The PDS labels identify signed big-endian 16-bit MEGT metre values and unsigned 8-bit MEGC counts, with matching grid geometry. The MEGT product contains interpolated values in bins without observations; those bins were excluded using MEGC rather than treated as observations. The paired product does not provide per-bin vertical uncertainty; the manifest records this as `not_provided`, and MEGC counts are explicitly not treated as an uncertainty estimate.

## Independent crop verification

The workflow independently reconstructed every exported crop cell from the original MEGT and MEGC binaries. The verification report returned `PASS` and reconciled:

- all 81,920 output cells;
- all 26,422 accepted and 55,498 masked cells;
- the complete MEGC count histogram;
- the exported grid checksum;
- SHA-256 checksums for both source labels and both source images.

Source image SHA-256 values:

| File | SHA-256 |
|---|---|
| `megt44n180hb.img` | `951de9b021808027f4b96e4fa82e1f4f9e621b2ddf978bc2ef235cd3d7dbf3c5` |
| `megc44n180hb.img` | `22d6e0817dfbe86c2fc54646cb09bce7f777dc936d06c559717614d47d0b097c` |

The independent verifier also recomputes the count-threshold coverage curve directly from MEGC bytes. The thresholds below are the positive observation-count classes actually present in the crop, not recommended or scientifically validated cutoffs:

| Minimum MEGC observations per bin | Valid cells | Fraction of crop |
|---:|---:|---:|
| 1 | 26,422 | 32.2534% |
| 2 | 14,472 | 17.6660% |
| 3 | 3,152 | 3.8477% |
| 4 | 1,177 | 1.4368% |
| 5 | 170 | 0.2075% |
| 6 | 53 | 0.0647% |
| 7 | 5 | 0.0061% |
| 8 | 1 | 0.0012% |

The coverage curve is a descriptive sensitivity diagnostic. It makes the sparse spatial support explicit and is independently reconciled against the original count raster; it does not establish that any observation threshold is scientifically adequate.

The workflow also passed a common-grid terrain-pipeline smoke test for a 10 km radius footprint centered at 18.65°N, 226.2°E, with 500 m output spacing and a 500 m derivative baseline. The permissive 20% coverage threshold is explicitly a software integration threshold only:

- 702 / 1,257 output cells were valid (55.85%);
- 203 cells supported slope calculations;
- the nearest-to-center source sample was a void, so no center elevation was reported.

The strict 90% diagnostic correctly returned `insufficient_coverage`: only 220 / 1,257 cells (17.50%) were valid, and the workflow withheld the footprint metrics. This failure is retained as evidence of the coverage gate working, not relaxed or reclassified as a pass.

## Current interpretation

This is the first verified real planetary DEM integration slice. It demonstrates source retrieval, label-driven parsing, observation-count masking, provenance, independent cell reconstruction, and terrain-engine ingestion for this specific MOLA crop.

It does **not** establish:
- that the crop is a validated Mars reference target;
- that the terrain metrics are scientifically validated analog criteria;
- that Earth and Mars terrain have been compared;
- that the Olympus Mons footprint satisfies the stricter 90% coverage gate;
- that a global or regional analog ranking is available.

Absolute elevation values are not directly comparable between Earth and Mars because their vertical references differ. The next comparison must use carefully matched physical support and appropriate relative/morphological terrain metrics, with explicit masks, footprint coverage, uncertainty and sensitivity analysis.

## Earth data remains outstanding

The NASADEM acquisition path now queries the exact CMR collection concept ID `C2763264762-LPCLOUD` and rejects granules whose metadata does not prove membership in that collection. Manifest schema v1.1 records unique CMR granule identities and available metadata alongside the exact researcher-selected WGS84 bbox. The independent verifier reconciles the granule records, validates the bbox and requires the complete 1° tile inventory implied by it; the browser import gate enforces the same schema and selection contract.

No genuine NASADEM footprint has yet been acquired for this experiment. The Earth footprint must be explicitly selected and recorded before acquisition. The downloader retrieves complete 1° source tiles intersecting the requested bbox; it does not silently crop those source files to the bbox. Earthdata credentials must remain outside source control and logs.

The MOLA workflow artifact and its verification outputs are retained in the GitHub Actions run:
https://github.com/bhavyatuhin/Paradigm-Shift-/actions/runs/48613345182

The real source binaries are not committed to the repository. Their PDS product identity and checksums are recorded above and in the workflow artifact manifest.
