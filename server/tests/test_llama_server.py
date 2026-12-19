import json
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import bootstrap  # noqa: E402
from hub import engine as engine_mod, hardware, llama_server, settings  # noqa: E402


def _hw(os_name="Windows 11", arch="AMD64", kind="none", vendor="other", has_gpu=False, name="", driver="", cap="", integrated=False):
    return {
        "os": os_name,
        "cpu": {"cores": 8, "threads": 16, "arch": arch},
        "gpu": {
            "has_gpu": has_gpu,
            "kind": kind,
            "vendor": vendor,
            "integrated": integrated,
            "name": name,
            "driver": driver,
            "compute_cap": cap,
            "vram_total": 8 * hardware.GIB if has_gpu else 0,
            "vram_free": 7 * hardware.GIB if has_gpu else 0,
        },
    }


SAMPLE_ASSETS = [
    {"name": "cudart-llama-bin-win-cuda-12.4-x64.zip", "browser_download_url": "https://example.invalid/cudart-win-12.4.zip"},
    {"name": "cudart-llama-bin-win-cuda-13.5-x64.zip", "browser_download_url": "https://example.invalid/cudart-win-13.5.zip"},
    {"name": "llama-b13171-bin-win-cuda-12.4-x64.zip", "browser_download_url": "https://example.invalid/llama-win-cu124.zip"},
    {"name": "llama-b13171-bin-win-cuda-13.5-x64.zip", "browser_download_url": "https://example.invalid/llama-win-cu135.zip"},
    {"name": "llama-b13171-bin-win-vulkan-x64.zip", "browser_download_url": "https://example.invalid/llama-win-vk.zip"},
    {"name": "llama-b13171-bin-win-vulkan-arm64.zip", "browser_download_url": "https://example.invalid/llama-win-vk-arm64.zip"},
    {"name": "llama-b13171-bin-win-cpu-x64.zip", "browser_download_url": "https://example.invalid/llama-win-cpu.zip"},
    {"name": "cudart-llama-b13171-bin-ubuntu-cuda-12.8-x64.tar.gz", "browser_download_url": "https://example.invalid/cudart-lin-12.8.tar.gz"},
    {"name": "cudart-llama-b13171-bin-ubuntu-cuda-13.5-x64.tar.gz", "browser_download_url": "https://example.invalid/cudart-lin-13.5.tar.gz"},
    {"name": "llama-b13171-bin-ubuntu-cuda-12.8-x64.tar.gz", "browser_download_url": "https://example.invalid/llama-lin-cu128.tar.gz"},
    {"name": "llama-b13171-bin-ubuntu-cuda-13.5-x64.tar.gz", "browser_download_url": "https://example.invalid/llama-lin-cu135.tar.gz"},
    {"name": "llama-b13171-bin-ubuntu-vulkan-x64.tar.gz", "browser_download_url": "https://example.invalid/llama-lin-vk.tar.gz"},
    {"name": "llama-b13171-bin-ubuntu-x64.tar.gz", "browser_download_url": "https://example.invalid/llama-lin-cpu.tar.gz"},
    {"name": "llama-b13171-bin-macos-arm64.tar.gz", "browser_download_url": "https://example.invalid/llama-mac-arm64.tar.gz"},
    {"name": "llama-b13171-bin-macos-x64.tar.gz", "browser_download_url": "https://example.invalid/llama-mac-x64.tar.gz"},
]


