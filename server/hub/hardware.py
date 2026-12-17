"""Host hardware detection and capability profile.

The profile describes what the machine can run (memory budgets, parameter classes,
quantization class). It never names specific models.
"""

import glob
import json
import os
import platform
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import psutil

from . import settings as settings_mod

GIB = 1024 ** 3

_static_lock = threading.Lock()
_static_cache: Dict[str, Any] = {}
_STATIC_TTL_SEC = 600


def _find_nvidia_smi() -> Optional[str]:
    path = shutil.which("nvidia-smi")
    if path:
        return path
    if os.name == "nt":
        for candidate in (
            r"C:\Windows\System32\nvidia-smi.exe",
            r"C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe",
        ):
            if os.path.exists(candidate):
                return candidate
        driver_store = glob.glob(r"C:\Windows\System32\DriverStore\FileRepository\nv*\nvidia-smi.exe")
        if driver_store:
            driver_store.sort(key=lambda p: os.path.getmtime(p) if os.path.exists(p) else 0, reverse=True)
            return driver_store[0]
    else:
        for candidate in ("/usr/bin/nvidia-smi", "/usr/local/nvidia/bin/nvidia-smi", "/opt/bin/nvidia-smi"):
            if os.path.exists(candidate):
                return candidate
    return None


def _parse_mib(raw: str) -> int:
    if not raw:
        return 0
    match = re.search(r"(\d+(?:\.\d+)?)", raw)
    if not match:
        return 0
    try:
        return int(float(match.group(1))) * 1024 * 1024
    except ValueError:
        return 0


def _query_nvidia() -> Optional[Dict[str, Any]]:
    smi = _find_nvidia_smi()
    if not smi:
        return None
    fields_sets = (
        "name,memory.total,memory.free,compute_cap,driver_version",
        "name,memory.total,memory.free,driver_version",
        "name,memory.total,driver_version",
    )
    for fields in fields_sets:
        try:
            out = subprocess.check_output(
                [smi, f"--query-gpu={fields}", "--format=csv,noheader,nounits"],
                universal_newlines=True,
                timeout=5,
                stderr=subprocess.DEVNULL,
            ).strip()
        except Exception:
            continue
        gpus = []
        field_list = fields.split(",")
        for line in out.splitlines():
            parts = [p.strip() for p in line.split(",")]
            if len(parts) < len(field_list):
                continue
            row = dict(zip(field_list, parts))
            name = row.get("name", "")
            if not name:
                continue
            vram_total = _parse_mib(row.get("memory.total", ""))
            vram_free = _parse_mib(row.get("memory.free", ""))
            if vram_total <= 0 and "nvidia" in name.lower():
                vram_total = 4 * GIB
            if vram_free <= 0 and vram_total > 0:
                vram_free = int(vram_total * 0.88)
            comp = row.get("compute_cap", "")
            if comp and ("n/a" in comp.lower() or "not" in comp.lower()):
                comp = ""
            gpu = {
                "name": name,
                "vram_total": vram_total,
                "vram_free": vram_free,
                "compute_cap": comp,
                "driver": row.get("driver_version", ""),
            }
            if vram_total > 0:
                gpus.append(gpu)
        if gpus:
            return {"gpus": gpus}
    return None


def _estimate_wmi_nvidia_vram(name: str, raw_ram: int = 0) -> int:
    """Estimate NVIDIA VRAM when Win32_VideoController caps AdapterRAM at 4 GiB (uint32)."""
    low = (name or "").lower()
    explicit_gb = re.search(r"(?:\b|_)((?:3|4|6|8|10|11|12|16|20|24|32|48))\s*gb\b", low)
    if explicit_gb:
        return int(explicit_gb.group(1)) * GIB
    if re.search(r"\b(?:4060|5060)\s*ti\s*16(?:g|gb)?\b", low):
        return 16 * GIB
    if "5090" in low:
        return (24 if "laptop" in low else 32) * GIB
    if any(x in low for x in ("4090", "3090")):
        return (16 if ("4090" in low and "laptop" in low) else 24) * GIB
    if any(x in low for x in ("5080", "4080", "5070 ti", "4070 ti super", "3080 16")):
        return (12 if ("laptop" in low and ("4080" in low or "5070 ti" in low)) else 16) * GIB
    if any(x in low for x in ("5070", "4070", "3080 ti", "3080 12")):
        return (8 if ("laptop" in low and ("4070" in low or "5070" in low)) else 12) * GIB
    if "2080 ti" in low or "1080 ti" in low:
        return 11 * GIB
    if "3080" in low:
        return (8 if "laptop" in low else 10) * GIB
    if "3060 ti" in low:
        return 8 * GIB
    if "3060" in low:
        return (6 if "laptop" in low else 12) * GIB
    if any(x in low for x in ("5060 ti", "5060", "4060 ti", "4060", "3070", "2080", "2070", "2060 super", "1080", "1070")):
        return 8 * GIB
    if any(x in low for x in ("2060", "1660", "3050 6", "1060")):
        return 6 * GIB
    return max(int(raw_ram or 0), 4 * GIB)


