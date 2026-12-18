"""Official ggml-org/llama.cpp `llama-server` binary manager and OpenAI-compatible adapter.

Primary LLM inference backend on Windows, Linux, and macOS (with CUDA, Vulkan for AMD/Intel,
Metal, and dynamic-dispatch CPU builds). `llama-cpp-python` remains available as a fallback.
"""

import atexit
import collections
import ctypes.util
import json
import os
import platform
import re
import shutil
import socket
import stat
import subprocess
import tarfile
import tempfile
import threading
import time
import zipfile
from pathlib import Path
from typing import Any, Callable, Deque, Dict, List, Optional, Tuple

import psutil
import requests

from . import hardware, paths
from .log import logger

LLAMA_RELEASES_API = "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10"
_TAG_RE = re.compile(r"^b\d+$")
_OOM_HINTS = (
    "out of memory",
    "failed to allocate",
    "cudamalloc",
    "erroroutofdevicememory",
    "unable to allocate",
)

_ACTIVE_PROCS_LOCK = threading.Lock()
_ACTIVE_PROCS: List["LlamaServerProcess"] = []


def llama_bin_dir() -> Path:
    return paths.LLAMA_BIN_DIR


def llama_manifest_path() -> Path:
    return llama_bin_dir() / "manifest.json"


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _subprocess_env(bin_dir: Path) -> Dict[str, str]:
    env = dict(os.environ)
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    bdir = str(bin_dir)
    if os.name == "nt":
        env["PATH"] = bdir + os.pathsep + env.get("PATH", "")
    elif platform.system() == "Darwin":
        env["DYLD_LIBRARY_PATH"] = bdir + os.pathsep + env.get("DYLD_LIBRARY_PATH", "")
    else:
        env["LD_LIBRARY_PATH"] = bdir + os.pathsep + env.get("LD_LIBRARY_PATH", "")
    return env


def _creation_flags() -> int:
    if os.name == "nt":
        return int(getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000))
    return 0


def _driver_major(raw_driver: str) -> int:
    m = re.match(r"^\s*(\d+)", raw_driver or "")
    return int(m.group(1)) if m else 0


def _compute_cap_num(gpu: Dict[str, Any]) -> int:
    cap = str(gpu.get("compute_cap") or "")
    m = re.match(r"(\d+)\.(\d+)", cap)
    if m:
        return int(m.group(1)) * 10 + int(m.group(2))
    name = str(gpu.get("name") or "").lower()
    for tok, val in (
        ("rtx 50", 120), ("rtx 40", 89), ("rtx 30", 86), ("rtx a", 86),
        ("rtx 20", 75), ("gtx 16", 75), ("t4", 75), ("l40", 89), ("h100", 90), ("a100", 80),
        ("gtx 10", 61), ("gtx 9", 52),
    ):
        if tok in name:
            return val
    return 0


def _normalize_os_arch(hw: Dict[str, Any]) -> Tuple[str, bool]:
    raw_os = str(hw.get("os") or platform.system()).lower()
    if "windows" in raw_os:
        sys_name = "windows"
    elif "darwin" in raw_os or "mac" in raw_os:
        sys_name = "darwin"
    else:
        sys_name = "linux"
    arch = str((hw.get("cpu") or {}).get("arch") or platform.machine()).lower()
    is_arm = "arm" in arch or "aarch64" in arch
    return sys_name, is_arm


