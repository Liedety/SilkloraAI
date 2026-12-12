import struct
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from hub import context, gguf, hardware, planner, sanitize, store, updates  # noqa: E402
from hub import engine as engine_mod  # noqa: E402
from hub.hardware import GIB, build_profile  # noqa: E402


def make_hw(vram_gb=0.0, ram_gb=16.0, kind="cuda"):
    has_gpu = vram_gb > 0
    return {
        "ram_total": int(ram_gb * GIB),
        "ram_available": int(ram_gb * GIB),
        "cpu": {"cores": 8, "threads": 16, "arch": "x86_64", "name": "test"},
        "gpu": {
            "has_gpu": has_gpu,
            "kind": kind if has_gpu else "none",
            "name": "Test GPU",
            "count": 1,
            "vram_total": int(vram_gb * GIB),
            "vram_free": int(vram_gb * GIB),
            "compute_cap": "8.9",
            "driver": "560",
        },
    }


def llama_info(size_gb, n_layer=32, n_head_kv=8, head_dim=128, ctx_train=131072):
    return {
        "size_bytes": int(size_gb * GIB),
        "arch": "llama",
        "n_layer": n_layer,
        "n_ctx_train": ctx_train,
        "n_embd": 4096,
        "n_head": 32,
        "n_head_kv": n_head_kv,
        "key_len": head_dim,
        "val_len": head_dim,
    }


def write_gguf(path, kv):
    def s(text):
        raw = text.encode()
        return struct.pack("<Q", len(raw)) + raw

    blob = b"GGUF" + struct.pack("<I", 3) + struct.pack("<QQ", 0, len(kv))
    for key, value in kv:
        blob += s(key)
        if isinstance(value, str):
            blob += struct.pack("<I", 8) + s(value)
        elif isinstance(value, list):
            blob += struct.pack("<I", 9) + struct.pack("<I", 4) + struct.pack("<Q", len(value))
            blob += b"".join(struct.pack("<I", v) for v in value)
        else:
            blob += struct.pack("<I", 4) + struct.pack("<I", value)
    Path(path).write_bytes(blob)


class PlannerTests(unittest.TestCase):
    def test_small_model_on_big_gpu_gets_large_context_fully_offloaded(self):
        plan = planner.plan_load(llama_info(4.9), make_hw(vram_gb=16))
        self.assertEqual(plan["offload"], "full")
        self.assertEqual(plan["n_gpu_layers"], -1)
        self.assertGreaterEqual(plan["n_ctx"], 16384)
        self.assertEqual(plan["kv_type"], "q8_0")
        self.assertTrue(plan["flash_attn"])

    def test_8gb_gpu_with_8b_model_keeps_comfortable_context(self):
        plan = planner.plan_load(llama_info(4.9), make_hw(vram_gb=8))
        self.assertEqual(plan["offload"], "full")
        self.assertGreaterEqual(plan["n_ctx"], 8192)
        self.assertLessEqual(plan["est_gpu_gb"], 8.0)

    def test_model_larger_than_vram_uses_partial_offload(self):
        plan = planner.plan_load(llama_info(7.5, n_layer=40), make_hw(vram_gb=8, ram_gb=32))
        self.assertEqual(plan["offload"], "partial")
        self.assertGreater(plan["layers_gpu"], 0)
        self.assertLess(plan["layers_gpu"], 40)
        self.assertGreaterEqual(plan["n_ctx"], 4096)

    def test_cpu_only_has_no_gpu_flags(self):
        plan = planner.plan_load(llama_info(2.0), make_hw(vram_gb=0, ram_gb=16))
        self.assertEqual(plan["offload"], "none")
        self.assertEqual(plan["n_gpu_layers"], 0)
        self.assertFalse(plan["flash_attn"])
        self.assertEqual(plan["kv_type"], "f16")
        self.assertLessEqual(plan["n_ctx"], 8192)

    def test_context_never_exceeds_training_length(self):
        plan = planner.plan_load(llama_info(1.0, ctx_train=4096), make_hw(vram_gb=24))
        self.assertLessEqual(plan["n_ctx"], 4096)

    def test_user_context_override_is_respected(self):
        plan = planner.plan_load(llama_info(4.9), make_hw(vram_gb=16), ctx_request=12288)
        self.assertEqual(plan["n_ctx"], 12288)

    def test_kv_quant_halves_cache_estimate(self):
        info = llama_info(4.9)
        self.assertLess(planner.kv_bytes_per_token(info, "q8_0"), planner.kv_bytes_per_token(info, "f16") * 0.6)

    def test_fit_classification(self):
        hw = make_hw(vram_gb=8, ram_gb=32)
        self.assertEqual(planner.classify_fit(int(4.5 * GIB), hw), "gpu_full")
        self.assertEqual(planner.classify_fit(int(12 * GIB), hw), "gpu_partial")
        self.assertEqual(planner.classify_fit(int(60 * GIB), hw), "too_big")
        self.assertEqual(planner.classify_fit(int(4 * GIB), make_hw(vram_gb=0, ram_gb=16)), "cpu_ok")