_DISCRETE_GPU_RE = re.compile(
    r"(?:"
    r"\brx\s*\d{3,4}(?:\s*(?:xt|xtx|gre|m|s))?\b"
    r"|\bradeon\s+pro\s+[vw]\d*\b"
    r"|\bradeon\s+(?:vii|fury)\b"
    r"|\bradeon\s+vega\s+(?:56|64|frontier)\b"
    r"|\binstinct\b"
    r"|\barc(?:\s*\(tm\)|\s*™)?\s*[ab]\d{3}\b"
    r"|\bdata\s+center\s+gpu\b"
    r"|\b(?:geforce|rtx|gtx|quadro|tesla|titan)\b"
    r")",
    re.IGNORECASE,
)

_INTEGRATED_GPU_RE = re.compile(
    r"(?:"
    r"\bradeon(?:\s*\(tm\))?\s*graphics\b"
    r"|\bradeon\s+vega(?:\s*\d+)?\s*graphics\b"
    r"|\bvega\s*\d+\s*graphics\b"
    r"|\buhd\s+graphics\b"
    r"|\bhd\s+graphics\b"
    r"|\biris\b"
    r"|\bintel\(r\)\s*arc\(tm\)\s*graphics\b"
    r"|\bapu\b"
    r"|\bmicrosoft\s+basic\b"
    r"|\bllvmpipe\b"
    r"|\bvirgl\b"
    r")",
    re.IGNORECASE,
)

_VIRTUAL_ADAPTER_RE = re.compile(
    r"(?:microsoft\s+basic|remote\s+desktop|parsec|citrix|virtual\s+display|spacedesk|indirect\s+display|mirror\s+driver)",
    re.IGNORECASE,
)


def classify_gpu_vendor(name: str, pnp_id: str = "") -> str:
    pnp = (pnp_id or "").upper()
    if "VEN_10DE" in pnp:
        return "nvidia"
    if "VEN_1002" in pnp:
        return "amd"
    if "VEN_8086" in pnp:
        return "intel"
    low = (name or "").lower()
    if any(k in low for k in ("nvidia", "geforce", "rtx", "gtx", "quadro", "tesla")):
        return "nvidia"
    if any(k in low for k in ("amd", "radeon", "firepro", "instinct")) or low.startswith("ati "):
        return "amd"
    if any(k in low for k in ("intel", "arc", "uhd graphics", "hd graphics", "iris")):
        return "intel"
    return "other"


def is_integrated_gpu(name: str, vram_total: int = 0, vendor: str = "") -> bool:
    """Return True if the adapter is integrated / software / < 2 GiB VRAM."""
    if 0 < vram_total < 2 * GIB:
        return True
    discrete = bool(_DISCRETE_GPU_RE.search(name or ""))
    if discrete:
        return False
    if _INTEGRATED_GPU_RE.search(name or ""):
        return True
    low = (name or "").lower()
    if vendor in ("amd", "intel") and "graphics" in low and vram_total == 0:
        return True
    return False


