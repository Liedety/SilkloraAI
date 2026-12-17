import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import bootstrap  # noqa: E402
from hub.engine import is_illegal_instruction  # noqa: E402

PY = f"cp{sys.version_info.major}{sys.version_info.minor}"


def wheel(version, cuda, arch, py=None):
    py = py or PY
    name = f"llama_cpp_python-{version}+cuda{cuda}.{arch}-{py}-{'none' if py == 'py3' else py}-win_amd64.whl"
    return {"name": name, "browser_download_url": f"https://example.invalid/{name}"}


def jp_wheel(version, cuda_digits, py=None):
    py = py or PY
    name = f"llama_cpp_python-{version}+cu{cuda_digits}-{py}-{py}-win_amd64.whl"
    url = f"https://github.com/JamePeng/llama-cpp-python/releases/download/v{version}-cu{cuda_digits}/llama_cpp_python-{version}%2Bcu{cuda_digits}-{py}-{py}-win_amd64.whl"
    return {"name": name, "browser_download_url": url}


RELEASES = [
    {"assets": [
        wheel("0.3.20", "13.0", "sm89.ada", "py3"),
        wheel("0.3.20", "13.0", "sm86.ampere", "py3"),
        wheel("0.3.20", "13.0", "sm89.ampere_extra_dup", "py3"),
        wheel("0.3.20", "13.0", "sm75.turing", "py3"),
        wheel("0.3.20", "13.0", "sm100.sm120.blackwell", "py3"),
        wheel("0.3.20", "12.1", "sm86.ampere", "py3"),
    ]},
    {"assets": [
        wheel("0.3.16", "13.0", "sm89.ada"),
        wheel("0.3.16", "12.1", "sm89.ada"),
        wheel("0.3.16", "12.1", "sm75.turing"),
    ]},
]

JAMEPENG_RELEASES = [
    {"assets": [jp_wheel("0.4.10", "130"), jp_wheel("0.4.10", "131")]},
    {"assets": [jp_wheel("0.4.10", "128"), jp_wheel("0.4.10", "126")]},
    {"assets": [jp_wheel("0.4.10", "124")]},
]


