#!/usr/bin/env python3
"""Independently re-verify a NASADEM HGT/NUM acquisition manifest and source bytes."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import struct
import sys
from collections import Counter
from pathlib import Path

SCHEMA = "paradigm-shift.nasadem-source-manifest"
SCHEMA_VERSION = "1.0.0"
PRODUCT = "NASADEM_HGT"
VERSION = "001"
COLLECTION_ID = "C2763264762-LPCLOUD"
DOI = "10.5067/MEaSUREs/NASADEM/NASADEM_HGT.001"
TILE_SIDE = 3601
CELL_COUNT = TILE_SIDE * TILE_SIDE
HGT_BYTES = CELL_COUNT * 2
NUM_BYTES = CELL_COUNT
HGT_VOID = -32768
TILE_RE = re.compile(r"(?i)([ns])(\d{2})([ew])(\d{3})")


class VerificationError(RuntimeError):
    """Raised when manifest metadata or source bytes fail independent checks."""


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def tile_key(filename: str) -> str:
    match = TILE_RE.search(filename)
    if not match:
        raise VerificationError(f"Cannot identify tile corner in source filename: {filename}")
    lat = int(match.group(2)) * (-1 if match.group(1).lower() == "s" else 1)
    lon = int(match.group(4)) * (-1 if match.group(3).lower() == "w" else 1)
    if not (-56 <= lat <= 59 and -180 <= lon <= 179):
        raise VerificationError(f"Source tile is outside NASADEM coverage: {filename}")
    return f"{'s' if lat < 0 else 'n'}{abs(lat):02d}{'w' if lon < 0 else 'e'}{abs(lon):03d}"


def source_path(root: Path, relative: str) -> Path:
    candidate = Path(relative)
    if candidate.is_absolute() or ".." in candidate.parts:
        raise VerificationError(f"Unsafe source path in manifest: {relative}")
    resolved_root = root.resolve()
    resolved = (resolved_root / candidate).resolve()
    if not resolved.is_relative_to(resolved_root):
        raise VerificationError(f"Source path escapes verification root: {relative}")
    if not resolved.is_file():
        raise VerificationError(f"Manifest source file is missing: {relative}")
    return resolved


def verify_tile(record: dict, root: Path) -> dict:
    key = str(record.get("tile", "")).lower()
    if not re.fullmatch(r"[ns]\d{2}[ew]\d{3}", key):
        raise VerificationError(f"Invalid tile key in manifest: {key}")
    grid = record.get("grid") or {}
    if grid.get("rows") != TILE_SIDE or grid.get("columns") != TILE_SIDE:
        raise VerificationError(f"{key}: manifest grid is not {TILE_SIDE} x {TILE_SIDE}")

    files = record.get("sourceFiles") or {}
    paths = {}
    for role, expected_bytes in (("hgt", HGT_BYTES), ("num", NUM_BYTES)):
        metadata = files.get(role) or {}
        relative = metadata.get("relativePath")
        if not isinstance(relative, str) or not relative:
            raise VerificationError(f"{key}: {role.upper()} relativePath is missing")
        path = source_path(root, relative)
        if tile_key(path.name) != key:
            raise VerificationError(f"{key}: {role.upper()} filename identifies a different tile")
        if metadata.get("name") != path.name:
            raise VerificationError(f"{key}: {role.upper()} manifest name does not match source filename")
        if path.stat().st_size != expected_bytes or metadata.get("bytes") != expected_bytes:
            raise VerificationError(f"{key}: {role.upper()} byte length is invalid")
        digest = sha256_file(path)
        if str(metadata.get("sha256", "")).lower() != digest:
            raise VerificationError(f"{key}: {role.upper()} SHA-256 checksum mismatch")
        paths[role] = path

    classes: Counter[int] = Counter()
    valid = voids = other = 0
    sample_indices = {0, TILE_SIDE // 2 * TILE_SIDE + TILE_SIDE // 2, CELL_COUNT - 1}
    samples = {}
    index = 0
    with paths["hgt"].open("rb") as hgt_stream, paths["num"].open("rb") as num_stream:
        while True:
            hgt_chunk = hgt_stream.read(2 * 262144)
            num_chunk = num_stream.read(262144)
            if not hgt_chunk and not num_chunk:
                break
            if len(hgt_chunk) != 2 * len(num_chunk):
                raise VerificationError(f"{key}: HGT and NUM streams have different lengths")
            for (elevation,), quality in zip(struct.iter_unpack(">h", hgt_chunk), num_chunk):
                classes[quality] += 1
                if 1 <= quality <= 23:
                    if elevation == HGT_VOID:
                        voids += 1
                    else:
                        valid += 1
                elif quality not in (0, 255):
                    other += 1
                if index in sample_indices:
                    samples[index] = {"elevation_m": elevation, "num_class": quality}
                index += 1
    if index != CELL_COUNT:
        raise VerificationError(f"{key}: decoded {index} cells, expected {CELL_COUNT}")

    quality = record.get("quality") or {}
    expected_histogram = {str(value): count for value, count in sorted(classes.items())}
    if quality.get("numClassCounts") != expected_histogram:
        raise VerificationError(f"{key}: NUM class histogram does not match source bytes")
    srtm_cells = sum(classes[value] for value in range(1, 24))
    if quality.get("srtmSourceCellsNum1To23") != srtm_cells:
        raise VerificationError(f"{key}: SRTM-source cell count does not match NUM bytes")
    if quality.get("srtmSourceCellsWithNonVoidElevation") != valid:
        raise VerificationError(f"{key}: valid SRTM elevation count does not match source bytes")
    if quality.get("srtmSourceVoidCells") != voids:
        raise VerificationError(f"{key}: SRTM void count does not match source bytes")
    if quality.get("nonSrtmOrOtherClassCells") != other:
        raise VerificationError(f"{key}: other NUM class count does not match source bytes")
    fraction = valid / CELL_COUNT
    declared_fraction = quality.get("srtmValidElevationFractionOfWholeTile")
    if not isinstance(declared_fraction, (int, float)) or abs(declared_fraction - fraction) > 1e-12:
        raise VerificationError(f"{key}: valid-cell fraction does not match source bytes")
    within_srtm = valid / srtm_cells if srtm_cells else None
    declared_within_srtm = quality.get("srtmValidElevationFractionWithinNum1To23")
    if within_srtm is None:
        if declared_within_srtm is not None:
            raise VerificationError(f"{key}: within-SRTM fraction should be null when no SRTM cells exist")
    elif (not isinstance(declared_within_srtm, (int, float))
          or abs(declared_within_srtm - within_srtm) > 1e-12):
        raise VerificationError(f"{key}: within-SRTM valid fraction does not match source bytes")
    declared_samples = record.get("independentSourceSamples")
    if declared_samples is not None:
        expected_samples = [
            {"linearIndex": i, "rowNorthToSouth": i // TILE_SIDE,
             "columnWestToEast": i % TILE_SIDE, **samples[i]}
            for i in sorted(sample_indices)
        ]
        if declared_samples != expected_samples:
            raise VerificationError(f"{key}: independent source samples do not match source bytes")
    return {"tile": key, "cells": index, "eligibleCells": valid, "sha256Verified": True}


def verify_manifest(manifest_path: Path) -> dict:
    manifest_path = manifest_path.resolve()
    root = manifest_path.parent
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise VerificationError(f"Cannot read manifest JSON: {exc}") from exc
    if manifest.get("schema") != SCHEMA or manifest.get("schemaVersion") != SCHEMA_VERSION:
        raise VerificationError("Unsupported NASADEM manifest schema or version")
    dataset = manifest.get("dataset") or {}
    selection = manifest.get("selection") or {}
    if selection.get("selectedCollectionConceptId") != COLLECTION_ID:
        raise VerificationError("Manifest selection does not identify the exact NASADEM CMR collection")
    granule_ids = selection.get("cmrGranuleConceptIds")
    granule_records = selection.get("cmrGranules")
    if not isinstance(granule_ids, list) or not isinstance(granule_records, list) or not granule_records:
        raise VerificationError("Manifest CMR granule IDs and provenance records are required")
    record_ids = []
    for record in granule_records:
        if not isinstance(record, dict):
            raise VerificationError("Manifest contains an invalid CMR granule provenance record")
        concept_id = record.get("conceptId")
        if (not isinstance(concept_id, str)
                or not re.fullmatch(r"G\d+-LPCLOUD", concept_id)
                or record.get("collectionConceptId") != COLLECTION_ID):
            raise VerificationError("CMR granule record has an invalid concept ID or collection identity")
        for optional_key in ("nativeId", "producerGranuleId", "granuleUr", "timeStart", "timeEnd", "updated"):
            if optional_key in record and (not isinstance(record[optional_key], str) or not record[optional_key]):
                raise VerificationError(f"CMR granule field {optional_key} must be a non-empty string")
        record_ids.append(concept_id)
    if (any(not isinstance(item, str) or not re.fullmatch(r"G\\d+-LPCLOUD", item) for item in granule_ids)
            or len(record_ids) != len(set(record_ids))
            or len(granule_ids) != len(set(granule_ids))
            or sorted(record_ids) != sorted(granule_ids)):
        raise VerificationError("CMR granule provenance records and concept-ID list do not match uniquely")
    bbox = selection.get("boundingBoxWgs84WestSouthEastNorth")
    if (not isinstance(bbox, list) or len(bbox) != 4
            or any(not isinstance(value, (int, float)) or isinstance(value, bool)
                   or not math.isfinite(value) for value in bbox)):
        raise VerificationError("Manifest researcher-selected WGS84 bounding box is missing or malformed")
    west, south, east, north = bbox
    if not (-180 <= west < east <= 180 and -56 <= south < north <= 60 and east - west <= 180):
        raise VerificationError("Manifest NASADEM bounding box is outside product coverage or crosses the antimeridian")
    if (dataset.get("shortName") != PRODUCT or dataset.get("version") != VERSION
            or dataset.get("collectionConceptId") != COLLECTION_ID or dataset.get("doi") != DOI
            or dataset.get("verticalReference") != "EGM96 geoid"
            or dataset.get("elevationUnit") != "m"):
        raise VerificationError("Manifest dataset identity, DOI, units or vertical datum is invalid")
    tiles = manifest.get("tiles")
    if not isinstance(tiles, list) or not tiles:
        raise VerificationError("Manifest contains no tile records")
    keys = [str(tile.get("tile", "")).lower() for tile in tiles]
    if len(keys) != len(set(keys)):
        raise VerificationError("Manifest contains duplicate tile records")
    download_files = manifest.get("downloadedGranuleFiles", [])
    if not isinstance(download_files, list) or not download_files:
        raise VerificationError("Manifest must contain downloaded CMR granule files")
    verified_downloads = []
    for item in download_files:
        if not isinstance(item, dict):
            raise VerificationError("Manifest contains an invalid downloaded-file record")
        relative = item.get("relativePath")
        if not isinstance(relative, str) or not relative:
            raise VerificationError("Downloaded granule file is missing relativePath")
        path = source_path(root, relative)
        if item.get("name") != path.name or item.get("bytes") != path.stat().st_size:
            raise VerificationError(f"Downloaded granule file metadata does not match: {relative}")
        if str(item.get("sha256", "")).lower() != sha256_file(path):
            raise VerificationError(f"Downloaded granule file SHA-256 checksum mismatch: {relative}")
        verified_downloads.append(path.name)

    expected_tiles = {
        f"{'s' if lat < 0 else 'n'}{abs(lat):02d}{'w' if lon < 0 else 'e'}{abs(lon):03d}"
        for lat in range(math.floor(south), math.ceil(north))
        for lon in range(math.floor(west), math.ceil(east))
    }
    if set(keys) != expected_tiles:
        missing = sorted(expected_tiles - set(keys))
        unexpected = sorted(set(keys) - expected_tiles)
        raise VerificationError(
            f"Downloaded NASADEM tile coverage does not match the selected bbox; "
            f"missing={missing}, unexpected={unexpected}"
        )
    verified = [verify_tile(tile, root) for tile in tiles]
    for tile in tiles:
        match = TILE_RE.search(str(tile.get("tile", "")))
        tile_lat = int(match.group(2)) * (-1 if match.group(1).lower() == "s" else 1)
        tile_lon = int(match.group(4)) * (-1 if match.group(3).lower() == "w" else 1)
        if not (tile_lat < north and tile_lat + 1 > south and tile_lon < east and tile_lon + 1 > west):
            raise VerificationError(f"Tile {tile.get('tile')} does not intersect the researcher-selected bbox")
    return {
        "ok": True,
        "manifest": str(manifest_path),
        "verifiedTiles": verified,
        "verifiedDownloadedFiles": verified_downloads,
        "downloadedFileCount": len(verified_downloads),
        "tileCount": len(verified),
        "totalCells": sum(tile["cells"] for tile in verified),
        "totalEligibleCells": sum(tile["eligibleCells"] for tile in verified),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        print(json.dumps(verify_manifest(args.manifest), indent=2, sort_keys=True))
        return 0
    except Exception as exc:
        print(f"NASADEM independent verification failed: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