def _estimate_gpu_vram(name: str, vendor: str, raw_ram: int = 0) -> int:
    if vendor == "nvidia":
        return _estimate_wmi_nvidia_vram(name, raw_ram)
    low = (name or "").lower()
    explicit_gb = re.search(r"(?:\b|_)((?:3|4|6|8|10|11|12|16|20|24|32|48))\s*gb\b", low)
    if explicit_gb:
        return int(explicit_gb.group(1)) * GIB
    if "7900 xtx" in low:
        return 24 * GIB
    if "7900 xt" in low:
        return 20 * GIB
    if any(x in low for x in ("7900 gre", "7800 xt", "9070", "6950", "6900", "6800", "7600 xt", "a770")):
        return 16 * GIB
    if any(x in low for x in ("7700 xt", "6750", "6700", "b580")):
        return 12 * GIB
    if "b570" in low:
        return 10 * GIB
    if any(x in low for x in ("rx 7600", "rx 6650", "rx 6600", "rx 5700", "rx 590", "rx 580", "a750", "a580")):
        return 8 * GIB
    if any(x in low for x in ("rx 5600", "a380")):
        return 6 * GIB
    if any(x in low for x in ("rx 6500", "rx 6400", "rx 5500", "rx 570", "a310")):
        return 4 * GIB
    return int(raw_ram or 0)


def _detect_windows_gpus() -> List[Dict[str, Any]]:
    """Query Win32_VideoController + 64-bit registry memory size for all physical display adapters."""
    if os.name != "nt":
        return []
    ps_script = (
        "$reg = @{}; "
        "Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' "
        "-ErrorAction SilentlyContinue | ForEach-Object { "
        "if ($_.'DriverDesc' -and $_.'HardwareInformation.qwMemorySize') { "
        "$reg[[string]$_.'DriverDesc'] = [int64]$_.'HardwareInformation.qwMemorySize' } }; "
        "Get-CimInstance Win32_VideoController | ForEach-Object { "
        "[PSCustomObject]@{ Name=$_.Name; AdapterRAM=$_.AdapterRAM; DriverVersion=$_.DriverVersion; "
        "PNPDeviceID=$_.PNPDeviceID; QwMemorySize=$reg[[string]$_.Name] } } | ConvertTo-Json -Compress"
    )
    cmd = ["powershell", "-NoProfile", "-Command", ps_script]
    gpus: List[Dict[str, Any]] = []
    try:
        out = subprocess.check_output(cmd, universal_newlines=True, timeout=6, stderr=subprocess.DEVNULL).strip()
        if not out:
            return []
        data = json.loads(out)
        items = data if isinstance(data, list) else [data]
        for item in items:
            if not isinstance(item, dict):
                continue
            name = str(item.get("Name") or "").strip()
            if not name or _VIRTUAL_ADAPTER_RE.search(name):
                continue
            pnp = str(item.get("PNPDeviceID") or "")
            vendor = classify_gpu_vendor(name, pnp)
            if vendor == "other":
                continue
            raw_ram = int(item.get("AdapterRAM") or 0)
            qw_mem = int(item.get("QwMemorySize") or 0)
            if vendor == "nvidia":
                vram_total = qw_mem if qw_mem >= 2 * GIB else _estimate_wmi_nvidia_vram(name, raw_ram)
            elif qw_mem > 0:
                vram_total = qw_mem
            else:
                vram_total = _estimate_gpu_vram(name, vendor, raw_ram)
            integrated = is_integrated_gpu(name, vram_total, vendor)
            gpus.append({
                "name": name,
                "vendor": vendor,
                "count": 1,
                "vram_total": int(vram_total),
                "vram_free": int(vram_total * 0.88) if vram_total > 0 else 0,
                "integrated": integrated,
                "compute_cap": "",
                "driver": str(item.get("DriverVersion") or ""),
            })
    except Exception:
        pass
    return gpus


def _read_sysfs_int(path: Path) -> int:
    try:
        return int(path.read_text(encoding="utf-8").strip(), 0)
    except Exception:
        return 0


