"""Steam collection sorting & idempotent prefix formatting engine."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from core.pinyin_util import first_letter, sort_key_pinyin

# Patterns produced by our sorter (matched iteratively from start of name).
_PREFIX_PATTERNS = (
    # e.g. "#A01. ", "A01. ", "#01. ", "01. ", "001. "
    re.compile(r"^#?\s*(?:[A-Z#0]\d{2,3}|\d{2,3})\s*[.\-·]\s+"),
    # e.g. "#[01] ", "[01] ", "[A] ", "[A01] "
    re.compile(r"^#?\s*\[(?:[A-Z#0]?\d{0,3}|[A-Z#0])\]\s+"),
    # e.g. "#A - ", "A - ", "A · ", "S. "
    re.compile(r"^#?\s*[A-Z#0]\s*(?:-|·|\.)\s+"),
    # e.g. "# 置顶名" or "#置顶名"
    re.compile(r"^#\s*"),
)

VALID_SORT_MODES = ("pinyin_asc", "pinyin_desc", "count_desc", "count_asc", "custom")
VALID_PREFIX_STYLES = ("letter_numeric", "numeric", "letter", "none")


@dataclass
class SortPreviewItem:
    id: str
    current_name: str
    clean_name: str
    new_name: str
    count: int
    pinned: bool
    initial: str
    changed: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "current_name": self.current_name,
            "clean_name": self.clean_name,
            "new_name": self.new_name,
            "count": self.count,
            "pinned": self.pinned,
            "initial": self.initial,
            "changed": self.changed,
        }


def strip_sort_prefix(name: str) -> str:
    """Idempotently strip known sort prefixes from a collection name."""
    cur = str(name or "").strip()
    if not cur:
        return ""
    for _ in range(4):
        changed = False
        for pat in _PREFIX_PATTERNS:
            m = pat.match(cur)
            if m:
                rest = cur[m.end():].strip()
                if rest:
                    cur = rest
                    changed = True
                    break
        if not changed:
            break
    return cur


def resolve_clean_name(col: dict[str, Any], saved_clean: dict[str, str] | None = None) -> str:
    """Resolve the clean base name of a collection without sort prefixes."""
    cid = str(col.get("id") or "")
    current = str(col.get("name") or "").strip()
    stripped = strip_sort_prefix(current)
    if saved_clean and cid in saved_clean:
        remembered = str(saved_clean[cid] or "").strip()
        # Only trust remembered clean name if user hasn't manually renamed it
        # to something completely unrelated in Steam.
        if remembered and (
            remembered == stripped
            or remembered == current
            or strip_sort_prefix(remembered) == stripped
        ):
            return remembered
    return stripped or current


def sort_collections(
    items: list[dict[str, Any]],
    *,
    mode: str = "pinyin_asc",
    prefix_style: str = "letter_numeric",
    pinned_ids: set[str] | None = None,
    custom_order: list[str] | None = None,
    saved_clean: dict[str, str] | None = None,
    english_first: bool = False,
) -> list[SortPreviewItem]:
    """Compute sorted collection order and formatted Steam display names.

    Args:
        items: list of dicts with at least {'id', 'name', 'count'}.
        mode: 'pinyin_asc' | 'pinyin_desc' | 'count_desc' | 'count_asc' | 'custom'
        prefix_style: 'letter_numeric' | 'numeric' | 'letter' | 'none'
        pinned_ids: set of collection IDs pinned to the top ('#' group in Steam).
        custom_order: explicit ordered list of collection IDs when mode == 'custom'.
        saved_clean: remembered {id: clean_name} mapping for lossless round-trips.
        english_first: whether English letters sort before Chinese pinyin initials.
    """
    if mode not in VALID_SORT_MODES:
        raise ValueError(f"Unsupported sort mode: {mode}")
    if prefix_style not in VALID_PREFIX_STYLES:
        raise ValueError(f"Unsupported prefix style: {prefix_style}")

    pins = set(pinned_ids or ())
    order_rank = {cid: idx for idx, cid in enumerate(custom_order or [])}

    prepared: list[dict[str, Any]] = []
    for idx, col in enumerate(items):
        cid = str(col.get("id") or "")
        current = str(col.get("name") or "").strip()
        clean = resolve_clean_name(col, saved_clean)
        count = int(col.get("count", len(col.get("appids", []))))
        is_pinned = cid in pins or bool(col.get("pinned", False))
        prepared.append({
            "id": cid,
            "current_name": current,
            "clean_name": clean,
            "count": count,
            "pinned": is_pinned,
            "initial": first_letter(clean),
            "orig_idx": idx,
        })

    def _sort_partition(part: list[dict[str, Any]]) -> list[dict[str, Any]]:
        if mode == "pinyin_asc":
            return sorted(part, key=lambda x: sort_key_pinyin(x["clean_name"], english_first=english_first))
        if mode == "pinyin_desc":
            return sorted(
                part,
                key=lambda x: sort_key_pinyin(x["clean_name"], english_first=english_first),
                reverse=True,
            )
        if mode == "count_desc":
            return sorted(
                part,
                key=lambda x: (-x["count"], sort_key_pinyin(x["clean_name"], english_first=english_first)),
            )
        if mode == "count_asc":
            return sorted(
                part,
                key=lambda x: (x["count"], sort_key_pinyin(x["clean_name"], english_first=english_first)),
            )
        # custom
        return sorted(
            part,
            key=lambda x: (
                order_rank.get(x["id"], 10**9),
                x["orig_idx"],
            ),
        )

    pinned_part = _sort_partition([x for x in prepared if x["pinned"]])
    normal_part = _sort_partition([x for x in prepared if not x["pinned"]])
    ordered = pinned_part + normal_part

    total_normal = len(normal_part)
    total_pinned = len(pinned_part)
    norm_width = 3 if total_normal >= 100 else 2
    pin_width = 3 if total_pinned >= 100 else 2

    # Pre-count per-initial group sizes for letter_numeric style.
    letter_counts: dict[str, int] = {}
    for x in normal_part:
        ini = x["initial"]
        letter_counts[ini] = letter_counts.get(ini, 0) + 1
    letter_seq: dict[str, int] = {}

    pin_idx = 0
    norm_idx = 0
    used_names: set[str] = set()
    result: list[SortPreviewItem] = []

    for x in ordered:
        clean = x["clean_name"]
        ini = x["initial"]
        if prefix_style == "none":
            formatted = clean
        elif x["pinned"]:
            pin_idx += 1
            if prefix_style == "letter":
                formatted = f"# {clean}"
            else:
                formatted = f"#{pin_idx:0{pin_width}d}. {clean}"
        else:
            norm_idx += 1
            if prefix_style == "numeric":
                formatted = f"{norm_idx:0{norm_width}d}. {clean}"
            elif prefix_style == "letter":
                formatted = f"{ini} - {clean}"
            else:  # letter_numeric
                seq = letter_seq.get(ini, 0) + 1
                letter_seq[ini] = seq
                w = 3 if letter_counts.get(ini, 0) >= 100 else 2
                formatted = f"{ini}{seq:0{w}d}. {clean}"

        # Guard against accidental duplicate target names (e.g., two collections
        # whose clean names collided after prefix stripping).
        final_name = formatted
        if final_name.casefold() in used_names:
            suffix = 2
            while f"{final_name} ({suffix})".casefold() in used_names:
                suffix += 1
            final_name = f"{final_name} ({suffix})"
        used_names.add(final_name.casefold())

        result.append(SortPreviewItem(
            id=x["id"],
            current_name=x["current_name"],
            clean_name=clean,
            new_name=final_name,
            count=x["count"],
            pinned=x["pinned"],
            initial=ini,
            changed=(final_name != x["current_name"]),
        ))

    return result