def llama_accel_chain(hw: Dict[str, Any], has_vulkan_loader: Optional[bool] = None) -> List[str]:
    """Return ordered acceleration backends to try for this hardware and OS."""
    sys_name, is_arm = _normalize_os_arch(hw)
    gpu = hw.get("gpu") or {}
    has_gpu = bool(gpu.get("has_gpu"))
    kind = str(gpu.get("kind") or "none")
    vendor = str(gpu.get("vendor") or ("nvidia" if kind == "cuda" else "apple" if kind == "metal" else "other"))
    drv = _driver_major(str(gpu.get("driver") or ""))
    cap = _compute_cap_num(gpu)

    if sys_name == "darwin":
        if is_arm and (has_gpu or kind == "metal"):
            return ["metal", "cpu"]
        return ["cpu"]

    if sys_name == "windows":
        if is_arm:
            return ["vulkan", "cpu"] if has_gpu else ["cpu"]
        if has_gpu and (kind == "cuda" or vendor == "nvidia"):
            chain: List[str] = []
            if (cap == 0 or cap >= 75) and drv >= 580:
                chain.extend(["cuda13", "cuda12"])
            elif drv == 0 or drv >= 551:
                chain.append("cuda12")
            chain.extend(["vulkan", "cpu"])
            return chain
        if has_gpu and kind == "vulkan":
            return ["vulkan", "cpu"]
        return ["cpu"]

    # Linux
    if has_vulkan_loader is None:
        vk_ok = bool(
            ctypes.util.find_library("vulkan")
            or Path("/usr/lib/x86_64-linux-gnu/libvulkan.so.1").is_file()
            or Path("/usr/lib/libvulkan.so.1").is_file()
        )
    else:
        vk_ok = bool(has_vulkan_loader)

    if is_arm:
        return ["vulkan", "cpu"] if (has_gpu and vk_ok) else ["cpu"]

    if has_gpu and (kind == "cuda" or vendor == "nvidia"):
        chain = []
        if drv >= 580:
            chain.extend(["cuda13", "cuda12"])
        elif drv >= 570:
            chain.append("cuda12")
        if vk_ok:
            chain.append("vulkan")
        chain.append("cpu")
        return chain
    if has_gpu and kind == "vulkan" and vk_ok:
        return ["vulkan", "cpu"]
    return ["cpu"]


def _find_assets_for_accel(
    assets: List[Dict[str, Any]],
    sys_name: str,
    is_arm: bool,
    accel: str,
) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
    arch_tok = "arm64" if is_arm else "x64"
    low_map = [(a, str(a.get("name") or "").lower()) for a in assets if str(a.get("name") or "").lower().endswith((".zip", ".tar.gz", ".tgz"))]

    if sys_name == "windows":
        if accel == "cuda13" and not is_arm:
            main = next((a for a, n in low_map if "-bin-win-cuda-13." in n and f"-{arch_tok}." in n and not n.startswith("cudart")), None)
            extra = next((a for a, n in low_map if n.startswith("cudart-llama-bin-win-cuda-13.") and f"-{arch_tok}." in n), None)
            return main, extra
        if accel == "cuda12" and not is_arm:
            main = next((a for a, n in low_map if "-bin-win-cuda-12." in n and f"-{arch_tok}." in n and not n.startswith("cudart")), None)
            extra = next((a for a, n in low_map if n.startswith("cudart-llama-bin-win-cuda-12.") and f"-{arch_tok}." in n), None)
            return main, extra
        if accel == "vulkan":
            main = next((a for a, n in low_map if f"-bin-win-vulkan-{arch_tok}." in n), None)
            return main, None
        if accel == "cpu":
            main = next((a for a, n in low_map if f"-bin-win-cpu-{arch_tok}." in n), None)
            return main, None
        return None, None

    if sys_name == "darwin":
        if accel == "metal" and is_arm:
            main = next((a for a, n in low_map if "-bin-macos-arm64." in n), None)
            return main, None
        if accel == "cpu":
            tok = "arm64" if is_arm else "x64"
            main = next((a for a, n in low_map if f"-bin-macos-{tok}." in n), None)
            return main, None
        return None, None

    # Linux
    if accel == "cuda13" and not is_arm:
        main = next((a for a, n in low_map if "-bin-ubuntu-cuda-13." in n and "-x64." in n and not n.startswith("cudart")), None)
        extra = next((a for a, n in low_map if n.startswith("cudart-llama-") and "-bin-ubuntu-cuda-13." in n and "-x64." in n), None)
        return main, extra
    if accel == "cuda12" and not is_arm:
        main = next((a for a, n in low_map if "-bin-ubuntu-cuda-12." in n and "-x64." in n and not n.startswith("cudart")), None)
        extra = next((a for a, n in low_map if n.startswith("cudart-llama-") and "-bin-ubuntu-cuda-12." in n and "-x64." in n), None)
        return main, extra
    if accel == "vulkan":
        main = next((a for a, n in low_map if f"-bin-ubuntu-vulkan-{arch_tok}." in n), None)
        return main, None
    if accel == "cpu":
        main = next(
            (
                a for a, n in low_map
                if f"-bin-ubuntu-{arch_tok}." in n
                and not any(tok in n for tok in ("cuda", "vulkan", "rocm", "sycl", "openvino", "zdnn", "snapdragon"))
            ),
            None,
        )
        return main, None
    return None, None