def _detect_linux_gpus() -> List[Dict[str, Any]]:
    """Detect NVIDIA/AMD/Intel GPUs on Linux via sysfs DRM + lspci -nn."""
    if os.name == "nt" or platform.system() == "Darwin":
        return []
    drm_by_slot: Dict[str, Dict[str, Any]] = {}
    drm_root = Path("/sys/class/drm")
    if drm_root.is_dir():
        for dev_dir in sorted(drm_root.glob("card[0-9]*/device")):
            if not dev_dir.is_dir():
                continue
            vendor_hex = ""
            try:
                vendor_hex = (dev_dir / "vendor").read_text(encoding="utf-8").strip().lower()
            except Exception:
                pass
            slot = ""
            try:
                for line in (dev_dir / "uevent").read_text(encoding="utf-8", errors="replace").splitlines():
                    if line.startswith("PCI_SLOT_NAME="):
                        slot = line.split("=", 1)[1].strip().lower()
                        break
            except Exception:
                pass
            vram_tot = _read_sysfs_int(dev_dir / "mem_info_vram_total") or _read_sysfs_int(dev_dir / "lmem_total")
            vram_used = _read_sysfs_int(dev_dir / "mem_info_vram_used")
            key = slot or dev_dir.parent.name
            drm_by_slot[key] = {
                "vendor_hex": vendor_hex,
                "vram_total": vram_tot,
                "vram_used": vram_used,
            }

    gpus: List[Dict[str, Any]] = []
    lspci_out = ""
    if shutil.which("lspci"):
        try:
            lspci_out = subprocess.check_output(
                ["lspci", "-nn"], universal_newlines=True, timeout=5, stderr=subprocess.DEVNULL
            )
        except Exception:
            lspci_out = ""

    pci_re = re.compile(
        r"^([0-9a-fA-F:.]+)\s+(?:VGA compatible controller|3D controller|Display controller)[^:]*:\s*(.+?)\s*\[([0-9a-fA-F]{4}):[0-9a-fA-F]{4}\]",
        re.MULTILINE,
    )
    matched_slots = set()
    for match in pci_re.finditer(lspci_out):
        slot_short = match.group(1).lower()
        raw_name = match.group(2).strip()
        ven_id = match.group(3).lower()
        vendor = {"10de": "nvidia", "1002": "amd", "8086": "intel"}.get(ven_id) or classify_gpu_vendor(raw_name)
        if vendor == "other":
            continue
        drm_info: Dict[str, Any] = {}
        for slot_full, info in drm_by_slot.items():
            if slot_full.endswith(slot_short):
                drm_info = info
                matched_slots.add(slot_full)
                break
        vram_tot = int(drm_info.get("vram_total") or 0)
        if vram_tot <= 0:
            vram_tot = _estimate_gpu_vram(raw_name, vendor, 0)
        vram_used = int(drm_info.get("vram_used") or 0)
        vram_free = max(0, vram_tot - vram_used) if vram_used > 0 and vram_tot >= vram_used else (int(vram_tot * 0.88) if vram_tot > 0 else 0)
        gpus.append({
            "name": raw_name,
            "vendor": vendor,
            "count": 1,
            "vram_total": vram_tot,
            "vram_free": vram_free,
            "integrated": is_integrated_gpu(raw_name, vram_tot, vendor),
            "compute_cap": "",
            "driver": "",
        })

    if not gpus:
        for slot_full, info in drm_by_slot.items():
            if slot_full in matched_slots:
                continue
            vh = info.get("vendor_hex", "")
            vendor = {"0x10de": "nvidia", "0x1002": "amd", "0x8086": "intel"}.get(vh, "other")
            if vendor == "other":
                continue
            vram_tot = int(info.get("vram_total") or 0)
            vram_used = int(info.get("vram_used") or 0)
            vram_free = max(0, vram_tot - vram_used) if vram_used > 0 and vram_tot >= vram_used else (int(vram_tot * 0.88) if vram_tot > 0 else 0)
            name = f"{vendor.upper()} GPU ({slot_full})"
            gpus.append({
                "name": name,
                "vendor": vendor,
                "count": 1,
                "vram_total": vram_tot,
                "vram_free": vram_free,
                "integrated": vram_tot < 2 * GIB,
                "compute_cap": "",
                "driver": "",
            })
    return gpus


def _detect_windows_wmi_nvidia() -> Optional[Dict[str, Any]]:
    """Fallback when nvidia-smi is not in PATH or blocked on Windows."""
    for item in _detect_windows_gpus():
        if item.get("vendor") == "nvidia":
            return {
                "name": item["name"],
                "count": 1,
                "vram_total": item["vram_total"],
                "vram_free": item["vram_free"],
                "compute_cap": "",
                "driver": item.get("driver", ""),
            }
    return None


def detect_nvidia() -> Optional[Dict[str, Any]]:
    """Return a summary of the NVIDIA GPUs (memory is summed across devices)."""
    data = _query_nvidia()
    if not data:
        return _detect_windows_wmi_nvidia()
    gpus = data["gpus"]
    best = max(gpus, key=lambda g: g["vram_total"])
    return {
        "name": best["name"] + (f" x{len(gpus)}" if len(gpus) > 1 else ""),
        "count": len(gpus),
        "vram_total": sum(g["vram_total"] for g in gpus),
        "vram_free": sum(g["vram_free"] for g in gpus),
        "compute_cap": best["compute_cap"],
        "driver": best["driver"],
    }


