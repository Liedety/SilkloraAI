#!/usr/bin/env python3
"""SilkloraAI Local AI Hub: one-step environment setup and launch.

Called by start-server.bat / start-server.sh with a suitable Python interpreter. Uses only the
standard library until the requirements are installed. Every step is skipped when the machine
is already set up, so repeated starts are fast.

Options:
    install        only install everything (packages, engine, firewall rule) and exit
    --repair       reinstall the inference engine and ask for the firewall rule again
    --no-browser   do not open the dashboard automatically
"""

import hashlib
import json
import os
import platform
import re
import shutil
import signal
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from http.client import IncompleteRead
from pathlib import Path
from typing import Optional

BASE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE_DIR))

DATA_DIR = BASE_DIR / "data"
STATE_FILE = DATA_DIR / "setup_state.json"
PID_FILE = DATA_DIR / "server.pid"
WHEEL_CACHE_DIR = DATA_DIR / "wheel_cache"
REQUIREMENTS = BASE_DIR / "requirements.txt"

IS_WINDOWS = os.name == "nt"
MIN_ENGINE_VERSION = (0, 3, 16)
EXIT_CODE_REPAIR = 42
CPU_INDEX = "https://abetlen.github.io/llama-cpp-python/whl/cpu"
CUDA_INDEX = "https://abetlen.github.io/llama-cpp-python/whl/cu121"
METAL_INDEX = "https://abetlen.github.io/llama-cpp-python/whl/metal"
WHEEL_RELEASES = "https://api.github.com/repos/dougeeai/llama-cpp-python-wheels/releases"
FIREWALL_RULE = "SilkloraAI-Hub"
LEGACY_FIREWALL_RULE = "SilkloraAI Local Hub"


def say(text: str = ""):
    print(text, flush=True)


def step(number: int, total: int, text: str):
    say(f"[{number}/{total}] {text}")


def load_state() -> dict:
    try:
        return json.loads(STATE_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_state(state: dict):
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        STATE_FILE.write_text(json.dumps(state, indent=2), encoding="utf-8")
    except Exception:
        pass


def pip(*args: str, quiet: bool = True) -> bool:
    cmd = [
        sys.executable, "-m", "pip", "install",
        "--disable-pip-version-check", "--retries", "5", "--timeout", "120",
    ]
    if quiet:
        cmd.append("-q")
    cmd.extend(args)
    return subprocess.run(cmd).returncode == 0


def _protected_pids() -> set:
    """Never terminate ourselves, our Windows venv launcher parent/ancestors, or child workers."""
    protected = {os.getpid()}
    ppid = os.getppid()
    if ppid > 0:
        protected.add(ppid)
    try:
        import psutil
        me = psutil.Process(os.getpid())
        for anc in me.parents():
            if anc.pid > 0:
                protected.add(anc.pid)
        for child in me.children(recursive=True):
            if child.pid > 0:
                protected.add(child.pid)
    except Exception:
        pass
    return protected


def _pid_is_silklora(pid: int) -> bool:
    if pid <= 0 or pid in _protected_pids():
        return False
    base_low = str(BASE_DIR).lower()
    if IS_WINDOWS:
        try:
            out = subprocess.check_output(
                [
                    "powershell", "-NoProfile", "-Command",
                    f"(Get-CimInstance Win32_Process -Filter \"ProcessId={pid}\" -ErrorAction SilentlyContinue).CommandLine",
                ],
                universal_newlines=True,
                timeout=4,
                stderr=subprocess.DEVNULL,
            ).strip().lower()
            if out:
                return ("server.py" in out or "bootstrap.py" in out) and (base_low in out or "silklora" in out or "python" in out)
        except Exception:
            pass
        return False
    try:
        proc_cmd = Path(f"/proc/{pid}/cmdline")
        if proc_cmd.is_file():
            raw = proc_cmd.read_bytes().replace(b"\x00", b" ").decode("utf-8", errors="ignore").lower()
            return ("server.py" in raw or "bootstrap.py" in raw)
    except Exception:
        pass
    return False


def _kill_pid_gracefully(pid: int) -> bool:
    try:
        if IS_WINDOWS:
            subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True, timeout=6)
        else:
            os.kill(pid, signal.SIGTERM)
            deadline = time.time() + 3.0
            while time.time() < deadline:
                try:
                    os.kill(pid, 0)
                    time.sleep(0.1)
                except OSError:
                    break
            else:
                try:
                    os.kill(pid, signal.SIGKILL)
                except OSError:
                    pass
        return True
    except Exception:
        return False


def stop_previous_hub_processes() -> int:
    """Terminate older SilkloraAI Hub instances from this folder so DLLs and ports are unlocked before setup."""
    stopped = 0
    protected = _protected_pids()
    seen_pids = set(protected)
    if PID_FILE.is_file():
        try:
            pid_val = int(PID_FILE.read_text(encoding="utf-8").strip())
        except Exception:
            pid_val = 0
        if pid_val and pid_val not in protected and _pid_is_silklora(pid_val):
            say(f"      Stopping previous SilkloraAI server instance (PID {pid_val})...")
            if _kill_pid_gracefully(pid_val):
                seen_pids.add(pid_val)
                stopped += 1
        try:
            PID_FILE.unlink(missing_ok=True)
        except Exception:
            pass

    try:
        import psutil
        base_low = str(BASE_DIR).lower()
        for proc in psutil.process_iter(["pid", "cmdline"]):
            try:
                pid = int(proc.info["pid"])
                if pid in seen_pids:
                    continue
                cmd = " ".join(proc.info.get("cmdline") or []).lower()
                if base_low in cmd and ("server.py" in cmd or "bootstrap.py" in cmd):
                    say(f"      Stopping previous SilkloraAI server instance (PID {pid})...")
                    proc.terminate()
                    try:
                        proc.wait(timeout=3)
                    except Exception:
                        proc.kill()
                        proc.wait(timeout=2)
                    seen_pids.add(pid)
                    stopped += 1
            except Exception:
                continue
    except Exception:
        pass

    if stopped:
        time.sleep(0.4)
    return stopped


# --------------------------------------------------------------------------- requirements

def ensure_requirements(state: dict) -> bool:
    digest = hashlib.sha256(REQUIREMENTS.read_bytes()).hexdigest()
    if state.get("requirements") == digest:
        probe = subprocess.run(
            [sys.executable, "-c", "import fastapi, uvicorn, requests, psutil, PIL"],
            capture_output=True,
        )
        if probe.returncode == 0:
            return True

    if subprocess.run([sys.executable, "-m", "pip", "--version"], capture_output=True).returncode != 0:
        subprocess.run([sys.executable, "-m", "ensurepip", "--default-pip"], capture_output=True)

    ok = pip("--prefer-binary", "-r", str(REQUIREMENTS)) or pip("--prefer-binary", "--user", "-r", str(REQUIREMENTS))
    if ok:
        state["requirements"] = digest
    return ok


