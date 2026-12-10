#!/usr/bin/env python3
"""Prepare a count-masked geographic ASCII crop from a matched MOLA MEGDR PDS3 tile pair.

This adapter intentionally supports one exact, documented product family:
MOLA MEGDR V1.0, product version 2.0, 128 pixels/degree, MEGT median
topography plus the matching MEGC observations-per-bin raster.

It does not guess PDS scaling, byte order, map projection, datum or coordinates.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import struct
from pathlib import Path
from typing import Any

NODATA = -9999
EXPECTED_DATA_SET = "MGS-M-MOLA-5-MEGDR-L3-V1.0"
SOURCE_URL = "https://pds-geosciences.wustl.edu/mgs/mgs-m-mola-5-megdr-l3-v1/mgsl_300x/meg128/"
PROVIDER = "NASA Planetary Data System Geosciences Node / MOLA Team"
DATASET_NAME = "Mars Orbiter Laser Altimeter (MOLA) MEGDR 128 px/degree median topography"


class PDS3Error(ValueError):
    """Raised when a PDS3 label or raster does not match the supported product contract."""


def _unquote(value: str) -> str:
    value = value.strip()
    if value.startswith('"'):
        end = value.find('"', 1)
        return value[1:end] if end >= 0 else value[1:].strip()
    if value.startswith("'"):
        end = value.find("'", 1)
        return value[1:end] if end >= 0 else value[1:].strip()
    return value


def parse_pds3_label(path: str | Path) -> dict[str, Any]:
    """Parse scalar PDS3 keywords and the IMAGE / IMAGE_MAP_PROJECTION objects."""
    text = Path(path).read_text(encoding="ascii", errors="replace")
    global_fields: dict[str, str] = {}
    objects: dict[str, dict[str, str]] = {}
    current: str | None = None
    in_comment = False

    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if in_comment:
            if "*/" not in line:
                continue
            line = line.split("*/", 1)[1].strip()
            in_comment = False
            if not line:
                continue
        if line.startswith("/*"):
            if "*/" not in line[2:]:
                in_comment = True
                continue
            line = line.split("*/", 1)[1].strip()
            if not line:
                continue
        if line.upper() == "END":
            break

        match = re.match(r"^OBJECT\s*=\s*([A-Z0-9_]+)\s*$", line, re.I)
        if match:
            current = match.group(1).upper()
            objects.setdefault(current, {})
            continue
        if re.match(r"^END_OBJECT\b", line, re.I):
            current = None
            continue

        match = re.match(r"^([A-Z0-9_^]+)\s*=\s*(.*?)\s*$", line, re.I)
        if not match:
            continue
        key = match.group(1).upper()
        value = _unquote(match.group(2))
        if current:
            objects.setdefault(current, {})[key] = value
        else:
            global_fields[key] = value

    if global_fields.get("PDS_VERSION_ID", "").upper() != "PDS3":
        raise PDS3Error("Expected a PDS_VERSION_ID = PDS3 label.")
    return {"global": global_fields, "objects": objects}


def _num(value: str | None, key: str) -> float:
    if value is None:
        raise PDS3Error(f"Required PDS keyword is missing: {key}")
    match = re.search(r"[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][-+]?\d+)?", value)
    if not match:
        raise PDS3Error(f"PDS keyword {key} is not numeric: {value!r}")
    return float(match.group(0))


def _text(fields: dict[str, str], key: str) -> str:
    value = fields.get(key)
    if value is None or not str(value).strip():
        raise PDS3Error(f"Required PDS keyword is missing: {key}")
    return str(value).strip().strip('"').strip("'")


def _image_pointer(label: dict[str, Any]) -> str:
    raw = _text(label["global"], "^IMAGE")
    quoted = re.findall(r'"([^"]+)"', raw)
    if quoted:
        pointer = re.search(r',\s*(\d+)\s*\)', raw)
        if pointer and int(pointer.group(1)) != 1:
            raise PDS3Error("Only a detached IMAGE beginning at record 1 is supported by this MOLA adapter.")
        return Path(quoted[0]).name
    if raw.strip().startswith("("):
        raise PDS3Error("Unsupported PDS ^IMAGE pointer syntax.")
    return Path(raw.split(",")[0].strip().strip("() ")).name


def _validate_file_pointer(label: dict[str, Any], image_path: Path) -> None:
    expected = _image_pointer(label).lower()
    if expected != image_path.name.lower():
        raise PDS3Error(f"Label points to {expected}, but supplied image is {image_path.name}.")


def _extract_product(label_path: str | Path, image_path: str | Path, kind: str) -> dict[str, Any]:
    label_path, image_path = Path(label_path), Path(image_path)
    parsed = parse_pds3_label(label_path)
    g = parsed["global"]
    image = parsed["objects"].get("IMAGE", {})
    projection = parsed["objects"].get("IMAGE_MAP_PROJECTION", {})

    _validate_file_pointer(parsed, image_path)
    if _text(g, "DATA_SET_ID") != EXPECTED_DATA_SET:
        raise PDS3Error(f"Unsupported MOLA dataset: {g.get('DATA_SET_ID')!r}")
    product_id = _text(g, "PRODUCT_ID").upper()
    required_prefix = "MEGT" if kind == "dem" else "MEGC"
    if not product_id.startswith(required_prefix):
        raise PDS3Error(f"{kind} label must identify a {required_prefix} product, got {product_id}.")
    if _text(g, "TARGET_NAME").upper() != "MARS":
        raise PDS3Error("MOLA product target is not Mars.")
    version = _text(g, "PRODUCT_VERSION_ID")
    if version != "2.0":
        raise PDS3Error(f"Unsupported MOLA product version {version}; expected 2.0.")

    lines = int(_num(image.get("LINES"), "IMAGE.LINES"))
    samples = int(_num(image.get("LINE_SAMPLES"), "IMAGE.LINE_SAMPLES"))
    bits = int(_num(image.get("SAMPLE_BITS"), "IMAGE.SAMPLE_BITS"))
    sample_type = _text(image, "SAMPLE_TYPE").upper()
    expected_type = "MSB_INTEGER" if kind == "dem" else "UNSIGNED_INTEGER"
    expected_bits = 16 if kind == "dem" else 8
    if sample_type != expected_type or bits != expected_bits:
        raise PDS3Error(f"Unsupported {kind} sample encoding: {sample_type}/{bits}; expected {expected_type}/{expected_bits}.")
    if kind == "dem":
        if _text(image, "UNIT").upper() != "METER":
            raise PDS3Error("MEGT values must be in metres.")
        scale = _num(image.get("SCALING_FACTOR", "1"), "IMAGE.SCALING_FACTOR")
        offset = _num(image.get("OFFSET", "0"), "IMAGE.OFFSET")
        if scale != 1 or offset != 0:
            raise PDS3Error("This MEGT adapter expects native metre values with identity scale/offset; refusing to guess a transform.")
    elif "UNIT" in image:
        raise PDS3Error("Unexpected physical unit on the MEGC observation-count image.")

    record_bytes = int(_num(g.get("RECORD_BYTES"), "RECORD_BYTES"))
    file_records = int(_num(g.get("FILE_RECORDS"), "FILE_RECORDS"))
    bytes_per_sample = bits // 8
    if record_bytes != samples * bytes_per_sample or file_records != lines:
        raise PDS3Error("PDS record dimensions do not match IMAGE dimensions and sample type.")
    expected_size = record_bytes * file_records
    actual_size = image_path.stat().st_size
    if actual_size != expected_size:
        raise PDS3Error(f"{image_path.name} size mismatch: expected {expected_size} bytes from label, found {actual_size}.")

    projection_type = _text(projection, "MAP_PROJECTION_TYPE").upper()
    if projection_type != "SIMPLE CYLINDRICAL":
        raise PDS3Error(f"Unsupported MOLA projection: {projection_type}.")
    coordinate_name = _text(projection, "COORDINATE_SYSTEM_NAME").upper()
    longitude_direction = _text(projection, "POSITIVE_LONGITUDE_DIRECTION").upper()
    if coordinate_name != "PLANETOCENTRIC" or longitude_direction != "EAST":
        raise PDS3Error("Only the labelled planetocentric, east-positive MOLA grid is supported.")
    resolution = _num(projection.get("MAP_RESOLUTION"), "IMAGE_MAP_PROJECTION.MAP_RESOLUTION")
    if not math.isclose(resolution, 128.0, rel_tol=0, abs_tol=1e-9):
        raise PDS3Error(f"Unsupported MOLA map resolution {resolution}; expected 128 pixels/degree.")

    axes = {
        axis: _num(projection.get(f"{axis}_AXIS_RADIUS"), f"{axis}_AXIS_RADIUS")
        for axis in ("A", "B", "C")
    }
    if not (math.isclose(axes["A"], axes["B"]) and math.isclose(axes["A"], axes["C"])):
        raise PDS3Error("This spherical terrain adapter requires equal A/B/C reference radii.")
    radius_m = axes["A"] * 1000.0

    result = {
        "kind": kind,
        "label_path": label_path,
        "image_path": image_path,
        "product_id": product_id,
        "dataset_id": _text(g, "DATA_SET_ID"),
        "version": version,
        "lines": lines,
        "samples": samples,
        "bits": bits,
        "sample_type": sample_type,
        "record_bytes": record_bytes,
        "file_records": file_records,
        "resolution": resolution,
        "cellsize": 1.0 / resolution,
        "center_lat": _num(projection.get("CENTER_LATITUDE"), "CENTER_LATITUDE"),
        "center_lon": _num(projection.get("CENTER_LONGITUDE"), "CENTER_LONGITUDE"),
        "line_offset": _num(projection.get("LINE_PROJECTION_OFFSET"), "LINE_PROJECTION_OFFSET"),
        "sample_offset": _num(projection.get("SAMPLE_PROJECTION_OFFSET"), "SAMPLE_PROJECTION_OFFSET"),
        "min_lat": _num(projection.get("MINIMUM_LATITUDE"), "MINIMUM_LATITUDE"),
        "max_lat": _num(projection.get("MAXIMUM_LATITUDE"), "MAXIMUM_LATITUDE"),
        "min_lon": _num(projection.get("WESTERNMOST_LONGITUDE"), "WESTERNMOST_LONGITUDE"),
        "max_lon": _num(projection.get("EASTERNMOST_LONGITUDE"), "EASTERNMOST_LONGITUDE"),
        "radius_m": radius_m,
        "time_start": _text(g, "START_TIME"),
        "time_end": _text(g, "STOP_TIME"),
        "product_creation_time": _text(g, "PRODUCT_CREATION_TIME"),
        "producer": g.get("PRODUCER_FULL_NAME", "MOLA Team"),
        "source_file_name": image_path.name,
        "label_file_name": label_path.name,
    }
    return result


def _validate_pair(dem: dict[str, Any], counts: dict[str, Any]) -> None:
    keys = (
        "dataset_id", "version", "lines", "samples", "resolution", "cellsize",
        "center_lat", "center_lon", "line_offset", "sample_offset",
        "min_lat", "max_lat", "min_lon", "max_lon", "radius_m",
    )
    for key in keys:
        if dem[key] != counts[key]:
            raise PDS3Error(f"MEGT and MEGC labels disagree on {key}: {dem[key]!r} vs {counts[key]!r}.")
    dem_suffix = dem["product_id"][4:].removesuffix(".IMG")
    count_suffix = counts["product_id"][4:].removesuffix(".IMG")
    if dem_suffix != count_suffix:
        raise PDS3Error("MEGT and MEGC product tile identifiers do not match.")


def _lat_center(meta: dict[str, Any], row: int) -> float:
    return meta["center_lat"] + (meta["line_offset"] - (row + 1)) / meta["resolution"]


def _lon_center(meta: dict[str, Any], col: int) -> float:
    return meta["center_lon"] + ((col + 1) - meta["sample_offset"]) / meta["resolution"]


def _crop_indices(meta: dict[str, Any], bounds: tuple[float, float, float, float]) -> tuple[int, int, int, int]:
    lat_min, lat_max, lon_min, lon_max = bounds
    if not (lat_min < lat_max and lon_min < lon_max):
        raise PDS3Error("Bounds must be ordered as lat_min < lat_max and lon_min < lon_max; antimeridian-crossing crops are not supported.")
    if lat_min < meta["min_lat"] or lat_max > meta["max_lat"] or lon_min < meta["min_lon"] or lon_max > meta["max_lon"]:
        raise PDS3Error("Requested crop extends outside the product tile bounds.")
    res = meta["resolution"]
    row_start = max(0, math.ceil(meta["line_offset"] - 1 - (lat_max - meta["center_lat"]) * res - 1e-10))
    row_end = min(meta["lines"] - 1, math.floor(meta["line_offset"] - 1 - (lat_min - meta["center_lat"]) * res + 1e-10))
    col_start = max(0, math.ceil(meta["sample_offset"] - 1 + (lon_min - meta["center_lon"]) * res - 1e-10))
    col_end = min(meta["samples"] - 1, math.floor(meta["sample_offset"] - 1 + (lon_max - meta["center_lon"]) * res + 1e-10))
    if row_start > row_end or col_start > col_end:
        raise PDS3Error("No pixel centres fall inside the requested crop bounds.")
    return row_start, row_end, col_start, col_end


def _count_threshold_sensitivity(histogram: dict[str, int]) -> list[dict[str, int | float]]:
    """Summarize observed-bin coverage at every positive count class present."""
    thresholds = sorted((int(key) for key, count in histogram.items() if int(key) > 0 and count > 0))
    result: list[dict[str, int | float]] = []
    for threshold in thresholds:
        valid = sum(count for key, count in histogram.items() if int(key) >= threshold)
        total = sum(histogram.values())
        result.append({
            "minimumObservationsPerBin": threshold,
            "validCells": valid,
            "validFraction": valid / total if total else 0.0,
        })
    return result


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def prepare_crop(
    dem_label: str | Path,
    dem_image: str | Path,
    count_label: str | Path,
    count_image: str | Path,
    bounds: tuple[float, float, float, float],
    min_count: int = 1,
) -> tuple[str, dict[str, Any]]:
    """Validate a MEGT/MEGC pair and return count-masked ASCII grid text + manifest."""
    if min_count < 1 or min_count > 255:
        raise PDS3Error("min_count must be between 1 and 255.")
    dem = _extract_product(dem_label, dem_image, "dem")
    counts = _extract_product(count_label, count_image, "counts")
    _validate_pair(dem, counts)
    row_start, row_end, col_start, col_end = _crop_indices(dem, bounds)
    nrows = row_end - row_start + 1
    ncols = col_end - col_start + 1
    bytes_per_dem = 2
    dem_rows: list[list[int]] = []
    count_rows: list[list[int]] = []
    valid_values: list[int] = []
    count_histogram: dict[str, int] = {}
    masked = 0

    with dem["image_path"].open("rb") as dem_stream, counts["image_path"].open("rb") as count_stream:
        for row in range(row_start, row_end + 1):
            dem_stream.seek(row * dem["record_bytes"] + col_start * bytes_per_dem)
            dem_raw = dem_stream.read(ncols * bytes_per_dem)
            count_stream.seek(row * counts["record_bytes"] + col_start)
            count_raw = count_stream.read(ncols)
            if len(dem_raw) != ncols * 2 or len(count_raw) != ncols:
                raise PDS3Error(f"Unexpected short raster read at source row {row}.")
            dem_values = list(struct.unpack(">" + str(ncols) + "h", dem_raw))
            count_values = list(count_raw)
            output_row: list[int] = []
            for value, count in zip(dem_values, count_values):
                count_histogram[str(count)] = count_histogram.get(str(count), 0) + 1
                if count < min_count:
                    output_row.append(NODATA)
                    masked += 1
                else:
                    if value == -32768:
                        raise PDS3Error("Found an unexpected -32768 MEGT sample in a bin with a positive observation count.")
                    output_row.append(value)
                    valid_values.append(value)
            dem_rows.append(output_row)
            count_rows.append(count_values)

    total = nrows * ncols
    valid = total - masked
    if valid == 0:
        raise PDS3Error("Every cell in the requested crop is masked by the MEGC count threshold.")

    cellsize = dem["cellsize"]
    xllcorner = _lon_center(dem, col_start) - cellsize / 2
    yllcorner = _lat_center(dem, row_end) - cellsize / 2
    header = [
        f"ncols {ncols}",
        f"nrows {nrows}",
        f"xllcorner {xllcorner:.12f}",
        f"yllcorner {yllcorner:.12f}",
        f"cellsize {cellsize:.12f}",
        f"NODATA_value {NODATA}",
    ]
    body = [" ".join(str(value) for value in row) for row in dem_rows]
    ascii_text = "\n".join(header + body) + "\n"

    manifest = {
        "schema": "paradigm-shift.mola-megdr-crop.v1",
        "dataset": DATASET_NAME,
        "datasetId": dem["dataset_id"],
        "version": dem["version"],
        "body": "Mars",
        "provider": PROVIDER,
        "sourceUrl": SOURCE_URL,
        "productId": dem["product_id"],
        "countProductId": counts["product_id"],
        "coordinateSystem": "IAU 2000; body-fixed rotating; planetocentric latitude; east-positive longitude; simple cylindrical",
        "latitudeType": "planetocentric",
        "longitudeDirection": "east",
        "valueUnit": "m",
        "verticalDatum": "MOLA areoid from Goddard Mars potential model GMM3 (mgm1025), degree/order 50; topography is planetary radius minus areoid radius",
        "radiusM": dem["radius_m"],
        "timeStart": dem["time_start"][:10],
        "timeEnd": dem["time_end"][:10],
        "timeStartPrecise": dem["time_start"],
        "timeEndPrecise": dem["time_end"],
        "temporalSupportDescription": "PDS START_TIME/STOP_TIME product fields; the product DESCRIPTION specifies primary/extended mapping-phase nadir observations from February 1999 through June 2001, plus selected off-nadir polar observations from 1998.",
        "productCreationTime": dem["product_creation_time"],
        "mapProjection": "SIMPLE CYLINDRICAL",
        "mapResolutionPixelsPerDegree": dem["resolution"],
        "cellsizeDegrees": cellsize,
        "sourceTileBounds": {
            "latitude": [dem["min_lat"], dem["max_lat"]],
            "longitudeEast": [dem["min_lon"], dem["max_lon"]],
        },
        "cropBounds": {
            "latitude": [bounds[0], bounds[1]],
            "longitudeEast": [bounds[2], bounds[3]],
        },
        "cropGrid": {
            "nrows": nrows,
            "ncols": ncols,
            "xllcorner": xllcorner,
            "yllcorner": yllcorner,
            "nodata": NODATA,
            "rowOrder": "north-to-south",
            "columnOrder": "west-to-east",
        },
        "dataSemantics": "Each MEGT sample is median observed topography in its 1/128-degree bin. The product supplies interpolated values where no observations lie in the bin; MEGC is the companion number-of-observations-per-bin raster used to mask those cells.",
        "measurementUncertainty": {
            "status": "not_provided",
            "reason": "The paired MEGT/MEGC products provide median elevation and observation counts, but no per-bin vertical uncertainty estimate. MEGC counts are not an uncertainty estimate."
        },
        "validElevationRangeM": [min(valid_values), max(valid_values)],
        "countMask": {
            "countProductId": counts["product_id"],
            "minimumObservationsPerBin": min_count,
            "totalCells": total,
            "validCells": valid,
            "maskedCells": masked,
            "validFraction": valid / total,
            "countHistogram": count_histogram,
            "coverageSensitivity": _count_threshold_sensitivity(count_histogram),
        },
        "sourceFiles": [
            {"name": dem["label_file_name"], "sizeBytes": dem["label_path"].stat().st_size, "sha256": _sha256(dem["label_path"])},
            {"name": dem["source_file_name"], "sizeBytes": dem["image_path"].stat().st_size, "sha256": _sha256(dem["image_path"])},
            {"name": counts["label_file_name"], "sizeBytes": counts["label_path"].stat().st_size, "sha256": _sha256(counts["label_path"])},
            {"name": counts["source_file_name"], "sizeBytes": counts["image_path"].stat().st_size, "sha256": _sha256(counts["image_path"])},
        ],
        "outputGrid": {
            "elevationUnit": "m",
            "elevationTransform": "identity; MEGT label declares MSB_INTEGER, 16 bits, UNIT=METER and no non-identity scale/offset",
            "maskRule": f"cells with MEGC count < {min_count} are set to NODATA; these bins have no accepted MOLA observations at the selected threshold",
            "sha256": hashlib.sha256(ascii_text.encode("ascii")).hexdigest(),
        },
        "limitations": [
            "MEGT values are median observed topography per bin; bins without observations are interpolated in the source product and are masked here using MEGC.",
            "A positive count means one or more MOLA shots contributed to the bin; it does not imply dense or spatially uniform sampling.",
            "The paired MEGT/MEGC products do not provide a per-bin vertical uncertainty estimate; observation counts must not be treated as uncertainty.",
            "The PDS label reports gaps up to 12 km between MOLA profiles and lowest density near the equator.",
            "This is a regional MOLA data product from the Mars Global Surveyor mission, not a current in-situ measurement.",
            "The crop remains a geographic simple-cylindrical grid; this converter does not process polar stereographic products.",
        ],
    }
    return ascii_text, manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dem-label", required=True, type=Path)
    parser.add_argument("--dem-image", required=True, type=Path)
    parser.add_argument("--count-label", required=True, type=Path)
    parser.add_argument("--count-image", required=True, type=Path)
    parser.add_argument("--bounds", required=True, nargs=4, type=float, metavar=("LAT_MIN", "LAT_MAX", "LON_MIN", "LON_MAX"))
    parser.add_argument("--min-count", type=int, default=1)
    parser.add_argument("--output", required=True, type=Path, help="Output ESRI ASCII grid path")
    args = parser.parse_args()

    ascii_text, manifest = prepare_crop(
        args.dem_label, args.dem_image, args.count_label, args.count_image,
        tuple(args.bounds), args.min_count,
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(ascii_text, encoding="ascii", newline="\n")
    manifest_path = args.output.with_suffix(".json")
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "asciiGrid": str(args.output),
        "manifest": str(manifest_path),
        "validCells": manifest["countMask"]["validCells"],
        "totalCells": manifest["countMask"]["totalCells"],
        "validFraction": manifest["countMask"]["validFraction"],
    }, indent=2))


if __name__ == "__main__":
    main()
