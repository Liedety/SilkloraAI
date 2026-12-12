"""LAN access-key authentication for /v1/* endpoints on non-loopback requests."""

import hmac
import json
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Dict, Mapping

from . import settings as settings_mod
from .paths import DATA_DIR

AUTH_FILE: Path = DATA_DIR / "auth.json"
KEY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
KEY_LENGTH = 12


def normalize_key(raw: str) -> str:
    return "".join(ch for ch in str(raw or "").strip().upper() if ch.isalnum())


def format_key(norm: str) -> str:
    clean = normalize_key(norm)
    if len(clean) == 12:
        return f"{clean[:4]}-{clean[4:8]}-{clean[8:]}"
    return clean


def generate_key() -> str:
    raw = "".join(secrets.choice(KEY_ALPHABET) for _ in range(KEY_LENGTH))
    return format_key(raw)


class AuthManager:
    def __init__(self) -> None:
        self._lock = threading.Lock()

    def _read_or_init_unlocked(self) -> Dict[str, Any]:
        default_enabled = bool(settings_mod.get_all().get("lan_auth_enabled", True))
        if AUTH_FILE.is_file():
            try:
                data = json.loads(AUTH_FILE.read_text(encoding="utf-8"))
                if isinstance(data, dict) and normalize_key(str(data.get("key") or "")):
                    key_fmt = format_key(str(data["key"]))
                    enabled = bool(data.get("enabled", default_enabled))
                    created_at = int(data.get("created_at") or time.time())
                    return {"key": key_fmt, "enabled": enabled, "created_at": created_at}
            except Exception:
                pass
        data = {
            "key": generate_key(),
            "enabled": default_enabled,
            "created_at": int(time.time()),
        }
        self._write_unlocked(data)
        return data

    def _write_unlocked(self, data: Dict[str, Any]) -> None:
        try:
            AUTH_FILE.parent.mkdir(parents=True, exist_ok=True)
            AUTH_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")
        except Exception:
            pass

    def get_state(self) -> Dict[str, Any]:
        with self._lock:
            return dict(self._read_or_init_unlocked())

    def is_enabled(self) -> bool:
        return bool(self.get_state().get("enabled", True))

    def verify(self, candidate: str) -> bool:
        norm_cand = normalize_key(candidate)
        if not norm_cand:
            return False
        with self._lock:
            state = self._read_or_init_unlocked()
            norm_real = normalize_key(state["key"])
            if not norm_real:
                return False
            return hmac.compare_digest(norm_cand.encode("utf-8"), norm_real.encode("utf-8"))

    def reset_key(self) -> Dict[str, Any]:
        with self._lock:
            cur = self._read_or_init_unlocked()
            cur["key"] = generate_key()
            cur["created_at"] = int(time.time())
            self._write_unlocked(cur)
            return dict(cur)

    def set_enabled(self, enabled: bool) -> Dict[str, Any]:
        val = bool(enabled)
        with self._lock:
            cur = self._read_or_init_unlocked()
            cur["enabled"] = val
            self._write_unlocked(cur)
        settings_mod.update({"lan_auth_enabled": val})
        return dict(cur)

    @staticmethod
    def extract_key_from_request(headers: Mapping[str, str], query_params: Mapping[str, str]) -> str:
        auth_hdr = headers.get("authorization") or headers.get("Authorization") or ""
        if auth_hdr:
            parts = auth_hdr.strip().split(None, 1)
            if len(parts) == 2 and parts[0].lower() == "bearer":
                return parts[1].strip()
        x_key = headers.get("x-silklora-key") or headers.get("X-Silklora-Key") or ""
        if x_key.strip():
            return x_key.strip()
        q_key = query_params.get("key") or ""
        if str(q_key).strip():
            return str(q_key).strip()
        return ""

    def build_connect_url(self, primary_ip: str, port: int) -> str:
        st = self.get_state()
        base = f"http://{primary_ip}:{port}/v1"
        if st.get("enabled") and st.get("key"):
            return f"{base}?key={st['key']}"
        return base


auth = AuthManager()