# --------------------------------------------------------------------------- hardware

def _windows_nvidia_by_name() -> Optional[dict]:
    """Fallback for PCs where nvidia-smi is missing from PATH: ask Windows for the video adapters."""
    if not IS_WINDOWS:
        return None
    cmd = [
        "powershell", "-NoProfile", "-Command",
        "Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion | ConvertTo-Json -Compress",
    ]
    try:
        out = subprocess.check_output(cmd, universal_newlines=True, timeout=10, stderr=subprocess.DEVNULL).strip()
        data = json.loads(out) if out else []
    except Exception:
        return None
    for item in data if isinstance(data, list) else [data]:
        name = str((item or {}).get("Name") or "").strip()
        if re.search(r"nvidia|geforce|rtx|gtx|quadro|tesla", name, re.IGNORECASE):
            raw = str((item or {}).get("DriverVersion") or "")
            # Windows reports 31.0.15.4601 style versions: the last two groups encode 546.01
            parts = raw.split(".")
            driver = raw
            if len(parts) == 4 and parts[2].isdigit() and parts[3].isdigit():
                tail = parts[2][-1] + parts[3]
                driver = f"{tail[:-2]}.{tail[-2:]}"
            return {"name": name, "compute_cap": "", "driver": driver}
    return None


def nvidia_info() -> Optional[dict]:
    smi = shutil.which("nvidia-smi")
    if not smi and IS_WINDOWS:
        import glob

        candidates = [r"C:\Windows\System32\nvidia-smi.exe", r"C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe"]
        candidates += sorted(glob.glob(r"C:\Windows\System32\DriverStore\FileRepository\nv*\nvidia-smi.exe"), reverse=True)
        for candidate in candidates:
            if os.path.exists(candidate):
                smi = candidate
                break
    if not smi and not IS_WINDOWS:
        for candidate in ("/usr/bin/nvidia-smi", "/usr/local/nvidia/bin/nvidia-smi"):
            if os.path.exists(candidate):
                smi = candidate
                break
    if not smi:
        return _windows_nvidia_by_name()
    for fields in ("name,compute_cap,driver_version", "name,driver_version"):
        try:
            out = subprocess.check_output(
                [smi, f"--query-gpu={fields}", "--format=csv,noheader"],
                universal_newlines=True, timeout=8, stderr=subprocess.DEVNULL,
            ).strip().splitlines()
        except Exception:
            continue
        if out:
            parts = [p.strip() for p in out[0].split(",")]
            info = {"name": parts[0], "compute_cap": "", "driver": parts[-1]}
            if "compute_cap" in fields:
                info["compute_cap"] = parts[1]
            return info
    return _windows_nvidia_by_name()


def compute_cap_number(info: dict) -> int:
    """8.9 -> 89, 12.0 -> 120. Falls back to the GPU name for old drivers without compute_cap."""
    cap = info.get("compute_cap", "")
    match = re.match(r"(\d+)\.(\d+)", cap)
    if match:
        return int(match.group(1)) * 10 + int(match.group(2))
    name = info.get("name", "").lower()
    guesses = (
        ("rtx 50", 120), ("rtx 40", 89), ("rtx 30", 86), ("rtx a", 86), ("rtx 20", 75), ("gtx 16", 75), ("t4", 75),
        ("h100", 90), ("l40", 89), ("a100", 80), ("a10", 86), ("titan rtx", 75), ("titan v", 70),
        ("gtx 10", 61), ("gtx 9", 52), ("gtx 7", 35),
    )
    for token, value in guesses:
        if token in name:
            return value
    match = re.search(r"\b(50|40|30|20)\d{2}\b", name)
    if match:
        return {"50": 120, "40": 89, "30": 86, "20": 75}[match.group(1)]
    return 0


# --------------------------------------------------------------------------- engine

TEST_MODEL_URL = "https://huggingface.co/ggml-org/tiny-llamas/resolve/main/stories260K.gguf"
TEST_MODEL = DATA_DIR / "engine_test.gguf"
TEST_MODEL_MIN_BYTES = 500_000
# 0xC000001D STATUS_ILLEGAL_INSTRUCTION: the build uses a processor instruction set this CPU lacks.
CRASH_CODES = (-1073741795, 3221225501)
MAX_GPU_CANDIDATES = 6
CUDA12_MIN_DRIVER = 527
CUDA121_MIN_DRIVER = 531
CUDA124_MIN_DRIVER = 551
CUDA126_MIN_DRIVER = 560
CUDA128_MIN_DRIVER = 572
CUDA13_MIN_DRIVER = 580

JAMEPENG_RELEASES = "https://api.github.com/repos/JamePeng/llama-cpp-python/releases"
JAMEPENG_WHEEL_RE = re.compile(
    r"llama_cpp_python-(?P<ver>\d+\.\d+\.\d+)\+cu(?P<cuda>\d+)-(?P<py>cp\d+)-[^-]+-win_amd64\.whl",
    re.IGNORECASE,
)
JAMEPENG_FALLBACK_VER = "0.4.10"
JAMEPENG_FALLBACK_DATE = "20261205"
JAMEPENG_FALLBACK_PYS = ("cp310", "cp311", "cp312", "cp313", "cp314")
OFFICIAL_CU124_SAFE_VERSION = "0.3.36"
CPU_SAFE_WINDOWS_VERSION = "0.3.36"

WINDOWS_CUDA_RUNTIMES = {
    "13": ["nvidia-cuda-runtime==13.0.96", "nvidia-cublas==13.0.2.14"],
    "12.8": ["nvidia-cuda-runtime-cu12==12.8.90", "nvidia-cublas-cu12==12.8.4.1"],
    "12.6": ["nvidia-cuda-runtime-cu12==12.6.77", "nvidia-cublas-cu12==12.6.4.1"],
    "12.4": ["nvidia-cuda-runtime-cu12==12.4.127", "nvidia-cublas-cu12==12.4.5.8"],
    "12.1": ["nvidia-cuda-runtime-cu12==12.1.105", "nvidia-cublas-cu12==12.1.3.1"],
}


