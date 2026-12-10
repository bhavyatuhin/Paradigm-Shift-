import importlib.util
import struct
import tempfile
import unittest
from pathlib import Path

MODULE_PATH = Path(__file__).resolve().parents[1] / "tools" / "mola_megdr_to_ascii.py"
SPEC = importlib.util.spec_from_file_location("mola_megdr_to_ascii", MODULE_PATH)
MOLA = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MOLA)


def make_label(kind, filename, *, resolution=128.0, line_offset=2.5, sample_offset=2.5, sample_type=None, bits=None, scale=None):
    is_dem = kind == "dem"
    product = "MEGT" if is_dem else "MEGC"
    record_bytes = 8 if is_dem else 4
    sample_type = sample_type or ("MSB_INTEGER" if is_dem else "UNSIGNED_INTEGER")
    bits = bits or (16 if is_dem else 8)
    extra = " UNIT = METER\n" if is_dem else ""
    if scale is not None:
        extra += f" SCALING_FACTOR = {scale}\n"
    extent = 2.0 / resolution
    return f'''PDS_VERSION_ID = PDS3
RECORD_TYPE = FIXED_LENGTH
FILE_RECORDS = 4
RECORD_BYTES = {record_bytes}
^IMAGE = "{filename}"
DATA_SET_ID = "MGS-M-MOLA-5-MEGDR-L3-V1.0"
PRODUCT_ID = "{product}TEST.IMG"
TARGET_NAME = MARS
START_TIME = 1999-02-01T00:00:00.000
STOP_TIME = 2001-06-30T00:00:00.000
PRODUCT_CREATION_TIME = 2003-03-21T01:00:00
PRODUCT_VERSION_ID = "2.0"
OBJECT = IMAGE
 LINES = 4
 LINE_SAMPLES = 4
 SAMPLE_TYPE = {sample_type}
 SAMPLE_BITS = {bits}
{extra}END_OBJECT = IMAGE
OBJECT = IMAGE_MAP_PROJECTION
 MAP_PROJECTION_TYPE = "SIMPLE CYLINDRICAL"
 A_AXIS_RADIUS = 3396.0 <KM>
 B_AXIS_RADIUS = 3396.0 <KM>
 C_AXIS_RADIUS = 3396.0 <KM>
 POSITIVE_LONGITUDE_DIRECTION = "EAST"
 CENTER_LATITUDE = 0.0 <DEGREE>
 CENTER_LONGITUDE = 0.0 <DEGREE>
 MAP_RESOLUTION = {resolution} <PIXEL/DEGREE>
 MAXIMUM_LATITUDE = {extent} <DEGREE>
 MINIMUM_LATITUDE = {-extent} <DEGREE>
 WESTERNMOST_LONGITUDE = {-extent} <DEGREE>
 EASTERNMOST_LONGITUDE = {extent} <DEGREE>
 LINE_PROJECTION_OFFSET = {line_offset}
 SAMPLE_PROJECTION_OFFSET = {sample_offset}
 COORDINATE_SYSTEM_TYPE = "BODY-FIXED ROTATING"
 COORDINATE_SYSTEM_NAME = "PLANETOCENTRIC"
END_OBJECT = IMAGE_MAP_PROJECTION
END
'''


class MolaConverterTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.dem_label = self.root / "megt_test.lbl"
        self.count_label = self.root / "megc_test.lbl"
        self.dem_image = self.root / "MEGTTEST.IMG"
        self.count_image = self.root / "MEGCTEST.IMG"
        self.dem_label.write_text(make_label("dem", self.dem_image.name), encoding="ascii")
        self.count_label.write_text(make_label("counts", self.count_image.name), encoding="ascii")
        dem_values = list(range(10, 26))
        self.dem_image.write_bytes(struct.pack(">16h", *dem_values))
        count_values = [
            1, 1, 1, 1,
            1, 2, 0, 1,
            1, 0, 1, 1,
            1, 1, 1, 1,
        ]
        self.count_image.write_bytes(bytes(count_values))

    def tearDown(self):
        self.temp.cleanup()

    def test_pds3_label_parser_reads_global_and_object_keywords(self):
        parsed = MOLA.parse_pds3_label(self.dem_label)
        self.assertEqual(parsed["global"]["DATA_SET_ID"], "MGS-M-MOLA-5-MEGDR-L3-V1.0")
        self.assertEqual(parsed["objects"]["IMAGE"]["SAMPLE_TYPE"], "MSB_INTEGER")
        self.assertEqual(parsed["objects"]["IMAGE_MAP_PROJECTION"]["COORDINATE_SYSTEM_NAME"], "PLANETOCENTRIC")

    def test_crop_decodes_big_endian_dem_and_masks_zero_count_bins(self):
        ascii_grid, manifest = MOLA.prepare_crop(
            self.dem_label, self.dem_image, self.count_label, self.count_image,
            (-1/128, 1/128, -1/128, 1/128), min_count=1,
        )
        lines = ascii_grid.strip().splitlines()
        self.assertEqual(lines[:6], [
            "ncols 2", "nrows 2", "xllcorner -0.007812500000",
            "yllcorner -0.007812500000", "cellsize 0.007812500000",
            "NODATA_value -9999",
        ])
        self.assertEqual(lines[6:], ["15 -9999", "-9999 20"])
        self.assertEqual(manifest["body"], "Mars")
        self.assertEqual(manifest["radiusM"], 3396000.0)
        self.assertEqual(manifest["countMask"]["validCells"], 2)
        self.assertEqual(manifest["countMask"]["maskedCells"], 2)
        self.assertEqual(manifest["countMask"]["validFraction"], 0.5)
        self.assertEqual(manifest["latitudeType"], "planetocentric")
        self.assertEqual(manifest["valueUnit"], "m")
        self.assertEqual(manifest["measurementUncertainty"]["status"], "not_provided")
        self.assertIn("MEGC counts are not an uncertainty estimate", manifest["measurementUncertainty"]["reason"])

    def test_mismatched_dem_and_count_resolution_is_rejected(self):
        self.count_label.write_text(make_label("counts", self.count_image.name, line_offset=3.5), encoding="ascii")
        with self.assertRaisesRegex(MOLA.PDS3Error, "disagree on line_offset"):
            MOLA.prepare_crop(self.dem_label, self.dem_image, self.count_label, self.count_image, (-1/128, 1/128, -1/128, 1/128))

    def test_wrong_sample_encoding_is_rejected(self):
        self.dem_label.write_text(make_label("dem", self.dem_image.name, sample_type="LSB_INTEGER"), encoding="ascii")
        with self.assertRaisesRegex(MOLA.PDS3Error, "Unsupported dem sample encoding"):
            MOLA.prepare_crop(self.dem_label, self.dem_image, self.count_label, self.count_image, (-1/128, 1/128, -1/128, 1/128))

    def test_non_identity_scale_is_rejected_instead_of_guessed(self):
        self.dem_label.write_text(make_label("dem", self.dem_image.name, scale=0.5), encoding="ascii")
        with self.assertRaisesRegex(MOLA.PDS3Error, "identity scale/offset"):
            MOLA.prepare_crop(self.dem_label, self.dem_image, self.count_label, self.count_image, (-1/128, 1/128, -1/128, 1/128))

    def test_image_size_must_match_pds_record_dimensions(self):
        self.dem_image.write_bytes(b"too short")
        with self.assertRaisesRegex(MOLA.PDS3Error, "size mismatch"):
            MOLA.prepare_crop(self.dem_label, self.dem_image, self.count_label, self.count_image, (-1/128, 1/128, -1/128, 1/128))

    def test_crop_outside_product_bounds_is_rejected(self):
        with self.assertRaisesRegex(MOLA.PDS3Error, "outside the product tile bounds"):
            MOLA.prepare_crop(self.dem_label, self.dem_image, self.count_label, self.count_image, (-3/128, -1/128, -1/128, 1/128))

    def test_crop_with_no_measured_bins_is_rejected(self):
        self.count_image.write_bytes(bytes(16))
        with self.assertRaisesRegex(MOLA.PDS3Error, "Every cell"):
            MOLA.prepare_crop(self.dem_label, self.dem_image, self.count_label, self.count_image, (-1/128, 1/128, -1/128, 1/128))

    def test_count_coverage_sensitivity_uses_observed_count_classes_without_invented_thresholds(self):
        result = MOLA._count_threshold_sensitivity({"0": 2, "1": 3, "2": 2, "5": 1})
        self.assertEqual(result, [
            {"minimumObservationsPerBin": 1, "validCells": 6, "validFraction": 0.75},
            {"minimumObservationsPerBin": 2, "validCells": 3, "validFraction": 0.375},
            {"minimumObservationsPerBin": 5, "validCells": 1, "validFraction": 0.125},
        ])

    def test_minimum_count_threshold_is_explicit(self):
        ascii_grid, manifest = MOLA.prepare_crop(
            self.dem_label, self.dem_image, self.count_label, self.count_image,
            (-1/128, 1/128, -1/128, 1/128), min_count=2,
        )
        self.assertEqual(manifest["countMask"]["minimumObservationsPerBin"], 2)
        self.assertEqual(manifest["countMask"]["validCells"], 1)
        self.assertEqual(ascii_grid.strip().splitlines()[-2:], ["15 -9999", "-9999 -9999"])

    def test_nonzero_detached_image_record_pointer_is_rejected(self):
        label = self.dem_label.read_text(encoding="ascii").replace(
            '"MEGTTEST.IMG"', '("MEGTTEST.IMG", 2)'
        )
        self.dem_label.write_text(label, encoding="ascii")
        with self.assertRaisesRegex(MOLA.PDS3Error, "beginning at record 1"):
            MOLA.prepare_crop(self.dem_label, self.dem_image, self.count_label, self.count_image,
                              (-1/128, 1/128, -1/128, 1/128))


if __name__ == "__main__":
    unittest.main()
