#!/usr/bin/env python3
"""Independently verify a MOLA crop against the original MEGT/MEGC binary samples."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import statistics
import struct
from pathlib import Path

try:
    from .mola_megdr_to_ascii import parse_pds3_label
except ImportError:
    # Also supports direct execution: python tools/verify_mola_crop.py
    from mola_megdr_to_ascii import parse_pds3_label


def number(value: str, name: str) -> float:
    token = str(value).strip().split()[0]
    try:
        return float(token)
    except (ValueError, IndexError) as exc:
        raise ValueError(f"Cannot parse numeric label field {name}: {value!r}") from exc


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def verify(args: argparse.Namespace) -> dict:
    dem_label, dem_image = Path(args.dem_label), Path(args.dem_image)
    count_label, count_image = Path(args.count_label), Path(args.count_image)
    grid_path, manifest_path = Path(args.grid), Path(args.manifest)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    dem = parse_pds3_label(dem_label)
    g, image, proj = dem["global"], dem["objects"]["IMAGE"], dem["objects"]["IMAGE_MAP_PROJECTION"]
    count_meta = parse_pds3_label(count_label)
    count_global = count_meta["global"]
    count_image_meta = count_meta["objects"]["IMAGE"]
    count_proj = count_meta["objects"]["IMAGE_MAP_PROJECTION"]
    for key in ("DATA_SET_ID", "PRODUCT_VERSION_ID", "TARGET_NAME"):
        if g.get(key) != count_global.get(key):
            raise AssertionError(f"MEGT and MEGC labels disagree on {key}.")
    if g.get("DATA_SET_ID") != "MGS-M-MOLA-5-MEGDR-L3-V1.0" or g.get("TARGET_NAME", "").upper() != "MARS":
        raise AssertionError("Source labels do not identify the supported MOLA Mars MEGDR dataset.")
    if g.get("PRODUCT_VERSION_ID") != "2.0":
        raise AssertionError("Source labels do not identify MOLA product version 2.0.")
    for key in ("LINES", "LINE_SAMPLES"):
        if image.get(key) != count_image_meta.get(key):
            raise AssertionError(f"MEGT and MEGC image geometry disagrees on {key}.")
    if int(number(image.get("SAMPLE_BITS"), "MEGT SAMPLE_BITS")) != 16 or str(image.get("SAMPLE_TYPE", "")).strip().upper() != "MSB_INTEGER":
        raise AssertionError("MEGT must be 16-bit MSB_INTEGER elevation.")
    if int(number(count_image_meta.get("SAMPLE_BITS"), "MEGC SAMPLE_BITS")) != 8 or str(count_image_meta.get("SAMPLE_TYPE", "")).strip().upper() != "UNSIGNED_INTEGER":
        raise AssertionError("MEGC must be 8-bit unsigned observation counts.")
    for key in ("MAP_PROJECTION_TYPE", "MAP_RESOLUTION", "CENTER_LATITUDE", "CENTER_LONGITUDE",
                "LINE_PROJECTION_OFFSET", "SAMPLE_PROJECTION_OFFSET", "COORDINATE_SYSTEM_NAME",
                "POSITIVE_LONGITUDE_DIRECTION", "A_AXIS_RADIUS", "B_AXIS_RADIUS", "C_AXIS_RADIUS"):
        if proj.get(key) != count_proj.get(key):
            raise AssertionError(f"MEGT and MEGC map labels disagree on {key}.")

    lines = int(number(image["LINES"], "IMAGE.LINES"))
    samples = int(number(image["LINE_SAMPLES"], "IMAGE.LINE_SAMPLES"))
    resolution = number(proj["MAP_RESOLUTION"], "MAP_RESOLUTION")
    center_lat = number(proj["CENTER_LATITUDE"], "CENTER_LATITUDE")
    center_lon = number(proj["CENTER_LONGITUDE"], "CENTER_LONGITUDE")
    line_offset = number(proj["LINE_PROJECTION_OFFSET"], "LINE_PROJECTION_OFFSET")
    sample_offset = number(proj["SAMPLE_PROJECTION_OFFSET"], "SAMPLE_PROJECTION_OFFSET")
    lat_min, lat_max, lon_min, lon_max = args.bounds
    if manifest.get("cropBounds") != {
        "latitude": [lat_min, lat_max],
        "longitudeEast": [lon_min, lon_max],
    }:
        raise AssertionError("Manifest crop bounds differ from the independently requested crop bounds.")
    if manifest.get("countMask", {}).get("minimumObservationsPerBin") != args.min_count:
        raise AssertionError("Manifest observation-count threshold differs from the verifier threshold.")

    uncertainty = manifest.get("measurementUncertainty") or {}
    if (uncertainty.get("status") != "not_provided"
            or "MEGC counts are not an uncertainty estimate" not in uncertainty.get("reason", "")):
        raise AssertionError("Manifest must explicitly state that MOLA per-bin vertical uncertainty is not provided.")
    row_start = max(0, math.ceil(line_offset - 1 - (lat_max - center_lat) * resolution - 1e-10))
    row_end = min(lines - 1, math.floor(line_offset - 1 - (lat_min - center_lat) * resolution + 1e-10))
    col_start = max(0, math.ceil(sample_offset - 1 + (lon_min - center_lon) * resolution - 1e-10))
    col_end = min(samples - 1, math.floor(sample_offset - 1 + (lon_max - center_lon) * resolution + 1e-10))
    if row_start > row_end or col_start > col_end:
        raise AssertionError("The requested crop contains no source pixel centres.")

    raw_lines = grid_path.read_text(encoding="ascii").splitlines()
    header = dict(line.split(maxsplit=1) for line in raw_lines[:6])
    ncols, nrows = int(header["ncols"]), int(header["nrows"])
    nodata = int(header["NODATA_value"])
    grid = [[int(v) for v in line.split()] for line in raw_lines[6:]]
    expected_rows, expected_cols = row_end - row_start + 1, col_end - col_start + 1
    if (nrows, ncols) != (expected_rows, expected_cols) or len(grid) != nrows or any(len(row) != ncols for row in grid):
        raise AssertionError("ASCII grid dimensions do not match independently derived source window.")

    cellsize = 1.0 / resolution
    expected_xll = center_lon + ((col_start + 1) - sample_offset) / resolution - cellsize / 2
    expected_yll = center_lat + (line_offset - (row_end + 1)) / resolution - cellsize / 2
    for key, expected in (("cellsize", cellsize), ("xllcorner", expected_xll), ("yllcorner", expected_yll)):
        actual = float(header[key])
        if not math.isclose(actual, expected, rel_tol=0, abs_tol=1e-10):
            raise AssertionError(f"ASCII grid {key} is {actual}, expected {expected} from PDS pixel geometry.")

    if not math.isclose(resolution, 128.0, rel_tol=0, abs_tol=1e-9):
        raise AssertionError("The source label is not the supported 128-pixel/degree product.")

    expected_size_dem = lines * samples * 2
    expected_size_count = lines * samples
    if dem_image.stat().st_size != expected_size_dem or count_image.stat().st_size != expected_size_count:
        raise AssertionError("Downloaded binary dimensions do not match the PDS label.")

    values, histogram, masked = [], {}, 0
    with dem_image.open("rb") as dem_stream, count_image.open("rb") as count_stream:
        for out_row, source_row in enumerate(range(row_start, row_end + 1)):
            dem_stream.seek(source_row * samples * 2 + col_start * 2)
            dem_raw = dem_stream.read(ncols * 2)
            count_stream.seek(source_row * samples + col_start)
            count_raw = count_stream.read(ncols)
            if len(dem_raw) != ncols * 2 or len(count_raw) != ncols:
                raise AssertionError(f"Short source read at row {source_row}.")
            source_elevations = struct.unpack(">" + str(ncols) + "h", dem_raw)
            for out_col, (elevation, count) in enumerate(zip(source_elevations, count_raw)):
                histogram[str(count)] = histogram.get(str(count), 0) + 1
                expected = elevation if count >= args.min_count else nodata
                actual = grid[out_row][out_col]
                if actual != expected:
                    raise AssertionError(
                        f"Cell mismatch at output row {out_row}, column {out_col}: "
                        f"grid={actual}, source-derived={expected}, count={count}."
                    )
                if count >= args.min_count:
                    if elevation == -32768:
                        raise AssertionError("A valid-count cell contains the MEGT void sentinel.")
                    values.append(elevation)
                else:
                    masked += 1

    if not values:
        raise AssertionError("The selected crop contains no cells meeting the observation-count threshold.")
    if manifest.get("productId") != g.get("PRODUCT_ID") or manifest.get("countProductId") != count_global.get("PRODUCT_ID"):
        raise AssertionError("Manifest product IDs do not match the downloaded PDS labels.")
    if manifest.get("countMask", {}).get("validCells") != len(values):
        raise AssertionError("Manifest valid-cell count differs from independent source verification.")
    if manifest.get("countMask", {}).get("maskedCells") != masked:
        raise AssertionError("Manifest masked-cell count differs from independent source verification.")
    if manifest.get("countMask", {}).get("countHistogram") != histogram:
        raise AssertionError("Manifest observation-count histogram differs from independent source verification.")
    # Rebuild the coverage curve independently from source MEGC bytes, not from
    # the converter's manifest summary.
    sensitivity = []
    for threshold in sorted(int(value) for value, count in histogram.items() if int(value) > 0 and count > 0):
        valid_at_threshold = sum(count for value, count in histogram.items() if int(value) >= threshold)
        sensitivity.append({
            "minimumObservationsPerBin": int(threshold),
            "validCells": valid_at_threshold,
            "validFraction": valid_at_threshold / (nrows * ncols),
        })
    if manifest.get("countMask", {}).get("coverageSensitivity") != sensitivity:
        raise AssertionError("Manifest count-threshold coverage sensitivity differs from independently decoded MEGC bytes.")
    if manifest.get("outputGrid", {}).get("sha256") != sha256(grid_path):
        raise AssertionError("Manifest output-grid checksum does not match the generated ASCII grid.")

    expected_sources = {
        dem_label.name.lower(): dem_label,
        dem_image.name.lower(): dem_image,
        count_label.name.lower(): count_label,
        count_image.name.lower(): count_image,
    }
    source_records = manifest.get("sourceFiles")
    if not isinstance(source_records, list) or len(source_records) != 4:
        raise AssertionError("Manifest must contain exactly four paired MEGT/MEGC label and image source records.")
    seen_sources = set()
    for source in source_records:
        name = Path(str(source.get("name", ""))).name.lower()
        source_path = expected_sources.get(name)
        if source_path is None or name in seen_sources or source.get("sha256") != sha256(source_path):
            raise AssertionError(f"Source checksum missing, duplicated or incorrect for {source.get('name')}.")
        seen_sources.add(name)
    if seen_sources != set(expected_sources):
        raise AssertionError("Manifest source-file records do not cover both labels and both binary images.")

    ordered = sorted(values)
    def quantile(p: float) -> float:
        pos = (len(ordered) - 1) * p
        lo, hi = math.floor(pos), math.ceil(pos)
        return ordered[lo] + (ordered[hi] - ordered[lo]) * (pos - lo)

    return {
        "verification": "PASS",
        "verificationMethod": "Every exported crop cell was independently reconstructed from the original big-endian MEGT samples and paired unsigned MEGC counts.",
        "productId": manifest["productId"],
        "countProductId": manifest["countProductId"],
        "cropBounds": manifest["cropBounds"],
        "gridDimensions": {"rows": nrows, "columns": ncols},
        "observationCountThreshold": args.min_count,
        "validCells": len(values),
        "maskedCells": masked,
        "totalCells": nrows * ncols,
        "validFraction": len(values) / (nrows * ncols),
        "countHistogram": histogram,
        "elevationM": {
            "minimum": min(values),
            "p05": quantile(0.05),
            "median": quantile(0.5),
            "mean": statistics.fmean(values),
            "p95": quantile(0.95),
            "maximum": max(values),
        },
        "sourceSHA256": {p.name: sha256(p) for p in (dem_label, dem_image, count_label, count_image)},
        "outputGridSHA256": sha256(grid_path),
        "scientificScope": "Observed-bin MOLA median topography for this crop only; not a global terrain ranking, analog validation, or mission-suitability result.",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dem-label", required=True)
    parser.add_argument("--dem-image", required=True)
    parser.add_argument("--count-label", required=True)
    parser.add_argument("--count-image", required=True)
    parser.add_argument("--grid", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--bounds", nargs=4, type=float, required=True)
    parser.add_argument("--min-count", type=int, default=1)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    result = verify(args)
    Path(args.output).write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