def windows_cuda_runtime_packages(cuda_ver: str) -> list:
    ver = str(cuda_ver)
    if ver.startswith("13."):
        return list(WINDOWS_CUDA_RUNTIMES["13"])
    if ver.startswith("12.8"):
        return list(WINDOWS_CUDA_RUNTIMES["12.8"])
    if ver.startswith("12.6"):
        return list(WINDOWS_CUDA_RUNTIMES["12.6"])
    if ver.startswith("12.1"):
        return list(WINDOWS_CUDA_RUNTIMES["12.1"])
    return list(WINDOWS_CUDA_RUNTIMES["12.4"])


def download_file_resumable(
    url: str,
    dest: Path,
    label: str = "",
    verify_zip: bool = False,
    min_bytes: int = 1024,
    max_attempts: int = 6,
) -> bool:
    """Download a file using HTTP Range resume with integrity verification and retries."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.is_file() and dest.stat().st_size >= min_bytes:
        if not verify_zip or zipfile.is_zipfile(dest):
            return True
        dest.unlink(missing_ok=True)

    tmp = dest.with_suffix(dest.suffix + ".part")
    for attempt in range(1, max_attempts + 1):
        existing = tmp.stat().st_size if tmp.exists() else 0
        headers = {"User-Agent": "SilkloraAI-Hub"}
        if existing > 0:
            headers["Range"] = f"bytes={existing}-"
        req = urllib.request.Request(url, headers=headers)
        try:
            try:
                resp = urllib.request.urlopen(req, timeout=60)
            except urllib.error.HTTPError as http_err:
                if http_err.code == 416 and tmp.exists():
                    if tmp.stat().st_size >= min_bytes and (not verify_zip or zipfile.is_zipfile(tmp)):
                        os.replace(tmp, dest)
                        return True
                    tmp.unlink(missing_ok=True)
                    raise
                raise

            with resp:
                status = getattr(resp, "status", None) or resp.getcode() or 200
                if status == 206 and existing > 0:
                    mode = "ab"
                    written = existing
                    crange = resp.headers.get("Content-Range", "")
                    m_tot = re.search(r"/(\d+)$", crange)
                    if m_tot:
                        total = int(m_tot.group(1))
                    else:
                        cl = int(resp.headers.get("Content-Length") or 0)
                        total = existing + cl if cl > 0 else 0
                else:
                    mode = "wb"
                    written = 0
                    total = int(resp.headers.get("Content-Length") or 0)

                last_pct = -20
                with open(tmp, mode) as fh:
                    while True:
                        chunk = resp.read(256 * 1024)
                        if not chunk:
                            break
                        fh.write(chunk)
                        written += len(chunk)
                        if label and total > 2_000_000:
                            pct = int(written * 100 / total)
                            if pct - last_pct >= 20 or pct >= 100:
                                last_pct = pct
                                say(f"        downloading {label}: {pct}% ({written // (1024 * 1024)}/{max(1, total // (1024 * 1024))} MB)")

            if not tmp.exists() or tmp.stat().st_size < min_bytes:
                raise ValueError("incomplete download")
            if verify_zip and not zipfile.is_zipfile(tmp):
                tmp.unlink(missing_ok=True)
                raise ValueError("downloaded archive failed zip integrity check")
            os.replace(tmp, dest)
            return True
        except (
            ssl.SSLError,
            urllib.error.URLError,
            urllib.error.HTTPError,
            TimeoutError,
            OSError,
            IncompleteRead,
            ValueError,
        ) as exc:
            if attempt < max_attempts:
                wait_s = min(8, 2 ** (attempt - 1))
                say(f"        download interrupted ({exc}), retrying ({attempt}/{max_attempts})...")
                time.sleep(wait_s)
            else:
                say(f"        download failed after {max_attempts} attempts: {exc}")
    return False


def _utf8_env() -> dict:
    env = dict(os.environ)
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    return env


def probe_engine() -> dict:
    """Import llama_cpp in a fresh process so a crashing build cannot take the launcher down."""
    code = (
        "import sys, json; sys.path.insert(0, sys.argv[1])\n"
        "from hub import cuda; cuda.register_dll_directories(); cuda.link_cuda_dlls()\n"
        "cuda_ok, cuda_devices, cuda_err = cuda.check_cuda_runtime()\n"
        "import llama_cpp as l\n"
        "backends = cuda.init_llama_backends(l)\n"
        "print(json.dumps({'version': getattr(l, '__version__', '0'), 'gpu': bool(l.llama_supports_gpu_offload()), "
        "'backends': int(backends), 'cuda_ok': bool(cuda_ok), 'cuda_devices': int(cuda_devices), 'cuda_error': str(cuda_err)}))\n"
    )
    try:
        proc = subprocess.run(
            [sys.executable, "-c", code, str(BASE_DIR)],
            capture_output=True, text=True, encoding="utf-8", errors="replace", env=_utf8_env(), timeout=90,
        )
    except Exception as e:
        return {"ok": False, "error": str(e)}
    if proc.returncode != 0:
        if proc.returncode in CRASH_CODES:
            return {"ok": False, "error": "illegal instruction (0xC000001D)", "code": proc.returncode}
        tail = (proc.stderr or "").strip().splitlines()[-1:] or [f"exit code {proc.returncode}"]
        return {"ok": False, "error": tail[0], "code": proc.returncode}
    try:
        data = json.loads(proc.stdout.strip().splitlines()[-1])
        return {
            "ok": True,
            "version": data["version"],
            "gpu": data["gpu"],
            "backends": int(data.get("backends", 0)),
            "cuda_ok": bool(data.get("cuda_ok", False)),
            "cuda_devices": int(data.get("cuda_devices", 0)),
            "cuda_error": str(data.get("cuda_error", "")),
        }
    except Exception:
        return {"ok": False, "error": "unexpected probe output"}


def ensure_test_model() -> bool:
    if TEST_MODEL.exists() and TEST_MODEL.stat().st_size >= TEST_MODEL_MIN_BYTES:
        return True
    return download_file_resumable(
        TEST_MODEL_URL,
        TEST_MODEL,
        label="engine test model",
        verify_zip=False,
        min_bytes=TEST_MODEL_MIN_BYTES,
        max_attempts=3,
    )


def engine_selftest(use_gpu: bool) -> tuple:
    """Load a real tiny model and generate a few tokens. Returns (ok, reason)."""
    if not ensure_test_model():
        return False, "test model unavailable"
    code = (
        "import sys; sys.path.insert(0, sys.argv[1])\n"
        "from hub import cuda; cuda.register_dll_directories(); cuda.link_cuda_dlls()\n"
        "from llama_cpp import Llama\n"
        "llm = Llama(model_path=sys.argv[2], n_ctx=256, n_gpu_layers=int(sys.argv[3]), verbose=False)\n"
        "out = llm.create_completion('Once upon a time', max_tokens=4, temperature=0.0)\n"
        "print('SELFTEST_OK', len(out['choices'][0]['text']))\n"
    )
    layers = "-1" if use_gpu else "0"
    try:
        proc = subprocess.run(
            [sys.executable, "-c", code, str(BASE_DIR), str(TEST_MODEL), layers],
            capture_output=True, text=True, encoding="utf-8", errors="replace", env=_utf8_env(), timeout=240,
        )
    except subprocess.TimeoutExpired:
        return False, "the test model did not finish in time"
    if proc.returncode in CRASH_CODES:
        return False, "illegal instruction (0xC000001D): this build needs a processor feature this CPU does not have"
    if proc.returncode == 0 and "SELFTEST_OK" in (proc.stdout or ""):
        return True, "ok"
    tail = (proc.stderr or "").strip().splitlines()[-1:] or [f"exit code {proc.returncode}"]
    return False, tail[0]


def version_tuple(text: str):
    nums = re.findall(r"\d+", text.split("+")[0])[:3]
    return tuple(int(n) for n in nums) + (0,) * (3 - len(nums))


def fetch_json(url: str):
    req = urllib.request.Request(url, headers={"User-Agent": "SilkloraAI-Hub", "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


WHEEL_RE = re.compile(
    r"llama_cpp_python-(?P<ver>\d+\.\d+\.\d+)\+cuda(?P<cuda>\d+\.\d+)\.(?P<arch>[\w.]+)-(?P<py>[a-z0-9]+)-[a-z0-9_]+-win_amd64\.whl",
    re.IGNORECASE,
)


OFFICIAL_CU124_INDEX = "https://abetlen.github.io/llama-cpp-python/whl/cu124/llama-cpp-python/"
OFFICIAL_CU124_FALLBACK = "0.3.37"


def official_cuda_candidate(pinned_version: Optional[str] = None) -> Optional[dict]:
    """Official abetlen CUDA 12.4 build for Windows (0.3.36 is safe without AVX-512)."""
    if pinned_version:
        version = pinned_version
    else:
        version = OFFICIAL_CU124_SAFE_VERSION
        try:
            req = urllib.request.Request(OFFICIAL_CU124_INDEX, headers={"User-Agent": "SilkloraAI-Hub"})
            with urllib.request.urlopen(req, timeout=15) as resp:
                html = resp.read().decode("utf-8", errors="replace")
            found = re.findall(r"llama_cpp_python-(\d+\.\d+\.\d+)-py3-none-win_amd64\.whl", html)
            if found:
                version = max(found, key=version_tuple)
        except Exception:
            pass
    url = (
        "https://github.com/abetlen/llama-cpp-python/releases/download/"
        f"v{version}-cu124/llama_cpp_python-{version}-py3-none-win_amd64.whl"
    )
    return {"url": url, "version": version, "cuda": "12.4", "official": True, "sort": ()}


def driver_major(gpu: dict) -> int:
    match = re.match(r"\d+", gpu.get("driver", "") or "")
    return int(match.group(0)) if match else 0


def _jamepeng_cuda_supported(cuda_ver: str, cap: int, drv: int) -> bool:
    if cuda_ver == "12.8":
        return cap >= 75 and (drv == 0 or drv >= CUDA128_MIN_DRIVER)
    if cuda_ver == "12.4":
        return 70 <= cap <= 90 and (drv == 0 or drv >= CUDA124_MIN_DRIVER)
    if cuda_ver == "12.6":
        return 70 <= cap <= 90 and (drv >= CUDA126_MIN_DRIVER)
    if cuda_ver == "13.0":
        return cap >= 75 and (drv >= CUDA13_MIN_DRIVER)
    return False


def jamepeng_cuda_candidates(gpu: dict) -> list:
    """Portable GGML_BACKEND_DL + GGML_CPU_ALL_VARIANTS Windows CUDA wheels (safe on non-AVX-512 CPUs)."""
    cap = compute_cap_number(gpu)
    if not cap:
        return []
    drv = driver_major(gpu)
    py_tag = f"cp{sys.version_info.major}{sys.version_info.minor}"
    by_cuda = {}
    try:
        releases = fetch_json(f"{JAMEPENG_RELEASES}?per_page=30")
    except Exception:
        releases = []
    for release in releases if isinstance(releases, list) else []:
        for asset in release.get("assets", []):
            match = JAMEPENG_WHEEL_RE.match(asset.get("name", ""))
            if not match or match["py"].lower() != py_tag:
                continue
            raw_cuda = match["cuda"]
            cuda_ver = f"{raw_cuda[:-1]}.{raw_cuda[-1]}" if len(raw_cuda) >= 2 else raw_cuda
            if not _jamepeng_cuda_supported(cuda_ver, cap, drv):
                continue
            ver = match["ver"]
            prev = by_cuda.get(cuda_ver)
            if prev is None or version_tuple(ver) > version_tuple(prev["version"]):
                by_cuda[cuda_ver] = {
                    "url": asset["browser_download_url"],
                    "version": ver,
                    "cuda": cuda_ver,
                    "dynamic": True,
                    "source": "jamepeng",
                    "sort": (),
                }

    if not by_cuda and py_tag in JAMEPENG_FALLBACK_PYS:
        for cuda_ver in ("12.8", "12.4", "13.0"):
            if not _jamepeng_cuda_supported(cuda_ver, cap, drv):
                continue
            tag = cuda_ver.replace(".", "")
            url = (
                f"https://github.com/JamePeng/llama-cpp-python/releases/download/"
                f"v{JAMEPENG_FALLBACK_VER}-cu{tag}-win-{JAMEPENG_FALLBACK_DATE}/"
                f"llama_cpp_python-{JAMEPENG_FALLBACK_VER}%2Bcu{tag}-{py_tag}-{py_tag}-win_amd64.whl"
            )
            by_cuda[cuda_ver] = {
                "url": url,
                "version": JAMEPENG_FALLBACK_VER,
                "cuda": cuda_ver,
                "dynamic": True,
                "source": "jamepeng",
                "sort": (),
            }

    cuda_priority = {"12.8": 0, "12.4": 1, "13.0": 2, "12.6": 3}
    found = list(by_cuda.values())
    found.sort(key=lambda c: (cuda_priority.get(c["cuda"], 9), tuple(-n for n in version_tuple(c["version"]))))
    return found[:3]


def windows_cuda_candidates(gpu: dict) -> list:
    """Prebuilt Windows CUDA wheels for this GPU: portable dynamic builds first, then official and legacy prebuilt."""
    cap = compute_cap_number(gpu)
    if not cap:
        return []
    drv = driver_major(gpu)
    py_tag = f"cp{sys.version_info.major}{sys.version_info.minor}"

    candidates = list(jamepeng_cuda_candidates(gpu))

    official_versions = set()
    # CUDA 12.4 official builds cover Kepler..Hopper; Blackwell needs CUDA 12.8 / 13.0
    if (drv == 0 or drv >= CUDA124_MIN_DRIVER) and cap < 100:
        safe_off = official_cuda_candidate(OFFICIAL_CU124_SAFE_VERSION)
        if safe_off:
            candidates.append(safe_off)
            official_versions.add(safe_off["version"])
        new_off = official_cuda_candidate()
        if new_off and new_off["version"] != OFFICIAL_CU124_SAFE_VERSION:
            candidates.append(new_off)
            official_versions.add(new_off["version"])

    by_ver_cuda = {}
    for page in (1, 2):
        try:
            releases = fetch_json(f"{WHEEL_RELEASES}?per_page=100&page={page}")
        except Exception:
            break
        if not releases:
            break
        for release in releases:
            for asset in release.get("assets", []):
                match = WHEEL_RE.match(asset["name"])
                if not match or match["py"] not in (py_tag, "py3"):
                    continue
                sms = [int(n) for n in re.findall(r"sm(\d+)", match["arch"])]
                if not sms:
                    continue
                if not match["cuda"].startswith(("12.", "13.")):
                    continue
                if match["cuda"].startswith("13.") and drv < CUDA13_MIN_DRIVER:
                    continue
                if match["cuda"].startswith("12.") and 0 < drv < CUDA121_MIN_DRIVER:
                    continue
                usable = [s for s in sms if s // 10 == cap // 10 and s <= cap]
                if not usable:
                    continue
                if cap >= 100 and not match["cuda"].startswith("13."):
                    continue
                if match["ver"] in official_versions and match["cuda"].startswith("12."):
                    continue
                cuda_rank = 0 if match["cuda"].startswith("13.") else 1
                entry = {
                    "url": asset["browser_download_url"],
                    "version": match["ver"],
                    "cuda": match["cuda"],
                    "sort": (
                        tuple(-n for n in version_tuple(match["ver"])),
                        cuda_rank,
                        0 if cap in sms else 1,
                        0 if match["py"] == py_tag else 1,
                    ),
                }
                vk = (match["ver"], match["cuda"])
                prev = by_ver_cuda.get(vk)
                if prev is None or entry["sort"] < prev["sort"]:
                    by_ver_cuda[vk] = entry

    found = sorted(by_ver_cuda.values(), key=lambda c: c["sort"])
    deduped = []
    seen_urls = set()
    for c in candidates + found:
        u = c["url"]
        if u in seen_urls:
            continue
        seen_urls.add(u)
        deduped.append(c)
    return deduped[:MAX_GPU_CANDIDATES]


def uninstall_engine():
    subprocess.run([sys.executable, "-m", "pip", "uninstall", "-y", "-q", "llama-cpp-python"], capture_output=True)


def install_windows_candidate(cand: dict) -> bool:
    runtime = windows_cuda_runtime_packages(cand["cuda"])
    runtime_ok = (
        pip("--only-binary=:all:", "--upgrade", "--force-reinstall", *runtime, quiet=False)
        or pip("--only-binary=:all:", "--upgrade", *runtime, quiet=False)
    )
    if not runtime_ok:
        say(f"        could not install CUDA {cand['cuda']} runtime packages")
        return False
    wheel_name = urllib.parse.unquote(cand["url"].rsplit("/", 1)[-1].split("#")[0])
    local_whl = WHEEL_CACHE_DIR / wheel_name
    if not download_file_resumable(cand["url"], local_whl, label=wheel_name, verify_zip=True):
        say(f"        could not download {wheel_name}")
        return False
    uninstall_engine()
    ok = pip("--upgrade", "--no-cache-dir", "--prefer-binary", str(local_whl), quiet=False)
    if ok:
        try:
            from hub import cuda
            cuda.register_dll_directories()
            cuda.link_cuda_dlls(force=True)
        except Exception:
            pass
    return ok


def install_cpu_engine(version: Optional[str] = None) -> bool:
    uninstall_engine()
    pkg = f"llama-cpp-python=={version}" if version else "llama-cpp-python"
    if platform.system() == "Darwin":
        return (
            pip("--upgrade", "--prefer-binary", "--only-binary=llama-cpp-python", pkg, "--extra-index-url", METAL_INDEX, quiet=False)
            or pip("--upgrade", "--prefer-binary", pkg, quiet=False)
        )
    return (
        pip("--upgrade", "--prefer-binary", "--only-binary=llama-cpp-python", pkg, "--extra-index-url", CPU_INDEX, quiet=False)
        or pip("--upgrade", "--prefer-binary", pkg, quiet=False)
    )


def install_cuda_engine_linux() -> bool:
    uninstall_engine()
    return pip("--upgrade", "--prefer-binary", "--only-binary=llama-cpp-python", "llama-cpp-python", "--extra-index-url", CUDA_INDEX, quiet=False)


def _record(state: dict, probe: dict, gpu: Optional[dict], source: str):
    state["engine_verified"] = {
        "version": probe["version"],
        "gpu": gpu["name"] if gpu else "",
        "gpu_mode": bool(probe["gpu"]),
        "source": source,
    }
    state.pop("engine_gave_up", None)


def _verified_for(state: dict, probe: dict, gpu: Optional[dict]) -> bool:
    rec = state.get("engine_verified") or {}
    return (
        probe["ok"]
        and rec.get("version") == probe["version"]
        and rec.get("gpu") == (gpu["name"] if gpu else "")
        and rec.get("gpu_mode") == bool(probe["gpu"])
    )


def record_attempt(state: dict, label: str, result: str, reason: str = ""):
    """Keeps a readable trace of every engine option that was tried, shown in the dashboard."""
    attempts = state.setdefault("engine_attempts", [])
    attempts.append({"label": label, "result": result, "reason": reason[:400]})

    LOG_LIMIT = 12
    if len(attempts) > LOG_LIMIT:
        del attempts[: len(attempts) - LOG_LIMIT]


def reset_attempts(state: dict):
    state["engine_attempts"] = []


def gpu_fingerprint(gpu: Optional[dict]) -> str:
    return f"{gpu['name']}|{gpu.get('driver', '')}" if gpu else ""


# Bump when the candidate list changes, so an old "gave up" note does not block the new options.
GPU_ATTEMPT_SCHEMA = 4
LORA_TRAINER_SCHEMA = 2


def _gpu_gave_up(state: dict, fingerprint: str) -> bool:
    attempt = state.get("gpu_engine_attempt") or {}
    return (
        attempt.get("fingerprint") == fingerprint
        and attempt.get("result") == "failed"
        and attempt.get("schema") == GPU_ATTEMPT_SCHEMA
    )


def ensure_engine(state: dict, repair: bool) -> dict:
    gpu = nvidia_info()
    use_gpu = gpu is not None and platform.system() != "Darwin"
    reset_attempts(state)
    state["gpu_info"] = {
        "name": gpu["name"] if gpu else "",
        "driver": gpu.get("driver", "") if gpu else "",
        "compute_cap": gpu.get("compute_cap", "") if gpu else "",
    }
    fingerprint = gpu_fingerprint(gpu) if use_gpu else ""
    probe = probe_engine()

    def outdated(p):
        return p["ok"] and version_tuple(p["version"]) < MIN_ENGINE_VERSION

    skip_gpu = False
    if probe["ok"] and not outdated(probe) and not repair:
        gpu_missing = use_gpu and not probe["gpu"]
        if not gpu_missing and _verified_for(state, probe, gpu):
            return probe
        if not gpu_missing:
            say("      Checking the installed engine with a test model...")
            ok, reason = engine_selftest(bool(probe["gpu"]))
            if not ok and reason == "test model unavailable" and (not probe["gpu"] or (probe.get("cuda_ok", True) and probe.get("cuda_devices", 1) >= 1)):
                record_attempt(state, f"installed engine {probe['version']}", "ok", "verified via CUDA probe (test model offline)")
                _record(state, probe, gpu, "installed")
                return probe
            if ok:
                record_attempt(state, f"installed engine {probe['version']}", "ok")
                _record(state, probe, gpu, "installed")
                return probe
            record_attempt(state, f"installed engine {probe['version']}", "failed", reason)
            say(f"      The installed engine failed the check: {reason}")
        elif _gpu_gave_up(state, fingerprint):
            record_attempt(state, "GPU engine search", "skipped", "already tried for this graphics card and driver; click Repair in the dashboard to retry")
            say("      GPU engines were already tried for this graphics card and driver without success.")
            say("      Use the GPU Repair button in the dashboard (or run --repair) to try them again.")
            skip_gpu = True
            if _verified_for(state, probe, gpu):
                return probe
            ok, reason = engine_selftest(False)
            if ok:
                _record(state, probe, gpu, "cpu")
                return probe
            say(f"      The CPU engine failed the check: {reason}")

    if not probe["ok"]:
        say(f"      Inference engine is not ready: {probe.get('error', 'not installed')}")
    elif outdated(probe):
        say(f"      Inference engine {probe['version']} is outdated")
    elif use_gpu and not probe["gpu"] and not skip_gpu:
        say(f"      GPU detected ({gpu['name']}) but the engine runs on CPU only. Looking for a GPU engine...")

    if use_gpu and not skip_gpu and platform.system() == "Windows":
        candidates = windows_cuda_candidates(gpu)
        if not candidates:
            record_attempt(state, "GPU engine search", "failed", "no prebuilt build matches this graphics card, driver and Python version")
            say("      No prebuilt GPU engine matches this graphics card and driver.")
        for number, cand in enumerate(candidates, start=1):
            say(f"      GPU engine option {number}/{len(candidates)}: llama-cpp-python {cand['version']} (CUDA {cand['cuda']})")
            source = "dynamic" if cand.get("dynamic") else ("official" if cand.get("official") else "prebuilt")
            label = f"GPU engine {cand['version']} (CUDA {cand['cuda']}, {source})"
            if cand.get("dynamic"):
                say("        This build includes dynamic CPU + CUDA libraries: about 200-300 MB, one time.")
            elif cand.get("official"):
                say("        This build includes the CUDA libraries: about 500 MB, one time.")
            if not install_windows_candidate(cand):
                record_attempt(state, label, "failed", "could not download/install the package or CUDA runtime")
                say("        installation failed, trying the next option")
                continue
            probe = probe_engine()
            if not probe["ok"]:
                record_attempt(state, label, "failed", probe.get("error", "the engine does not start"))
                say(f"        does not start: {probe.get('error', 'unknown error')}")
                continue
            if not probe["gpu"]:
                cuda_note = f" ({probe['cuda_error']})" if probe.get("cuda_error") and probe.get("cuda_error") != "ok" else ""
                record_attempt(state, label, "failed", f"installed wheel has no GPU offload{cuda_note}")
                say(f"        installed wheel has no GPU offload support{cuda_note}, trying the next option")
                continue
            ok, reason = engine_selftest(True)
            if not ok and reason == "test model unavailable" and probe.get("cuda_ok", True) and probe.get("cuda_devices", 1) >= 1:
                record_attempt(state, label, "ok", "verified via CUDA probe (test model offline)")
                _record(state, probe, gpu, f"cuda-{cand['cuda']}-{cand['version']}")
                state["gpu_engine_attempt"] = {"fingerprint": fingerprint, "result": "ok", "schema": GPU_ATTEMPT_SCHEMA}
                shutil.rmtree(WHEEL_CACHE_DIR, ignore_errors=True)
                return probe
            if ok:
                record_attempt(state, label, "ok")
                _record(state, probe, gpu, f"cuda-{cand['cuda']}-{cand['version']}")
                state["gpu_engine_attempt"] = {"fingerprint": fingerprint, "result": "ok", "schema": GPU_ATTEMPT_SCHEMA}
                shutil.rmtree(WHEEL_CACHE_DIR, ignore_errors=True)
                return probe
            cuda_note = f" [{probe['cuda_error']}]" if probe.get("cuda_error") and probe.get("cuda_error") != "ok" else ""
            record_attempt(state, label, "failed", f"{reason}{cuda_note}")
            say(f"        failed the check: {reason}{cuda_note}")
        if candidates:
            state["gpu_engine_attempt"] = {"fingerprint": fingerprint, "result": "failed", "schema": GPU_ATTEMPT_SCHEMA}
    elif use_gpu and not skip_gpu and platform.system() == "Linux":
        say("      Installing GPU engine (CUDA 12)")
        install_cuda_engine_linux()
        probe = probe_engine()
        if probe["ok"] and probe["gpu"]:
            ok, reason = engine_selftest(True)
            if not ok and reason == "test model unavailable" and probe.get("cuda_ok", True) and probe.get("cuda_devices", 1) >= 1:
                record_attempt(state, "GPU engine (CUDA 12)", "ok", "verified via CUDA probe (test model offline)")
                _record(state, probe, gpu, "linux-cuda12")
                state["gpu_engine_attempt"] = {"fingerprint": fingerprint, "result": "ok", "schema": GPU_ATTEMPT_SCHEMA}
                return probe
            if ok:
                record_attempt(state, "GPU engine (CUDA 12)", "ok")
                _record(state, probe, gpu, "linux-cuda12")
                state["gpu_engine_attempt"] = {"fingerprint": fingerprint, "result": "ok", "schema": GPU_ATTEMPT_SCHEMA}
                return probe
            cuda_note = f" [{probe['cuda_error']}]" if probe.get("cuda_error") and probe.get("cuda_error") != "ok" else ""
            record_attempt(state, "GPU engine (CUDA 12)", "failed", f"{reason}{cuda_note}")
            say(f"        failed the check: {reason}{cuda_note}")
        elif probe["ok"] and not probe["gpu"]:
            cuda_note = f" ({probe['cuda_error']})" if probe.get("cuda_error") and probe.get("cuda_error") != "ok" else ""
            record_attempt(state, "GPU engine (CUDA 12)", "failed", f"installed wheel has no GPU offload{cuda_note}")
        state["gpu_engine_attempt"] = {"fingerprint": fingerprint, "result": "failed", "schema": GPU_ATTEMPT_SCHEMA}

    say("      Installing the CPU engine")
    install_cpu_engine()
    probe = probe_engine()
    if probe["ok"]:
        ok, reason = engine_selftest(False)
        if ok:
            record_attempt(state, f"CPU engine {probe['version']}", "ok")
            _record(state, probe, gpu, "cpu")
            return probe
        record_attempt(state, f"CPU engine {probe['version']}", "failed", reason)
        say(f"      The CPU engine failed the check: {reason}")
        probe = dict(probe, ok=False, error=reason)
    else:
        record_attempt(state, "CPU engine", "failed", probe.get("error", "does not start"))

    if platform.system() == "Windows" and probe.get("version") != CPU_SAFE_WINDOWS_VERSION:
        say(f"      Latest CPU engine is incompatible with this processor; installing compatible CPU engine {CPU_SAFE_WINDOWS_VERSION}...")
        install_cpu_engine(CPU_SAFE_WINDOWS_VERSION)
        probe = probe_engine()
        if probe["ok"]:
            ok, reason = engine_selftest(False)
            if ok:
                record_attempt(state, f"CPU engine {probe['version']}", "ok")
                _record(state, probe, gpu, "cpu")
                return probe
            record_attempt(state, f"CPU engine {probe['version']}", "failed", reason)
            say(f"      The compatible CPU engine failed the check: {reason}")
            probe = dict(probe, ok=False, error=reason)
        else:
            record_attempt(state, f"CPU engine {CPU_SAFE_WINDOWS_VERSION}", "failed", probe.get("error", "does not start"))

    state.pop("engine_verified", None)
    return probe


# --------------------------------------------------------------------------- firewall

def firewall_rule_exists() -> bool:
    for name in (FIREWALL_RULE, LEGACY_FIREWALL_RULE):
        proc = subprocess.run(
            ["netsh", "advfirewall", "firewall", "show", "rule", f"name={name}"],
            capture_output=True,
        )
        if proc.returncode == 0:
            return True
    return False


def ensure_firewall(state: dict, repair: bool):
    if not IS_WINDOWS:
        return True
    if firewall_rule_exists():
        return True
    if state.get("firewall_declined") and not repair:
        return False
    say("      Windows will ask for permission to open the network port for your phone.")
    ps = (
        "Start-Process netsh -Verb RunAs -Wait -ArgumentList "
        f"'advfirewall','firewall','add','rule','name={FIREWALL_RULE}','dir=in','action=allow',"
        "'protocol=TCP','localport=8080-8099','profile=any'"
    )
    subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps], capture_output=True)
    if firewall_rule_exists():
        state.pop("firewall_declined", None)
        return True
    state["firewall_declined"] = True
    say("      Port was not opened. The phone may not connect. Run start-server again with --repair to retry.")
    return False


# --------------------------------------------------------------------------- main

def ensure_llama_server(state: dict, repair: bool) -> dict:
    """Install and verify official ggml-org llama-server (CUDA/Vulkan/Metal/CPU)."""
    from hub import hardware as hw_mod
    from hub import llama_server as ls_mod
    from hub import settings as settings_mod

    cfg = settings_mod.get_all()
    allow_igpu = bool(cfg.get("allow_integrated_gpu"))
    hw = hw_mod.analyze_hardware(fresh_gpu=True)
    gpu = hw.get("gpu") or {}
    state["gpu_info"] = {
        "name": gpu.get("name", ""),
        "vendor": gpu.get("vendor", "other"),
        "integrated": bool(gpu.get("integrated")),
        "kind": gpu.get("kind", "none"),
        "driver": gpu.get("driver", ""),
        "compute_cap": gpu.get("compute_cap", ""),
    }

    res = ls_mod.ensure_llama_server_sync(
        hw=hw,
        force=repair,
        allow_integrated_gpu=allow_igpu,
        test_model_fn=lambda: TEST_MODEL if ensure_test_model() else None,
        progress_cb=lambda msg: say(f"      {msg}"),
    )
    for att in res.get("attempts") or []:
        record_attempt(state, att.get("label", "llama-server"), att.get("result", "failed"), att.get("reason", ""))
    state["llama_server"] = {
        "ok": bool(res.get("ok")),
        "tag": res.get("tag", ""),
        "accel": res.get("accel", "cpu"),
        "devices": res.get("devices") or [],
        "error": res.get("error", ""),
    }
    return res


def ensure_image_engine(state: dict, repair: bool) -> dict:
    """Install/verify sd-server + sd-cli for local scene image generation at server startup."""
    from hub import image_engine as img_mod

    if repair:
        say("      Reinstalling scene image engine (--repair)...")
    res = img_mod.image_engine.ensure_sdcpp_sync(
        force=repair,
        progress_cb=lambda msg: say(f"      {msg}"),
    )
    state["image_engine"] = res
    return res


def ensure_lora_trainer(state: dict, repair: bool) -> dict:
    """Install/verify isolated venv_trainer for character LoRA training when a capable NVIDIA CUDA GPU is present."""
    from hub import hardware as hw_mod
    from hub import lora_trainer as trainer_mod

    hw = hw_mod.analyze_hardware(fresh_gpu=False)
    gpu = hw.get("gpu") or {}
    vram_gb = (gpu.get("vram_total") or 0) / hw_mod.GIB
    if not (gpu.get("has_gpu") and gpu.get("kind") == "cuda" and vram_gb >= 6.0):
        reason = "no_cuda_gpu" if gpu.get("has_gpu") else "no_6gb_gpu"
        return {"ok": True, "skipped": True, "reason": reason}

    trainer_py = trainer_mod._trainer_python()
    expects_cuda = bool(gpu.get("has_gpu") and gpu.get("kind") == "cuda")
    cuda_ok = (not expects_cuda) or (bool(state.get("lora_trainer_cuda_verified")) and trainer_py and trainer_mod._trainer_has_cuda(trainer_py))
    if not repair and state.get("lora_trainer_verified") and cuda_ok and trainer_py and trainer_py.is_file():
        return {"ok": True, "already_installed": True, "python": str(trainer_py)}

    if not repair and state.get("lora_trainer_failed") and not trainer_py and state.get("lora_trainer_schema") == LORA_TRAINER_SCHEMA:
        say("      Adapter trainer setup was skipped after an earlier error (will retry if needed).")
        return {"ok": False, "skipped": True}

    say("      Setting up / verifying GPU character adapter training environment...")
    res = trainer_mod.lora_trainer.ensure_trainer_sync(
        force=repair,
        progress_cb=lambda msg: say(f"      {msg}"),
    )
    state["lora_trainer_schema"] = LORA_TRAINER_SCHEMA
    if res.get("ok"):
        state["lora_trainer_verified"] = True
        if expects_cuda:
            state["lora_trainer_cuda_verified"] = True
        state.pop("lora_trainer_failed", None)
    else:
        state["lora_trainer_failed"] = True
    return res


def _log_setup_summary(state: dict, probe: dict) -> None:
    try:
        from hub.log import logger

        gpu = state.get("gpu_info") or {}
        if gpu.get("name"):
            logger.info(f"Bootstrap GPU detected: {gpu.get('name')} (driver={gpu.get('driver') or '?'}, cap={gpu.get('compute_cap') or '?'})")
        for att in state.get("engine_attempts") or []:
            msg = f"Bootstrap setup: {att.get('label')} -> {att.get('result')}"
            if att.get("reason"):
                msg += f" ({att.get('reason')})"
            logger.info(msg)
        if not probe.get("ok"):
            logger.warning(f"Bootstrap engine probe failed: {probe.get('error') or 'unknown'}")
    except Exception:
        pass


def main(argv) -> int:
    from hub.console import disable_quickedit

    disable_quickedit()
    repair = "--repair" in argv
    install_only = "--install" in argv or "install" in argv
    passthrough = [a for a in argv if a not in ("--repair", "--install", "install")]
    state = load_state()

    say("=" * 60)
    say("  SilkloraAI Local AI Hub")
    say("=" * 60)

    if sys.version_info < (3, 10):
        say(f"Python 3.10 or newer is required (found {platform.python_version()}).")
        return 1

    stop_previous_hub_processes()

    total = 5
    step(1, total, "Checking core Python components")
    if not ensure_requirements(state):
        say("      Could not install the required packages. Check your internet connection and run again.")
        save_state(state)
        return 1

    step(2, total, "Preparing the LLM inference engine")
    reset_attempts(state)
    ls_res = ensure_llama_server(state, repair)
    if ls_res.get("ok"):
        accel = ls_res.get("accel", "cpu")
        tag = ls_res.get("tag", "llama-server")
        probe = {
            "ok": True,
            "engine": "llama-server",
            "version": tag,
            "accel": accel,
            "gpu": accel != "cpu",
        }
        say(f"      Engine llama-server {tag} ({accel})")
    else:
        say(f"      llama-server setup unavailable ({ls_res.get('error') or 'failed'}); falling back to llama-cpp-python...")
        ls_attempts = list(state.get("engine_attempts") or [])
        probe = ensure_engine(state, repair)
        if ls_attempts:
            state["engine_attempts"] = (ls_attempts + list(state.get("engine_attempts") or []))[-12:]
        if probe["ok"]:
            say(f"      Engine {probe['version']} ({'GPU acceleration' if probe['gpu'] else 'CPU'})")
        else:
            say("      The LLM inference engine could not be started. Try Repair in the dashboard or restart.")

    step(3, total, "Preparing the scene image engine (sd-server + sd-cli)")
    img_res = ensure_image_engine(state, repair)
    if img_res.get("ok"):
        tag = img_res.get("tag") or img_res.get("backend") or "ready"
        say(f"      Scene image engine ready ({tag})")
    else:
        say(f"      Scene image engine warning: {img_res.get('error') or 'unavailable'}")

    step(4, total, "Preparing character adapter training components")
    lora_res = ensure_lora_trainer(state, repair)
    if lora_res.get("skipped"):
        if lora_res.get("reason") == "no_cuda_gpu":
            say("      Skipped (CUDA GPU required for local adapter training; reference photo mode remains active)")
        else:
            say("      Skipped (GPU < 6 GB VRAM; reference photo mode remains active)")
    elif lora_res.get("ok"):
        say("      Character adapter trainer ready")
    else:
        say(f"      Character adapter trainer warning: {lora_res.get('error') or 'unavailable'}")

    step(5, total, "Network access for the phone")
    ensure_firewall(state, repair)
    save_state(state)
    _log_setup_summary(state, probe)

    if install_only:
        say("")
        if probe["ok"]:
            say("Installation finished. Start the server with start-server.bat (or start-server.sh).")
            return 0
        say("Installation finished, but the inference engine did not start. See data\\server.log.")
        return 1

    say("")
    import server

    return server.main(passthrough)


def _append_bootstrap_error(text: str) -> None:
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y-%m-%d %H:%M:%S")
        with open(DATA_DIR / "server.log", "a", encoding="utf-8") as fh:
            fh.write(f"[{stamp}] [ERROR] {text}\n")
    except Exception:
        pass


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception:
        import traceback

        tb = traceback.format_exc()
        _append_bootstrap_error(f"Bootstrap crashed:\n{tb}")
        say(f"\nBootstrap error:\n{tb}")
        sys.exit(1)
