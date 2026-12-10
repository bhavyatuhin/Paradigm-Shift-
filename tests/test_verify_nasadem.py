import hashlib
import importlib.util
import json
import struct
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

FETCH_PATH = Path(__file__).resolve().parents[1] / "tools" / "fetch_nasadem.py"
FETCH_SPEC = importlib.util.spec_from_file_location("fetch_nasadem_pipeline", FETCH_PATH)
FETCH = importlib.util.module_from_spec(FETCH_SPEC)
FETCH_SPEC.loader.exec_module(FETCH)

MODULE_PATH = Path(__file__).resolve().parents[1] / "tools" / "verify_nasadem.py"
SPEC = importlib.util.spec_from_file_location("verify_nasadem", MODULE_PATH)
VERIFY = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(VERIFY)


class NASADEMIndependentVerificationTests(unittest.TestCase):
    def _fixture(self, root):
        hgt = root / "NASADEM_HGT_n00e000.hgt"
        num = root / "NASADEM_HGT_n00e000.num"
        hgt.write_bytes(struct.pack(">hhhh", 100, -32768, 250, 400))
        num.write_bytes(bytes([1, 1, 250, 0]))
        archive = root / "NASADEM_HGT_granule.zip"
        archive.write_bytes(b"archive fixture")
        cells = 4
        manifest = {
            "schema": VERIFY.SCHEMA,
            "schemaVersion": VERIFY.SCHEMA_VERSION,
            "dataset": {
                "shortName": VERIFY.PRODUCT,
                "version": VERIFY.VERSION,
                "collectionConceptId": VERIFY.COLLECTION_ID,
                "doi": VERIFY.DOI,
                "verticalReference": "EGM96 geoid",
                "elevationUnit": "m"
            },
            "selection": {
                "selectedCollectionConceptId": VERIFY.COLLECTION_ID,
                "boundingBoxWgs84WestSouthEastNorth": [0.0, 0.0, 1.0, 1.0],
                "cmrGranuleConceptIds": ["G123456-LPCLOUD"],
                "cmrGranules": [{
                    "conceptId": "G123456-LPCLOUD",
                    "collectionConceptId": VERIFY.COLLECTION_ID
                }]
            },
            "downloadedGranuleFiles": [{
                "name": archive.name, "relativePath": archive.name,
                "bytes": archive.stat().st_size, "sha256": VERIFY.sha256_file(archive)
            }],
            "tiles": [{
                "tile": "n00e000",
                "grid": {"rows": 2, "columns": 2},
                "sourceFiles": {
                    "hgt": {
                        "name": hgt.name, "relativePath": hgt.name,
                        "bytes": hgt.stat().st_size, "sha256": VERIFY.sha256_file(hgt)
                    },
                    "num": {
                        "name": num.name, "relativePath": num.name,
                        "bytes": num.stat().st_size, "sha256": VERIFY.sha256_file(num)
                    }
                },
                "quality": {
                    "numClassCounts": {"0": 1, "1": 2, "250": 1},
                    "srtmSourceCellsNum1To23": 2,
                    "srtmSourceCellsWithNonVoidElevation": 1,
                    "srtmSourceVoidCells": 1,
                    "nonSrtmOrOtherClassCells": 1,
                    "srtmValidElevationFractionOfWholeTile": 1 / cells,
                    "srtmValidElevationFractionWithinNum1To23": 0.5
                }
            }]
        }
        manifest_path = root / "nasadem-source-manifest.json"
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        return manifest_path, hgt, num

    def test_manifest_is_verified_against_actual_hgt_and_num_bytes(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(VERIFY, "TILE_SIDE", 2), \
             patch.object(VERIFY, "CELL_COUNT", 4), \
             patch.object(VERIFY, "HGT_BYTES", 8), \
             patch.object(VERIFY, "NUM_BYTES", 4):
            manifest, _, _ = self._fixture(Path(directory))
            result = VERIFY.verify_manifest(manifest)
        self.assertTrue(result["ok"])
        self.assertEqual(result["tileCount"], 1)
        self.assertEqual(result["totalCells"], 4)
        self.assertEqual(result["totalEligibleCells"], 1)
        self.assertEqual(result["downloadedFileCount"], 1)
        self.assertTrue(result["verifiedTiles"][0]["sha256Verified"])

    def test_acquisition_manifest_passes_the_separate_independent_verifier(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "nasadem"
            downloads = output / "downloads"
            downloads.mkdir(parents=True)
            hgt = output / "NASADEM_HGT_n00e000.hgt"
            num = output / "NASADEM_HGT_n00e000.num"
            hgt.write_bytes(struct.pack(">hhhh", 100, 200, 300, 400))
            num.write_bytes(bytes([1, 1, 1, 1]))
            archive = downloads / "NASADEM_HGT_granule.zip"
            archive.write_bytes(b"mock CMR granule archive")

            with patch.object(FETCH, "TILE_SIDE", 2), \
                 patch.object(FETCH, "HGT_BYTES", 8), \
                 patch.object(FETCH, "NUM_BYTES", 4):
                report = FETCH.inspect_tile(hgt, num)
            for role, path in (("hgt", hgt), ("num", num)):
                report["sourceFiles"][role]["relativePath"] = path.relative_to(output).as_posix()
            archive_report = {
                "name": archive.name,
                "relativePath": archive.relative_to(output).as_posix(),
                "bytes": archive.stat().st_size,
                "sha256": FETCH.sha256_file(archive)
            }

            with patch.object(FETCH, "TILE_SIDE", 2), \
                 patch.object(FETCH, "HGT_BYTES", 8), \
                 patch.object(FETCH, "NUM_BYTES", 4), \
                 patch.object(FETCH, "download_tiles", return_value=(
                     [report], [archive_report], [{
                         "conceptId": "G123456-LPCLOUD",
                         "collectionConceptId": VERIFY.COLLECTION_ID
                     }]
                 )):
                exit_code = FETCH.main([
                    "--bbox", "0", "0", "1", "1",
                    "--output-dir", str(output)
                ])

            self.assertEqual(exit_code, 0)
            with patch.object(VERIFY, "TILE_SIDE", 2), \
                 patch.object(VERIFY, "CELL_COUNT", 4), \
                 patch.object(VERIFY, "HGT_BYTES", 8), \
                 patch.object(VERIFY, "NUM_BYTES", 4):
                result = VERIFY.verify_manifest(output / "nasadem-source-manifest.json")
            self.assertTrue(result["ok"])
            self.assertEqual(result["verifiedTiles"][0]["tile"], "n00e000")
            self.assertEqual(result["totalEligibleCells"], 4)
            self.assertEqual(result["verifiedDownloadedFiles"], [archive.name])

    def test_source_tampering_is_detected_by_recomputed_checksum(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(VERIFY, "TILE_SIDE", 2), \
             patch.object(VERIFY, "CELL_COUNT", 4), \
             patch.object(VERIFY, "HGT_BYTES", 8), \
             patch.object(VERIFY, "NUM_BYTES", 4):
            manifest, hgt, _ = self._fixture(Path(directory))
            original = hgt.read_bytes()
            hgt.write_bytes(bytes([original[0] ^ 1]) + original[1:])
            with self.assertRaisesRegex(VERIFY.VerificationError, "SHA-256 checksum mismatch"):
                VERIFY.verify_manifest(manifest)

    def test_downloaded_granule_archive_checksum_is_recomputed(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(VERIFY, "TILE_SIDE", 2), \
             patch.object(VERIFY, "CELL_COUNT", 4), \
             patch.object(VERIFY, "HGT_BYTES", 8), \
             patch.object(VERIFY, "NUM_BYTES", 4):
            manifest, _, _ = self._fixture(Path(directory))
            data = json.loads(manifest.read_text(encoding="utf-8"))
            archive = Path(directory) / data["downloadedGranuleFiles"][0]["relativePath"]
            original = archive.read_bytes()
            archive.write_bytes(bytes([original[0] ^ 1]) + original[1:])
            with self.assertRaisesRegex(VERIFY.VerificationError, "Downloaded granule file SHA-256"):
                VERIFY.verify_manifest(manifest)

    def test_manifest_rejects_cmr_granule_list_mismatch_or_duplicate_identity(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(VERIFY, "TILE_SIDE", 2), \
             patch.object(VERIFY, "CELL_COUNT", 4), \
             patch.object(VERIFY, "HGT_BYTES", 8), \
             patch.object(VERIFY, "NUM_BYTES", 4):
            manifest, _, _ = self._fixture(Path(directory))
            data = json.loads(manifest.read_text(encoding="utf-8"))
            data["selection"]["cmrGranuleConceptIds"] = ["G999999-LPCLOUD"]
            manifest.write_text(json.dumps(data), encoding="utf-8")
            with self.assertRaisesRegex(VERIFY.VerificationError, "do not match"):
                VERIFY.verify_manifest(manifest)

    def test_manifest_rejects_incomplete_tile_coverage_for_selected_bbox(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(VERIFY, "TILE_SIDE", 2), \
             patch.object(VERIFY, "CELL_COUNT", 4), \
             patch.object(VERIFY, "HGT_BYTES", 8), \
             patch.object(VERIFY, "NUM_BYTES", 4):
            manifest, _, _ = self._fixture(Path(directory))
            data = json.loads(manifest.read_text(encoding="utf-8"))
            data["selection"]["boundingBoxWgs84WestSouthEastNorth"] = [0.0, 0.0, 2.0, 1.0]
            manifest.write_text(json.dumps(data), encoding="utf-8")
            with self.assertRaisesRegex(VERIFY.VerificationError, "missing=\\['n00e001'\\]"):
                VERIFY.verify_manifest(manifest)

    def test_manifest_rejects_bbox_that_does_not_intersect_downloaded_tile(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(VERIFY, "TILE_SIDE", 2), \
             patch.object(VERIFY, "CELL_COUNT", 4), \
             patch.object(VERIFY, "HGT_BYTES", 8), \
             patch.object(VERIFY, "NUM_BYTES", 4):
            manifest, _, _ = self._fixture(Path(directory))
            data = json.loads(manifest.read_text(encoding="utf-8"))
            data["selection"]["boundingBoxWgs84WestSouthEastNorth"] = [10.0, 10.0, 11.0, 11.0]
            manifest.write_text(json.dumps(data), encoding="utf-8")
            with self.assertRaisesRegex(VERIFY.VerificationError, "tile coverage does not match"):
                VERIFY.verify_manifest(manifest)

    def test_manifest_rejects_a_different_or_missing_cmr_collection_identity(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(VERIFY, "TILE_SIDE", 2), \
             patch.object(VERIFY, "CELL_COUNT", 4), \
             patch.object(VERIFY, "HGT_BYTES", 8), \
             patch.object(VERIFY, "NUM_BYTES", 4):
            manifest, _, _ = self._fixture(Path(directory))
            data = json.loads(manifest.read_text(encoding="utf-8"))
            data["selection"]["selectedCollectionConceptId"] = "C0000000000-LPCLOUD"
            manifest.write_text(json.dumps(data), encoding="utf-8")
            with self.assertRaisesRegex(VERIFY.VerificationError, "exact NASADEM CMR collection"):
                VERIFY.verify_manifest(manifest)

    def test_manifest_quality_histogram_must_match_source_num_bytes(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(VERIFY, "TILE_SIDE", 2), \
             patch.object(VERIFY, "CELL_COUNT", 4), \
             patch.object(VERIFY, "HGT_BYTES", 8), \
             patch.object(VERIFY, "NUM_BYTES", 4):
            manifest, _, _ = self._fixture(Path(directory))
            data = json.loads(manifest.read_text(encoding="utf-8"))
            data["tiles"][0]["quality"]["numClassCounts"]["1"] = 3
            manifest.write_text(json.dumps(data), encoding="utf-8")
            with self.assertRaisesRegex(VERIFY.VerificationError, "histogram does not match"):
                VERIFY.verify_manifest(manifest)

    def test_manifest_cannot_reference_files_outside_verification_root(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(VERIFY, "TILE_SIDE", 2), \
             patch.object(VERIFY, "CELL_COUNT", 4), \
             patch.object(VERIFY, "HGT_BYTES", 8), \
             patch.object(VERIFY, "NUM_BYTES", 4):
            manifest, _, _ = self._fixture(Path(directory))
            data = json.loads(manifest.read_text(encoding="utf-8"))
            data["tiles"][0]["sourceFiles"]["hgt"]["relativePath"] = "../outside.hgt"
            manifest.write_text(json.dumps(data), encoding="utf-8")
            with self.assertRaisesRegex(VERIFY.VerificationError, "Unsafe source path"):
                VERIFY.verify_manifest(manifest)


if __name__ == "__main__":
    unittest.main()