class HardwareClassifierTests(unittest.TestCase):
    def test_integrated_vs_discrete_classifier(self):
        self.assertTrue(hardware.is_integrated_gpu("AMD Radeon(TM) Graphics", 512 * 1024 * 1024, "amd"))
        self.assertTrue(hardware.is_integrated_gpu("AMD Radeon Vega 8 Graphics", 0, "amd"))
        self.assertTrue(hardware.is_integrated_gpu("Intel(R) UHD Graphics 770", 1 * hardware.GIB, "intel"))
        self.assertTrue(hardware.is_integrated_gpu("Intel(R) Iris(R) Xe Graphics", 0, "intel"))
        self.assertTrue(hardware.is_integrated_gpu("Intel(R) Arc(TM) Graphics", 0, "intel"))
        self.assertFalse(hardware.is_integrated_gpu("AMD Radeon RX 7800 XT", 16 * hardware.GIB, "amd"))
        self.assertFalse(hardware.is_integrated_gpu("AMD Radeon RX 6600", 8 * hardware.GIB, "amd"))
        self.assertFalse(hardware.is_integrated_gpu("Radeon Pro W7700", 16 * hardware.GIB, "amd"))
        self.assertFalse(hardware.is_integrated_gpu("Intel(R) Arc(TM) A770 Graphics", 16 * hardware.GIB, "intel"))
        self.assertFalse(hardware.is_integrated_gpu("Intel(R) Arc(TM) B580 Graphics", 12 * hardware.GIB, "intel"))

    def test_analyze_hardware_prefers_discrete_and_gates_integrated_by_setting(self):
        amd_igpu = {"name": "AMD Radeon(TM) Graphics", "vendor": "amd", "vram_total": 512 * 1024 * 1024, "vram_free": 400 * 1024 * 1024, "integrated": True, "driver": "31.0", "compute_cap": ""}
        rx_gpu = {"name": "AMD Radeon RX 7800 XT", "vendor": "amd", "vram_total": 16 * hardware.GIB, "vram_free": 14 * hardware.GIB, "integrated": False, "driver": "31.0", "compute_cap": ""}

        with tempfile.TemporaryDirectory() as tmp:
            sfile = Path(tmp) / "settings.json"
            # Both igpu and discrete -> chooses discrete AMD Vulkan
            with mock.patch.multiple(settings, SETTINGS_FILE=sfile, _cache={}), \
                 mock.patch.object(hardware, "_static_cache", {}), \
                 mock.patch.object(hardware, "detect_nvidia", return_value=None), \
                 mock.patch.object(hardware, "_is_apple_silicon", return_value=False), \
                 mock.patch.object(hardware, "detect_gpus", return_value=[amd_igpu, rx_gpu]):
                hw = hardware.analyze_hardware(fresh_gpu=False)
                self.assertTrue(hw["gpu"]["has_gpu"])
                self.assertEqual(hw["gpu"]["kind"], "vulkan")
                self.assertEqual(hw["gpu"]["vendor"], "amd")
                self.assertFalse(hw["gpu"]["integrated"])

            # Only igpu, allow_integrated_gpu=False -> CPU
            with mock.patch.multiple(settings, SETTINGS_FILE=sfile, _cache={"allow_integrated_gpu": False}), \
                 mock.patch.object(hardware, "_static_cache", {}), \
                 mock.patch.object(hardware, "detect_nvidia", return_value=None), \
                 mock.patch.object(hardware, "_is_apple_silicon", return_value=False), \
                 mock.patch.object(hardware, "detect_gpus", return_value=[amd_igpu]):
                hw_off = hardware.analyze_hardware(fresh_gpu=False)
                self.assertFalse(hw_off["gpu"]["has_gpu"])
                self.assertEqual(hw_off["gpu"]["kind"], "none")

            # Only igpu, allow_integrated_gpu=True -> Vulkan integrated enabled
            with mock.patch.multiple(settings, SETTINGS_FILE=sfile, _cache={"allow_integrated_gpu": True}), \
                 mock.patch.object(hardware, "_static_cache", {}), \
                 mock.patch.object(hardware, "detect_nvidia", return_value=None), \
                 mock.patch.object(hardware, "_is_apple_silicon", return_value=False), \
                 mock.patch.object(hardware, "detect_gpus", return_value=[amd_igpu]):
                hw_on = hardware.analyze_hardware(fresh_gpu=False)
                self.assertTrue(hw_on["gpu"]["has_gpu"])
                self.assertEqual(hw_on["gpu"]["kind"], "vulkan")
                self.assertTrue(hw_on["gpu"]["integrated"])


