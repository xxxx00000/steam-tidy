"""Multi-scheme Steam collection builders (genre, studio, playstate) & deduplicator."""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from typing import Any

from core.pinyin_util import has_cjk, sort_key_pinyin


# Curated Chinese names for well-known game publishers & developers.
# Keys are lowercased canonical strings after stripping corporate suffixes.
STUDIO_ZH_MAP: dict[str, str] = {
    "valve": "V社 (Valve)",
    "ubisoft": "育碧 (Ubisoft)",
    "ubisoft entertainment": "育碧 (Ubisoft)",
    "ubisoft montreal": "育碧 (Ubisoft)",
    "ubisoft quebec": "育碧 (Ubisoft)",
    "ubisoft paris": "育碧 (Ubisoft)",
    "capcom": "卡普空 (Capcom)",
    "sega": "世嘉 (SEGA)",
    "sega of america": "世嘉 (SEGA)",
    "bandai namco": "万代南梦宫",
    "bandai namco entertainment": "万代南梦宫",
    "bandai namco studios": "万代南梦宫",
    "namco bandai": "万代南梦宫",
    "square enix": "史克威尔艾尼克斯 (SE)",
    "koei tecmo": "光荣特库摩",
    "tecmo koei": "光荣特库摩",
    "electronic arts": "EA 艺电",
    "ea": "EA 艺电",
    "ea sports": "EA 艺电",
    "respawn": "重生工作室 (Respawn)",
    "bioware": "BioWare",
    "dice": "DICE",
    "bethesda softworks": "贝塞斯达 (B社)",
    "bethesda game studios": "贝塞斯达 (B社)",
    "zenimax": "贝塞斯达 (B社)",
    "id software": "id Software",
    "arkane": "Arkane 工作室",
    "arkane lyon": "Arkane 工作室",
    "machinegames": "MachineGames",
    "rockstar games": "R星 (Rockstar)",
    "rockstar north": "R星 (Rockstar)",
    "cd projekt red": "CDPR",
    "cd projekt": "CDPR",
    "fromsoftware": "FromSoftware (FS社)",
    "from software": "FromSoftware (FS社)",
    "konami": "科乐美 (Konami)",
    "konami digital": "科乐美 (Konami)",
    "sony": "索尼互动娱乐",
    "sony interactive": "索尼互动娱乐",
    "playstation": "索尼互动娱乐",
    "playstation publishing": "索尼互动娱乐",
    "naughty dog": "顽皮狗",
    "santa monica": "圣莫尼卡工作室",
    "insomniac games": "失眠组 (Insomniac)",
    "sucker punch": "Sucker Punch",
    "guerrilla": "游骑兵 (Guerrilla)",
    "xbox game studios": "微软 Xbox",
    "microsoft": "微软 Xbox",
    "microsoft game": "微软 Xbox",
    "obsidian": "黑曜石工作室",
    "2k": "2K Games",
    "2k games": "2K Games",
    "firaxis": "Firaxis",
    "gearbox": "Gearbox",
    "take-two": "Take-Two",
    "activision": "动视 (Activision)",
    "blizzard": "暴雪",
    "atlus": "阿特拉斯 (Atlus)",
    "larian": "拉瑞安工作室",
    "remedy": "绿美迪 (Remedy)",
    "paradox": "P社 (Paradox)",
    "paradox development": "P社 (Paradox)",
    "devolver digital": "D社 (Devolver)",
    "focus": "浮世互动 (Focus)",
    "focus home": "浮世互动 (Focus)",
    "annapurna": "安纳布尔纳互动",
    "klei": "科雷娱乐 (Klei)",
    "game science": "游戏科学",
    "mihoyo": "米哈游",
    "hoyoverse": "米哈游",
    "softstar": "大宇软星",
    "aurogon": "上海烛龙",
    "pathea": "帕斯亚科技",
    "team cherry": "Team Cherry",
    "supergiant": "Supergiant",
    "kojima productions": "小岛工作室",
    "io interactive": "IO Interactive",
    "techland": "Techland",
    "thq nordic": "THQ Nordic",
    "deep silver": "Deep Silver",
    "505 games": "505 Games",
    "warner bros": "华纳兄弟",
    "wb games": "华纳兄弟",
    "nintendo": "任天堂",
    "nihon falcom": "Falcom (法老控)",
    "falcom": "Falcom (法老控)",
    "spike chunsoft": "Spike Chunsoft",
    "nis america": "日本一 (NIS)",
    "nippon ichi": "日本一 (NIS)",
    "arc system works": "亚克系统",
    "snk": "SNK",
    "kalypso": "Kalypso Media",
    "tinybuild": "tinyBuild",
    "hooded horse": "Hooded Horse",
    "coffee stain": "Coffee Stain",
    "ghost ship": "Ghost Ship",
    "team17": "Team17",
    "rebellion": "Rebellion",
    "re-logic": "Re-Logic",
    "concernedape": "ConcernedApe",
    "pocketpair": "Pocketpair",
    "miroslav": "Miroslav",
    "studio wildcard": "Studio Wildcard",
    "hello games": "Hello Games",
    "crytek": "Crytek",
    "io": "IO Interactive",
    "bungie": "Bungie",
    "riot games": "拳头游戏",
    "tencent": "腾讯游戏",
    "netease": "网易游戏",
    "bilibili": "哔哩哔哩游戏",
    "gamera games": "Gamera Games",
    "indienova": "indienova",
    "lightning games": "Lightning Games",
    "pixmain": "Pixmain",
    "thermite games": "热脉游戏",
    "spiral up": "Spiral Up Games",
}

