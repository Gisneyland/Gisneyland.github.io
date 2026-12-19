#!/usr/bin/env python3
"""pipeline.py 單元測試：python3 -m unittest discover -s scripts/media-pipeline"""
import hashlib
import io
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent))
import pipeline  # noqa: E402

REGISTRY = """
media:
  - generation: 0
    kind: image
    repo: Gisneyland/Gisneyland.github.io
    base_url: https://gisneyland.github.io/assets/images
    status: readonly
    warn_mb: 700
    rollover_mb: 850
  - generation: 1
    kind: image
    repo: Gisneyland/gisneyland-media
    base_url: https://gisneyland.github.io/gisneyland-media
    status: active
    warn_mb: 700
    rollover_mb: 850
documents:
  - generation: 1
    kind: document
    repo: Gisneyland/gisneyland-documents
    base_url: https://gisneyland.github.io/gisneyland-documents
    status: active
    warn_mb: 700
    rollover_mb: 850
"""


class RegistryTest(unittest.TestCase):
    def test_parse_and_active(self):
        registry = pipeline.parse_registry(REGISTRY)
        self.assertEqual(pipeline.active_entry(registry, "image")["generation"], 1)
        self.assertEqual(pipeline.active_entry(registry, "document")["repo"],
                         "Gisneyland/gisneyland-documents")
        self.assertIsNone(pipeline.active_entry(registry, "video"))

    def test_repo_registry_file(self):
        path = Path(__file__).parents[2] / "_data/media_repos.yml"
        if not path.exists():
            self.skipTest("registry 不在預期位置")
        registry = pipeline.parse_registry(path.read_text(encoding="utf-8"))
        self.assertEqual(len(pipeline.all_entries(registry)), 3)


class ClassifyTest(unittest.TestCase):
    def test_kinds(self):
        self.assertEqual(pipeline.classify("uid/a.jpg", "image/jpeg"), "image")
        self.assertEqual(pipeline.classify("uid/a.mp3", "audio/mpeg"), "image")
        self.assertEqual(pipeline.classify("uid/a.pdf", "application/pdf"), "document")
        self.assertEqual(pipeline.classify("uid/a.mp4", "video/mp4"), "skip-video")
        self.assertIsNone(pipeline.classify("uid/a.exe", ""))

    def test_target_dir_uses_upload_month(self):
        self.assertEqual(pipeline.target_dir("uid/a.jpg", "image/jpeg", "2026-12-19T00:00:00Z"),
                         "images/2026/12")
        self.assertEqual(pipeline.target_dir("uid/a.mp3", "audio/mpeg", "2027-01-02T00:00:00Z"),
                         "audio/2027/01")
        self.assertEqual(pipeline.target_dir("uid/a.pdf", "application/pdf", "2027-01-02T00:00:00Z"),
                         "downloads/2027/01")

    def test_content_path_is_content_addressed(self):
        path, digest = pipeline.content_path(b"abc", "images/2026/12", ".webp")
        self.assertEqual(digest, hashlib.sha256(b"abc").hexdigest())
        self.assertEqual(path, f"images/2026/12/{digest[:16]}.webp")
        self.assertEqual(pipeline.logical_path("image", 1, path),
                         f"media://image/1/{path}")


class ProcessImageTest(unittest.TestCase):
    def test_strips_exif_and_resizes(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("無 Pillow")
        image = Image.new("RGB", (2000, 1000), (10, 20, 30))
        exif = Image.Exif()
        exif[271] = "TestCamera"  # Make
        buffer = io.BytesIO()
        image.save(buffer, "JPEG", exif=exif)
        processed, ext = pipeline.process_image(buffer.getvalue(), ".jpg")
        with Image.open(io.BytesIO(processed)) as result:
            self.assertLessEqual(result.width, 1600)
            self.assertFalse(dict(result.getexif()))

    def test_large_gif_refused(self):
        with self.assertRaises(ValueError):
            pipeline.process_image(b"GIF89a" + b"\0" * (3 * 1024 * 1024), ".gif")


class DryRunTest(unittest.TestCase):
    def test_no_secrets_is_dry_run_exit_zero(self):
        with tempfile.TemporaryDirectory() as tmp:
            registry = Path(tmp) / "media_repos.yml"
            registry.write_text(REGISTRY, encoding="utf-8")
            env = {k: v for k, v in os.environ.items()
                   if k not in ("MEDIA_PIPELINE_SECRET", "SUPABASE_URL",
                                "MEDIA_PIPELINE_FUNCTION_URL", "GITHUB_STEP_SUMMARY")}
            with mock.patch.dict(os.environ, env, clear=True):
                code = pipeline.main(["--registry", str(registry),
                                      "--media-repo-dir", tmp,
                                      "--documents-repo-dir", tmp])
            self.assertEqual(code, 0)


if __name__ == "__main__":
    unittest.main()
