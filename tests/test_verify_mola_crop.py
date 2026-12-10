import argparse
import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path

TEST_DIR = Path(__file__).resolve().parent
CONVERTER_TEST_SPEC = importlib.util.spec_from_file_location(
    "mola_converter_test_helpers", TEST_DIR / "test_mola_converter.py"
)
CONVERTER_TESTS = importlib.util.module_from_spec(CONVERTER_TEST_SPEC)
CONVERTER_TEST_SPEC.loader.exec_module(CONVERTER_TESTS)

TOOLS_DIR = Path(__file__).resolve().parents[1] / "tools"
sys.path.insert(0, str(TOOLS_DIR))
MODULE_PATH = TOOLS_DIR / "verify_mola_crop.py"
SPEC = importlib.util.spec_from_file_location("verify_mola_crop", MODULE_PATH)
VERIFY = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(VERIFY)


class MolaIndependentVerificationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.dem_label = self.root / "MEGTTEST.LBL"
        self.count_label = self.root / "MEGCTEST.LBL"
        self.dem_image = self.root / "MEGTTEST.IMG"
        self.count_image = self.root / "MEGCTEST.IMG"
        self.dem_label.write_text(
            CONVERTER_TESTS.make_label("dem", self.dem_image.name), encoding="ascii"
        )
        self.count_label.write_text(
            CONVERTER_TESTS.make_label("counts", self.count_image.name), encoding="ascii"
        )
        self.dem_image.write_bytes(__import__("struct").pack(">16h", *range(10, 26)))
        self.count_image.write_bytes(bytes([
            1, 1, 1, 1,
            1, 2, 0, 1,
            1, 0, 1, 1,
            1, 1, 1, 1,
        ]))
        self.bounds = (-1 / 128, 1 / 128, -1 / 128, 1 / 128)
        from importlib.util import spec_from_file_location, module_from_spec
        converter_path = Path(__file__).resolve().parents[1] / "tools" / "mola_megdr_to_ascii.py"
        converter_spec = spec_from_file_location("mola_converter_under_test", converter_path)
        self.converter = module_from_spec(converter_spec)
        sys.modules[converter_spec.name] = self.converter
        converter_spec.loader.exec_module(self.converter)
        self.grid_text, self.manifest = self.converter.prepare_crop(
            self.dem_label, self.dem_image, self.count_label, self.count_image,
            self.bounds, 1
        )
        self.grid = self.root / "crop.asc"
        self.manifest_path = self.root / "crop.json"
        self.grid.write_text(self.grid_text, encoding="ascii")
        self._write_manifest()

    def tearDown(self):
        self.temp.cleanup()

    def _write_manifest(self):
        self.manifest_path.write_text(json.dumps(self.manifest), encoding="utf-8")

    def _args(self):
        return argparse.Namespace(
            dem_label=self.dem_label, dem_image=self.dem_image,
            count_label=self.count_label, count_image=self.count_image,
            grid=self.grid, manifest=self.manifest_path,
            bounds=self.bounds, min_count=1
        )

    def test_independent_verifier_accepts_reconstructed_source_crop(self):
        result = VERIFY.verify(self._args())
        self.assertEqual(result["verification"], "PASS")
        self.assertEqual(result["validCells"], 2)
        self.assertEqual(result["maskedCells"], 2)

    def test_verifier_rejects_uncertainty_claims_that_confuse_counts_with_error(self):
        self.manifest["measurementUncertainty"]["status"] = "estimated_from_counts"
        self._write_manifest()
        with self.assertRaisesRegex(AssertionError, "uncertainty is not provided"):
            VERIFY.verify(self._args())

    def test_verifier_rejects_tampered_count_threshold_sensitivity(self):
        self.manifest["countMask"]["coverageSensitivity"][0]["validCells"] += 1
        self._write_manifest()
        with self.assertRaisesRegex(AssertionError, "coverage sensitivity"):
            VERIFY.verify(self._args())

    def test_verifier_rejects_manifest_threshold_mismatch(self):
        self.manifest["countMask"]["minimumObservationsPerBin"] = 2
        self._write_manifest()
        with self.assertRaisesRegex(AssertionError, "threshold differs"):
            VERIFY.verify(self._args())

    def test_verifier_requires_all_four_source_records(self):
        self.manifest["sourceFiles"].pop()
        self._write_manifest()
        with self.assertRaisesRegex(AssertionError, "exactly four"):
            VERIFY.verify(self._args())

    def test_verifier_rejects_tampered_source_checksum(self):
        self.manifest["sourceFiles"][0]["sha256"] = "0" * 64
        self._write_manifest()
        with self.assertRaisesRegex(AssertionError, "checksum"):
            VERIFY.verify(self._args())


if __name__ == "__main__":
    unittest.main()