_CORP_SUFFIX_RE = re.compile(
    r"[\s,]*(?:"
    r"co\.?\s*,?\s*ltd\.?|inc\.?|llc\.?|ltd\.?|corp\.?|corporation|"
    r"gmbh|s\.a\.|s\.r\.l\.|k\.k\.|ab|oy|plc|pte\.?\s*ltd\.?|"
    r"interactive\s+entertainment|digital\s+entertainment|"
    r"entertainment|publishing|interactive|games|studios?|software"
    r")\.?$",
    re.IGNORECASE,
)


def normalize_studio_name(raw: str) -> str:
    """Normalize a developer/publisher string into a clean Chinese-first studio name."""
    s = str(raw or "").strip()
    if not s:
        return ""
    s = re.sub(r"\s+", " ", s).strip()
    low = s.lower()
    if low in STUDIO_ZH_MAP:
        return STUDIO_ZH_MAP[low]

    # Try stripping corporate suffixes iteratively and matching curated map.
    cur = s
    for _ in range(3):
        nxt = _CORP_SUFFIX_RE.sub("", cur).strip(" ,.-")
        if not nxt or nxt == cur:
            break
        cur = nxt
        if cur.lower() in STUDIO_ZH_MAP:
            return STUDIO_ZH_MAP[cur.lower()]

    # Substring brand merges for regional branches (e.g. "Ubisoft Chengdu")
    for prefix, zh in (
        ("ubisoft", "育碧 (Ubisoft)"),
        ("capcom", "卡普空 (Capcom)"),
        ("bandai namco", "万代南梦宫"),
        ("square enix", "史克威尔艾尼克斯 (SE)"),
        ("koei tecmo", "光荣特库摩"),
        ("bethesda", "贝塞斯达 (B社)"),
        ("rockstar", "R星 (Rockstar)"),
        ("sega", "世嘉 (SEGA)"),
        ("electronic arts", "EA 艺电"),
        ("playstation", "索尼互动娱乐"),
        ("sony interactive", "索尼互动娱乐"),
        ("xbox game", "微软 Xbox"),
        ("warner bros", "华纳兄弟"),
        ("paradox", "P社 (Paradox)"),
        ("devolver", "D社 (Devolver)"),
        ("klei", "科雷娱乐 (Klei)"),
        ("fromsoftware", "FromSoftware (FS社)"),
        ("konami", "科乐美 (Konami)"),
        ("cd projekt", "CDPR"),
    ):
        if low.startswith(prefix + " ") or low == prefix:
            return zh

    # Strip only legal tail (Co., Ltd., Inc., LLC) for clean display of unmapped studios.
    clean_legal = re.sub(
        r"[\s,]*(?:co\.?\s*,?\s*ltd\.?|inc\.?|llc\.?|ltd\.?|corp\.?|corporation|gmbh|pte\.?\s*ltd\.?)\.?$",
        "",
        s,
        flags=re.IGNORECASE,
    ).strip(" ,.")
    return clean_legal or s


