"""Tests for remote image & LoRA admin endpoints (/v1/images/admin/*)."""

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

SERVER_DIR = Path(__file__).resolve().parent.parent
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from hub import api, auth, settings  # noqa: E402


class RemoteImageAdminTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.img_dir = self.root / "image_models"
        self.aux_dir = self.root / "image_aux"
        self.lora_dir = self.root / "loras"
        for d in (self.img_dir, self.aux_dir, self.lora_dir):
            d.mkdir(parents=True, exist_ok=True)

        self._patches = [
            mock.patch.object(auth, "AUTH_FILE", self.root / "auth.json"),
            mock.patch.multiple(settings, SETTINGS_FILE=self.root / "settings.json", _cache={}),
            mock.patch.multiple(
                api,
                IMAGE_MODELS_DIR=self.img_dir,
                IMAGE_AUX_DIR=self.aux_dir,
                LORAS_DIR=self.lora_dir,
            ),
        ]
        for p in self._patches:
            p.start()
        self.app = api.create_app()
        self.key = auth.auth.get_state()["key"]
        self.remote = TestClient(self.app, client=("192.168.1.44", 51000))
        self.local = TestClient(self.app, client=("127.0.0.1", 51000))

    def tearDown(self):
        for p in reversed(self._patches):
            p.stop()
        self._tmp.cleanup()

    def test_auth_and_remote_admin_toggle_and_lan_auth_requirement(self):
        # Remote without LAN key -> 401
        self.assertEqual(self.remote.get("/v1/images/admin/state").status_code, 401)

        # Remote with valid LAN key -> 200
        res = self.remote.get("/v1/images/admin/state", headers={"X-Silklora-Key": self.key})
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertIn("hardware", body)
        self.assertIn("disk", body["hardware"])
        self.assertEqual(body["hardware"]["disk"]["reserve_bytes"], 5 * 1024 * 1024 * 1024)
        self.assertIn("library", body)
        self.assertIn("settings", body)

        # Disable remote image admin on PC dashboard -> 403 for remote, still 200 for loopback
        self.assertEqual(
            self.local.post("/api/settings", json={"allow_remote_image_admin": False}).status_code,
            200,
        )
        self.assertEqual(
            self.remote.get("/v1/images/admin/state", headers={"X-Silklora-Key": self.key}).status_code,
            403,
        )
        self.assertEqual(self.local.get("/v1/images/admin/state").status_code, 200)

        # Re-enable remote image admin, but disable LAN auth -> read works, destructive ops blocked 403
        self.local.post("/api/settings", json={"allow_remote_image_admin": True})
        self.local.post("/api/auth/enabled", json={"enabled": False})
        self.assertEqual(self.remote.get("/v1/images/admin/state").status_code, 200)
        self.assertEqual(
            self.remote.post(
                "/v1/images/admin/downloads",
                json={"repo_id": "test/repo", "files": [{"filename": "a.safetensors", "role": "image", "size_bytes": 100}]},
            ).status_code,
            403,
        )
        self.assertEqual(self.remote.post("/v1/images/admin/engine/install").status_code, 403)
        self.assertEqual(self.remote.post("/v1/images/admin/lora/install").status_code, 403)
        self.assertEqual(self.remote.post("/v1/images/repair-companions", json={}).status_code, 403)
        self.assertEqual(self.remote.post("/v1/images/move-lora", json={"filename": "x.safetensors"}).status_code, 403)
        self.assertEqual(self.remote.post("/v1/images/move-to-image", json={"filename": "x.safetensors"}).status_code, 403)
        self.assertEqual(self.remote.post("/v1/images/lora/train", json={}).status_code, 403)
        self.assertEqual(self.remote.delete("/v1/images/admin/models/foo.safetensors").status_code, 403)

    def test_download_role_guard_disk_reserve_and_traversal(self):
        hdr = {"X-Silklora-Key": self.key}

        # Reject non-image role on /v1/images/admin/downloads
        r_role = self.remote.post(
            "/v1/images/admin/downloads",
            headers=hdr,
            json={"repo_id": "org/repo", "files": [{"filename": "chat.gguf", "role": "model", "size_bytes": 1024}]},
        )
        self.assertEqual(r_role.status_code, 400)

        # Reject path traversal
        r_trav = self.remote.post(
            "/v1/images/admin/downloads",
            headers=hdr,
            json={"repo_id": "org/repo", "files": [{"filename": "../evil.safetensors", "role": "image", "size_bytes": 1024}]},
        )
        self.assertEqual(r_trav.status_code, 400)

        # Enforce 5 GB free disk space reserve
        fake_usage = mock.Mock(total=10 * 1024 ** 3, free=4 * 1024 ** 3)
        with mock.patch("shutil.disk_usage", return_value=fake_usage):
            r_space = self.remote.post(
                "/v1/images/admin/downloads",
                headers=hdr,
                json={"repo_id": "org/repo", "files": [{"filename": "model.safetensors", "role": "image", "size_bytes": 100 * 1024 ** 2}]},
            )
        self.assertEqual(r_space.status_code, 507)

        # Succeeds when free >= size + 5 GB
        ok_usage = mock.Mock(total=100 * 1024 ** 3, free=20 * 1024 ** 3)
        with mock.patch("shutil.disk_usage", return_value=ok_usage), mock.patch.object(api.downloads, "start") as m_start:
            r_ok = self.remote.post(
                "/v1/images/admin/downloads",
                headers=hdr,
                json={"repo_id": "org/repo", "files": [{"filename": "model.safetensors", "role": "image", "size_bytes": 2 * 1024 ** 3}]},
            )
        self.assertEqual(r_ok.status_code, 200)
        self.assertTrue(r_ok.json()["ok"])
        m_start.assert_called_once()

    def test_delete_active_model_unloads_and_clears_setting(self):
        target = self.img_dir / "demo.safetensors"
        target.write_bytes(b"weights")
        settings.update({"image_model": "demo.safetensors"})

        with mock.patch.object(api.image_engine, "unload") as m_unload:
            res = self.remote.delete("/v1/images/admin/models/demo.safetensors", headers={"X-Silklora-Key": self.key})
        self.assertEqual(res.status_code, 200)
        self.assertFalse(target.exists())
        self.assertEqual(settings.get_all().get("image_model"), "")
        m_unload.assert_called_once()

    def test_select_accepts_extended_image_tuning_settings(self):
        res = self.remote.post(
            "/v1/images/select",
            headers={"X-Silklora-Key": self.key},
            json={
                "image_quality": "quality",
                "image_steps": 24,
                "image_cfg": 6.5,
                "image_width": 832,
                "image_height": 1216,
                "image_sampler": "dpm++2m",
            },
        )
        self.assertEqual(res.status_code, 200)
        cfg = res.json()
        self.assertEqual(cfg["image_quality"], "quality")
        self.assertEqual(cfg["image_steps"], 24)
        self.assertEqual(cfg["image_cfg"], 6.5)
        self.assertEqual(cfg["image_width"], 832)
        self.assertEqual(cfg["image_height"], 1216)
        self.assertEqual(cfg["image_sampler"], "dpm++2m")

    def test_sampler_normalization_and_validation(self):
        from hub.image_engine import normalize_sd_sampler

        self.assertEqual(normalize_sd_sampler("DPM++ 2M Karras"), "dpm++2m")
        self.assertEqual(normalize_sd_sampler("dpmpp_2m"), "dpm++2m")
        self.assertEqual(normalize_sd_sampler("euler_ancestral"), "euler_a")
        self.assertEqual(normalize_sd_sampler("ddim"), "ddim_trailing")
        self.assertEqual(normalize_sd_sampler("auto"), "")
        self.assertEqual(normalize_sd_sampler("totally_fake_sampler"), "")

        res_ok = self.remote.post(
            "/v1/images/select",
            headers={"X-Silklora-Key": self.key},
            json={"image_sampler": "DPM++ 2M Karras"},
        )
        self.assertEqual(res_ok.status_code, 200)
        self.assertEqual(res_ok.json()["image_sampler"], "dpm++2m")

        res_bad = self.remote.post(
            "/v1/images/select",
            headers={"X-Silklora-Key": self.key},
            json={"image_sampler": "totally_fake_sampler"},
        )
        self.assertEqual(res_bad.status_code, 400)


if __name__ == "__main__":
    unittest.main()
