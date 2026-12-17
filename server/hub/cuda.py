"""Linking and runtime verification of NVIDIA CUDA DLLs shipped as pip packages (no CUDA Toolkit required)."""

import ctypes
import importlib
import os
import shutil
import sys
from pathlib import Path
from typing import List, Tuple

_DLL_PREFIXES = ("cudart64_", "cublas64_", "cublaslt64_")


def site_package_dirs() -> List[Path]:
    dirs = []
    for p in sys.path:
        if ("site-packages" in p or "dist-packages" in p) and Path(p).is_dir():
            dirs.append(Path(p))
    if not dirs:
        fallback = Path(sys.executable).parent / "Lib" / "site-packages"
        if fallback.is_dir():
            dirs.append(fallback)
    return dirs


def _is_windows() -> bool:
    return os.name == "nt"


def _bin_sd_dir() -> Path:
    return Path(__file__).resolve().parent.parent / "bin" / "sd"


def find_runtime_dlls() -> List[Path]:
    found = {}
    for sp in site_package_dirs():
        nvidia = sp / "nvidia"
        if not nvidia.is_dir():
            continue
        for dll in nvidia.glob("**/bin/**/*.dll"):
            if dll.name.lower().startswith(_DLL_PREFIXES):
                found[dll.name] = dll
    sd_dir = _bin_sd_dir()
    if sd_dir.is_dir():
        for dll in sd_dir.rglob("*.dll"):
            low = dll.name.lower()
            if low.startswith(_DLL_PREFIXES) and dll.name not in found and not any(k.lower() == low for k in found):
                found[dll.name] = dll
    return list(found.values())


def link_cuda_dlls(force: bool = False) -> Tuple[bool, str]:
    """Copy CUDA runtime DLLs next to llama_cpp and the interpreter so the wheel can resolve them."""
    dlls = find_runtime_dlls()
    if not dlls:
        return False, "CUDA runtime DLLs not found in site-packages/nvidia"

    targets = []
    for sp in site_package_dirs():
        lib_dir = sp / "llama_cpp" / "lib"
        if lib_dir.is_dir():
            targets.append(lib_dir)
    py_dir = Path(sys.executable).parent
    if py_dir not in targets:
        targets.append(py_dir)

    copied = 0
    for target in targets:
        for dll in dlls:
            dst = target / dll.name
            try:
                if not force and dst.exists() and dst.stat().st_size == dll.stat().st_size:
                    continue
                shutil.copy2(dll, dst)
                copied += 1
            except Exception:
                pass
    return True, f"{len(dlls)} CUDA DLLs available, {copied} copied into {len(targets)} directories"


def register_dll_directories():
    """Make every directory that may hold CUDA or llama DLLs visible to the Windows loader and PATH (winmode=0)."""
    if not _is_windows():
        return
    candidates = []
    for sp in site_package_dirs():
        candidates.append(sp / "llama_cpp" / "lib")
    for sp in site_package_dirs():
        nvidia = sp / "nvidia"
        if nvidia.is_dir():
            for root, _dirs, files in os.walk(nvidia):
                if any(name.lower().endswith(".dll") for name in files):
                    candidates.append(Path(root))
    toolkit = Path(os.environ.get("CUDA_PATH", ""))
    if toolkit.is_dir():
        candidates.append(toolkit / "bin")
        candidates.append(toolkit / "bin" / "x64")
    candidates.append(Path(sys.executable).parent)
    sd_dir = _bin_sd_dir()
    if sd_dir.is_dir():
        candidates.append(sd_dir)

    unique_dirs = []
    seen = set()
    for path in candidates:
        if not path.is_dir():
            continue
        s = str(path)
        key = s.lower()
        if key in seen:
            continue
        seen.add(key)
        unique_dirs.append(s)
        try:
            os.add_dll_directory(s)
        except Exception:
            pass

    if unique_dirs:
        existing = [p for p in os.environ.get("PATH", "").split(os.pathsep) if p and p.lower() not in seen]
        os.environ["PATH"] = os.pathsep.join(unique_dirs + existing)


def init_llama_backends(llama_cpp_mod) -> int:
    """Initialize ggml dynamic backends (for GGML_BACKEND_DL wheels like JamePeng)."""
    try:
        fn_init = getattr(llama_cpp_mod, "llama_backend_init", None)
        if callable(fn_init):
            fn_init()
    except Exception:
        pass
    try:
        ggml_mod = importlib.import_module("llama_cpp._ggml")
    except Exception:
        return 0
    try:
        mod_file = getattr(llama_cpp_mod, "__file__", "") or ""
        lib_dir = (Path(mod_file).resolve().parent / "lib") if mod_file else None
        load_fn = getattr(ggml_mod, "ggml_backend_load_all_from_path", None)
        if callable(load_fn) and lib_dir and lib_dir.is_dir():
            load_fn(ctypes.c_char_p(str(lib_dir).encode("utf-8")))
        count_fn = getattr(ggml_mod, "ggml_backend_reg_count", None)
        if callable(count_fn):
            return int(count_fn())
    except Exception:
        pass
    return 0


def check_cuda_runtime() -> Tuple[bool, int, str]:
    """Verify CUDA runtime DLLs load and enumerate at least one CUDA device."""
    register_dll_directories()
    link_cuda_dlls()

    if _is_windows():
        found_cudarts = [
            p for p in find_runtime_dlls()
            if p.name.lower() in ("cudart64_13.dll", "cudart64_12.dll") and p.is_file()
        ]
        found_cudarts.sort(key=lambda p: 0 if "13" in p.name else 1)
        lib_names = tuple(dict.fromkeys([str(p) for p in found_cudarts] + ["cudart64_13.dll", "cudart64_12.dll"]))
        loader = getattr(ctypes, "WinDLL", ctypes.CDLL)
    else:
        lib_names = ("libcudart.so.13", "libcudart.so.12", "libcudart.so")
        loader = ctypes.CDLL

    for name in lib_names:
        try:
            lib = loader(name)
            fn = getattr(lib, "cudaGetDeviceCount", None)
            if fn is None:
                continue
            fn.argtypes = [ctypes.POINTER(ctypes.c_int)]
            fn.restype = ctypes.c_int
            count = ctypes.c_int(0)
            rc = int(fn(ctypes.byref(count)))
            if rc == 0 and count.value >= 1:
                return True, int(count.value), "ok"
            if rc == 35:
                return False, 0, "CUDA driver version is insufficient for CUDA runtime (cudaError 35)"
            if rc != 0:
                return False, 0, f"CUDA runtime error {rc}"
            return False, 0, "CUDA runtime found 0 devices"
        except Exception:
            continue

    return False, 0, "CUDA runtime DLL could not be loaded"