def _game_brief(g: dict[str, Any]) -> dict[str, Any]:
    return {
        "appid": int(g["appid"]),
        "display_name": str(g.get("effective_name") or g.get("zh_name") or g.get("name") or f"App {g['appid']}"),
        "zh_name": str(g.get("zh_name") or ""),
        "original_name": str(g.get("original_name") or g.get("name") or ""),
    }


def _collect_game_facets(g: dict[str, Any], source: str) -> tuple[list[str], list[str]]:
    genres = [str(x).strip() for x in (g.get("genres") or []) if str(x).strip()]
    tags = [str(x).strip() for x in (g.get("tags") or []) if str(x).strip()]
    if source == "genres":
        return genres, []
    if source == "tags":
        return [], tags
    return genres, tags


def build_genre_scheme(
    games: list[dict[str, Any]],
    *,
    selected_types: list[str] | None = None,
    source: str = "both",
    exclusive_primary: bool = False,
    min_count: int = 1,
) -> dict[str, Any]:
    """Build genre/tag-based collection previews and facet list.

    - When ``selected_types`` is provided and non-empty, builds collections for
      only those chosen types (great for "pick one type -> 1 collection").
    - When ``selected_types`` is empty and ``exclusive_primary=True``, assigns every
      game to its single primary Chinese official genre (fallback to first CJK tag).
    """
    genre_counts: Counter[str] = Counter()
    tag_counts: Counter[str] = Counter()
    game_genres: list[list[str]] = []
    game_tags: list[list[str]] = []
    game_all_ordered: list[list[str]] = []

    for g in games:
        gs, ts = _collect_game_facets(g, source)
        # Deduplicate per game while preserving order.
        gs_uniq = list(dict.fromkeys(gs))
        ts_uniq = list(dict.fromkeys(ts))
        combined = list(dict.fromkeys([*gs_uniq, *ts_uniq]))
        game_genres.append(gs_uniq)
        game_tags.append(ts_uniq)
        game_all_ordered.append(combined)
        for x in gs_uniq:
            genre_counts[x] += 1
        for x in ts_uniq:
            if x not in gs_uniq:
                tag_counts[x] += 1

    # Merge available facets (official genres first or sorted by CJK + count desc)
    combined_counts: dict[str, tuple[str, int]] = {}
    for name, cnt in genre_counts.items():
        combined_counts[name] = ("genre", cnt)
    for name, cnt in tag_counts.items():
        if name not in combined_counts:
            combined_counts[name] = ("tag", cnt)

    sel_set = {str(x).strip() for x in (selected_types or []) if str(x).strip()}
    facets = [
        {
            "name": name,
            "kind": kind,
            "count": cnt,
            "selected": name in sel_set,
        }
        for name, (kind, cnt) in combined_counts.items()
        if cnt >= min_count or name in sel_set
    ]
    facets.sort(
        key=lambda f: (
            0 if has_cjk(f["name"]) else 1,
            0 if f["kind"] == "genre" else 1,
            -f["count"],
            sort_key_pinyin(f["name"]),
        )
    )

    buckets: dict[str, list[dict[str, Any]]] = defaultdict(list)
    if sel_set:
        selected_order = [x for x in (selected_types or []) if str(x).strip()]
        for idx, g in enumerate(games):
            g_facets = game_all_ordered[idx]
            g_set = set(g_facets)
            if exclusive_primary:
                for target in selected_order:
                    if target in g_set:
                        buckets[target].append(g)
                        break
            else:
                for target in selected_order:
                    if target in g_set:
                        buckets[target].append(g)
    elif exclusive_primary:
        for idx, g in enumerate(games):
            gs_uniq = game_genres[idx]
            ts_uniq = game_tags[idx]
            primary = ""
            for cand in gs_uniq:
                if has_cjk(cand):
                    primary = cand
                    break
            if not primary and gs_uniq:
                primary = gs_uniq[0]
            if not primary:
                for cand in ts_uniq:
                    if has_cjk(cand):
                        primary = cand
                        break
            if not primary and ts_uniq:
                primary = ts_uniq[0]
            buckets[primary or "其他游戏"].append(g)

    groups = _finalize_groups(
        buckets,
        key_prefix="genre",
        reason="按游戏类型分类",
    )
    return {
        "scheme": "genre",
        "groups": groups,
        "available_facets": facets,
        "stats": {
            "total_games": len(games),
            "group_count": len(groups),
            "covered_games": len({aid for grp in groups for aid in grp["appids"]}),
            "needs_zh_count": sum(1 for grp in groups if grp["needs_zh"]),
        },
    }


