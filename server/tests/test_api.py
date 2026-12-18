import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient  # noqa: E402

from hub import api, auth, settings  # noqa: E402
from hub.engine import engine  # noqa: E402


class VisionGuardTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self._auth_patch = mock.patch.object(auth, "AUTH_FILE", Path(self._tmp.name) / "auth.json")
        self._settings_patch = mock.patch.multiple(
            settings,
            SETTINGS_FILE=Path(self._tmp.name) / "settings.json",
            _cache={},
        )
        self._auth_patch.start()
        self._settings_patch.start()
        self._key = auth.auth.get_state()["key"]
        self.client = TestClient(api.create_app(), headers={"Authorization": f"Bearer {self._key}"})
        self._llama, self._projector = engine.llama, engine.projector_name
        engine.llama = object()
        engine.projector_name = ""

    def tearDown(self):
        engine.llama, engine.projector_name = self._llama, self._projector
        self._auth_patch.stop()
        self._settings_patch.stop()
        self._tmp.cleanup()

    def test_image_without_vision_model_is_rejected_with_clear_error(self):
        body = {"messages": [{"role": "user", "content": [
            {"type": "text", "text": "what is this?"},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}},
        ]}]}
        res = self.client.post("/v1/chat/completions", json=body)
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.json()["error"]["code"], "vision_unavailable")

    def test_text_only_request_is_not_affected(self):
        engine.llama = None
        res = self.client.post("/v1/chat/completions", json={"messages": [{"role": "user", "content": "hi"}]})
        self.assertEqual(res.status_code, 503)

    def test_dashboard_and_status_respond_quickly_without_hanging(self):
        import time

        # Remote hosts must be denied dashboard/management access (security check)
        self.assertEqual(self.client.get("/").status_code, 403)

        local_client = TestClient(api.create_app(), client=("127.0.0.1", 50000))
        html = local_client.get("/")
        self.assertEqual(html.status_code, 200)
        self.assertIn("SilkloraAI Hub", html.text)
        self.assertIn("navAssistant", html.text)

        t0 = time.monotonic()
        st = local_client.get("/api/status")
        elapsed = time.monotonic() - t0
        self.assertEqual(st.status_code, 200)
        data = st.json()
        self.assertEqual(data["version"], "2.2.0-beta.1")
        self.assertIn("engine", data)
        self.assertIn("model", data)
        self.assertIn("image_engine", data)
        self.assertIn("settings", data)
        self.assertLess(elapsed, 1.0)

        lib = local_client.get("/api/images/models")
        self.assertEqual(lib.status_code, 200)
        self.assertIn("models", lib.json())

        static_js = local_client.get("/static/app.js")
        self.assertEqual(static_js.status_code, 200)
        self.assertEqual(static_js.headers.get("cache-control"), "no-store")

    def test_select_rejects_lora_and_move_lora_relocates_file(self):
        import json
        import tempfile
        from unittest import mock
        from hub import library, settings

        def _fake_safetensors(p: Path, keys: list[str]) -> None:
            raw = json.dumps({k: {"dtype": "F16", "shape": [1], "data_offsets": [0, 2]} for k in keys}).encode("utf-8")
            p.write_bytes(len(raw).to_bytes(8, "little") + raw + b"\x00\x00")

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            img_dir = root / "image"
            aux_dir = root / "image_aux"
            lora_dir = root / "loras"
            meta_file = root / "models_meta.json"
            settings_file = root / "settings.json"
            for d in (img_dir, aux_dir, lora_dir):
                d.mkdir()
            _fake_safetensors(img_dir / "bad_lora.safetensors", ["lora_unet_down_blocks.lora_down.weight"])
            _fake_safetensors(img_dir / "base_sdxl.safetensors", ["model.diffusion_model.input_blocks.0.weight", "conditioner.embedders.0.weight"])

            with mock.patch.multiple(api, IMAGE_MODELS_DIR=img_dir, IMAGE_AUX_DIR=aux_dir, LORAS_DIR=lora_dir), \
                 mock.patch.multiple(library, IMAGE_MODELS_DIR=img_dir, IMAGE_AUX_DIR=aux_dir, LORAS_DIR=lora_dir, META_FILE=meta_file), \
                 mock.patch.multiple(settings, SETTINGS_FILE=settings_file, _cache={"image_model": "bad_lora.safetensors"}):
                local_client = TestClient(api.create_app(), client=("127.0.0.1", 50000))
                bad = local_client.post("/api/images/select", json={"model": "bad_lora.safetensors"})
                self.assertEqual(bad.status_code, 400)
                self.assertIn("lora", bad.json()["detail"].lower())

                moved = local_client.post("/api/images/move-lora", json={"filename": "bad_lora.safetensors"})
                self.assertEqual(moved.status_code, 200)
                self.assertTrue((lora_dir / "bad_lora.safetensors").is_file())
                self.assertEqual(moved.json()["active_image_model"], "base_sdxl.safetensors")

                ok = local_client.post("/api/images/select", json={"model": "base_sdxl.safetensors"})
                self.assertEqual(ok.status_code, 200)
                self.assertEqual(ok.json()["image_model"], "base_sdxl.safetensors")

    def test_lan_client_can_fetch_v1_scene_files_and_cancel_jobs(self):
        import tempfile
        from unittest import mock
        from hub.image_engine import image_engine

        with tempfile.TemporaryDirectory() as tmp:
            scenes_dir = Path(tmp)
            (scenes_dir / "img_demo123.png").write_bytes(b"\x89PNG\r\n\x1a\nDEMO")
            with mock.patch.object(api, "SCENES_DIR", scenes_dir):
                lan_client = TestClient(api.create_app(), client=("192.168.0.55", 50000), headers={"Authorization": f"Bearer {self._key}"})
                self.assertEqual(lan_client.get("/api/images/files/img_demo123.png").status_code, 403)
                v1_res = lan_client.get("/v1/images/files/img_demo123.png")
                self.assertEqual(v1_res.status_code, 200)
                self.assertEqual(v1_res.headers.get("content-type"), "image/png")

                v1_q_res = TestClient(api.create_app(), client=("192.168.0.55", 50000)).get(f"/v1/images/files/img_demo123.png?key={self._key}")
                self.assertEqual(v1_q_res.status_code, 200)

                self.assertEqual(lan_client.post("/v1/images/jobs/img_missing/cancel").status_code, 404)
                image_engine._jobs["img_lan_q"] = {
                    "job_id": "img_lan_q",
                    "status": "queued",
                    "stage": "queued",
                    "created_at": 1,
                }
                try:
                    c_res = lan_client.post("/v1/images/jobs/img_lan_q/cancel")
                    self.assertEqual(c_res.status_code, 200)
                    self.assertTrue(c_res.json()["ok"])
                finally:
                    image_engine._jobs.pop("img_lan_q", None)

    def test_engine_info_caches_and_stops_retrying_illegal_instruction(self):
        import types
        from unittest import mock
        from hub import engine as engine_mod

        orig_mod = engine_mod.llama_cpp
        orig_err = engine_mod.IMPORT_ERROR
        orig_cache = dict(engine_mod._ENGINE_INFO_CACHE)
        try:
            ok_calls = [0]

            def ok_offload():
                ok_calls[0] += 1
                return True

            engine_mod.llama_cpp = types.SimpleNamespace(__version__="0.4.10", llama_supports_gpu_offload=ok_offload)
            engine_mod.IMPORT_ERROR = ""
            info1 = engine_mod.engine_info()
            info2 = engine_mod.engine_info()
            info3 = engine_mod.engine_info()
            self.assertEqual(ok_calls[0], 1)
            self.assertTrue(info1["available"] and info1["gpu_offload"])
            self.assertEqual(info1, info2)
            self.assertEqual(info2, info3)

            local_client = TestClient(api.create_app(), client=("127.0.0.1", 50000))
            st1 = local_client.get("/api/status")
            st2 = local_client.get("/api/status")
            self.assertEqual(st1.status_code, 200)
            self.assertEqual(st2.status_code, 200)
            self.assertEqual(ok_calls[0], 1)

            crash_calls = [0]

            def crash_offload():
                crash_calls[0] += 1
                raise OSError("[WinError -1073741795] Windows Error 0xc000001d")

            engine_mod.llama_cpp = types.SimpleNamespace(__version__="0.3.38", llama_supports_gpu_offload=crash_offload)
            bad1 = engine_mod.engine_info()
            bad2 = engine_mod.engine_info()
            self.assertEqual(crash_calls[0], 1)
            self.assertFalse(bad1["available"])
            self.assertFalse(bad1["gpu_offload"])
            self.assertIn("0xc000001d", bad1["error"])
            self.assertEqual(bad1, bad2)
        finally:
            engine_mod.llama_cpp = orig_mod
            engine_mod.IMPORT_ERROR = orig_err
            engine_mod._ENGINE_INFO_CACHE.update(orig_cache)


class AuthMiddlewareTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self._auth_patch = mock.patch.object(auth, "AUTH_FILE", Path(self._tmp.name) / "auth.json")
        self._settings_patch = mock.patch.multiple(
            settings,
            SETTINGS_FILE=Path(self._tmp.name) / "settings.json",
            _cache={},
        )
        self._auth_patch.start()
        self._settings_patch.start()
        self.app = api.create_app()

    def tearDown(self):
        self._auth_patch.stop()
        self._settings_patch.stop()
        self._tmp.cleanup()

    def test_remote_v1_requires_key_loopback_and_query_and_reset_work(self):
        key = auth.auth.get_state()["key"]
        raw_no_dash = key.replace("-", "").lower()

        remote = TestClient(self.app, client=("192.168.1.44", 51000))
        local = TestClient(self.app, client=("127.0.0.1", 51000))

        # Remote without key -> 401 on /v1/models
        unauth = remote.get("/v1/models")
        self.assertEqual(unauth.status_code, 401)
        self.assertEqual(unauth.json()["error"]["code"], "auth_required")

        # Remote unauthenticated /health stays open but hides model names
        h_unauth = remote.get("/health")
        self.assertEqual(h_unauth.status_code, 200)
        h_json = h_unauth.json()
        self.assertTrue(h_json["auth_required"])
        self.assertNotIn("active_model", h_json)

        # Loopback without key -> 200 on /v1/models and full /health
        self.assertEqual(local.get("/v1/models").status_code, 200)
        self.assertIn("active_model", local.get("/health").json())

        # Header Authorization Bearer (and case/dash-insensitive) -> 200
        self.assertEqual(remote.get("/v1/models", headers={"Authorization": f"Bearer {raw_no_dash}"}).status_code, 200)
        self.assertEqual(remote.get("/v1/models", headers={"X-Silklora-Key": key}).status_code, 200)
        self.assertIn("active_model", remote.get(f"/v1/health?key={key}").json())

        # Dashboard /api/auth endpoints require local host
        self.assertEqual(remote.get("/api/auth").status_code, 403)
        st = local.get("/api/auth")
        self.assertEqual(st.status_code, 200)
        self.assertEqual(st.json()["key"], key)
        self.assertIn(f"?key={key}", st.json()["connect_url"])

        # Reset invalidates old key
        reset_res = local.post("/api/auth/reset")
        self.assertEqual(reset_res.status_code, 200)
        new_key = reset_res.json()["key"]
        self.assertNotEqual(new_key, key)
        self.assertEqual(remote.get("/v1/models", headers={"Authorization": f"Bearer {key}"}).status_code, 401)
        self.assertEqual(remote.get("/v1/models", headers={"Authorization": f"Bearer {new_key}"}).status_code, 200)

        # Disabling protection opens /v1/ to LAN
        dis_res = local.post("/api/auth/enabled", json={"enabled": False})
        self.assertEqual(dis_res.status_code, 200)
        self.assertFalse(dis_res.json()["enabled"])
        self.assertEqual(remote.get("/v1/models").status_code, 200)
        self.assertFalse(remote.get("/v1/health").json()["auth_required"])

    def test_cors_preflight_and_401_headers_with_lan_auth_enabled(self):
        key = auth.auth.get_state()["key"]
        remote = TestClient(self.app, client=("192.168.1.44", 51000))

        preflight = remote.options(
            "/v1/chat/completions",
            headers={
                "Origin": "https://localhost",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "authorization,x-silklora-key,content-type",
            },
        )
        self.assertEqual(preflight.status_code, 200)
        self.assertIn("access-control-allow-origin", {k.lower() for k in preflight.headers.keys()})

        unauth = remote.get("/v1/models", headers={"Origin": "https://localhost"})
        self.assertEqual(unauth.status_code, 401)
        self.assertIn("access-control-allow-origin", {k.lower() for k in unauth.headers.keys()})

        authed = remote.get("/v1/models", headers={"Origin": "https://localhost", "X-Silklora-Key": key})
        self.assertEqual(authed.status_code, 200)
        self.assertIn("access-control-allow-origin", {k.lower() for k in authed.headers.keys()})

    def test_compare_versions_prerelease_semver(self):
        from hub import updates

        self.assertEqual(updates.compare_versions("2.2.0-beta.1", "2.1.1"), 1)
        self.assertEqual(updates.compare_versions("2.2.0", "2.2.0-beta.9"), 1)
        self.assertEqual(updates.compare_versions("2.2.0-beta.10", "2.2.0-beta.2"), 1)
        self.assertEqual(updates.compare_versions("2.2.0-beta.2", "2.2.0-beta.10"), -1)
        self.assertEqual(updates.compare_versions("v2.2.0-beta.1", "2.2.0-beta.1"), 0)


if __name__ == "__main__":
    unittest.main()