class LlamaServerTests(unittest.TestCase):
    def test_asset_selection_matrix(self):
        # Windows NVIDIA driver 610 (Ada) -> cuda13 + cudart
        m, e, acc = llama_server.select_llama_assets(SAMPLE_ASSETS, _hw("Windows 11", "AMD64", "cuda", "nvidia", True, "RTX 4060 Ti", "610.88", "8.9"))
        self.assertEqual((acc, m["name"], e["name"]), ("cuda13", "llama-b13171-bin-win-cuda-13.5-x64.zip", "cudart-llama-bin-win-cuda-13.5-x64.zip"))

        # Windows NVIDIA driver 560 -> cuda12 + cudart
        m, e, acc = llama_server.select_llama_assets(SAMPLE_ASSETS, _hw("Windows 11", "AMD64", "cuda", "nvidia", True, "RTX 3060", "560.70", "8.6"))
        self.assertEqual((acc, m["name"], e["name"]), ("cuda12", "llama-b13171-bin-win-cuda-12.4-x64.zip", "cudart-llama-bin-win-cuda-12.4-x64.zip"))

        # Windows AMD Radeon RX -> vulkan
        m, e, acc = llama_server.select_llama_assets(SAMPLE_ASSETS, _hw("Windows 11", "AMD64", "vulkan", "amd", True, "AMD Radeon RX 7800 XT"))
        self.assertEqual((acc, m["name"], e), ("vulkan", "llama-b13171-bin-win-vulkan-x64.zip", None))

        # Windows Intel Arc A770 -> vulkan
        m, e, acc = llama_server.select_llama_assets(SAMPLE_ASSETS, _hw("Windows 11", "AMD64", "vulkan", "intel", True, "Intel(R) Arc(TM) A770"))
        self.assertEqual((acc, m["name"], e), ("vulkan", "llama-b13171-bin-win-vulkan-x64.zip", None))

        # Windows no GPU -> cpu
        m, e, acc = llama_server.select_llama_assets(SAMPLE_ASSETS, _hw("Windows 11", "AMD64"))
        self.assertEqual((acc, m["name"]), ("cpu", "llama-b13171-bin-win-cpu-x64.zip"))

        # Linux NVIDIA 585 -> cuda13
        m, e, acc = llama_server.select_llama_assets(SAMPLE_ASSETS, _hw("Linux 6.8", "x86_64", "cuda", "nvidia", True, "RTX 4090", "585.0", "8.9"))
        self.assertEqual((acc, m["name"], e["name"]), ("cuda13", "llama-b13171-bin-ubuntu-cuda-13.5-x64.tar.gz", "cudart-llama-b13171-bin-ubuntu-cuda-13.5-x64.tar.gz"))

        # Linux AMD with vs without libvulkan
        m_vk, _, acc_vk = llama_server.select_llama_assets(SAMPLE_ASSETS, _hw("Linux 6.8", "x86_64", "vulkan", "amd", True, "RX 7800 XT"), has_vulkan_loader=True)
        self.assertEqual((acc_vk, m_vk["name"]), ("vulkan", "llama-b13171-bin-ubuntu-vulkan-x64.tar.gz"))
        m_cpu, _, acc_cpu = llama_server.select_llama_assets(SAMPLE_ASSETS, _hw("Linux 6.8", "x86_64", "vulkan", "amd", True, "RX 7800 XT"), has_vulkan_loader=False)
        self.assertEqual((acc_cpu, m_cpu["name"]), ("cpu", "llama-b13171-bin-ubuntu-x64.tar.gz"))

        # macOS arm64 vs x64
        m_mac, _, acc_mac = llama_server.select_llama_assets(SAMPLE_ASSETS, _hw("Darwin 24", "arm64", "metal", "apple", True, "Apple Silicon"))
        self.assertEqual((acc_mac, m_mac["name"]), ("metal", "llama-b13171-bin-macos-arm64.tar.gz"))
        m_mac_x, _, acc_mac_x = llama_server.select_llama_assets(SAMPLE_ASSETS, _hw("Darwin 24", "x86_64"))
        self.assertEqual((acc_mac_x, m_mac_x["name"]), ("cpu", "llama-b13171-bin-macos-x64.tar.gz"))

    def test_parse_devices_build_args_and_oom(self):
        devs = llama_server.parse_list_devices_output(
            "Available devices:\n"
            "  Vulkan0: AMD Radeon RX 7800 XT (16384 MiB, 16000 MiB free)\n"
            "  CPU0: AMD Ryzen 7 (32000 MiB)\n"
        )
        self.assertEqual(len(devs), 2)
        self.assertTrue(devs[0]["is_gpu"] and devs[0]["vram_mib"] == 16384)
        self.assertFalse(devs[1]["is_gpu"])

        args1 = llama_server.build_server_args(
            Path("/bin/llama-server"), "m.gguf", 5555, 8192, -1, 6,
            flash_attn=True, kv_type="q8_0", projector_path="mm.gguf", alias="m.gguf",
            flags={"flash_attn_value": True, "no_webui": True, "reasoning_format": True, "cache_type": True, "jinja": True, "alias": True},
        )
        self.assertIn("--mmproj", args1)
        self.assertIn("999", args1)
        self.assertIn("--flash-attn", args1)
        self.assertEqual(args1[args1.index("--flash-attn") + 1], "on")
        self.assertIn("q8_0", args1)
        self.assertIn("--no-webui", args1)

        args2 = llama_server.build_server_args(
            Path("/bin/llama-server"), "m.gguf", 5555, 4096, 12, 4,
            flash_attn=True, kv_type="f16",
            flags={"flash_attn_value": False, "no_webui": False, "reasoning_format": False, "cache_type": False, "jinja": True, "alias": False},
        )
        self.assertNotIn("on", args2)
        self.assertIn("--flash-attn", args2)
        self.assertNotIn("--no-webui", args2)

        self.assertTrue(llama_server.is_oom_error("ErrorOutOfDeviceMemory: failed to allocate buffer"))
        self.assertTrue(llama_server.is_oom_error("cudaMalloc failed: out of memory"))
        self.assertFalse(llama_server.is_oom_error("invalid model magic"))

    def test_adapter_streaming_close_and_tokenize(self):
        proc = types.SimpleNamespace(base_url="http://127.0.0.1:9999", alias="demo.gguf", stop=mock.MagicMock())
        model = llama_server.LlamaServerModel(proc)

        closed = []

        class FakeSseResp:
            status_code = 200
            encoding = "ISO-8859-1"

            def iter_lines(self, decode_unicode=False):
                assert decode_unicode is False
                yield 'data: {"choices":[{"delta":{"content":"Hi"}}]}'.encode("utf-8")
                yield 'data: {"choices":[{"delta":{"content":" Привет, мир!"}}]}'.encode("utf-8")
                yield b"data: [DONE]"

            def close(self):
                closed.append(True)

        with mock.patch("hub.llama_server.requests.post", return_value=FakeSseResp()):
            gen = model.create_chat_completion(stream=True, messages=[{"role": "user", "content": "hi"}])
            first = next(gen)
            second = next(gen)
            self.assertEqual(first["choices"][0]["delta"]["content"], "Hi")
            self.assertEqual(second["choices"][0]["delta"]["content"], " Привет, мир!")
            gen.close()
        self.assertEqual(closed, [True])

        tok_resp = types.SimpleNamespace(
            status_code=200,
            raise_for_status=lambda: None,
            json=lambda: {"tokens": [1, 2, 3, 4]},
        )
        with mock.patch("hub.llama_server.requests.post", return_value=tok_resp):
            toks = model.tokenize(b"hello world", add_bos=True)
        self.assertEqual(toks, [1, 2, 3, 4])

    def test_sse_utf8_cyrillic_and_http_error_decoding(self):
        import io
        import requests

        proc = types.SimpleNamespace(base_url="http://127.0.0.1:9999", alias="demo.gguf", stop=mock.MagicMock())
        model = llama_server.LlamaServerModel(proc)

        sse_body = (
            'data: {"choices":[{"delta":{"content":"Привет, "}}]}\n\n'
            'data: {"choices":[{"delta":{"content":"чем могу помочь сегодня?"}}]}\n\n'
            'data: [DONE]\n\n'
        ).encode("utf-8")
        resp = requests.Response()
        resp.status_code = 200
        resp.headers["Content-Type"] = "text/event-stream"
        resp.encoding = requests.utils.get_encoding_from_headers(resp.headers)
        self.assertEqual(resp.encoding, "ISO-8859-1")
        resp.raw = io.BytesIO(sse_body)

        with mock.patch("hub.llama_server.requests.post", return_value=resp):
            chunks = list(model.create_chat_completion(stream=True, messages=[{"role": "user", "content": "привет"}]))
        text = "".join(c["choices"][0]["delta"]["content"] for c in chunks)
        self.assertEqual(text, "Привет, чем могу помочь сегодня?")

        err_resp = requests.Response()
        err_resp.status_code = 500
        err_resp.headers["Content-Type"] = "text/plain"
        err_resp.encoding = "ISO-8859-1"
        err_resp._content = "Ошибка загрузки модели".encode("utf-8")
        self.assertEqual(llama_server._extract_http_error(err_resp), "Ошибка загрузки модели")

    def test_engine_uses_llama_server_manifest_and_falls_back_when_absent(self):
        with tempfile.TemporaryDirectory() as tmp:
            lbin = Path(tmp) / "llama-server"
            lbin.write_text("", encoding="utf-8")
            mp = Path(tmp) / "manifest.json"
            mp.write_text(json.dumps({"tag": "b13171", "accel": "vulkan", "binary": str(lbin), "devices": [{"id": "Vulkan0", "name": "RX 7800 XT", "vram_mib": 16384}]}), encoding="utf-8")
            with mock.patch.object(llama_server, "llama_manifest_path", return_value=mp):
                info = engine_mod.engine_info()
            self.assertTrue(info["available"])
            self.assertEqual(info["engine"], "llama-server")
            self.assertEqual(info["accel"], "vulkan")
            self.assertTrue(info["gpu_offload"])

    def test_bootstrap_prefers_llama_server_before_llama_cpp_python(self):
        state = {}
        with mock.patch.object(bootstrap, "ensure_requirements", return_value=True), \
             mock.patch.object(bootstrap, "stop_previous_hub_processes", return_value=0), \
             mock.patch.object(bootstrap, "ensure_llama_server", return_value={"ok": True, "tag": "b13171", "accel": "cuda13"}) as m_ls, \
             mock.patch.object(bootstrap, "ensure_engine") as m_eng, \
             mock.patch.object(bootstrap, "ensure_image_engine", return_value={"ok": True, "backend": "cuda12"}), \
             mock.patch.object(bootstrap, "ensure_lora_trainer", return_value={"ok": True, "skipped": True, "reason": "no_cuda_gpu"}), \
             mock.patch.object(bootstrap, "ensure_firewall", return_value=True), \
             mock.patch.object(bootstrap, "save_state"), \
             mock.patch.object(bootstrap, "_log_setup_summary"), \
             mock.patch.object(bootstrap, "say"):
            rc = bootstrap.main(["--install"])
        self.assertEqual(rc, 0)
        m_ls.assert_called_once()
        m_eng.assert_not_called()


if __name__ == "__main__":
    unittest.main()
