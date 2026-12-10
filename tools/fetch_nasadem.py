#!/usr/bin/env python3
"""Download and verify paired NASADEM_HGT V001 HGT/NUM source tiles.

Requires a NASA Earthdata Login and the optional earthaccess client. CMR
metadata search is constrained to the researcher-supplied geographic bbox.
No reprojection, interpolation, or terrain metrics are performed here.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import struct
import sys
import zipfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, Iterable

PRODUCT = "NASADEM_HGT"
VERSION = "001"
SCHEMA_VERSION = "1.1.0"
DOI = "10.5067/MEaSUREs/NASADEM/NASADEM_HGT.001"
COLLECTION_CONCEPT_ID = "C2763264762-LPCLOUD"
GUIDE_URL = "https://lpdaac.usgs.gov/documents/2237/NASADEM_User_Guide_V13.pdf"
PRODUCT_URL = "https://doi.org/" + DOI
TILE_SIDE = 3601
HGT_BYTES = TILE_SIDE * TILE_SIDE * 2
NUM_BYTES = TILE_SIDE * TILE_SIDE
HGT_VOID = -32768
SRTM_NUM_MIN, SRTM_NUM_MAX = 1, 23
TILE_RE = re.compile(r"(?i)([ns])(\d{2})([ew])(\d{3})")


class NASADEMError(RuntimeError):
    """Raised when a source granule fails the declared NASADEM contract."""


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def tile_key(filename: str) -> str:
    match = TILE_RE.search(filename)
    if not match:
        raise NASADEMError(f"Cannot identify 1-degree tile corner in filename: {filename}")
    lat = int(match.group(2)) * (-1 if match.group(1).lower() == "s" else 1)
    lon = int(match.group(4)) * (-1 if match.group(3).lower() == "w" else 1)
    if not (-56 <= lat <= 59 and -180 <= lon <= 179):
        raise NASADEMError(f"Tile corner outside NASADEM coverage: {filename}")
    return f"{'s' if lat < 0 else 'n'}{abs(lat):02d}{'w' if lon < 0 else 'e'}{abs(lon):03d}"


def safe_extract_zip(archive: Path, destination: Path) -> list[Path]:
    """Extract only exact-size NASADEM rasters; reject traversal and oversized members."""
    extracted: list[Path] = []
    expected_sizes = {"hgt": HGT_BYTES, "num": NUM_BYTES, "swb": NUM_BYTES}
    with zipfile.ZipFile(archive) as zipped:
        for info in zipped.infolist():
            if info.is_dir():
                continue
            normalized_name = info.filename.replace("\\", "/")
            member = PurePosixPath(normalized_name)
            if (member.is_absolute() or ".." in member.parts
                    or re.match(r"^[A-Za-z]:", normalized_name)):
                raise NASADEMError(f"Unsafe path in NASADEM archive {archive.name}: {info.filename}")
            role = member.suffix.lower().lstrip(".")
            if role not in expected_sizes:
                continue
            expected_size = expected_sizes[role]
            if info.file_size != expected_size:
                raise NASADEMError(
                    f"Unexpected {role.upper()} member size in {archive.name}: "
                    f"{info.filename} declares {info.file_size} bytes, expected {expected_size}."
                )
            target = destination / member.name
            digest = hashlib.sha256()
            byte_count = 0
            if target.exists():
                if target.stat().st_size != expected_size:
                    raise NASADEMError(f"Existing extracted file has an invalid size: {target}")
                existing_digest = sha256_file(target)
                with zipped.open(info) as source:
                    while True:
                        chunk = source.read(1024 * 1024)
                        if not chunk:
                            break
                        byte_count += len(chunk)
                        if byte_count > expected_size:
                            raise NASADEMError(f"Archive member exceeds its declared raster size: {info.filename}")
                        digest.update(chunk)
                if byte_count != expected_size or digest.hexdigest() != existing_digest:
                    raise NASADEMError(f"Conflicting archive member already exists: {target}")
                extracted.append(target)
                continue

            try:
                with zipped.open(info) as source, target.open("xb") as output:
                    while True:
                        chunk = source.read(1024 * 1024)
                        if not chunk:
                            break
                        byte_count += len(chunk)
                        if byte_count > expected_size:
                            raise NASADEMError(f"Archive member exceeds its declared raster size: {info.filename}")
                        digest.update(chunk)
                        output.write(chunk)
                if byte_count != expected_size:
                    raise NASADEMError(
                        f"Truncated {role.upper()} member in {archive.name}: "
                        f"read {byte_count} bytes, expected {expected_size}."
                    )
            except Exception:
                target.unlink(missing_ok=True)
                raise
            extracted.append(target)
    return extracted


def inspect_tile(hgt: Path, num: Path) -> dict[str, Any]:
    key_hgt, key_num = tile_key(hgt.name), tile_key(num.name)
    if key_hgt != key_num:
        raise NASADEMError(f"HGT/NUM tile mismatch: {hgt.name} vs {num.name}")
    if hgt.stat().st_size != HGT_BYTES:
        raise NASADEMError(f"{hgt.name}: expected {HGT_BYTES} bytes for 3601x3601 signed int16, got {hgt.stat().st_size}")
    if num.stat().st_size != NUM_BYTES:
        raise NASADEMError(f"{num.name}: expected {NUM_BYTES} bytes for 3601x3601 uint8, got {num.stat().st_size}")

    classes: Counter[int] = Counter()
    valid_srtm = voids = non_srtm = 0
    sample_indices = sorted({0, TILE_SIDE // 2 * TILE_SIDE + TILE_SIDE // 2, TILE_SIDE * TILE_SIDE - 1})
    samples: dict[int, dict[str, int]] = {}
    sample_set = set(sample_indices)
    index = 0
    with hgt.open("rb") as hgt_stream, num.open("rb") as num_stream:
        while True:
            hgt_chunk = hgt_stream.read(2 * 262144)
            num_chunk = num_stream.read(262144)
            if not hgt_chunk and not num_chunk:
                break
            if len(hgt_chunk) != len(num_chunk) * 2:
                raise NASADEMError(f"{key_hgt}: HGT and NUM streams ended at different positions")
            for (elevation,), quality in zip(struct.iter_unpack(">h", hgt_chunk), num_chunk):
                classes[quality] += 1
                if 1 <= quality <= 23:
                    if elevation == HGT_VOID:
                        voids += 1
                    else:
                        valid_srtm += 1
                elif quality not in (0, 255):
                    non_srtm += 1
                if index in sample_set:
                    samples[index] = {"elevation_m": elevation, "num_class": quality}
                index += 1
    if index != TILE_SIDE * TILE_SIDE:
        raise NASADEMError(f"{key_hgt}: decoded {index} cells, expected {TILE_SIDE * TILE_SIDE}")
    srtm_cells = sum(classes[value] for value in range(1, 24))
    return {
        "tile": key_hgt,
        "grid": {"rows": TILE_SIDE, "columns": TILE_SIDE, "spacing": "1 arc-second", "tile_extent": "1 degree x 1 degree"},
        "sourceFiles": {
            "hgt": {"name": hgt.name, "bytes": hgt.stat().st_size, "sha256": sha256_file(hgt)},
            "num": {"name": num.name, "bytes": num.stat().st_size, "sha256": sha256_file(num)},
        },
        "quality": {
            "numClassCounts": {str(k): classes[k] for k in sorted(classes)},
            "srtmSourceCellsNum1To23": srtm_cells,
            "srtmSourceCellsWithNonVoidElevation": valid_srtm,
            "srtmSourceVoidCells": voids,
            "nonSrtmOrOtherClassCells": non_srtm,
            "srtmValidElevationFractionOfWholeTile": valid_srtm / (TILE_SIDE * TILE_SIDE),
            "srtmValidElevationFractionWithinNum1To23": valid_srtm / srtm_cells if srtm_cells else None,
            "conservativeComparisonRule": "Only NUM classes 1-23 with non-void HGT values are eligible. Water (0), all other source/fill classes, ERROR (255), and missing classes are excluded.",
        },
        "independentSourceSamples": [
            {"linearIndex": i, "rowNorthToSouth": i // TILE_SIDE, "columnWestToEast": i % TILE_SIDE, **samples[i]}
            for i in sample_indices
        ],
    }


def index_tile_files(paths: Iterable[Path]) -> dict[str, dict[str, Path]]:
    """Build an unambiguous HGT/NUM inventory; never silently overwrite duplicates."""
    by_tile: dict[str, dict[str, Path]] = {}
    for path in sorted(paths, key=lambda item: str(item).casefold()):
        role = path.suffix.lower().lstrip(".")
        if role not in {"hgt", "num"}:
            continue
        key = tile_key(path.name)
        members = by_tile.setdefault(key, {})
        if role in members:
            previous = members[role]
            raise NASADEMError(
                f"Duplicate {role.upper()} source files resolve to tile {key}: "
                f"{previous} and {path}. Resolve the granule ambiguity before ingestion."
            )
        members[role] = path

    incomplete = {
        key: sorted({"HGT", "NUM"} - {role.upper() for role in members})
        for key, members in by_tile.items()
        if set(members) != {"hgt", "num"}
    }
    if incomplete:
        details = "; ".join(
            f"{key} missing {', '.join(missing)}" for key, missing in sorted(incomplete.items())
        )
        raise NASADEMError(
            "Incomplete NASADEM source tile pairs were returned by CMR: " + details
        )
    return by_tile


def _granule_metadata(granule: Any) -> dict[str, Any]:
    """Return CMR metadata from an earthaccess granule or mapping."""
    try:
        meta = granule.get("meta", {})
    except AttributeError:
        meta = getattr(granule, "meta", {})
    return meta if isinstance(meta, dict) else {}


def _granule_identifier(granule: Any) -> str | None:
    meta = _granule_metadata(granule)
    return meta.get("concept-id") or meta.get("native-id")


def _granule_provenance(granules: Iterable[Any]) -> list[dict[str, Any]]:
    """Capture the CMR identity fields that justify the selected source collection."""
    records: list[dict[str, Any]] = []
    seen: set[str] = set()
    for granule in granules:
        metadata = _granule_metadata(granule)
        collection_id = metadata.get("collection-concept-id")
        concept_id = metadata.get("concept-id")
        if collection_id != COLLECTION_CONCEPT_ID:
            identifier = _granule_identifier(granule) or "<unknown granule>"
            raise NASADEMError(
                f"CMR granule {identifier} belongs to collection "
                f"{collection_id or '<missing collection ID>'}, expected "
                f"{COLLECTION_CONCEPT_ID}. Refusing mixed or unverifiable source data."
            )
        if not isinstance(concept_id, str) or not re.fullmatch(r"G\d+-LPCLOUD", concept_id):
            raise NASADEMError("CMR returned a granule without a valid LPCLOUD granule concept ID.")
        if concept_id in seen:
            raise NASADEMError(f"CMR returned duplicate granule concept ID {concept_id}.")
        seen.add(concept_id)
        record: dict[str, Any] = {
            "conceptId": concept_id,
            "collectionConceptId": collection_id,
        }
        optional_fields = {
            "nativeId": "native-id",
            "producerGranuleId": "producer-granule-id",
            "granuleUr": "granule-ur",
            "timeStart": "time-start",
            "timeEnd": "time-end",
            "updated": "updated",
        }
        for output_key, metadata_key in optional_fields.items():
            value = metadata.get(metadata_key)
            if isinstance(value, str) and value:
                record[output_key] = value
        records.append(record)
    if not records:
        raise NASADEMError("NASA CMR returned no granules with verifiable concept IDs.")
    return sorted(records, key=lambda item: item["conceptId"])


def download_tiles(
    bbox: tuple[float, float, float, float], output_dir: Path
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[str]]:
    try:
        import earthaccess
    except ImportError as exc:
        raise NASADEMError(
            "Missing optional dependency. Install with: python -m pip install -r requirements-data.txt"
        ) from exc

    output_dir.mkdir(parents=True, exist_ok=True)
    raw_dir = output_dir / "downloads"
    raw_dir.mkdir(parents=True, exist_ok=True)
    earthaccess.login()
    granules = earthaccess.search_data(
        concept_id=COLLECTION_CONCEPT_ID, bounding_box=bbox, count=-1
    )
    if not granules:
        raise NASADEMError(
            "NASA CMR returned no NASADEM_HGT V001 granules for the requested bounding box"
        )
    granule_records = _granule_provenance(granules)
    downloaded = earthaccess.download(
        granules, local_path=str(raw_dir), threads=2, show_progress=True
    )
    paths = [Path(path) for path in downloaded]
    extracted: list[Path] = []
    for path in paths:
        if path.suffix.lower() == ".zip":
            extracted.extend(safe_extract_zip(path, output_dir))
        elif path.suffix.lower() in {".hgt", ".num", ".swb"}:
            extracted.append(path)

    by_tile = index_tile_files(extracted)

    reports = []
    for key, members in sorted(by_tile.items()):
        report = inspect_tile(members["hgt"], members["num"])
        for role in ("hgt", "num"):
            source_path = members[role]
            report["sourceFiles"][role]["relativePath"] = str(source_path.relative_to(output_dir))
        reports.append(report)
    if not reports:
        raise NASADEMError(
            "Downloads did not yield any complete, matching HGT/NUM tile pairs. Inspect downloads/ packaging."
        )

    archive_reports = [
        {"name": path.name, "relativePath": str(path.relative_to(output_dir)),
         "bytes": path.stat().st_size, "sha256": sha256_file(path)}
        for path in paths if path.is_file()
    ]
    return reports, archive_reports, granule_records


def expected_tile_keys(bbox: tuple[float, float, float, float]) -> list[str]:
    """Return every 1-degree NASADEM tile intersected by a validated bbox."""
    west, south, east, north = bbox
    return sorted({
        f"{'s' if lat < 0 else 'n'}{abs(lat):02d}{'w' if lon < 0 else 'e'}{abs(lon):03d}"
        for lat in range(math.floor(south), math.ceil(north))
        for lon in range(math.floor(west), math.ceil(east))
    })


def parse_bbox(values: Iterable[str]) -> tuple[float, float, float, float]:
    west, south, east, north = (float(value) for value in values)
    if not (-180 <= west < east <= 180 and -56 <= south < north <= 60):
        raise argparse.ArgumentTypeError(
            "bbox must be west south east north, within NASADEM coverage (-180..180, -56..60), with west<east and south<north"
        )
    if east - west > 180:
        raise argparse.ArgumentTypeError(
            "Antimeridian-crossing bounding boxes must be split into two requests"
        )
    return west, south, east, north


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--bbox", nargs=4, metavar=("WEST", "SOUTH", "EAST", "NORTH"), required=True,
        help="research-selected WGS84 bbox in degrees; must lie within NASADEM coverage",
    )
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--dry-run", action="store_true",
                        help="validate the researcher-selected bbox and report the complete expected tile inventory without logging in or downloading")
    args = parser.parse_args(argv)
    try:
        bbox = parse_bbox(args.bbox)
        if args.dry_run:
            tile_keys = expected_tile_keys(bbox)
            print(json.dumps({
                "dryRun": True,
                "collectionConceptId": COLLECTION_CONCEPT_ID,
                "boundingBoxWgs84WestSouthEastNorth": list(bbox),
                "expectedTileKeys": tile_keys,
                "tileCount": len(tile_keys),
                "estimatedHgtNumBytes": len(tile_keys) * (HGT_BYTES + NUM_BYTES),
                "downloadRequiresEarthdataLogin": True,
                "note": "No authentication, CMR request or data download was performed."
            }, indent=2))
            return 0
        reports, source_archives, granule_records = download_tiles(bbox, args.output_dir)
        manifest = {
            "schema": "paradigm-shift.nasadem-source-manifest",
            "schemaVersion": SCHEMA_VERSION,
            "createdAt": datetime.now(timezone.utc).isoformat(),
            "dataset": {
                "name": "NASADEM Merged DEM Global 1 arc second V001",
                "shortName": PRODUCT, "version": VERSION,
                "collectionConceptId": COLLECTION_CONCEPT_ID, "doi": DOI,
                "productUrl": PRODUCT_URL, "userGuideUrl": GUIDE_URL,
                "horizontalReference": "geographic latitude/longitude; WGS84 as distributed in HGT tiles",
                "verticalReference": "EGM96 geoid", "elevationUnit": "m",
                "hgtEncoding": "headerless signed 16-bit big-endian integer, north-to-south rows",
                "numEncoding": "headerless unsigned 8-bit integer, same grid geometry",
                "nodata": HGT_VOID,
                "nativeGrid": "3601 x 3601 samples per 1-degree tile at 1 arc-second posting",
                "temporalSupport": "SRTM acquisition 2000-02-11 to 2000-02-21; NASADEM V001 reprocessing",
            },
            "selection": {
                "boundingBoxWgs84WestSouthEastNorth": list(bbox),
                "selectionMethod": "NASA CMR granule search constrained by the exact collection concept ID and explicitly supplied bbox",
                "selectedCollectionConceptId": COLLECTION_CONCEPT_ID,
                "cmrGranuleConceptIds": [item["conceptId"] for item in granule_records],
                "cmrGranules": granule_records,
            },
            "downloadedGranuleFiles": source_archives,
            "qualityPolicy": "Only NUM classes 1-23 with non-void HGT values are eligible for conservative SRTM-source terrain comparisons; all other classes are retained in counts but excluded.",
            "tiles": reports,
        }
        args.output_dir.mkdir(parents=True, exist_ok=True)
        destination = args.output_dir / "nasadem-source-manifest.json"
        destination.write_text(
            json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8"
        )
        print(json.dumps({
            "manifest": str(destination), "tiles": len(reports),
            "totalEligibleCells": sum(
                tile["quality"]["srtmSourceCellsWithNonVoidElevation"] for tile in reports
            ),
        }, indent=2))
        return 0
    except Exception as exc:
        print(f"NASADEM ingestion failed: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