def build_studio_scheme(
    games: list[dict[str, Any]],
    *,
    role: str = "publisher",
    selected_studios: list[str] | None = None,
    min_count: int = 2,
    exclusive_primary: bool = True,
) -> dict[str, Any]:
    """Group games by normalized Chinese-first publisher or developer name."""
    counts: Counter[str] = Counter()
    per_game_studios: list[list[str]] = []

    for g in games:
        if role == "developer":
            raw_list = g.get("developers") or []
        elif role == "both":
            raw_list = [*(g.get("developers") or []), *(g.get("publishers") or [])]
        else:
            raw_list = g.get("publishers") or g.get("developers") or []
        normed = list(dict.fromkeys(
            normalize_studio_name(x) for x in raw_list if normalize_studio_name(x)
        ))
        per_game_studios.append(normed)
        for st in normed:
            counts[st] += 1

    sel_set = {str(x).strip() for x in (selected_studios or []) if str(x).strip()}
    facets = [
        {
            "name": name,
            "kind": role,
            "count": cnt,
            "selected": name in sel_set,
            "has_zh": has_cjk(name),
        }
        for name, cnt in counts.items()
        if cnt >= 1
    ]
    facets.sort(key=lambda f: (-f["count"], sort_key_pinyin(f["name"])))

    buckets: dict[str, list[dict[str, Any]]] = defaultdict(list)
    if sel_set:
        selected_order = [x for x in (selected_studios or []) if str(x).strip()]
        for idx, g in enumerate(games):
            st_set = set(per_game_studios[idx])
            if exclusive_primary:
                for target in selected_order:
                    if target in st_set:
                        buckets[target].append(g)
                        break
            else:
                for target in selected_order:
                    if target in st_set:
                        buckets[target].append(g)
    else:
        for idx, g in enumerate(games):
            sts = [s for s in per_game_studios[idx] if counts[s] >= min_count]
            if not sts:
                continue
            if exclusive_primary:
                # Prefer the studio with more games in the user's library (more cohesive folder).
                best = sorted(sts, key=lambda s: (-counts[s], sort_key_pinyin(s)))[0]
                buckets[best].append(g)
            else:
                for s in sts:
                    buckets[s].append(g)

    groups = _finalize_groups(
        buckets,
        key_prefix="studio",
        reason="按发行商分类" if role == "publisher" else "按开发商分类",
    )
    return {
        "scheme": "studio",
        "groups": groups,
        "available_facets": facets,
        "stats": {
            "total_games": len(games),
            "group_count": len(groups),
            "covered_games": len({aid for grp in groups for aid in grp["appids"]}),
            "needs_zh_count": sum(1 for grp in groups if grp["needs_zh"]),
        },
    }


PLAYSTATE_ORDER = [
    "已安装游戏",
    "深度沉迷 (≥20小时)",
    "正在游玩 (2~20小时)",
    "轻度体验 (<2小时)",
    "从未玩过 (0小时)",
]


