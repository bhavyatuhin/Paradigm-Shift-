import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import Mock, patch

MODULE_PATH = Path(__file__).resolve().parents[1] / "tools" / "fetch_nasadem.py"
SPEC = importlib.util.spec_from_file_location("fetch_nasadem", MODULE_PATH)
NAS = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(NAS)


class NASADEMIngestionTests(unittest.TestCase):
    def test_tile_key_normalizes_case_and_sign(self):
        self.assertEqual(NAS.tile_key("NASADEM_HGT_s03w060.hgt"), "s03w060")
        self.assertEqual(NAS.tile_key("n24e090.num"), "n24e090")

    def test_tile_key_rejects_outside_product_coverage(self):
        with self.assertRaisesRegex(NAS.NASADEMError, "outside NASADEM coverage"):
            NAS.tile_key("n61e090.hgt")

    def test_bbox_is_west_south_east_north_and_within_product_extent(self):
        self.assertEqual(NAS.parse_bbox(("90", "20", "91", "21")), (90.0, 20.0, 91.0, 21.0))
        with self.assertRaises(Exception):
            NAS.parse_bbox(("170", "0", "-170", "10"))
        with self.assertRaises(Exception):
            NAS.parse_bbox(("0", "-57", "1", "-56"))

    def test_expected_tile_inventory_handles_negative_coordinates_and_integer_edges(self):
        self.assertEqual(
            NAS.expected_tile_keys((90.2, 20.1, 91.0, 21.0)),
            ["n20e090"]
        )
        self.assertEqual(
            NAS.expected_tile_keys((-1.0, -1.0, 1.0, 1.0)),
            ["n00e000", "n00w001", "s01e000", "s01w001"]
        )

    def test_dry_run_reports_tiles_without_authentication_or_download(self):
        output = io.StringIO()
        with patch.object(NAS, "download_tiles") as download, contextlib.redirect_stdout(output):
            result = NAS.main([
                "--bbox", "90", "20", "91", "21",
                "--output-dir", "unused-output",
                "--dry-run"
            ])
        self.assertEqual(result, 0)
        download.assert_not_called()
        report = json.loads(output.getvalue())
        self.assertTrue(report["dryRun"])
        self.assertEqual(report["expectedTileKeys"], ["n20e090"])
        self.assertEqual(report["tileCount"], 1)
        self.assertTrue(report["downloadRequiresEarthdataLogin"])

    def test_hgt_and_num_pair_is_decoded_and_checksummed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            hgt = root / "n00e000.hgt"
            num = root / "n00e000.num"
            with patch.object(NAS, "TILE_SIDE", 2), patch.object(NAS, "HGT_BYTES", 8), patch.object(NAS, "NUM_BYTES", 4):
                hgt.write_bytes(bytes.fromhex("0001 0002 8000 0004"))
                num.write_bytes(bytes([1, 250, 1, 0]))
                report = NAS.inspect_tile(hgt, num)
            self.assertEqual(report["quality"]["srtmSourceCellsWithNonVoidElevation"], 1)
            self.assertEqual(report["quality"]["srtmSourceVoidCells"], 1)
            self.assertEqual(report["quality"]["nonSrtmOrOtherClassCells"], 1)
            self.assertEqual(report["sourceFiles"]["hgt"]["sha256"], NAS.sha256_file(hgt))
            self.assertEqual(report["independentSourceSamples"][0]["elevation_m"], 1)

    def test_download_tiles_records_cmr_granules_and_verifies_extracted_pair(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output_dir = root / "output"
            raw_dir = output_dir / "downloads"
            raw_dir.mkdir(parents=True)
            archive = raw_dir / "NASADEM_HGT_test.zip"
            with zipfile.ZipFile(archive, "w") as zipped:
                zipped.writestr("nested/NASADEM_HGT_n00e000.hgt", bytes.fromhex(
                    "0001 0002 0003 0004"
                ))
                zipped.writestr("nested/NASADEM_HGT_n00e000.num", bytes([1, 1, 1, 1]))

            earthaccess = Mock()
            earthaccess.search_data.return_value = [
                {"meta": {
                    "concept-id": "G123456-LPCLOUD",
                    "collection-concept-id": NAS.COLLECTION_CONCEPT_ID
                }}
            ]
            earthaccess.download.return_value = [str(archive)]
            with patch.dict(sys.modules, {"earthaccess": earthaccess}), \
                 patch.object(NAS, "TILE_SIDE", 2), \
                 patch.object(NAS, "HGT_BYTES", 8), \
                 patch.object(NAS, "NUM_BYTES", 4):
                reports, archives, concept_ids = NAS.download_tiles(
                    (90.0, 20.0, 91.0, 21.0), output_dir
                )

            earthaccess.login.assert_called_once()
            earthaccess.search_data.assert_called_once_with(
                concept_id=NAS.COLLECTION_CONCEPT_ID,
                bounding_box=(90.0, 20.0, 91.0, 21.0), count=-1
            )
            earthaccess.download.assert_called_once()
            self.assertEqual(concept_ids, [{
                "conceptId": "G123456-LPCLOUD",
                "collectionConceptId": NAS.COLLECTION_CONCEPT_ID
            }])
            self.assertEqual([item["tile"] for item in reports], ["n00e000"])
            self.assertEqual(reports[0]["quality"]["srtmSourceCellsWithNonVoidElevation"], 4)
            self.assertEqual(len(archives), 1)
            self.assertEqual(archives[0]["sha256"], NAS.sha256_file(archive))
            self.assertTrue((root / "output" / "NASADEM_HGT_n00e000.hgt").is_file())
            self.assertTrue((root / "output" / "NASADEM_HGT_n00e000.num").is_file())

    def test_cmr_granule_provenance_requires_unique_lpccloud_concept_ids(self):
        valid = {"meta": {
            "concept-id": "G123456-LPCLOUD",
            "collection-concept-id": NAS.COLLECTION_CONCEPT_ID,
            "native-id": "NASADEM_HGT_n00e000"
        }}
        records = NAS._granule_provenance([valid])
        self.assertEqual(records[0]["conceptId"], "G123456-LPCLOUD")
        self.assertEqual(records[0]["nativeId"], "NASADEM_HGT_n00e000")
        with self.assertRaisesRegex(NAS.NASADEMError, "valid LPCLOUD granule concept ID"):
            NAS._granule_provenance([{"meta": {
                "collection-concept-id": NAS.COLLECTION_CONCEPT_ID,
                "concept-id": "not-a-granule"
            }}])
        with self.assertRaisesRegex(NAS.NASADEMError, "duplicate granule concept ID"):
            NAS._granule_provenance([valid, valid])

    def test_download_tiles_rejects_granules_from_another_collection(self):
        earthaccess = Mock()
        earthaccess.search_data.return_value = [{
            "meta": {
                "concept-id": "G999999-LPCLOUD",
                "collection-concept-id": "C0000000000-LPCLOUD"
            }
        }]
        with tempfile.TemporaryDirectory() as directory, \
             patch.dict(sys.modules, {"earthaccess": earthaccess}):
            with self.assertRaisesRegex(NAS.NASADEMError, "expected " + NAS.COLLECTION_CONCEPT_ID):
                NAS.download_tiles((90.0, 20.0, 91.0, 21.0), Path(directory))
        earthaccess.download.assert_not_called()

    def test_download_tiles_rejects_granules_without_collection_provenance(self):
        earthaccess = Mock()
        earthaccess.search_data.return_value = [{"meta": {"concept-id": "G123456-LPCLOUD"}}]
        with tempfile.TemporaryDirectory() as directory, \
             patch.dict(sys.modules, {"earthaccess": earthaccess}):
            with self.assertRaisesRegex(NAS.NASADEMError, "missing collection ID"):
                NAS.download_tiles((90.0, 20.0, 91.0, 21.0), Path(directory))
        earthaccess.download.assert_not_called()

    def test_download_tiles_stops_when_cmr_returns_no_granules(self):
        earthaccess = Mock()
        earthaccess.search_data.return_value = []
        with tempfile.TemporaryDirectory() as directory, \
             patch.dict(sys.modules, {"earthaccess": earthaccess}):
            with self.assertRaisesRegex(NAS.NASADEMError, "returned no NASADEM_HGT"):
                NAS.download_tiles((90.0, 20.0, 91.0, 21.0), Path(directory))
        earthaccess.download.assert_not_called()

    def test_duplicate_tile_files_are_rejected_instead_of_overwritten(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            first = root / "a" / "n00e000.hgt"
            second = root / "b" / "n00e000.hgt"
            first.parent.mkdir()
            second.parent.mkdir()
            first.write_bytes(b"first")
            second.write_bytes(b"second")
            with self.assertRaisesRegex(NAS.NASADEMError, "Duplicate HGT"):
                NAS.index_tile_files([first, second])

    def test_incomplete_downloaded_tile_is_not_silently_omitted(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            hgt = root / "n00e000.hgt"
            hgt.write_bytes(b"source")
            with self.assertRaisesRegex(NAS.NASADEMError, "Incomplete NASADEM source tile pairs"):
                NAS.index_tile_files([hgt])

    def test_mismatched_tile_pair_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            hgt, num = root / "n00e000.hgt", root / "n01e000.num"
            hgt.write_bytes(b"x")
            num.write_bytes(b"x")
            with self.assertRaisesRegex(NAS.NASADEMError, "tile mismatch"):
                NAS.inspect_tile(hgt, num)

    def test_zip_extraction_rejects_posix_and_windows_path_traversal(self):
        for member_name in ("../escape.hgt", r"..\\escape.hgt", r"C:\\escape.hgt"):
            with self.subTest(member_name=member_name), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                archive = root / "tile.zip"
                with zipfile.ZipFile(archive, "w") as zipped:
                    zipped.writestr(member_name, b"not a tile")
                with self.assertRaisesRegex(NAS.NASADEMError, "Unsafe path"):
                    NAS.safe_extract_zip(archive, root / "out")

    def test_zip_extraction_rejects_oversized_raster_members_before_writing(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(NAS, "HGT_BYTES", 8), \
             patch.object(NAS, "NUM_BYTES", 4):
            root = Path(directory)
            archive = root / "oversized.zip"
            with zipfile.ZipFile(archive, "w") as zipped:
                zipped.writestr("nested/NASADEM_HGT_n00e000.hgt", b"x" * 9)
            output = root / "out"
            with self.assertRaisesRegex(NAS.NASADEMError, "Unexpected HGT member size"):
                NAS.safe_extract_zip(archive, output)
            self.assertFalse((output / "NASADEM_HGT_n00e000.hgt").exists())


if __name__ == "__main__":
    unittest.main()
