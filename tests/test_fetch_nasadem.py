import importlib.util
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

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

    def test_zip_extraction_rejects_path_traversal(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive = root / "tile.zip"
            with zipfile.ZipFile(archive, "w") as zipped:
                zipped.writestr("../escape.hgt", b"not a tile")
            with self.assertRaisesRegex(NAS.NASADEMError, "Unsafe path"):
                NAS.safe_extract_zip(archive, root / "out")


if __name__ == "__main__":
    unittest.main()
