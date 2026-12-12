"""GitHub release checker for SilkloraAI Local AI Hub."""

import re
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import requests

GITHUB_REPO = "Liedety/SilkloraAI"
GITHUB_RELEASES_API = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
GITHUB_RELEASES_PAGE = f"https://github.com/{GITHUB_REPO}/releases/latest"
CACHE_TTL_SEC = 6 * 60 * 60

_lock = threading.Lock()
_cached: Optional[Dict[str, Any]] = None


def _parse_version(raw: str) -> Tuple[Tuple[int, ...], str]:
    clean = str(raw or "").strip()
    if clean.lower().startswith("v") and len(clean) > 1 and clean[1].isdigit():
        clean = clean[1:]
    main, _, pre = clean.partition("-")
    parts: List[int] = []
    for chunk in main.split("."):
        m = re.match(r"^(\d+)", chunk.strip())
        parts.append(int(m.group(1)) if m else 0)
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts[:4]), pre.strip().lower()


def _compare_prerelease(pre_a: str, pre_b: str) -> int:
    if pre_a == pre_b:
        return 0
    parts_a = pre_a.split(".")
    parts_b = pre_b.split(".")
    for x, y in zip(parts_a, parts_b):
        if x == y:
            continue
        x_num = x.isdigit()
        y_num = y.isdigit()
        if x_num and y_num:
            return 1 if int(x) > int(y) else -1
        if x_num != y_num:
            return -1 if x_num else 1
        return 1 if x > y else -1
    if len(parts_a) == len(parts_b):
        return 0
    return 1 if len(parts_a) > len(parts_b) else -1


def compare_versions(a: str, b: str) -> int:
    """Compare two semantic version tags. Returns >0 if a > b, <0 if a < b, 0 if equal."""
    pa, pre_a = _parse_version(a)
    pb, pre_b = _parse_version(b)
    if pa != pb:
        return 1 if pa > pb else -1
    if not pre_a and pre_b:
        return 1
    if pre_a and not pre_b:
        return -1
    if pre_a != pre_b:
        return _compare_prerelease(pre_a, pre_b)
    return 0


def _pick_asset_url(assets: List[Dict[str, Any]], kind: str) -> str:
    if kind == "server_zip":
        for a in assets:
            if str(a.get("name") or "").lower() == "server.zip":
                return str(a.get("browser_download_url") or "")
        for a in assets:
            name = str(a.get("name") or "").lower()
            if "server" in name and name.endswith(".zip"):
                return str(a.get("browser_download_url") or "")
    elif kind == "apk":
        for a in assets:
            if str(a.get("name") or "").lower() == "silklora-ai.apk":
                return str(a.get("browser_download_url") or "")
        for a in assets:
            if str(a.get("name") or "").lower().endswith(".apk"):
                return str(a.get("browser_download_url") or "")
    return ""


def check_github_release(current_version: str, force: bool = False) -> Dict[str, Any]:
    global _cached
    now = time.time()
    with _lock:
        if not force and _cached and (now - _cached.get("checked_at", 0)) < CACHE_TTL_SEC:
            snap = dict(_cached)
            snap["current_version"] = current_version
            snap["has_update"] = compare_versions(snap.get("latest_version", current_version), current_version) > 0
            return snap

    try:
        res = requests.get(
            GITHUB_RELEASES_API,
            headers={
                "Accept": "application/vnd.github+json",
                "User-Agent": f"SilkloraAI-Local-Hub/{current_version}",
            },
            timeout=10,
        )
        if not res.ok:
            raise RuntimeError(f"HTTP {res.status_code}")
        data = res.json()
        raw_tag = str(data.get("tag_name") or data.get("name") or current_version).strip()
        latest_version = raw_tag[1:] if raw_tag.lower().startswith("v") and len(raw_tag) > 1 and raw_tag[1].isdigit() else raw_tag
        assets = data.get("assets") if isinstance(data.get("assets"), list) else []
        payload: Dict[str, Any] = {
            "current_version": current_version,
            "latest_version": latest_version or current_version,
            "has_update": compare_versions(latest_version or current_version, current_version) > 0,
            "release_url": str(data.get("html_url") or GITHUB_RELEASES_PAGE),
            "release_name": str(data.get("name") or raw_tag or latest_version),
            "notes": str(data.get("body") or "").strip(),
            "published_at": str(data.get("published_at") or ""),
            "server_zip_url": _pick_asset_url(assets, "server_zip"),
            "apk_url": _pick_asset_url(assets, "apk"),
            "checked_at": now,
            "error": "",
        }
        with _lock:
            _cached = dict(payload)
        return payload
    except Exception as e:
        with _lock:
            prev = dict(_cached) if _cached else None
        if prev and not force:
            prev["current_version"] = current_version
            prev["has_update"] = compare_versions(prev.get("latest_version", current_version), current_version) > 0
            return prev
        return {
            "current_version": current_version,
            "latest_version": prev.get("latest_version", current_version) if prev else current_version,
            "has_update": False,
            "release_url": prev.get("release_url", GITHUB_RELEASES_PAGE) if prev else GITHUB_RELEASES_PAGE,
            "release_name": prev.get("release_name", "") if prev else "",
            "notes": prev.get("notes", "") if prev else "",
            "published_at": prev.get("published_at", "") if prev else "",
            "server_zip_url": prev.get("server_zip_url", "") if prev else "",
            "apk_url": prev.get("apk_url", "") if prev else "",
            "checked_at": now,
            "error": str(e),
        }
