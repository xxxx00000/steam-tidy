"""Read per-app playtime and last-played timestamps from Steam localconfig.vdf."""

from __future__ import annotations

from typing import Any

from steam_zh import steamenv, vdftext


def read_playtimes(env: steamenv.SteamEnv) -> dict[int, dict[str, int]]:
    """Return {appid: {'playtime_minutes': int, 'last_played': int}}."""
    out: dict[int, dict[str, int]] = {}
    try:
        data = vdftext.load(env.localconfig)
    except Exception:
        return out
    store = vdftext.get_ci(data, "UserLocalConfigStore", {}) or {}
    software = vdftext.get_ci(store, "Software", {}) or {}
    valve = vdftext.get_ci(software, "Valve", {}) or {}
    steam = vdftext.get_ci(valve, "Steam", {}) or {}
    apps = vdftext.get_ci(steam, "apps", {}) or {}
    if not isinstance(apps, dict):
        return out
    for key, val in apps.items():
        if not str(key).isdigit() or not isinstance(val, dict):
            continue
        appid = int(key)
        pt_raw = vdftext.get_ci(val, "Playtime", 0)
        lp_raw = vdftext.get_ci(val, "LastPlayed", 0)
        try:
            pt = int(pt_raw or 0)
        except (TypeError, ValueError):
            pt = 0
        try:
            lp = int(lp_raw or 0)
        except (TypeError, ValueError):
            lp = 0
        out[appid] = {"playtime_minutes": max(0, pt), "last_played": max(0, lp)}
    return out