def detect_gpus(nvidia_summary: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
    """Return all detected GPUs with vendor and integrated flags."""
    gpus: List[Dict[str, Any]] = []
    if os.name == "nt":
        raw_list = _detect_windows_gpus()
    elif platform.system() == "Darwin":
        raw_list = []
    else:
        raw_list = _detect_linux_gpus()

    if nvidia_summary:
        gpus.append({
            "name": nvidia_summary["name"],
            "vendor": "nvidia",
            "vram_total": nvidia_summary["vram_total"],
            "vram_free": nvidia_summary["vram_free"],
            "integrated": False,
            "driver": nvidia_summary.get("driver", ""),
            "compute_cap": nvidia_summary.get("compute_cap", ""),
        })
        for item in raw_list:
            if item.get("vendor") != "nvidia":
                gpus.append(item)
    else:
        gpus.extend(raw_list)

    if _is_apple_silicon() and not any(g.get("vendor") == "apple" for g in gpus):
        mem = psutil.virtual_memory()
        usable = int(mem.total * 0.66)
        gpus.append({
            "name": "Apple Silicon (unified memory)",
            "vendor": "apple",
            "vram_total": usable,
            "vram_free": min(usable, int(mem.available * 0.85)),
            "integrated": False,
            "driver": "",
            "compute_cap": "",
        })
    return gpus


def _is_apple_silicon() -> bool:
    return platform.system() == "Darwin" and platform.machine() == "arm64"


def analyze_hardware(fresh_gpu: bool = True) -> Dict[str, Any]:
    with _static_lock:
        now = time.time()
        if "static" not in _static_cache or now - _static_cache.get("at", 0) > _STATIC_TTL_SEC:
            nv = detect_nvidia()
            _static_cache["static"] = {
                "cpu_name": platform.processor() or platform.machine(),
                "cores": psutil.cpu_count(logical=False) or 4,
                "threads": psutil.cpu_count(logical=True) or 8,
                "arch": platform.machine(),
                "nvidia": nv,
                "gpus": detect_gpus(nv),
            }
            _static_cache["at"] = now
        static = dict(_static_cache["static"])

    nvidia = static["nvidia"]
    gpus = list(static.get("gpus") or [])
    if nvidia and fresh_gpu:
        live = detect_nvidia()
        if live:
            nvidia = live
            gpus = [{
                "name": live["name"],
                "vendor": "nvidia",
                "vram_total": live["vram_total"],
                "vram_free": live["vram_free"],
                "integrated": False,
                "driver": live.get("driver", ""),
                "compute_cap": live.get("compute_cap", ""),
            }] + [g for g in gpus if g.get("vendor") != "nvidia"]
            with _static_lock:
                if "static" in _static_cache:
                    _static_cache["static"]["nvidia"] = live
                    _static_cache["static"]["gpus"] = list(gpus)

    allow_igpu = bool(settings_mod.get_all().get("allow_integrated_gpu"))
    mem = psutil.virtual_memory()
    gpu = {
        "has_gpu": False,
        "kind": "none",
        "vendor": "other",
        "integrated": False,
        "name": "",
        "count": 0,
        "vram_total": 0,
        "vram_free": 0,
        "compute_cap": "",
        "driver": "",
    }
    if nvidia:
        gpu.update(nvidia)
        gpu["has_gpu"] = True
        gpu["kind"] = "cuda"
        gpu["vendor"] = "nvidia"
        gpu["integrated"] = False
    elif _is_apple_silicon():
        usable = int(mem.total * 0.66)
        gpu.update(
            has_gpu=True,
            kind="metal",
            vendor="apple",
            integrated=False,
            name="Apple Silicon (unified memory)",
            count=1,
            vram_total=usable,
            vram_free=min(usable, int(mem.available * 0.85)),
        )
    else:
        vk_candidates = [g for g in gpus if g.get("vendor") in ("amd", "intel")]
        discrete = [g for g in vk_candidates if not g.get("integrated")]
        chosen = None
        if discrete:
            chosen = max(discrete, key=lambda g: g.get("vram_total") or 0)
        elif allow_igpu and vk_candidates:
            chosen = max(vk_candidates, key=lambda g: g.get("vram_total") or 0)
        if chosen:
            vram_tot = int(chosen.get("vram_total") or 0)
            vram_free = int(chosen.get("vram_free") or 0)
            if chosen.get("integrated") and vram_tot < 2 * GIB and mem.total >= 6 * GIB:
                vram_tot = min(int(mem.total * 0.40), 6 * GIB)
                vram_free = min(vram_tot, int(mem.available * 0.65))
            gpu.update(
                has_gpu=True,
                kind="vulkan",
                vendor=chosen.get("vendor", "other"),
                integrated=bool(chosen.get("integrated")),
                name=chosen.get("name", ""),
                count=1,
                vram_total=vram_tot,
                vram_free=vram_free,
                compute_cap="",
                driver=chosen.get("driver", ""),
            )

    return {
        "os": f"{platform.system()} {platform.release()}",
        "python": platform.python_version(),
        "ram_total": mem.total,
        "ram_available": mem.available,
        "cpu": {
            "name": static["cpu_name"],
            "cores": static["cores"],
            "threads": static["threads"],
            "arch": static["arch"],
        },
        "gpu": gpu,
        "gpus": gpus,
    }


def memory_budgets(hw: Dict[str, Any], ignore_active_load: bool = True) -> Dict[str, int]:
    """Bytes that can safely be used for model weights plus KV cache.

    When ignore_active_load is True (the default for hardware profiling, catalog fit badges,
    and replacement model load planning), capacity is derived from total VRAM as well as free VRAM
    so an already-loaded Silklora model never makes the GPU appear unavailable.
    """
    gpu = hw["gpu"]
    gpu_budget = 0
    if gpu["has_gpu"] and gpu["vram_total"] >= 2 * GIB:
        free_based = max(0, int(gpu["vram_free"] * 0.92) - int(0.6 * GIB))
        if ignore_active_load:
            total_based = max(0, int(gpu["vram_total"] * 0.90) - int(0.6 * GIB))
            gpu_budget = max(free_based, total_based)
        else:
            gpu_budget = free_based
    ram_free = max(int(hw["ram_available"] * 0.85) - int(1.0 * GIB), 0)
    if ignore_active_load and hw.get("ram_total", 0) > 0:
        ram_cap = max(int(hw["ram_total"] * 0.65) - int(1.0 * GIB), 0)
        ram_budget = max(ram_free, ram_cap)
    else:
        ram_budget = ram_free
    if gpu["kind"] == "metal":
        ram_budget = 0
    return {"gpu": gpu_budget, "ram": ram_budget}


def build_profile(hw: Dict[str, Any]) -> Dict[str, Any]:
    """Describe what this machine can run, in hardware terms only."""
    budgets = memory_budgets(hw)
    gpu_gb = budgets["gpu"] / GIB
    ram_gb = budgets["ram"] / GIB

    if gpu_gb >= 20:
        tier = "ultra"
    elif gpu_gb >= 10:
        tier = "high"
    elif gpu_gb >= 6:
        tier = "mid"
    elif gpu_gb >= 2.5:
        tier = "low"
    else:
        tier = "cpu"

    if gpu_gb >= 2.5:
        mode = "gpu"
        reference_gb = gpu_gb
        target_ctx = 16384 if gpu_gb >= 8 else 8192
    else:
        mode = "cpu"
        reference_gb = min(ram_gb * 0.6, 6.0)
        target_ctx = 8192

    # About 0.6 GB of weights per billion parameters at 4-bit quantization, plus cache headroom.
    comfortable_params_b = max(1.0, round((reference_gb - 1.5) / 0.6, 1))
    stretch_gb = gpu_gb + ram_gb * 0.7 if mode == "gpu" else ram_gb
    stretch_params_b = max(comfortable_params_b, round((stretch_gb - 1.5) / 0.6, 1))

    quant = "Q5_K_M" if mode == "gpu" and gpu_gb >= 14 else "Q4_K_M"

    return {
        "tier": tier,
        "mode": mode,
        "gpu_budget_gb": round(gpu_gb, 1),
        "ram_budget_gb": round(ram_gb, 1),
        "comfortable_params_b": comfortable_params_b,
        "stretch_params_b": stretch_params_b,
        "quant": quant,
        "target_ctx": target_ctx,
        "budgets_bytes": budgets,
    }