def build_playstate_scheme(
    games: list[dict[str, Any]],
    *,
    selected_buckets: list[str] | None = None,
    exclusive_primary: bool = True,
) -> dict[str, Any]:
    """Group games by install status and playtime buckets."""
    counts: Counter[str] = Counter()
    per_game: list[list[str]] = []

    for g in games:
        mins = int(g.get("playtime_minutes") or 0)
        installed = bool(g.get("installed"))
        tags: list[str] = []
        if installed:
            tags.append("已安装游戏")
        if mins <= 0:
            tags.append("从未玩过 (0小时)")
        elif mins < 120:
            tags.append("轻度体验 (<2小时)")
        elif mins < 1200:
            tags.append("正在游玩 (2~20小时)")
        else:
            tags.append("深度沉迷 (≥20小时)")
        per_game.append(tags)
        for t in tags:
            counts[t] += 1

    sel_set = {str(x).strip() for x in (selected_buckets or []) if str(x).strip()}
    facets = [
        {
            "name": name,
            "kind": "playstate",
            "count": counts.get(name, 0),
            "selected": name in sel_set,
        }
        for name in PLAYSTATE_ORDER
        if counts.get(name, 0) > 0 or name in sel_set
    ]

    active_order = [x for x in (selected_buckets or PLAYSTATE_ORDER) if x in PLAYSTATE_ORDER]
    buckets: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for idx, g in enumerate(games):
        g_tags = set(per_game[idx])
        if exclusive_primary:
            for bname in active_order:
                if bname in g_tags:
                    buckets[bname].append(g)
                    break
        else:
            for bname in active_order:
                if bname in g_tags:
                    buckets[bname].append(g)

    groups = _finalize_groups(
        buckets,
        key_prefix="playstate",
        reason="按安装与游玩时长分类",
    )
    return {
        "scheme": "playstate",
        "groups": groups,
        "available_facets": facets,
        "stats": {
            "total_games": len(games),
            "group_count": len(groups),
            "covered_games": len({aid for grp in groups for aid in grp["appids"]}),
            "needs_zh_count": 0,
        },
    }


def _finalize_groups(
    buckets: dict[str, list[dict[str, Any]]],
    *,
    key_prefix: str,
    reason: str,
) -> list[dict[str, Any]]:
    groups: list[dict[str, Any]] = []
    for name, members in buckets.items():
        if not members:
            continue
        briefs = [_game_brief(g) for g in members]
        briefs.sort(key=lambda b: sort_key_pinyin(b["display_name"]))
        appids = sorted({b["appid"] for b in briefs})
        groups.append({
            "key": f"{key_prefix}:{name}",
            "name": name,
            "is_series": len(appids) >= 2,
            "needs_zh": not has_cjk(name),
            "reason": reason,
            "count": len(appids),
            "appids": appids,
            "games": briefs,
        })
    groups.sort(key=lambda g: (-g["count"], sort_key_pinyin(g["name"])))
    return groups


def find_duplicate_memberships(
    static_collections: list[dict[str, Any]],
    games_by_id: dict[int, dict[str, Any]],
) -> list[dict[str, Any]]:
    """Find games present in >= 2 static collections and recommend which one to keep."""
    by_app: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for col in static_collections:
        col_info = {
            "id": str(col["id"]),
            "name": str(col["name"]),
            "clean_name": str(col.get("clean_name") or col["name"]),
            "count": int(col.get("count", len(col.get("appids") or []))),
        }
        for aid in (col.get("appids") or []):
            by_app[int(aid)].append(col_info)

    duplicates: list[dict[str, Any]] = []
    for aid, cols in by_app.items():
        if len(cols) < 2:
            continue
        g = games_by_id.get(aid, {})
        display_name = str(g.get("effective_name") or g.get("zh_name") or g.get("name") or f"App {aid}")
        # Prefer the collection with more games (series folder beats 1-game folder),
        # tie-break by shorter clean name (e.g. "控制" beats "控制：终极合辑").
        recommended = sorted(
            cols,
            key=lambda c: (-c["count"], len(c["clean_name"]), sort_key_pinyin(c["clean_name"])),
        )[0]
        duplicates.append({
            "appid": aid,
            "display_name": display_name,
            "recommended_id": recommended["id"],
            "collections": sorted(cols, key=lambda c: (-c["count"], sort_key_pinyin(c["clean_name"]))),
        })

    duplicates.sort(key=lambda d: sort_key_pinyin(d["display_name"]))
    return duplicates