class ContextTests(unittest.TestCase):
    @staticmethod
    def count(text):
        return len(text) // 4 + 1

    def conversation(self, turns, size=400):
        msgs = [{"role": "system", "content": "You are a character. " * 20}]
        for i in range(turns):
            msgs.append({"role": "user" if i % 2 == 0 else "assistant", "content": f"turn {i} " + "x" * size})
        msgs.append({"role": "user", "content": "latest question"})
        return msgs

    def test_short_conversation_is_untouched(self):
        msgs = self.conversation(4, size=50)
        fitted, report = context.fit_messages(msgs, 4096, 512, self.count)
        self.assertEqual(len(fitted), len(msgs))
        self.assertEqual(report["dropped"], 0)

    def test_long_conversation_fits_and_keeps_latest_turn(self):
        msgs = self.conversation(80)
        fitted, report = context.fit_messages(msgs, 2048, 512, self.count)
        total = sum(context.message_tokens(m, self.count) for m in fitted)
        self.assertLessEqual(total, 2048 - 256)
        self.assertEqual(fitted[-1]["content"], "latest question")
        self.assertGreater(report["dropped"], 0)
        self.assertEqual(fitted[0]["role"], "system")
        self.assertIn(context.DIGEST_HEADER, fitted[0]["content"])

    def test_history_starts_with_user_turn_after_pruning(self):
        fitted, _ = context.fit_messages(self.conversation(80), 2048, 512, self.count)
        first_dialogue = next(m for m in fitted if m["role"] != "system")
        self.assertEqual(first_dialogue["role"], "user")

    def test_window_moves_in_blocks_so_the_prompt_prefix_stays_stable(self):
        changes = 0
        previous = None
        for turns in range(90, 120):
            fitted, _ = context.fit_messages(self.conversation(turns, size=60), 2048, 512, self.count)
            prefix = fitted[0]["content"]
            if previous is not None and prefix != previous:
                changes += 1
            previous = prefix
        self.assertLessEqual(changes, 30 // context.BLOCK_MESSAGES + 2)

    def test_oversized_system_prompt_is_trimmed_not_dropped(self):
        msgs = [{"role": "system", "content": "RULES " + "lore " * 4000 + " END"}, {"role": "user", "content": "hi"}]
        fitted, report = context.fit_messages(msgs, 2048, 512, self.count)
        self.assertTrue(report["system_trimmed"])
        self.assertTrue(fitted[0]["content"].startswith("RULES"))
        self.assertTrue(fitted[0]["content"].endswith("END"))

    def test_images_count_against_budget(self):
        image = {"role": "user", "content": [{"type": "text", "text": "look"}, {"type": "image_url", "image_url": {"url": "data:"}}]}
        self.assertGreaterEqual(context.message_tokens(image, self.count), context.IMAGE_TOKENS)


class GgufTests(unittest.TestCase):
    def test_reads_architecture_and_layout(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "m.gguf"
            write_gguf(path, [
                ("general.architecture", "llama"),
                ("general.name", "Test"),
                ("llama.block_count", 32),
                ("llama.context_length", 8192),
                ("llama.embedding_length", 4096),
                ("llama.attention.head_count", 32),
                ("llama.attention.head_count_kv", 8),
                ("tokenizer.ggml.model", "gpt2"),
            ])
            info = gguf.inspect_model(path)
            self.assertTrue(info["valid"])
            self.assertEqual(info["arch"], "llama")
            self.assertEqual(info["n_layer"], 32)
            self.assertEqual(info["n_head_kv"], 8)
            self.assertEqual(info["key_len"], 128)
            self.assertFalse(info["is_projector"])

    def test_detects_projector(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "p.gguf"
            write_gguf(path, [("general.architecture", "clip"), ("clip.projector_type", "mlp")])
            info = gguf.inspect_model(path)
            self.assertTrue(info["is_projector"])
            self.assertEqual(info["projector_type"], "mlp")

    def test_rejects_non_gguf(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "bad.gguf"
            path.write_bytes(b"not a model at all")
            info = gguf.inspect_model(path)
            self.assertFalse(info["valid"])


class StoreTests(unittest.TestCase):
    def files(self):
        def f(name, gb, proj=False):
            return {"filename": name, "size_bytes": int(gb * GIB), "quant": store.quant_of(name), "is_projector": proj, "split": False}
        return [f("m-Q8_0.gguf", 8.5), f("m-Q6_K.gguf", 6.6), f("m-Q4_K_M.gguf", 4.9), f("m-Q3_K_M.gguf", 3.9),
                f("m-Q2_K.gguf", 3.0), f("mmproj-f16.gguf", 0.9, True)]

    def test_fast_pick_takes_best_quality_that_fits_gpu(self):
        picked = store.pick_file(self.files(), make_hw(vram_gb=12), "fast")
        self.assertEqual(picked["quant"], "Q6_K")
        picked = store.pick_file(self.files(), make_hw(vram_gb=8), "fast")
        self.assertEqual(picked["quant"], "Q4_K_M")

    def test_small_gpu_prefers_smaller_quant(self):
        picked = store.pick_file(self.files(), make_hw(vram_gb=6), "fast")
        self.assertIn(picked["quant"], ("Q4_K_M", "Q3_K_M"))

    def test_stretch_pick_defaults_to_q4(self):
        self.assertEqual(store.pick_file(self.files(), make_hw(vram_gb=8), "stretch")["quant"], "Q4_K_M")

    def test_never_picks_projector_as_model(self):
        picked = store.pick_file(self.files(), make_hw(vram_gb=24), "fast")
        self.assertFalse(picked["is_projector"])
        self.assertEqual(store.pick_projector(self.files())["filename"], "mmproj-f16.gguf")

    def test_repo_id_parsing(self):
        self.assertEqual(store.parse_repo_id("https://huggingface.co/a/b/tree/main"), "a/b")
        self.assertEqual(store.parse_repo_id("a/b"), "a/b")

    def test_generic_file_names_get_repo_prefix(self):
        self.assertEqual(store.local_name("x/Great-Model-GGUF", "Great-Model-Q4_K_M.gguf"), "Great-Model-Q4_K_M.gguf")
        self.assertTrue(store.local_name("x/Great-Model-GGUF", "model-q4.gguf").startswith("Great-Model-"))


class ProfileTests(unittest.TestCase):
    def test_tiers(self):
        self.assertEqual(build_profile(make_hw(vram_gb=24))["tier"], "ultra")
        self.assertEqual(build_profile(make_hw(vram_gb=12))["tier"], "high")
        self.assertEqual(build_profile(make_hw(vram_gb=8))["tier"], "mid")
        self.assertEqual(build_profile(make_hw(vram_gb=0))["tier"], "cpu")


class SanitizeTests(unittest.TestCase):
    def test_extracts_gemma4_channel_thought_and_turn_tokens(self):
        raw = "<|turn>model\n<|channel>thought\nLet me plan the scene.\n<channel|><emotion>smirk</emotion> *She lights a cigarette.* Ready?<turn|>"
        content, reasoning = sanitize.extract_reasoning_and_content(raw)
        self.assertEqual(content, "<emotion>smirk</emotion> *She lights a cigarette.* Ready?")
        self.assertEqual(reasoning, "Let me plan the scene.")

    def test_extracts_think_tags_and_strips_leaked_scene_note(self):
        raw = "<think>Check inventory</think>\n*Hands over the keycard.*\n\n[Заметка сцены (не цитируй):\nФакт 1]"
        content, reasoning = sanitize.extract_reasoning_and_content(raw)
        self.assertEqual(content, "*Hands over the keycard.*")
        self.assertEqual(reasoning, "Check inventory")

    def test_stream_sanitizer_buffers_split_control_tokens_without_damaging_emotion(self):
        s = sanitize.StreamSanitizer()
        chunks = [
            "<|tu", "rn>m", "odel\n",
            "<|chan", "nel>thought\n", "Internal ", "plan", "<chan", "nel|>",
            "<emo", "tion>smirk</emotion> *Nods.*",
            "<|im_end|>",
        ]
        out_c, out_r = [], []
        for ch in chunks:
            c, r = s.feed(ch)
            out_c.append(c)
            out_r.append(r)
        tc, tr = s.finish()
        out_c.append(tc)
        out_r.append(tr)
        self.assertEqual("".join(out_c), "<emotion>smirk</emotion> *Nods.*")
        self.assertEqual("".join(out_r).strip(), "Internal plan")

    def test_stream_sanitizer_stops_on_leaked_scene_note(self):
        s = sanitize.StreamSanitizer()
        c1, _ = s.feed("Hello!\n[Замет")
        c2, _ = s.feed("ка сцены:\nSecret]")
        tc, _ = s.finish()
        self.assertEqual(c1 + c2 + tc, "Hello!\n")

    def test_strips_simulated_multi_turn_delimiters_and_empty_brackets(self):
        raw = "<> *She laughs softly.* That is not true.\n>fuser\nHey wait!\n[Собеседник: Алекс]\n[Реплика собеседника:] Stop."
        content, _ = sanitize.extract_reasoning_and_content(raw)
        self.assertEqual(content, "*She laughs softly.* That is not true.")

        s = sanitize.StreamSanitizer()
        out = []
        for ch in ("*Waves.*", "\n[Собесед", "ник: Max]\nHello"):
            c, _ = s.feed(ch)
            out.append(c)
        tail_c, _ = s.finish()
        out.append(tail_c)
        self.assertEqual("".join(out).strip(), "*Waves.*")


class HardwareAndEngineWarningTests(unittest.TestCase):
    def test_parse_mib_handles_units_and_invalid_values(self):
        self.assertEqual(hardware._parse_mib("8192 MiB"), 8192 * 1024 * 1024)
        self.assertEqual(hardware._parse_mib("12288"), 12288 * 1024 * 1024)
        self.assertEqual(hardware._parse_mib(""), 0)
        self.assertEqual(hardware._parse_mib("N/A"), 0)

    def test_detect_windows_wmi_nvidia_parses_card_and_driver(self):
        payload = '[{"Name":"Intel(R) UHD Graphics","AdapterRAM":1073741824,"DriverVersion":"31.0"},' \
                  '{"Name":"NVIDIA GeForce RTX 4060","AdapterRAM":4293918720,"DriverVersion":"32.0.15.6070"}]'
        with mock.patch.object(hardware.os, "name", "nt"), \
             mock.patch.object(hardware.subprocess, "check_output", return_value=payload):
            gpu = hardware._detect_windows_wmi_nvidia()
        self.assertIsNotNone(gpu)
        self.assertEqual(gpu["name"], "NVIDIA GeForce RTX 4060")
        self.assertEqual(gpu["vram_total"], 8 * GIB)
        self.assertEqual(gpu["driver"], "32.0.15.6070")

        # Base RTX 4060 Ti and RTX 3060 Ti have 8 GiB VRAM, whereas explicit 16GB / desktop 3060 / 1080 Ti / 1060 3GB map accurately
        self.assertEqual(hardware._estimate_wmi_nvidia_vram("NVIDIA GeForce RTX 4060 Ti", 4293918720), 8 * GIB)
        self.assertEqual(hardware._estimate_wmi_nvidia_vram("NVIDIA GeForce RTX 4060 Ti 16GB", 4293918720), 16 * GIB)
        self.assertEqual(hardware._estimate_wmi_nvidia_vram("NVIDIA GeForce RTX 3060 Ti", 4293918720), 8 * GIB)
        self.assertEqual(hardware._estimate_wmi_nvidia_vram("NVIDIA GeForce RTX 3060", 4293918720), 12 * GIB)
        self.assertEqual(hardware._estimate_wmi_nvidia_vram("NVIDIA GeForce RTX 3080", 4293918720), 10 * GIB)
        self.assertEqual(hardware._estimate_wmi_nvidia_vram("NVIDIA GeForce RTX 3080 Laptop GPU", 4293918720), 8 * GIB)
        self.assertEqual(hardware._estimate_wmi_nvidia_vram("NVIDIA GeForce RTX 3080 Ti", 4293918720), 12 * GIB)
        self.assertEqual(hardware._estimate_wmi_nvidia_vram("NVIDIA GeForce GTX 1080 Ti", 4293918720), 11 * GIB)
        self.assertEqual(hardware._estimate_wmi_nvidia_vram("NVIDIA GeForce GTX 1060 3GB", 3221225472), 3 * GIB)

        # When 64-bit registry QwMemorySize is present, unlabeled 16 GB RTX 4060 Ti reports exact 16 GiB VRAM
        payload_16gb = (
            '[{"Name":"NVIDIA GeForce RTX 4060 Ti","AdapterRAM":4293918720,'
            f'"DriverVersion":"32.0.15.6094","QwMemorySize":{16 * GIB}}}]'
        )
        with mock.patch.object(hardware.os, "name", "nt"), \
             mock.patch.object(hardware.subprocess, "check_output", return_value=payload_16gb):
            gpu_16 = hardware._detect_windows_wmi_nvidia()
        self.assertIsNotNone(gpu_16)
        self.assertEqual(gpu_16["vram_total"], 16 * GIB)

    def test_build_plan_emits_engine_cpu_only_warning_when_cuda_present_without_offload(self):
        mgr = engine_mod.Engine()
        with mock.patch.object(engine_mod, "inspect_model", return_value=llama_info(4.9)), \
             mock.patch.object(engine_mod, "analyze_hardware", return_value=make_hw(vram_gb=12, kind="cuda")), \
             mock.patch.object(engine_mod, "engine_info", return_value={"available": True, "gpu_offload": False}):
            plan = mgr.build_plan("dummy.gguf", None, {})
        self.assertEqual(plan["offload"], "none")
        self.assertEqual(plan["n_gpu_layers"], 0)
        self.assertIn("engine_cpu_only", plan.get("warnings", []))

        # Retry on a genuinely CPU-only machine must NOT append a false cpu_only_with_gpu warning
        cpu_plan = {
            "n_ctx": 8192,
            "n_gpu_layers": 0,
            "layers_gpu": 0,
            "n_layer": 32,
            "offload": "none",
            "flash_attn": False,
            "kv_type": "f16",
            "type_k": 1,
            "type_v": 1,
            "n_threads": 8,
            "profile": "cpu",
            "warnings": [],
        }
        calls = []

        def fake_llama(**kwargs):
            calls.append(kwargs)
            if len(calls) == 1:
                raise RuntimeError("context allocation failed")
            return object()

        with mock.patch.object(engine_mod, "Llama", side_effect=fake_llama):
            inst, used, err = mgr._instantiate("dummy.gguf", cpu_plan, None)
        self.assertIsNotNone(inst)
        self.assertEqual(err, "")
        self.assertNotIn("cpu_only_with_gpu", used["warnings"])
        self.assertIn("fallback_settings", used["warnings"])


class TestHubDiscoveryAndUpdates(unittest.TestCase):
    def test_candidate_extracts_card_metadata_and_tolerates_sparse_items(self):
        rich = store._candidate({
            "id": "bartowski/Qwen3-8B-GGUF",
            "downloads": 125000,
            "likes": 430,
            "pipeline_tag": "text-generation",
            "lastModified": "2026-11-20T12:00:00Z",
            "gguf": {"total": 8_000_000_000, "architecture": "qwen3", "context_length": 40960},
            "tags": ["gguf", "en", "ru", "license:apache-2.0", "base_model:quantized:Qwen/Qwen3-8B"],
            "cardData": {"license": "apache-2.0", "language": ["en", "ru"], "base_model": "Qwen/Qwen3-8B"},
        })
        self.assertEqual(rich["author"], "bartowski")
        self.assertEqual(rich["license"], "apache-2.0")
        self.assertEqual(rich["languages"], ["en", "ru"])
        self.assertEqual(rich["base_model"], "Qwen/Qwen3-8B")
        self.assertEqual(rich["author_url"], "https://huggingface.co/bartowski")
        self.assertEqual(rich["repo_url"], "https://huggingface.co/bartowski/Qwen3-8B-GGUF")

        sparse = store._candidate({"id": "someone/TestModel-GGUF"})
        self.assertEqual(sparse["license"], "")
        self.assertEqual(sparse["languages"], [])
        self.assertEqual(sparse["base_model"], "")

    def test_clean_readme_strips_frontmatter_badges_html_and_truncates(self):
        raw = (
            "---\nlicense: apache-2.0\ntags:\n  - gguf\n---\n\n"
            "<!-- comment -->\n"
            "[![Banner](https://img.shields.io/badge/hf-test-blue)](https://huggingface.co)\n"
            "<div align=\"center\"><h1>Model Card</h1></div><br>\n\n"
            "Clean summary paragraph about **roleplay** performance.\n"
        )
        cleaned = store._clean_readme(raw, max_chars=200)
        self.assertNotIn("license: apache-2.0", cleaned)
        self.assertNotIn("img.shields.io", cleaned)
        self.assertNotIn("<div", cleaned)
        self.assertIn("Model Card", cleaned)
        self.assertIn("**roleplay**", cleaned)

        very_long = "Paragraph line.\n" * 60
        short = store._clean_readme(very_long, max_chars=120)
        self.assertTrue(len(short) <= 130)
        self.assertTrue(short.endswith("..."))

    def test_updates_compare_versions_and_release_check_with_cache(self):
        self.assertEqual(updates.compare_versions("v2.2.0", "2.1.0"), 1)
        self.assertEqual(updates.compare_versions("2.1.0", "2.1.0"), 0)
        self.assertEqual(updates.compare_versions("2.1.0-alpha", "2.1.0"), -1)

        with updates._lock:
            updates._cached = None

        fake_resp = mock.MagicMock()
        fake_resp.ok = True
        fake_resp.status_code = 200
        fake_resp.json.return_value = {
            "tag_name": "v2.4.0",
            "name": "v2.4.0",
            "body": "Added auto-updates.",
            "html_url": "https://github.com/Liedety/SilkloraAI/releases/tag/v2.4.0",
            "published_at": "2026-12-01T12:00:00Z",
            "assets": [
                {"name": "server.zip", "browser_download_url": "https://github.com/Liedety/SilkloraAI/releases/download/v2.4.0/server.zip"},
                {"name": "silklora-ai.apk", "browser_download_url": "https://github.com/Liedety/SilkloraAI/releases/download/v2.4.0/silklora-ai.apk"},
            ],
        }
        with mock.patch.object(updates.requests, "get", return_value=fake_resp) as m_get:
            res1 = updates.check_github_release("2.1.0")
            self.assertTrue(res1["has_update"])
            self.assertEqual(res1["latest_version"], "2.4.0")
            self.assertEqual(res1["server_zip_url"], "https://github.com/Liedety/SilkloraAI/releases/download/v2.4.0/server.zip")
            self.assertEqual(res1["apk_url"], "https://github.com/Liedety/SilkloraAI/releases/download/v2.4.0/silklora-ai.apk")
            self.assertEqual(m_get.call_count, 1)

            res2 = updates.check_github_release("2.1.0")
            self.assertEqual(res2["latest_version"], "2.4.0")
            self.assertEqual(m_get.call_count, 1)

    def test_register_dll_directories_prepends_windows_path(self):
        import os
        import tempfile
        from unittest import mock
        from hub import cuda

        with tempfile.TemporaryDirectory() as tmp:
            sp = Path(tmp) / "site-packages"
            llama_lib = sp / "llama_cpp" / "lib"
            nv_bin = sp / "nvidia" / "cublas" / "bin"
            sd_bin = Path(tmp) / "bin" / "sd"
            llama_lib.mkdir(parents=True)
            nv_bin.mkdir(parents=True)
            sd_bin.mkdir(parents=True)
            (nv_bin / "cublas64_12.dll").write_bytes(b"MZ")

            added = []
            with mock.patch.object(cuda, "_is_windows", return_value=True), \
                 mock.patch.object(cuda, "_bin_sd_dir", return_value=sd_bin), \
                 mock.patch.object(cuda.os, "add_dll_directory", side_effect=lambda p: added.append(p), create=True), \
                 mock.patch.object(cuda, "site_package_dirs", return_value=[sp]), \
                 mock.patch.dict(os.environ, {"PATH": "/existing/bin"}, clear=False):
                cuda.register_dll_directories()
                cuda.register_dll_directories()
                parts = os.environ["PATH"].split(os.pathsep)

        self.assertIn(str(llama_lib), parts)
        self.assertIn(str(nv_bin), parts)
        self.assertIn(str(sd_bin), parts)
        self.assertLess(parts.index(str(llama_lib)), parts.index(str(sd_bin)))
        self.assertLess(parts.index(str(nv_bin)), parts.index(str(sd_bin)))
        self.assertEqual(parts.count(str(llama_lib)), 1)
        self.assertEqual(parts.count(str(nv_bin)), 1)
        self.assertIn(str(llama_lib), added)
        self.assertIn(str(nv_bin), added)

    def test_init_llama_backends_loads_utf8_cyrillic_path(self):
        import sys
        import tempfile
        import types
        from unittest import mock
        from hub import cuda

        with tempfile.TemporaryDirectory() as tmp:
            pkg_dir = Path(tmp) / "Рабочий стол" / "llama_cpp"
            lib_dir = pkg_dir / "lib"
            lib_dir.mkdir(parents=True)

            loaded_paths = []
            backend_inits = []
            fake_mod = types.SimpleNamespace(
                __file__=str(pkg_dir / "__init__.py"),
                llama_backend_init=lambda: backend_inits.append(True),
            )
            fake_ggml = types.SimpleNamespace(
                ggml_backend_load_all_from_path=lambda raw: loaded_paths.append(bytes(raw.value)),
                ggml_backend_reg_count=lambda: 3,
            )

            with mock.patch.dict(sys.modules, {"llama_cpp._ggml": fake_ggml}):
                count = cuda.init_llama_backends(fake_mod)

        self.assertEqual(backend_inits, [True])
        self.assertEqual(count, 3)
        self.assertEqual(loaded_paths, [str(lib_dir).encode("utf-8")])

    def test_engine_info_caches_and_prevents_repeated_0xc000001d_calls(self):
        import types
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
            r1 = engine_mod.engine_info()
            r2 = engine_mod.engine_info()
            self.assertEqual(ok_calls[0], 1)
            self.assertTrue(r1["available"] and r1["gpu_offload"])
            self.assertEqual(r1, r2)

            crash_calls = [0]

            def crash_offload():
                crash_calls[0] += 1
                raise OSError("[WinError -1073741795] Windows Error 0xc000001d")

            engine_mod.llama_cpp = types.SimpleNamespace(__version__="0.3.38", llama_supports_gpu_offload=crash_offload)
            b1 = engine_mod.engine_info()
            b2 = engine_mod.engine_info()
            self.assertEqual(crash_calls[0], 1)
            self.assertFalse(b1["available"])
            self.assertFalse(b1["gpu_offload"])
            self.assertIn("0xc000001d", b1["error"])
            self.assertEqual(b1, b2)
        finally:
            engine_mod.llama_cpp = orig_mod
            engine_mod.IMPORT_ERROR = orig_err
            engine_mod._ENGINE_INFO_CACHE.update(orig_cache)

    def test_download_fetch_updates_resume_progress_and_retries_interruption(self):
        import tempfile
        from unittest import mock
        import requests
        from hub.downloads import DownloadManager

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / "model.gguf"
            part = root / "model.gguf.part"
            part.write_bytes(b"123456")

            dm = DownloadManager()
            dm._task = {
                "repo_id": "test/repo",
                "status": "downloading",
                "files": ["model.gguf"],
                "current": "model.gguf",
                "index": 1,
                "count": 1,
                "total_bytes": 10,
                "downloaded_bytes": 0,
                "percent": 0.0,
                "speed_bps": 0.0,
                "eta_sec": None,
                "error": None,
                "finished_at": 0.0,
            }

            class FakeResp:
                def __init__(self, chunks, total_content_len):
                    self.status_code = 206
                    self.headers = {"content-length": str(total_content_len)}
                    self._chunks = chunks

                def __enter__(self):
                    return self

                def __exit__(self, *a):
                    return False

                def raise_for_status(self):
                    pass

                def iter_content(self, chunk_size=1):
                    for item in self._chunks:
                        if isinstance(item, Exception):
                            raise item
                        yield item

            seen_statuses = []
            seen_ranges = []

            def fake_get(url, headers=None, **kwargs):
                seen_statuses.append(dm.status()["downloaded_bytes"])
                seen_ranges.append((headers or {}).get("Range"))
                if len(seen_ranges) == 1:
                    return FakeResp([b"78", requests.ConnectionError("reset by peer")], 4)
                return FakeResp([b"90"], 2)

            with mock.patch("hub.downloads.requests.get", side_effect=fake_get), \
                 mock.patch.object(dm._cancel, "wait", return_value=False):
                done = dm._fetch(
                    "test/repo",
                    {"filename": "model.gguf", "local_name": "model.gguf", "url": "https://huggingface.co/test/repo/resolve/main/model.gguf"},
                    target,
                    0,
                    [],
                )

            self.assertEqual(done, 10)
            self.assertTrue(target.is_file())
            self.assertEqual(target.read_bytes(), b"1234567890")
            self.assertEqual(seen_ranges, ["bytes=6-", "bytes=8-"])
            self.assertEqual(seen_statuses, [6, 8])


if __name__ == "__main__":
    unittest.main()