class CandidateTests(unittest.TestCase):
    def setUp(self):
        self._orig = bootstrap.fetch_json

        def fake_fetch(url):
            if "JamePeng" in url:
                return JAMEPENG_RELEASES
            return RELEASES if "page=1" in url else []

        bootstrap.fetch_json = fake_fetch
        self._official = mock.patch.object(
            bootstrap,
            "official_cuda_candidate",
            side_effect=lambda pinned_version=None: {
                "url": f"https://example.invalid/official-{pinned_version or '0.3.37'}.whl",
                "version": pinned_version or "0.3.37",
                "cuda": "12.4",
                "official": True,
                "sort": (),
            },
        )
        self._official.start()

    def tearDown(self):
        bootstrap.fetch_json = self._orig
        self._official.stop()

    @staticmethod
    def gpu(name, cap, driver):
        return {"name": name, "compute_cap": cap, "driver": driver}

    def test_jamepeng_dynamic_cuda_build_is_tried_first(self):
        cands = bootstrap.windows_cuda_candidates(self.gpu("RTX 4060 Ti", "8.9", "610.88"))
        self.assertTrue(cands[0].get("dynamic"))
        self.assertEqual(cands[0]["source"], "jamepeng")
        self.assertEqual(cands[0]["version"], "0.4.10")
        self.assertEqual(cands[0]["cuda"], "12.8")

    def test_official_safe_0336_included_as_fallback(self):
        cands = bootstrap.windows_cuda_candidates(self.gpu("RTX 4060 Ti", "8.9", "610.88"))
        safe_off = [c for c in cands if c.get("official") and c["version"] == "0.3.36"]
        self.assertEqual(len(safe_off), 1)
        self.assertEqual(safe_off[0]["cuda"], "12.4")

    def test_official_and_dynamic_builds_skipped_on_cuda11_driver(self):
        cands = bootstrap.windows_cuda_candidates(self.gpu("GTX 1660", "7.5", "470.05"))
        self.assertFalse(any(c.get("official") for c in cands))
        self.assertFalse(any(c.get("dynamic") for c in cands))

    def test_cuda13_and_cuda128_skipped_on_old_driver_560(self):
        cands = bootstrap.windows_cuda_candidates(self.gpu("RTX 4060 Ti", "8.9", "560.70"))
        self.assertTrue(cands)
        self.assertFalse(any(c["cuda"].startswith("13.") for c in cands))
        self.assertFalse(any(c["cuda"] == "12.8" for c in cands))
        self.assertEqual(cands[0]["cuda"], "12.4")

    def test_ada_card_never_gets_ampere_only_build(self):
        cands = bootstrap.windows_cuda_candidates(self.gpu("RTX 4060 Ti", "8.9", "581.15"))
        self.assertFalse(any("sm86" in c["url"] and "89" not in c["url"] for c in cands))

    def test_dougeeai_duplicates_for_same_version_and_cuda_are_deduped(self):
        with mock.patch.object(bootstrap, "jamepeng_cuda_candidates", return_value=[]):
            cands = bootstrap.windows_cuda_candidates(self.gpu("RTX 4060 Ti", "8.9", "581.15"))
        prebuilt_13 = [c for c in cands if not c.get("official") and c["version"] == "0.3.20" and c["cuda"] == "13.0"]
        self.assertEqual(len(prebuilt_13), 1)
        self.assertIn("sm89", prebuilt_13[0]["url"])

    def test_blackwell_gets_cu128_and_cu130_never_cu124(self):
        cands = bootstrap.windows_cuda_candidates(self.gpu("RTX 5070", "12.0", "581.15"))
        self.assertTrue(cands)
        self.assertTrue(all(c["cuda"] in ("12.8", "13.0") for c in cands))
        self.assertFalse(any(c.get("official") for c in cands))

    def test_turing_card_gets_dynamic_or_sm75_build(self):
        cands = bootstrap.windows_cuda_candidates(self.gpu("GTX 1660", "7.5", "581.15"))
        self.assertTrue(any(c.get("dynamic") or "sm75" in c["url"] for c in cands))

    def test_candidate_list_is_bounded(self):
        cands = bootstrap.windows_cuda_candidates(self.gpu("RTX 4060 Ti", "8.9", "581.15"))
        self.assertLessEqual(len(cands), bootstrap.MAX_GPU_CANDIDATES)

    def test_no_compute_capability_means_no_gpu_candidates(self):
        self.assertEqual(bootstrap.windows_cuda_candidates({"name": "x", "compute_cap": "", "driver": "581"}), [])

    def test_compute_cap_number_falls_back_to_gpu_name(self):
        self.assertEqual(bootstrap.compute_cap_number({"name": "NVIDIA GeForce RTX 5070", "compute_cap": ""}), 120)
        self.assertEqual(bootstrap.compute_cap_number({"name": "NVIDIA GeForce RTX 4060", "compute_cap": ""}), 89)
        self.assertEqual(bootstrap.compute_cap_number({"name": "NVIDIA GeForce RTX 3060", "compute_cap": ""}), 86)
        self.assertEqual(bootstrap.compute_cap_number({"name": "NVIDIA GeForce GTX 1660", "compute_cap": ""}), 75)
        cands = bootstrap.windows_cuda_candidates({"name": "NVIDIA GeForce RTX 4060", "compute_cap": "", "driver": "581.15"})
        self.assertTrue(cands)

    def test_windows_cuda_runtime_packages_are_pinned(self):
        self.assertEqual(
            bootstrap.windows_cuda_runtime_packages("12.8"),
            ["nvidia-cuda-runtime-cu12==12.8.90", "nvidia-cublas-cu12==12.8.4.1"],
        )
        self.assertEqual(
            bootstrap.windows_cuda_runtime_packages("12.6"),
            ["nvidia-cuda-runtime-cu12==12.6.77", "nvidia-cublas-cu12==12.6.4.1"],
        )
        self.assertEqual(
            bootstrap.windows_cuda_runtime_packages("12.4"),
            ["nvidia-cuda-runtime-cu12==12.4.127", "nvidia-cublas-cu12==12.4.5.8"],
        )
        self.assertEqual(
            bootstrap.windows_cuda_runtime_packages("12.1"),
            ["nvidia-cuda-runtime-cu12==12.1.105", "nvidia-cublas-cu12==12.1.3.1"],
        )
        self.assertEqual(
            bootstrap.windows_cuda_runtime_packages("13.0"),
            ["nvidia-cuda-runtime==13.0.96", "nvidia-cublas==13.0.2.14"],
        )

    def test_jamepeng_api_failure_falls_back_to_verified_urls(self):
        with mock.patch.object(bootstrap, "fetch_json", side_effect=OSError("rate limit")):
            cands = bootstrap.jamepeng_cuda_candidates(self.gpu("RTX 4060 Ti", "8.9", "610.88"))
        self.assertEqual([c["cuda"] for c in cands], ["12.8", "12.4", "13.0"])
        self.assertTrue(all(bootstrap.JAMEPENG_FALLBACK_VER in c["url"] for c in cands))
        self.assertIn("%2Bcu128", cands[0]["url"])

    def test_install_windows_candidate_unquotes_plus_in_wheel_filename(self):
        asset = jp_wheel("0.4.10", "128", "cp312")
        cand = {"url": asset["browser_download_url"], "version": "0.4.10", "cuda": "12.8"}
        dl_paths = []
        pip_cmds = []

        def fake_dl(url, dest, **kwargs):
            dl_paths.append(dest)
            return True

        def fake_pip(*args, **kwargs):
            pip_cmds.append(args)
            return True

        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp) / "wheels"
            with mock.patch.object(bootstrap, "WHEEL_CACHE_DIR", cache_dir), \
                 mock.patch.object(bootstrap, "download_file_resumable", side_effect=fake_dl), \
                 mock.patch.object(bootstrap, "uninstall_engine"), \
                 mock.patch.object(bootstrap, "pip", side_effect=fake_pip), \
                 mock.patch.object(bootstrap, "say", lambda *a, **k: None):
                ok = bootstrap.install_windows_candidate(cand)

        self.assertTrue(ok)
        self.assertEqual(len(dl_paths), 1)
        self.assertEqual(dl_paths[0].name, "llama_cpp_python-0.4.10+cu128-cp312-cp312-win_amd64.whl")
        self.assertNotIn("%2B", dl_paths[0].name)
        self.assertIn(str(dl_paths[0]), pip_cmds[-1])

    def test_cuda11_wheels_are_filtered_out(self):
        def only_11_and_121(url):
            if "JamePeng" in url:
                return []
            if "page=1" in url:
                return [{"assets": [wheel("0.3.16", "11.8", "sm89.ada"), wheel("0.3.16", "12.1", "sm89.ada")]}]
            return []

        with mock.patch.object(bootstrap, "fetch_json", side_effect=only_11_and_121), \
             mock.patch.object(bootstrap, "jamepeng_cuda_candidates", return_value=[]):
            cands = bootstrap.windows_cuda_candidates(self.gpu("RTX 4060 Ti", "8.9", "560.70"))
        self.assertFalse(any("cuda11" in c["url"] for c in cands))
        self.assertTrue(any(c["cuda"] == "12.1" for c in cands))

    def test_unknown_driver_gets_dynamic_cu128_and_official_cu124(self):
        cands = bootstrap.windows_cuda_candidates(self.gpu("RTX 4060 Ti", "8.9", ""))
        self.assertTrue(cands)
        self.assertEqual(cands[0]["cuda"], "12.8")
        self.assertTrue(any(c.get("official") and c["cuda"] == "12.4" for c in cands))
        self.assertFalse(any(c["cuda"].startswith("13.") for c in cands))


class CrashDetectionTests(unittest.TestCase):
    def test_winerror_text_is_recognized(self):
        self.assertTrue(is_illegal_instruction("[WinError -1073741795] Windows Error 0xc000001d"))

    def test_unrelated_error_is_not_a_crash(self):
        self.assertFalse(is_illegal_instruction("failed to load model: invalid magic"))

    def test_exit_code_constants(self):
        self.assertIn(-1073741795, bootstrap.CRASH_CODES)
        self.assertIn(3221225501, bootstrap.CRASH_CODES)


if __name__ == "__main__":
    unittest.main()