def select_llama_assets(
    assets: List[Dict[str, Any]],
    hw: Dict[str, Any],
    preferred_accel: Optional[str] = None,
    has_vulkan_loader: Optional[bool] = None,
) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]], str]:
    """Select the primary binary archive (+ optional cudart archive) and accel tag."""
    sys_name, is_arm = _normalize_os_arch(hw)
    chain = [preferred_accel] if preferred_accel else llama_accel_chain(hw, has_vulkan_loader=has_vulkan_loader)
    for accel in chain:
        main, extra = _find_assets_for_accel(assets, sys_name, is_arm, accel)
        if main:
            return main, extra, accel
    return None, None, "cpu"


def _extract_archive(archive_path: Path, dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    dest_resolved = dest.resolve()
    name_low = archive_path.name.lower()

    if name_low.endswith(".zip"):
        with zipfile.ZipFile(archive_path, "r") as zf:
            for info in zf.infolist():
                rel = Path(info.filename)
                if rel.is_absolute() or ".." in rel.parts:
                    continue
                target = dest / rel
                target_res = target.resolve()
                if target_res != dest_resolved and dest_resolved not in target_res.parents:
                    continue
                if info.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                unix_mode = (info.external_attr >> 16) & 0xFFFF
                if os.name != "nt" and stat.S_ISLNK(unix_mode):
                    link_target = zf.read(info).decode("utf-8", errors="strict").strip()
                    if target.exists() or target.is_symlink():
                        target.unlink()
                    os.symlink(link_target, target)
                    continue
                if target.is_symlink():
                    target.unlink()
                with zf.open(info, "r") as src, target.open("wb") as dst:
                    shutil.copyfileobj(src, dst)
                if os.name != "nt" and (unix_mode & 0o777):
                    try:
                        target.chmod(unix_mode & 0o777)
                    except OSError:
                        pass
        return

    with tarfile.open(archive_path, "r:gz") as tf:
        for member in tf.getmembers():
            rel = Path(member.name)
            if rel.is_absolute() or ".." in rel.parts:
                continue
            target = dest / rel
            target_res = target.resolve()
            if target_res != dest_resolved and dest_resolved not in target_res.parents:
                continue
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            if member.issym():
                if os.name != "nt":
                    if target.exists() or target.is_symlink():
                        target.unlink()
                    os.symlink(member.linkname, target)
                continue
            if not member.isreg():
                continue
            src = tf.extractfile(member)
            if src is None:
                continue
            with src, target.open("wb") as dst:
                shutil.copyfileobj(src, dst)
            if os.name != "nt" and member.mode:
                try:
                    target.chmod(member.mode & 0o777)
                except OSError:
                    pass


def find_llama_server_binary(search_dir: Optional[Path] = None) -> Optional[Path]:
    root = search_dir or llama_bin_dir()
    if not root.is_dir():
        return None
    name = "llama-server.exe" if os.name == "nt" else "llama-server"
    direct = root / name
    if direct.is_file():
        return direct
    for hit in sorted(root.rglob(name)):
        if hit.is_file():
            return hit
    return None


def find_llama_shared_library(search_dir: Optional[Path] = None) -> Optional[Path]:
    root = search_dir
    if root is None:
        m = active_manifest()
        if m and m.get("dir"):
            root = Path(m["dir"])
        else:
            root = llama_bin_dir()
    if not root.is_dir():
        return None
    patterns = ("llama.dll",) if os.name == "nt" else ("libllama.so*", "libllama.dylib")
    for pat in patterns:
        hits = sorted(root.glob(pat))
        if hits:
            return hits[0]
        hits = sorted(root.rglob(pat))
        if hits:
            return hits[0]
    return None


def read_manifest() -> Optional[Dict[str, Any]]:
    mp = llama_manifest_path()
    if not mp.is_file():
        return None
    try:
        data = json.loads(mp.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def active_manifest() -> Optional[Dict[str, Any]]:
    data = read_manifest()
    if not data:
        return None
    bin_path = Path(str(data.get("binary") or ""))
    if not bin_path.is_file():
        return None
    return data


def is_available() -> bool:
    return active_manifest() is not None


def detect_cli_flags(binary: Path) -> Dict[str, Any]:
    """Inspect `llama-server --help` to determine supported CLI flag forms."""
    flags = {
        "flash_attn_value": True,
        "no_webui": True,
        "reasoning_format": True,
        "jinja": True,
        "cache_type": True,
        "alias": True,
    }
    try:
        proc = subprocess.run(
            [str(binary), "--help"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=_subprocess_env(binary.parent),
            cwd=str(binary.parent),
            creationflags=_creation_flags(),
            timeout=15,
        )
        help_txt = (proc.stdout or "") + "\n" + (proc.stderr or "")
        if help_txt.strip():
            flags["no_webui"] = "--no-webui" in help_txt
            flags["reasoning_format"] = "--reasoning-format" in help_txt
            flags["jinja"] = "--jinja" in help_txt
            flags["cache_type"] = "--cache-type-k" in help_txt and "--cache-type-v" in help_txt
            flags["alias"] = "--alias" in help_txt
            m_fa = re.search(r"--flash-attn([^\n]*)", help_txt)
            if m_fa:
                tail = m_fa.group(1).lower()
                flags["flash_attn_value"] = any(tok in tail for tok in ("on", "off", "auto", "enable"))
    except Exception:
        pass
    return flags


def parse_list_devices_output(text: str) -> List[Dict[str, Any]]:
    """Parse `llama-server --list-devices` output into device dicts."""
    devices: List[Dict[str, Any]] = []
    seen = set()
    for raw in (text or "").splitlines():
        line = raw.strip()
        if not line or line.lower().startswith("available devices"):
            continue
        m = re.match(r"^([A-Za-z0-9_]+)\s*:\s*(.+?)\s*(?:\(([^)]*)\))?$", line)
        if not m:
            continue
        dev_id = m.group(1).strip()
        name = m.group(2).strip()
        mem_info = (m.group(3) or "").strip()
        if dev_id.lower() in seen:
            continue
        seen.add(dev_id.lower())
        is_cpu = dev_id.lower().startswith("cpu")
        vram_mib = 0
        mm = re.search(r"(\d+)\s*MiB", mem_info, re.IGNORECASE)
        if mm:
            vram_mib = int(mm.group(1))
        devices.append({
            "id": dev_id,
            "name": name,
            "vram_mib": vram_mib,
            "is_gpu": not is_cpu,
        })
    return devices


def build_server_args(
    binary: Path,
    model_path: str,
    port: int,
    ctx: int,
    gpu_layers: int,
    threads: int,
    flash_attn: bool = False,
    kv_type: str = "f16",
    projector_path: Optional[str] = None,
    alias: str = "",
    flags: Optional[Dict[str, Any]] = None,
) -> List[str]:
    cfg = dict(flags or {})
    ngl = 999 if int(gpu_layers) < 0 else int(gpu_layers)
    args = [
        str(binary),
        "--model", str(model_path),
    ]
    if projector_path:
        args.extend(["--mmproj", str(projector_path)])
    args.extend([
        "--ctx-size", str(int(ctx)),
        "--n-gpu-layers", str(ngl),
        "--threads", str(max(1, int(threads))),
        "--host", "127.0.0.1",
        "--port", str(int(port)),
        "--parallel", "1",
    ])
    if cfg.get("jinja", True):
        args.append("--jinja")
    if alias and cfg.get("alias", True):
        args.extend(["--alias", alias])
    if cfg.get("flash_attn_value", True):
        args.extend(["--flash-attn", "on" if flash_attn else "off"])
    elif flash_attn:
        args.append("--flash-attn")
    if kv_type == "q8_0" and flash_attn and cfg.get("cache_type", True):
        args.extend(["--cache-type-k", "q8_0", "--cache-type-v", "q8_0"])
    if cfg.get("no_webui", True):
        args.append("--no-webui")
    if cfg.get("reasoning_format", True):
        args.extend(["--reasoning-format", "none"])
    return args


def cleanup_orphan_llama_servers() -> int:
    """Terminate lingering llama-server processes whose executable lives under server/bin/llama."""
    bin_root = str(llama_bin_dir().resolve()).lower()
    killed = 0
    for proc in psutil.process_iter(["pid", "name", "exe"]):
        try:
            name = (proc.info.get("name") or "").lower()
            exe = (proc.info.get("exe") or "").lower()
            if "llama-server" in name and (bin_root in exe or "bin/llama" in exe.replace("\\", "/")):
                logger.warning(f"Stopping orphaned llama-server process (PID {proc.info['pid']})")
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except Exception:
                    proc.kill()
                killed += 1
        except Exception:
            continue
    return killed


def _stop_all_active_procs() -> None:
    with _ACTIVE_PROCS_LOCK:
        procs = list(_ACTIVE_PROCS)
    for p in procs:
        try:
            p.stop()
        except Exception:
            pass


atexit.register(_stop_all_active_procs)


class LlamaServerProcess:
    """Manages one local `llama-server` subprocess."""

    def __init__(self, args: List[str], bin_dir: Path, port: int, alias: str = ""):
        self.args = args
        self.bin_dir = bin_dir
        self.port = port
        self.alias = alias
        self.base_url = f"http://127.0.0.1:{port}"
        self.proc: Optional[subprocess.Popen] = None
        self._logs: Deque[str] = collections.deque(maxlen=300)
        self._log_lock = threading.Lock()
        self._reader_thread: Optional[threading.Thread] = None

    def _read_logs(self, pipe) -> None:
        try:
            for raw in pipe:
                line = raw.rstrip("\r\n")
                if not line:
                    continue
                with self._log_lock:
                    self._logs.append(line)
                low = line.lower()
                if any(tok in low for tok in ("error", "failed", "out of memory", "unable to allocate", "cudamalloc")):
                    logger.warning(f"[llama-server] {line}")
        except Exception:
            pass

    def recent_logs(self, n: int = 30) -> str:
        with self._log_lock:
            return "\n".join(list(self._logs)[-n:])

    def start(self, startup_timeout: float = 300.0) -> None:
        self.proc = subprocess.Popen(
            self.args,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=_subprocess_env(self.bin_dir),
            cwd=str(self.bin_dir),
            creationflags=_creation_flags(),
        )
        with _ACTIVE_PROCS_LOCK:
            _ACTIVE_PROCS.append(self)
        if self.proc.stdout is not None:
            self._reader_thread = threading.Thread(target=self._read_logs, args=(self.proc.stdout,), daemon=True)
            self._reader_thread.start()

        deadline = time.time() + startup_timeout
        health_url = f"{self.base_url}/health"
        while time.time() < deadline:
            rc = self.proc.poll()
            if rc is not None:
                if self._reader_thread:
                    self._reader_thread.join(timeout=1.0)
                tail = self.recent_logs(20) or f"exit code {rc}"
                self.stop()
                raise RuntimeError(tail)
            try:
                r = requests.get(health_url, timeout=2.0)
                if r.status_code == 200:
                    return
            except requests.RequestException:
                pass
            time.sleep(0.5)

        tail = self.recent_logs(20)
        self.stop()
        raise RuntimeError(f"llama-server startup timed out after {int(startup_timeout)}s\n{tail}".strip())

    def stop(self) -> None:
        with _ACTIVE_PROCS_LOCK:
            if self in _ACTIVE_PROCS:
                _ACTIVE_PROCS.remove(self)
        proc = self.proc
        self.proc = None
        if proc is None:
            return
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=5)
            except Exception:
                try:
                    proc.kill()
                    proc.wait(timeout=2)
                except Exception:
                    pass
        try:
            if proc.stdout:
                proc.stdout.close()
        except Exception:
            pass


class LlamaServerModel:
    """Adapter exposing the llama_cpp.Llama interface backed by a running `LlamaServerProcess`."""

    def __init__(self, proc: LlamaServerProcess):
        self.proc = proc

    def create_chat_completion(self, stream: bool = False, **params):
        payload: Dict[str, Any] = {
            "messages": params.get("messages") or [],
            "stream": bool(stream),
        }
        if self.proc.alias:
            payload["model"] = self.proc.alias
        for key in (
            "temperature",
            "top_p",
            "top_k",
            "min_p",
            "repeat_penalty",
            "presence_penalty",
            "frequency_penalty",
            "repeat_last_n",
            "seed",
            "max_tokens",
            "stop",
        ):
            if key in params and params[key] is not None:
                payload[key] = params[key]

        url = f"{self.proc.base_url}/v1/chat/completions"
        if not stream:
            resp = requests.post(url, json=payload, timeout=(15, 600))
            resp.encoding = "utf-8"
            if resp.status_code != 200:
                raise RuntimeError(_extract_http_error(resp))
            return resp.json()

        resp = requests.post(url, json=payload, stream=True, timeout=(15, 600))
        resp.encoding = "utf-8"
        if resp.status_code != 200:
            err = _extract_http_error(resp)
            resp.close()
            raise RuntimeError(err)

        def _iter_sse():
            try:
                for raw in resp.iter_lines(decode_unicode=False):
                    if not raw:
                        continue
                    if isinstance(raw, (bytes, bytearray)):
                        line = raw.decode("utf-8", errors="replace").strip()
                    else:
                        line = str(raw).strip()
                    if not line.startswith("data:"):
                        continue
                    data_str = line[5:].strip()
                    if data_str == "[DONE]":
                        break
                    try:
                        chunk = json.loads(data_str)
                    except ValueError:
                        continue
                    if isinstance(chunk, dict) and chunk.get("error"):
                        msg = chunk["error"].get("message") if isinstance(chunk["error"], dict) else str(chunk["error"])
                        raise RuntimeError(msg or "llama-server stream error")
                    yield chunk
            finally:
                resp.close()

        return _iter_sse()

    def tokenize(self, data: bytes, add_bos: bool = False, special: bool = False) -> List[int]:
        text = data.decode("utf-8", errors="replace") if isinstance(data, (bytes, bytearray)) else str(data)
        resp = requests.post(
            f"{self.proc.base_url}/tokenize",
            json={"content": text, "add_special": bool(add_bos or special)},
            timeout=10,
        )
        resp.raise_for_status()
        return list(resp.json().get("tokens") or [])

    def close(self) -> None:
        self.proc.stop()


def _extract_http_error(resp: requests.Response) -> str:
    try:
        data = resp.json()
        if isinstance(data, dict):
            err = data.get("error")
            if isinstance(err, dict):
                return str(err.get("message") or data)
            if err:
                return str(err)
    except Exception:
        pass
    raw = getattr(resp, "content", None)
    text = raw.decode("utf-8", errors="replace") if isinstance(raw, (bytes, bytearray)) else (resp.text or "")
    return (text or f"HTTP {resp.status_code}")[:500]


def is_oom_error(text: str) -> bool:
    low = (text or "").lower()
    return any(tok in low for tok in _OOM_HINTS)


def _download_archive(url: str, dest: Path, label: str = "", progress_cb: Optional[Callable[[str], None]] = None) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    for attempt in range(1, 5):
        existing = part.stat().st_size if part.exists() else 0
        headers = {"User-Agent": "SilkloraAI-Local-Hub"}
        if existing > 0:
            headers["Range"] = f"bytes={existing}-"
        try:
            with requests.get(url, headers=headers, stream=True, timeout=(15, 90), allow_redirects=True) as resp:
                if resp.status_code == 416 and part.exists():
                    part.unlink(missing_ok=True)
                    continue
                resp.raise_for_status()
                resuming = bool(existing > 0 and resp.status_code == 206)
                written = existing if resuming else 0
                mode = "ab" if resuming else "wb"
                total = int(resp.headers.get("Content-Length") or 0) + (existing if resuming else 0)
                last_pct = -20
                with open(part, mode) as fh:
                    for chunk in resp.iter_content(chunk_size=256 * 1024):
                        if not chunk:
                            continue
                        fh.write(chunk)
                        written += len(chunk)
                        if progress_cb and total > 2_000_000:
                            pct = int(written * 100 / total)
                            if pct - last_pct >= 20 or pct >= 100:
                                last_pct = pct
                                progress_cb(f"downloading {label or dest.name}: {pct}% ({written // 1048576}/{max(1, total // 1048576)} MB)")
            os.replace(part, dest)
            return
        except (requests.RequestException, OSError) as exc:
            if attempt >= 4:
                raise
            if progress_cb:
                progress_cb(f"download interrupted ({exc}), retrying ({attempt}/4)...")
            time.sleep(min(6, 2 * attempt))


def _fetch_latest_build_release() -> Optional[Dict[str, Any]]:
    resp = requests.get(
        LLAMA_RELEASES_API,
        headers={"User-Agent": "SilkloraAI-Local-Hub", "Accept": "application/vnd.github+json"},
        timeout=20,
    )
    resp.raise_for_status()
    releases = resp.json()
    if not isinstance(releases, list):
        return None
    tagged = [r for r in releases if _TAG_RE.match(str(r.get("tag_name") or ""))]
    tagged.sort(key=lambda r: int(str(r["tag_name"])[1:]), reverse=True)
    return tagged[0] if tagged else None


def verify_binary_and_smoke(
    binary: Path,
    accel: str,
    test_model_path: Optional[Path],
    progress_cb: Optional[Callable[[str], None]] = None,
) -> Tuple[bool, str, List[Dict[str, Any]], Dict[str, Any]]:
    """Verify binary --version, --list-devices, --help flags, and run a real tiny GGUF completion."""
    env = _subprocess_env(binary.parent)
    try:
        ver_proc = subprocess.run(
            [str(binary), "--version"],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            env=env, cwd=str(binary.parent), creationflags=_creation_flags(), timeout=20,
        )
        if ver_proc.returncode != 0:
            err = (ver_proc.stderr or ver_proc.stdout or f"exit {ver_proc.returncode}").strip().splitlines()[-1:]
            return False, f"--version failed: {err[0] if err else ver_proc.returncode}", [], {}
    except Exception as exc:
        return False, f"--version error: {exc}", [], {}

    devices: List[Dict[str, Any]] = []
    try:
        dev_proc = subprocess.run(
            [str(binary), "--list-devices"],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            env=env, cwd=str(binary.parent), creationflags=_creation_flags(), timeout=20,
        )
        devices = parse_list_devices_output((dev_proc.stdout or "") + "\n" + (dev_proc.stderr or ""))
    except Exception:
        devices = []

    if accel in ("cuda13", "cuda12", "vulkan", "metal"):
        gpu_devs = [d for d in devices if d.get("is_gpu")]
        if not gpu_devs:
            return False, f"no {accel} GPU device reported by --list-devices", devices, {}

    flags = detect_cli_flags(binary)

    if test_model_path is None or not test_model_path.is_file():
        return True, "verified via device probe (test model offline)", devices, flags

    port = _pick_free_port()
    ngl = 99 if accel != "cpu" else 0
    args = build_server_args(
        binary=binary,
        model_path=str(test_model_path),
        port=port,
        ctx=256,
        gpu_layers=ngl,
        threads=max(1, min(4, os.cpu_count() or 2)),
        flash_attn=False,
        kv_type="f16",
        alias="smoke-test",
        flags=flags,
    )
    proc = LlamaServerProcess(args, binary.parent, port, alias="smoke-test")
    try:
        proc.start(startup_timeout=60.0)
        resp = requests.post(
            f"{proc.base_url}/completion",
            json={"prompt": "Once upon a time", "n_predict": 4, "temperature": 0.0},
            timeout=30,
        )
        if resp.status_code != 200:
            return False, f"smoke completion HTTP {resp.status_code}", devices, flags
        data = resp.json()
        if not isinstance(data, dict) or ("content" not in data and "choices" not in data):
            return False, "unexpected smoke completion response", devices, flags
        return True, "ok", devices, flags
    except Exception as exc:
        return False, str(exc)[:300], devices, flags
    finally:
        proc.stop()


def ensure_llama_server_sync(
    hw: Optional[Dict[str, Any]] = None,
    force: bool = False,
    allow_integrated_gpu: bool = False,
    test_model_fn: Optional[Callable[[], Optional[Path]]] = None,
    progress_cb: Optional[Callable[[str], None]] = None,
) -> Dict[str, Any]:
    """Ensure a working `llama-server` binary is installed and verified, trying the fallback accel chain."""
    cleanup_orphan_llama_servers()
    machine_hw = hw or hardware.analyze_hardware(fresh_gpu=False)
    gpu = machine_hw.get("gpu") or {}
    gpu_fp = f"{gpu.get('name', '')}|{gpu.get('driver', '')}|{bool(allow_integrated_gpu)}"

    manifest = active_manifest()
    if manifest and not force and manifest.get("gpu_fingerprint") == gpu_fp:
        return {
            "ok": True,
            "already_installed": True,
            "tag": manifest.get("tag", ""),
            "accel": manifest.get("accel", "cpu"),
            "binary": manifest.get("binary", ""),
            "devices": manifest.get("devices") or [],
            "attempts": [],
        }

    attempts: List[Dict[str, str]] = []
    chain = llama_accel_chain(machine_hw)
    try:
        release = _fetch_latest_build_release()
    except Exception as exc:
        if manifest:
            return {
                "ok": True,
                "already_installed": True,
                "tag": manifest.get("tag", ""),
                "accel": manifest.get("accel", "cpu"),
                "binary": manifest.get("binary", ""),
                "devices": manifest.get("devices") or [],
                "attempts": [{"label": "llama-server release check", "result": "skipped", "reason": f"offline reuse ({exc})"}],
            }
        return {"ok": False, "error": f"Could not query llama.cpp releases: {exc}", "attempts": attempts}

    if not release:
        return {"ok": False, "error": "No llama.cpp build release found", "attempts": attempts}

    tag = str(release.get("tag_name") or "")
    assets = release.get("assets") or []
    test_model_path = test_model_fn() if test_model_fn else None

    for accel in chain:
        main_asset, extra_asset, chosen_accel = select_llama_assets(assets, machine_hw, preferred_accel=accel)
        if not main_asset:
            attempts.append({"label": f"llama-server {tag} ({accel})", "result": "skipped", "reason": "no matching release archive"})
            continue

        install_dir = llama_bin_dir() / f"{tag}-{chosen_accel}"
        label = f"llama-server {tag} ({chosen_accel})"
        if progress_cb:
            progress_cb(f"Preparing {label}...")
        try:
            with tempfile.TemporaryDirectory() as tmp_dir:
                for asset in [main_asset] + ([extra_asset] if extra_asset else []):
                    arc_path = Path(tmp_dir) / str(asset["name"])
                    _download_archive(asset["browser_download_url"], arc_path, label=str(asset["name"]), progress_cb=progress_cb)
                    if install_dir.exists() and asset is main_asset:
                        shutil.rmtree(install_dir, ignore_errors=True)
                    _extract_archive(arc_path, install_dir)

            binary = find_llama_server_binary(install_dir)
            if not binary:
                attempts.append({"label": label, "result": "failed", "reason": "llama-server binary missing in archive"})
                shutil.rmtree(install_dir, ignore_errors=True)
                continue
            if os.name != "nt":
                try:
                    binary.chmod(binary.stat().st_mode | 0o111)
                except OSError:
                    pass

            ok, reason, devices, flags = verify_binary_and_smoke(binary, chosen_accel, test_model_path, progress_cb=progress_cb)
            if not ok:
                attempts.append({"label": label, "result": "failed", "reason": reason})
                if progress_cb:
                    progress_cb(f"      {label} failed verification: {reason}")
                shutil.rmtree(install_dir, ignore_errors=True)
                continue

            # Remove older/other install directories so bin/llama stays compact
            if llama_bin_dir().is_dir():
                for child in llama_bin_dir().iterdir():
                    if child.is_dir() and child.resolve() != install_dir.resolve():
                        shutil.rmtree(child, ignore_errors=True)

            manifest_data = {
                "tag": tag,
                "accel": chosen_accel,
                "dir": str(binary.parent),
                "binary": str(binary),
                "installed_at": int(time.time()),
                "devices": devices,
                "flags": flags,
                "gpu_fingerprint": gpu_fp,
                "allow_integrated_gpu": bool(allow_integrated_gpu),
            }
            llama_bin_dir().mkdir(parents=True, exist_ok=True)
            llama_manifest_path().write_text(json.dumps(manifest_data, indent=2), encoding="utf-8")
            attempts.append({"label": label, "result": "ok", "reason": reason if reason != "ok" else ""})
            return {
                "ok": True,
                "already_installed": False,
                "tag": tag,
                "accel": chosen_accel,
                "binary": str(binary),
                "devices": devices,
                "attempts": attempts,
            }
        except Exception as exc:
            attempts.append({"label": label, "result": "failed", "reason": str(exc)[:300]})
            shutil.rmtree(install_dir, ignore_errors=True)

    return {
        "ok": False,
        "error": attempts[-1]["reason"] if attempts else "All llama-server candidates failed",
        "attempts": attempts,
    }
