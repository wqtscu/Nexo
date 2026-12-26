"""Check grayscale-first import, provenance, and projected STEM row evidence."""
import base64
import io
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
import lab_parsers
from lab_store import Store
from stem_columns import intensity_png, principal_row


class MicroscopyTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=ROOT / "build")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.image = np.arange(32 * 48, dtype=np.uint16).reshape(32, 48)

    def test_native_source_and_bounded_profile(self):
        store = Store(self.root / "lab")
        self.addCleanup(store.close)
        project = store.put("project", {"name": "Image import"})["id"]
        for extension in ("png", "tiff"):
            with self.subTest(extension=extension):
                raw = self.root / ("image." + extension)
                Image.fromarray(self.image).save(raw)
                sha = lab_parsers.digest(raw)
                preview = lab_parsers.preview(raw)
                self.assertEqual(preview["instrument_metadata"]["width_px"], 48)
                self.assertEqual(preview["rows"], 32)
                self.assertEqual(len(preview["preview"]), 8)
                data = store.import_file(project, raw)["dataset"]
                self.assertTrue(store.import_file(project, raw)["reused"])
                raw.unlink()
                _, asset, profile = store.load(data["id"], project)
                self.assertEqual(asset["payload"]["sha256"], sha)
                self.assertEqual(profile["rows"][-1]["intensity_mean"], self.image[-1].mean())

    def test_not_a_raw_image(self):
        path = self.root / "preview.png"
        Image.new("RGB", (32, 48), "orange").save(path)
        with self.assertRaises(ValueError):
            lab_parsers.preview(path)
        Image.new("P", (32, 48)).save(path)
        with self.assertRaises(ValueError):
            lab_parsers.preview(path)
        path = self.root / "stack.tiff"
        frame = Image.fromarray(self.image)
        frame.save(path, save_all=True, append_images=[frame])
        with self.assertRaises(ValueError):
            lab_parsers.preview(path)

    def test_repeatable_lut_uses_all_pixels(self):
        raw = self.image.copy()
        color, _ = intensity_png(raw, "gold")
        with Image.open(io.BytesIO(base64.b64decode(color["base64"]))) as png:
            self.assertEqual(png.size, (48, 32))
            values = np.asarray(png, dtype=np.int16)
        self.assertTrue((np.diff(values.reshape(-1, 3), axis=0) >= 0).all())
        self.assertGreater(len(np.unique(values[:, :, 0])), 150)
        np.testing.assert_array_equal(raw, self.image)

    def test_one_representative_requires_local_support(self):
        peak = dict(peak_to_median=22, spacing_px=16, angle_deg=179)
        harmonic = dict(peak, angle_deg=1, spacing_px=8)
        tiles = [(None, [harmonic])] * 4
        self.assertEqual(principal_row([peak], tiles)["supporting_tiles"], 4)
        self.assertIsNone(principal_row([dict(peak, peak_to_median=2)], tiles))
        self.assertIsNone(principal_row([dict(peak, angle_deg=90)], tiles))
        self.assertIsNone(principal_row([peak], []))
