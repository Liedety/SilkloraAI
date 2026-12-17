#!/usr/bin/env python3
"""SilkloraAI Local AI Hub: entry point. Normally started through start-server.bat / start-server.sh."""

import argparse
import os
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE_DIR))

DEFAULT_PORT = 8080
PORT_SEARCH_RANGE = 20


def _port_is_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 0 if os.name == "nt" else 1)
        try:
            s.bind(("0.0.0.0", port))
            return True
        except OSError:
            return False


def _protected_pids(psutil_mod) -> set:
    """Never terminate ourselves, our Windows venv launcher parent/ancestors, or child workers."""
    protected = {os.getpid()}
    ppid = os.getppid()
    if ppid > 0:
        protected.add(ppid)
    try:
        me = psutil_mod.Process(os.getpid())
        for anc in me.parents():
            if anc.pid > 0:
                protected.add(anc.pid)
        for child in me.children(recursive=True):
            if child.pid > 0:
                protected.add(child.pid)
    except Exception:
        pass
    return protected


def _stop_previous_instance(port: int, logger) -> None:
    """Terminate an earlier copy of this server that holds the port, PID file, or DLLs."""
    import psutil
    from hub.paths import DATA_DIR

    stopped = False
    base_low = str(BASE_DIR).lower()
    pid_file = DATA_DIR / "server.pid"
    protected = _protected_pids(psutil)
    target_pids = set()

    if pid_file.is_file():
        try:
            pid_val = int(pid_file.read_text(encoding="utf-8").strip())
            if pid_val > 0 and pid_val not in protected:
                target_pids.add(pid_val)
        except Exception:
            pass

    for conn in psutil.net_connections(kind="inet"):
        if conn.laddr.port == port and conn.status == "LISTEN" and conn.pid and conn.pid not in protected:
            target_pids.add(conn.pid)

    for proc in psutil.process_iter(["pid", "cmdline"]):
        try:
            pid = int(proc.info["pid"])
            if pid in protected:
                continue
            cmdline = " ".join(proc.info.get("cmdline") or []).lower()
            if pid in target_pids or (base_low in cmdline and ("server.py" in cmdline or "bootstrap.py" in cmdline)):
                if "server.py" in cmdline or "bootstrap.py" in cmdline:
                    logger.warning(f"Stopping earlier SilkloraAI server instance (PID {pid})")
                    proc.terminate()
                    try:
                        proc.wait(timeout=3)
                    except Exception:
                        proc.kill()
                        proc.wait(timeout=2)
                    stopped = True
        except Exception:
            continue

    if stopped:
        time.sleep(0.3)


def choose_port(preferred: int, logger) -> int:
    if not _port_is_free(preferred):
        try:
            _stop_previous_instance(preferred, logger)
        except Exception:
            pass
    for port in range(preferred, preferred + PORT_SEARCH_RANGE):
        if _port_is_free(port):
            if port != preferred:
                logger.warning(f"Port {preferred} is in use by another program; using {port} instead")
            return port
    return preferred


def main(argv=None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-browser", action="store_true")
    args, _ = parser.parse_known_args(argv)

    from hub.console import disable_quickedit

    disable_quickedit()

    import uvicorn

    from hub import __version__, api, llama_server
    from hub.engine import engine_info
    from hub.log import logger
    from hub.network import local_adapters
    from hub.paths import DATA_DIR

    llama_server.cleanup_orphan_llama_servers()
    logger.info(f"SilkloraAI Local AI Hub {__version__} starting (Python {sys.version.split()[0]})")
    info = engine_info()
    if info["available"]:
        if info.get("engine") == "llama-server":
            logger.info(f"Inference engine: llama-server {info['version']} ({info.get('accel', info['backend'])})")
        else:
            logger.info(f"Inference engine: llama-cpp-python {info['version']} ({'GPU offload available' if info['gpu_offload'] else 'CPU only'})")
    else:
        logger.error(f"Inference engine is not available: {info['error']}")

    port = choose_port(int(os.environ.get("PORT", DEFAULT_PORT)), logger)
    api.port_holder["port"] = port
    primary = local_adapters()[0]["ip"]
    pid_file = DATA_DIR / "server.pid"
    try:
        pid_file.write_text(str(os.getpid()), encoding="utf-8")
    except Exception:
        pass

    print("", flush=True)
    print("  SilkloraAI Local AI Hub is running", flush=True)
    print(f"  Dashboard (this computer): http://127.0.0.1:{port}", flush=True)
    print(f"  Phone address:             http://{primary}:{port}/v1", flush=True)
    print("  Close this window to stop the server.", flush=True)
    print("", flush=True)

    if not args.no_browser and not os.environ.get("SILKLORA_NO_BROWSER"):
        threading.Timer(1.5, lambda: webbrowser.open(f"http://127.0.0.1:{port}")).start()

    try:
        uvicorn.run(api.create_app(), host="0.0.0.0", port=port, log_level="warning")
    finally:
        try:
            if pid_file.is_file() and pid_file.read_text(encoding="utf-8").strip() == str(os.getpid()):
                pid_file.unlink(missing_ok=True)
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
