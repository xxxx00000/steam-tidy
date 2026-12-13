"""Pinyin & sort-key utilities powered by pypinyin (with safe fallback)."""

from __future__ import annotations

import re

try:
    from pypinyin import Style, lazy_pinyin
except Exception:  # pragma: no cover - fallback when pypinyin missing
    lazy_pinyin = None
    Style = None


_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_ASCII_LEAD_RE = re.compile(r"[A-Za-z]")
_DIGIT_LEAD_RE = re.compile(r"[0-9]")


def has_cjk(text: str) -> bool:
    return bool(_CJK_RE.search(text or ""))


def to_pinyin_sortas(text: str) -> str:
    """Convert a game/collection name into an ASCII pinyin sort key.

    Example:
        "艾尔登法环" -> "ai er deng fa huan"
        "生化危机 2 重制版" -> "sheng hua wei ji 2 zhong zhi ban"
        "Cyberpunk 2077" -> "cyberpunk 2077"
    """
    raw = str(text or "").strip()
    if not raw:
        return ""
    if lazy_pinyin is None or not has_cjk(raw):
        return re.sub(r"\s+", " ", raw).strip().lower()
    parts: list[str] = []
    for token in lazy_pinyin(raw, style=Style.NORMAL, errors="default"):
        tok = token.strip().lower()
        if tok:
            parts.append(tok)
    joined = " ".join(parts)
    joined = re.sub(r"\s+", " ", joined).strip()
    return joined


def first_letter(text: str) -> str:
    """Return uppercase A-Z initial letter (Chinese -> Pinyin initial), '#' for digits/symbols."""
    raw = str(text or "").strip()
    if not raw:
        return "#"
    for ch in raw:
        if _ASCII_LEAD_RE.match(ch):
            return ch.upper()
        if _CJK_RE.match(ch):
            if lazy_pinyin is not None:
                py = lazy_pinyin(ch, style=Style.FIRST_LETTER, errors="default")
                if py and py[0] and _ASCII_LEAD_RE.match(py[0][0]):
                    return py[0][0].upper()
            return "#"
        if _DIGIT_LEAD_RE.match(ch):
            return "0"
    return "#"


def sort_key_pinyin(text: str, *, english_first: bool = False) -> tuple:
    """Return a deterministic sort key using Pinyin for Chinese text."""
    raw = str(text or "").strip()
    if not raw:
        return (2, "", "", "")
    initial = first_letter(raw)
    is_cjk_start = False
    for ch in raw:
        if ch.isalnum() or _CJK_RE.match(ch):
            is_cjk_start = bool(_CJK_RE.match(ch))
            break
    if english_first:
        bucket = 1 if is_cjk_start else (0 if initial.isalpha() else 2)
    else:
        bucket = 0 if initial.isalpha() else (1 if initial == "0" else 2)
    return (bucket, initial, to_pinyin_sortas(raw), raw.casefold())
