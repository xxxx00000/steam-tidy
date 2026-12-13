"""Locate local Steam library artwork images (header / capsule) without network calls."""

from __future__ import annotations

from pathlib import Path

_HEADER_CANDIDATES = (
    "{appid}_header.jpg",
    "{appid}_header_schinese.jpg",
    "{appid}_library_capsule.jpg",
    "{appid}_library_600x900.jpg",
)

_SUBDIR_NAMES = (
    "header_schinese.jpg",
    "header.jpg",
    "library_capsule_schinese.jpg",
    "library_capsule.jpg",
    "library_600x900_schinese.jpg",
    "library_600x900.jpg",
    "capsule_616x353.jpg",
)


def find_cover(steam_root: Path, appid: int) -> Path | None:
    """Find the best available local header/capsule image for an appid."""
    cache_dir = steam_root / "appcache" / "librarycache"
    if not cache_dir.is_dir():
        return None

    # 1. Newer Steam nested directory layout: librarycache/<appid>/...
    app_dir = cache_dir / str(appid)
    if app_dir.is_dir():
        for name in _SUBDIR_NAMES:
            p = app_dir / name
            if p.is_file():
                return p
        # Some Steam builds nest under a content hash subfolder.
        try:
            for child in app_dir.iterdir():
                if child.is_dir():
                    for name in _SUBDIR_NAMES:
                        p = child / name
                        if p.is_file():
                            return p
                elif child.is_file() and child.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp"):
                    low = child.name.lower()
                    if "header" in low or "capsule" in low or "600x900" in low:
                        return child
        except OSError:
            pass

    # 2. Classic flat layout: librarycache/<appid>_header.jpg
    for tpl in _HEADER_CANDIDATES:
        p = cache_dir / tpl.format(appid=appid)
        if p.is_file():
            return p

    return None
