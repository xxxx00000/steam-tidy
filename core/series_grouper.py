"""Automatic franchise/series grouping & standalone collection builder (Chinese-first).

Groups games belonging to the same franchise into a single Chinese-named collection,
and puts standalone games into individual collections named after each game's own
Chinese name (falling back to original name when not yet translated).
"""

from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from core.pinyin_util import has_cjk, sort_key_pinyin

# Curated Chinese series registry:
# Each entry maps a canonical Chinese series name -> list of match prefixes/aliases
# (matched case-insensitively on normalized Chinese or English names).
DEFAULT_SERIES_RULES: dict[str, list[str]] = {
    "生化危机": ["生化危机", "resident evil", "biohazard"],
    "刺客信条": ["刺客信条", "assassin's creed", "assassins creed"],
    "最终幻想": ["最终幻想", "final fantasy"],
    "侠盗猎车手": ["侠盗猎车手", "grand theft auto", "gta"],
    "上古卷轴": ["上古卷轴", "the elder scrolls", "elder scrolls"],
    "黑暗之魂": ["黑暗之魂", "dark souls"],
    "艾尔登法环": ["艾尔登法环", "elden ring"],
    "只狼": ["只狼", "sekiro"],
    "装甲核心": ["装甲核心", "armored core"],
    "怪物猎人": ["怪物猎人", "monster hunter"],
    "巫师": ["巫师", "猎魔人", "the witcher", "witcher"],
    "赛博朋克": ["赛博朋克", "cyberpunk"],
    "如龙": ["如龙", "人中之龙", "yakuza", "like a dragon"],
    "审判之眼": ["审判之眼", "审判之逝", "judgment", "lost judgment"],
    "女神异闻录": ["女神异闻录", "persona"],
    "真·女神转生": ["真·女神转生", "真女神转生", "shin megami tensei"],
    "全面战争": ["全面战争", "total war"],
    "文明": ["文明", "sid meier's civilization", "civilization"],
    "辐射": ["辐射", "fallout"],
    "帝国时代": ["帝国时代", "age of empires"],
    "神话时代": ["神话时代", "age of mythology"],
    "光环": ["光环", "halo"],
    "半条命": ["半条命", "半衰期", "half-life", "half life"],
    "传送门": ["传送门", "portal"],
    "求生之路": ["求生之路", "left 4 dead"],
    "反恐精英": ["反恐精英", "counter-strike", "counter strike"],
    "无主之地": ["无主之地", "borderlands"],
    "孤岛惊魂": ["孤岛惊魂", "far cry"],
    "看门狗": ["看门狗", "watch dogs", "watch_dogs"],
    "正当防卫": ["正当防卫", "just cause"],
    "古墓丽影": ["古墓丽影", "tomb raider", "rise of the tomb raider", "shadow of the tomb raider"],
    "杀手": ["杀手", "hitman"],
    "毁灭战士": ["毁灭战士", "doom"],
    "德军总部": ["德军总部", "wolfenstein"],
    "地铁": ["地铁", "metro 2033", "metro: last light", "metro last light", "metro exodus"],
    "死亡空间": ["死亡空间", "dead space"],
    "鬼泣": ["鬼泣", "devil may cry", "dmc: devil may cry"],
    "仁王": ["仁王", "nioh"],
    "卧龙": ["卧龙", "wo long"],
    "空洞骑士": ["空洞骑士", "hollow knight"],
    "奥日": ["奥日", "精灵与萤火意志", "精灵与森林", "ori and the"],
    "尼尔": ["尼尔", "nier"],
    "英雄传说": ["英雄传说", "空之轨迹", "零之轨迹", "碧之轨迹", "闪之轨迹", "创之轨迹", "黎之轨迹", "the legend of heroes"],
    "伊苏": ["伊苏", "ys ", "ys:", "ys origin", "ys viii", "ys ix", "ys x"],
    "三国志": ["三国志", "romance of the three kingdoms"],
    "真·三国无双": ["真·三国无双", "真三国无双", "dynasty warriors"],
    "战国无双": ["战国无双", "samurai warriors"],
    "无双大蛇": ["无双大蛇", "warriors orochi"],
    "信长之野望": ["信长之野望", "nobunaga's ambition"],
    "消逝的光芒": ["消逝的光芒", "dying light"],
    "战神": ["战神", "god of war"],
    "最后生还者": ["最后生还者", "美国末日", "the last of us"],
    "地平线": ["地平线", "horizon zero dawn", "horizon forbidden west"],
    "漫威蜘蛛侠": ["漫威蜘蛛侠", "marvel's spider-man"],
    "蝙蝠侠": ["蝙蝠侠", "batman:"],
    "乐高": ["乐高", "lego "],
    "模拟人生": ["模拟人生", "the sims"],
    "都市：天际线": ["都市：天际线", "都市:天际线", "cities: skylines"],
    "卡车模拟": ["欧洲卡车模拟", "美国卡车模拟", "euro truck simulator", "american truck simulator"],
    "足球经理": ["足球经理", "football manager"],
    "极限竞速": ["极限竞速", "forza"],
    "极品飞车": ["极品飞车", "need for speed"],
    "战地": ["战地", "battlefield"],
    "使命召唤": ["使命召唤", "call of duty"],
    "质量效应": ["质量效应", "mass effect"],
    "龙腾世纪": ["龙腾世纪", "dragon age"],
    "生化奇兵": ["生化奇兵", "bioshock"],
    "耻辱": ["耻辱", "羞辱", "dishonored"],
    "波斯王子": ["波斯王子", "prince of persia"],
    "雷曼": ["雷曼", "rayman"],
    "合金装备": ["合金装备", "潜龙谍影", "metal gear"],
    "寂静岭": ["寂静岭", "silent hill"],
    "恶魔城": ["恶魔城", "castlevania"],
    "洛克人": ["洛克人", "mega man"],
    "街头霸王": ["街头霸王", "street fighter"],
    "铁拳": ["铁拳", "tekken"],
    "拳皇": ["拳皇", "the king of fighters"],
    "罪恶装备": ["罪恶装备", "guilty gear"],
    "苍翼默示录": ["苍翼默示录", "blazblue"],
    "勇者斗恶龙": ["勇者斗恶龙", "dragon quest"],
    "王国之心": ["王国之心", "kingdom hearts"],
    "歧路旅人": ["歧路旅人", "八方旅人", "octopath traveler"],
    "传说": ["破晓传说", "狂战传说", "情热传说", "薄暮传说", "仙乐传说", "tales of "],
    "炼金工房": ["炼金工房", "莱莎的炼金工房", "苏菲的炼金工房", "atelier "],
    "牧场物语": ["牧场物语", "story of seasons"],
    "符文工房": ["符文工房", "rune factory"],
    "数码宝贝": ["数码宝贝", "digimon"],
    "火影忍者": ["火影忍者", "naruto"],
    "龙珠": ["龙珠", "七龙珠", "dragon ball"],
    "海贼王": ["海贼王", "航海王", "one piece"],
    "刀剑神域": ["刀剑神域", "sword art online"],
    "高达": ["高达", "gundam"],
    "超级机器人大战": ["超级机器人大战", "super robot wars"],
    "弹丸论破": ["弹丸论破", "枪弹辩驳", "danganronpa"],
    "逆转裁判": ["逆转裁判", "大逆转裁判", "ace attorney", "phoenix wright"],
    "命运石之门": ["命运石之门", "steins;gate"],
    "神界": ["神界", "divinity:"],
    "博德之门": ["博德之门", "baldur's gate"],
    "开拓者": ["开拓者", "pathfinder:"],
    "永恒之柱": ["永恒之柱", "pillars of eternity"],
    "潜行者": ["潜行者", "s.t.a.l.k.e.r"],
    "武装突袭": ["武装突袭", "arma "],
    "战锤": ["战锤", "warhammer"],
    "英雄连": ["英雄连", "company of heroes"],
    "命令与征服": ["命令与征服", "红色警戒", "command & conquer"],
    "彩虹六号": ["彩虹六号", "tom clancy's rainbow six", "rainbow six"],
    "幽灵行动": ["幽灵行动", "tom clancy's ghost recon", "ghost recon"],
    "全境封锁": ["全境封锁", "tom clancy's the division", "the division"],
    "细胞分裂": ["细胞分裂", "tom clancy's splinter cell", "splinter cell"],
    "四海兄弟": ["四海兄弟", "黑手党", "mafia"],
    "荒野大镖客": ["荒野大镖客", "red dead"],
    "马克思佩恩": ["马克思佩恩", "max payne"],
    "暗黑血统": ["暗黑血统", "darksiders"],
    "狙击精英": ["狙击精英", "sniper elite"],
    "僵尸部队": ["僵尸部队", "zombie army"],
    "奇异人生": ["奇异人生", "life is strange"],
    "小小梦魇": ["小小梦魇", "little nightmares"],
    "黑相集": ["黑相集", "the dark pictures"],
    "瘟疫传说": ["瘟疫传说", "a plague tale"],
    "恶灵附身": ["恶灵附身", "the evil within"],
    "杀出重围": ["杀出重围", "deus ex"],
    "纪元": ["纪元", "anno "],
    "幽浮": ["幽浮", "xcom"],
    "海岛大亨": ["海岛大亨", "tropico"],
    "王国风云": ["王国风云", "十字军之王", "crusader kings"],
    "欧陆风云": ["欧陆风云", "europa universalis"],
    "钢铁雄心": ["钢铁雄心", "hearts of iron"],
    "维多利亚": ["维多利亚", "victoria "],
    "骑马与砍杀": ["骑马与砍杀", "mount & blade"],
    "星球大战": ["星球大战", "star wars"],
    "索尼克": ["索尼克", "sonic "],
    "猎天使魔女": ["猎天使魔女", "bayonetta"],
    "逃生": ["逃生", "outlast"],
    "失忆症": ["失忆症", "amnesia:"],
    "三位一体": ["三位一体", "trine"],
    "火炬之光": ["火炬之光", "torchlight"],
    "收获日": ["收获日", "payday"],
    "杀戮空间": ["杀戮空间", "killing floor"],
    "英雄萨姆": ["英雄萨姆", "serious sam"],
    "孤岛危机": ["孤岛危机", "crysis"],
    "死亡岛": ["死亡岛", "dead island"],
    "丧尸围城": ["丧尸围城", "dead rising"],
    "腐烂国度": ["腐烂国度", "state of decay"],
    "黑道圣徒": ["黑道圣徒", "saints row"],
    "双点": ["双点医院", "双点校园", "双点博物馆", "two point "],
    "行尸走肉": ["行尸走肉", "the walking dead"],
    "饥荒": ["饥荒", "don't starve"],
    "胡闹厨房": ["胡闹厨房", "煮糊了", "overcooked"],
    "深海迷航": ["深海迷航", "subnautica"],
    "森林": ["森林", "森林之子", "the forest", "sons of the forest"],
    "冰汽时代": ["冰汽时代", "frostpunk"],
    "雨中冒险": ["雨中冒险", "risk of rain"],
    "哈迪斯": ["哈迪斯", "hades"],
    "杀戮尖塔": ["杀戮尖塔", "slay the spire"],
    "渎神": ["渎神", "blasphemous"],
    "二之国": ["二之国", "ni no kuni"],
    "仙剑奇侠传": ["仙剑奇侠传", "chinese paladin"],
    "古剑奇谭": ["古剑奇谭", "gujian"],
    "轩辕剑": ["轩辕剑", "xuan-yuan sword"],
    "侠客风云传": ["侠客风云传"],
    "大富翁": ["大富翁", "richman"],
    "泰坦陨落": ["泰坦陨落", "titanfall"],
    "全面吃鸡模拟器": ["全面战争模拟器", "totally accurate"],
    "海绵宝宝": ["海绵宝宝", "spongebob"],
    "暗黑地牢": ["暗黑地牢", "darkest dungeon"],
    "以撒的结合": ["以撒的结合", "the binding of isaac"],
    "茶杯头": ["茶杯头", "cuphead"],
    "神偷": ["神偷", "thief"],
    "极乐迪斯科": ["极乐迪斯科", "disco elysium"],
    "命运": ["命运 2", "命运2", "destiny "],
    "无尽空间": ["无尽空间", "endless space"],
    "无尽传奇": ["无尽传奇", "endless legend"],
    "魔法门之英雄无敌": ["魔法门之英雄无敌", "英雄无敌", "heroes of might & magic", "might & magic heroes"],
    "幻想水浒传": ["幻想水浒传", "suikoden"],
    "火焰纹章": ["火焰纹章", "fire emblem"],
    "异度神剑": ["异度神剑", "xenoblade"],
    "崩坏": ["崩坏", "honkai"],
    "黑神话": ["黑神话", "black myth"],
    "死亡搁浅": ["死亡搁浅", "death stranding"],
    "对马岛之魂": ["对马岛之魂", "ghost of tsushima"],
    "控制": ["控制", "control ultimate", "control"],
    "心灵杀手": ["心灵杀手", "alan wake"],
    "量子破碎": ["量子破碎", "quantum break"],
    "刀塔": ["刀塔", "dota"],
    "军团要塞": ["军团要塞", "team fortress"],
    "狂野西部": ["狂野西部", "call of juarez"],
    "神鬼寓言": ["神鬼寓言", "fable"],
    "战争机器": ["战争机器", "gears of war"],
    "血污": ["血污", "bloodstained"],
    "铲子骑士": ["铲子骑士", "shovel knight"],
    "蔚蓝": ["蔚蓝", "celeste"],
    "星露谷物语": ["星露谷物语", "stardew valley"],
    "泰拉瑞亚": ["泰拉瑞亚", "terraria"],
    "我的世界": ["我的世界", "minecraft"],
    "骑砍": ["骑马与砍杀", "mount & blade"],
    "极品": ["极品飞车", "need for speed"],
}

# Generic single English words that should NOT merge unrelated games by themselves.
_GENERIC_EN_WORDS = {
    "the", "a", "an", "my", "our", "super", "mega", "ultra", "dark", "dead",
    "star", "war", "wars", "world", "game", "project", "legend", "legends",
    "chronicles", "tales", "story", "stories", "quest", "hero", "heroes",
    "king", "kingdom", "dragon", "shadow", "shadows", "blood", "iron", "steel",
    "space", "city", "last", "lost", "final", "ultimate", "little", "big",
    "real", "true", "new", "old", "mini", "tiny", "pixel", "cyber", "neon",
    "night", "day", "red", "blue", "black", "white", "green", "gold", "silver",
    "magic", "monster", "zombie", "zombies", "survival", "simulator", "tycoon",
    "builder", "craft", "battle", "arena", "racing", "drift", "speed", "flight",
    "house", "home", "life", "love", "dream", "dreams", "soul", "souls",
}

_TRADEMARK_RE = re.compile(r"[™®©]")

_EDITION_PATTERNS = (
    # Chinese edition / version suffixes
    re.compile(
        r"[\s:：\-—–·（(]*("
        r"重制版|重置版|高清重制版|高清复刻版|复刻版|高清版|决定版|终极版|完全版|"
        r"年度版|年度游戏版|导演剪辑版|导剪版|豪华版|典藏版|特别版|纪念版|周年版|"
        r"黄金版|皇家版|白金版|增强版|加强版|扩展版|完整版|合集版|合集|试玩版|体验版|"
        r"重置|重制|中文版|简体中文版"
        r")[\s)）]*$",
        re.IGNORECASE,
    ),
    # English edition / version suffixes
    re.compile(
        r"[\s:：\-—–·(]*("
        r"remastered|remake|definitive edition|game of the year edition|goty edition|goty|"
        r"complete edition|ultimate edition|director'?s cut|deluxe edition|collector'?s edition|"
        r"special edition|anniversary edition|enhanced edition|extended edition|royal edition|"
        r"gold edition|platinum edition|standard edition|legacy edition|redux|hd remaster|hd|"
        r"vr edition|vr|demo|prologue|playtest|beta|soundtrack|collection|trilogy|anthology"
        r")[\s)]*$",
        re.IGNORECASE,
    ),
)

_SUBTITLE_SPLIT_RE = re.compile(r"\s*(?:：|:| - | — | – | \| )\s*")

_TRAILING_SEQ_RE = re.compile(
    r"(?:[\s·\-]+(?:part|episode|ep\.?|chapter|vol\.?|act|season|第)?\s*"
    r"(?:[0-9]{1,2}|[ivx]{1,4}|[一二三四五六七八九十])[部章季]?|"
    r"(?:[0-9]{1,2}|[IVX]{2,4}))$",
    re.IGNORECASE,
)

# Standalone Chinese trailing single digit (e.g. "生化危机2", "黑暗之魂3", "巫师3")
_CJK_TRAILING_NUM_RE = re.compile(r"([\u4e00-\u9fff])\s*(?:[0-9]{1,2}|[IVX]{1,4}|[一二三四五六七八九十])$")


def clean_title_editions(title: str) -> str:
    """Strip trademark symbols and edition suffixes while keeping main title intact."""
    s = _TRADEMARK_RE.sub("", str(title or "")).strip()
    s = re.sub(r"\s+", " ", s)
    for _ in range(3):
        prev = s
        for pat in _EDITION_PATTERNS:
            s = pat.sub("", s).strip()
        if s == prev:
            break
    return s.strip(" -—–:：·")


def extract_series_root(title: str) -> str:
    """Extract a candidate series root from a Chinese or English title."""
    s = clean_title_editions(title)
    if not s:
        return ""
    # Split off subtitle (e.g. "巫师 3：狂猎" -> "巫师 3").
    parts = _SUBTITLE_SPLIT_RE.split(s, maxsplit=1)
    head = parts[0].strip() if parts else s
    # Keep stripping edition words in case edition was before colon.
    head = clean_title_editions(head)

    # Strip trailing sequel indicator.
    m_cjk = _CJK_TRAILING_NUM_RE.search(head)
    if m_cjk:
        cand = head[: m_cjk.start() + 1].strip()
        if len(cand) >= 2:
            head = cand
    else:
        cand = _TRAILING_SEQ_RE.sub("", head).strip(" -—–:：·")
        # Avoid stripping year-like single titles such as "Cyberpunk 2077" (4 digits
        # aren't matched by {1,2} anyway) or reducing to empty/1-char.
        if len(cand) >= 2:
            head = cand

    return head.strip(" -—–:：·")


def _norm_match(text: str) -> str:
    s = _TRADEMARK_RE.sub("", str(text or "")).strip().lower()
    s = re.sub(r"\s+", " ", s)
    return s


def load_custom_rules(path: Path | None) -> dict[str, list[str]]:
    merged: dict[str, list[str]] = {k: list(v) for k, v in DEFAULT_SERIES_RULES.items()}
    if path and path.is_file():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                for canon, aliases in raw.items():
                    c = str(canon or "").strip()
                    if not c or not isinstance(aliases, list):
                        continue
                    existing = merged.setdefault(c, [])
                    for a in aliases:
                        a_str = str(a or "").strip()
                        if a_str and a_str not in existing:
                            existing.append(a_str)
        except Exception:
            pass
    return merged


def _match_curated_rule(
    zh_name: str,
    en_name: str,
    rules: dict[str, list[str]],
) -> str | None:
    zh_n = _norm_match(zh_name)
    en_n = _norm_match(en_name)
    # Prefer longest matching alias to avoid short collisions (e.g., "地铁" vs "地铁跑酷").
    best: tuple[int, str] | None = None
    for canon, aliases in rules.items():
        for alias in aliases:
            a = _norm_match(alias)
            if not a:
                continue
            matched = False
            for target in (zh_n, en_n):
                if not target:
                    continue
                if target == a:
                    matched = True
                    break
                if target.startswith(a):
                    # Ensure boundary: after alias comes end, space, digit, punctuation,
                    # or CJK continuation for CJK aliases.
                    rest = target[len(a):]
                    if not rest:
                        matched = True
                        break
                    ch = rest[0]
                    if has_cjk(a):
                        # CJK alias like "生化危机" can be followed by "2", "：", space, or CJK.
                        if len(a) >= 3 or ch in " :：-—–·0123456789ivx一二三四五六七八九十重终完年决":
                            matched = True
                            break
                    else:
                        if a.endswith(" ") or a.endswith(":") or ch in " :：-—–·0123456789/":
                            matched = True
                            break
            if matched:
                score = len(a)
                if best is None or score > best[0]:
                    best = (score, canon)
    return best[1] if best else None


@dataclass
class GroupPreview:
    key: str
    name: str
    is_series: bool
    needs_zh: bool
    reason: str
    appids: list[int] = field(default_factory=list)
    games: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "key": self.key,
            "name": self.name,
            "is_series": self.is_series,
            "needs_zh": self.needs_zh,
            "reason": self.reason,
            "count": len(self.appids),
            "appids": self.appids,
            "games": self.games,
        }


def build_series_groups(
    games: list[dict[str, Any]],
    *,
    rules_path: Path | None = None,
    series_suffix: str = "",
    standalone_mode: str = "own_name",
    single_series_to_series: bool = True,
    overrides: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Group games into series collections and standalone collections (1 game).

    When ``single_series_to_series=True``, a game that belongs to a recognized
    franchise (via curated series dictionary or Steam official ``franchise``
    metadata) enters the series collection even if the user only owns 1 game
    from that series.

    Args:
        games: list of dicts with {'appid', 'name', 'zh_name', 'original_name', ...}.
        rules_path: optional JSON path with additional user series rules.
        series_suffix: optional suffix appended to series names (e.g. '系列').
        standalone_mode: 'own_name' (each standalone game gets its own collection)
                         or 'skip' (only create collections for series).
        single_series_to_series: if True, single games belonging to a franchise
                                 enter series collections.
        overrides: optional {str(appid): forced_collection_name} manual adjustments.
    """
    rules = load_custom_rules(rules_path)
    ov = {str(k): str(v).strip() for k, v in (overrides or {}).items() if str(v or "").strip()}

    n = len(games)
    parent = list(range(n))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    meta: list[dict[str, Any]] = []
    curated_buckets: dict[str, list[int]] = defaultdict(list)
    franchise_buckets: dict[str, list[int]] = defaultdict(list)
    zh_root_buckets: dict[str, list[int]] = defaultdict(list)
    en_root_buckets: dict[str, list[int]] = defaultdict(list)
    override_buckets: dict[str, list[int]] = defaultdict(list)

    for idx, g in enumerate(games):
        appid = int(g["appid"])
        raw_name = str(g.get("name") or "").strip()
        orig_name = str(g.get("original_name") or raw_name).strip()
        zh_name = str(g.get("zh_name") or "").strip()
        effective_zh = zh_name or (raw_name if has_cjk(raw_name) else "")
        display_name = effective_zh or raw_name or orig_name or f"App {appid}"

        devs_pubs = {
            str(x).strip().casefold()
            for x in (*(g.get("developers") or []), *(g.get("publishers") or []))
            if str(x).strip()
        }
        valid_franchises: list[str] = []
        for fr in (g.get("franchises") or []):
            fr_s = str(fr or "").strip()
            if not fr_s:
                continue
            if fr_s.casefold() in devs_pubs:
                continue
            valid_franchises.append(fr_s)

        forced = ov.get(str(appid))
        curated = None
        if not forced:
            curated = _match_curated_rule(effective_zh, orig_name or raw_name, rules)
            if not curated:
                for fr_s in valid_franchises:
                    curated = _match_curated_rule("", fr_s, rules)
                    if curated:
                        break

        zh_root = extract_series_root(effective_zh) if effective_zh else ""
        en_source = orig_name if not has_cjk(orig_name) else (raw_name if not has_cjk(raw_name) else "")
        en_root = extract_series_root(en_source) if en_source else ""
        official_fr = valid_franchises[0] if valid_franchises else ""

        meta.append({
            "idx": idx,
            "appid": appid,
            "display_name": display_name,
            "zh_name": effective_zh,
            "original_name": orig_name or raw_name,
            "forced": forced,
            "curated": curated,
            "official_fr": official_fr,
            "zh_root": zh_root,
            "en_root": en_root,
        })

        if forced:
            override_buckets[forced.casefold()].append(idx)
            continue
        if curated:
            curated_buckets[curated].append(idx)
            continue
        if official_fr:
            franchise_buckets[official_fr.casefold()].append(idx)

        if zh_root and has_cjk(zh_root) and len(zh_root) >= 2:
            zh_root_buckets[zh_root.casefold()].append(idx)
        if en_root:
            en_key = en_root.casefold()
            words = en_key.split()
            is_too_generic = (len(words) == 1 and (len(en_key) < 4 or en_key in _GENERIC_EN_WORDS))
            if not is_too_generic and len(en_key) >= 3:
                en_root_buckets[en_key].append(idx)

    for buckets in (override_buckets, curated_buckets, franchise_buckets, zh_root_buckets, en_root_buckets):
        for idxs in buckets.values():
            if len(idxs) >= 2:
                first = idxs[0]
                for other in idxs[1:]:
                    union(first, other)

    clusters: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for m in meta:
        clusters[find(m["idx"])].append(m)

    series_groups: list[GroupPreview] = []
    standalone_groups: list[GroupPreview] = []

    def _format_series_name(base: str) -> str:
        if series_suffix and not base.endswith(series_suffix):
            return f"{base}{series_suffix}"
        return base

    for members in clusters.values():
        members.sort(key=lambda m: sort_key_pinyin(m["display_name"]))
        game_briefs = [
            {
                "appid": m["appid"],
                "display_name": m["display_name"],
                "zh_name": m["zh_name"],
                "original_name": m["original_name"],
            }
            for m in members
        ]
        appids = [m["appid"] for m in members]

        forced_names = [m["forced"] for m in members if m["forced"]]
        if forced_names:
            cname = forced_names[0]
            grp = GroupPreview(
                key=f"custom:{cname}",
                name=cname,
                is_series=len(members) >= 2,
                needs_zh=not has_cjk(cname),
                reason="手动调整",
                appids=appids,
                games=game_briefs,
            )
            (series_groups if grp.is_series else standalone_groups).append(grp)
            continue

        if len(members) >= 2:
            curated_hits = [m["curated"] for m in members if m["curated"]]
            if curated_hits:
                base_name = Counter(curated_hits).most_common(1)[0][0]
                reason = "内置系列词典匹配"
            else:
                zh_roots = [m["zh_root"] for m in members if m["zh_root"] and has_cjk(m["zh_root"])]
                if zh_roots:
                    counts = Counter(zh_roots)
                    base_name = sorted(counts.items(), key=lambda kv: (-kv[1], len(kv[0]), kv[0]))[0][0]
                    reason = "中文主标题自动聚拢"
                else:
                    en_roots = [m["en_root"] for m in members if m["en_root"]]
                    base_name = (
                        Counter(en_roots).most_common(1)[0][0]
                        if en_roots
                        else members[0]["display_name"]
                    )
                    reason = "英文主标题自动聚拢（建议先汉化游戏名）"

            final_name = _format_series_name(base_name)
            series_groups.append(GroupPreview(
                key=f"series:{base_name}",
                name=final_name,
                is_series=True,
                needs_zh=not has_cjk(final_name),
                reason=reason,
                appids=appids,
                games=game_briefs,
            ))
            continue

        # Single-game cluster
        m = members[0]
        if single_series_to_series and (m["curated"] or m["official_fr"]):
            if m["curated"]:
                base_name = m["curated"]
                reason = "系列游戏（库内 1 款，归入系列夹）"
            else:
                fr_curated = _match_curated_rule("", m["official_fr"], rules)
                if fr_curated:
                    base_name = fr_curated
                elif m["zh_root"] and has_cjk(m["zh_root"]) and len(m["zh_root"]) >= 2:
                    base_name = m["zh_root"]
                else:
                    base_name = m["official_fr"]
                reason = "Steam 官方系列（库内 1 款，归入系列夹）"

            final_name = _format_series_name(base_name)
            series_groups.append(GroupPreview(
                key=f"series:{base_name}",
                name=final_name,
                is_series=True,
                needs_zh=not has_cjk(final_name),
                reason=reason,
                appids=appids,
                games=game_briefs,
            ))
            continue

        if standalone_mode == "skip":
            continue
        full_name = m["zh_name"] or m["display_name"]
        cleaned = clean_title_editions(full_name)
        solo_name = cleaned if len(cleaned) >= 2 else full_name
        standalone_groups.append(GroupPreview(
            key=f"solo:{m['appid']}",
            name=solo_name,
            is_series=False,
            needs_zh=not has_cjk(solo_name),
            reason="独立游戏（以游戏自身名称命名）" if has_cjk(solo_name) else "独立游戏（尚未汉化，建议先一键汉化）",
            appids=appids,
            games=game_briefs,
        ))

    series_groups.sort(key=lambda g: sort_key_pinyin(g.name))
    standalone_groups.sort(key=lambda g: sort_key_pinyin(g.name))

    needs_zh_count = sum(1 for g in (series_groups + standalone_groups) if g.needs_zh)
    return {
        "series": [g.to_dict() for g in series_groups],
        "standalone": [g.to_dict() for g in standalone_groups],
        "stats": {
            "total_games": len(games),
            "series_count": len(series_groups),
            "series_games": sum(len(g.appids) for g in series_groups),
            "standalone_count": len(standalone_groups),
            "needs_zh_count": needs_zh_count,
        },
    }


_COMMON_EN_COLLECTION_ZH: dict[str, str] = {
    "action": "动作",
    "adventure": "冒险",
    "rpg": "角色扮演",
    "jrpg": "日式角色扮演",
    "arpg": "动作角色扮演",
    "crpg": "经典角色扮演",
    "strategy": "策略",
    "rts": "即时战略",
    "tbs": "回合制策略",
    "simulation": "模拟",
    "sim": "模拟经营",
    "indie": "独立游戏",
    "casual": "休闲",
    "puzzle": "解谜",
    "racing": "竞速",
    "sports": "体育",
    "fps": "第一人称射击",
    "tps": "第三人称射击",
    "shooter": "射击",
    "horror": "恐怖",
    "survival": "生存",
    "roguelike": "肉鸽",
    "roguelite": "轻度肉鸽",
    "metroidvania": "类银河恶魔城",
    "soulslike": "类魂",
    "souls-like": "类魂",
    "platformer": "平台跳跃",
    "fighting": "格斗",
    "stealth": "潜行",
    "sandbox": "沙盒",
    "open world": "开放世界",
    "co-op": "合作联机",
    "coop": "合作联机",
    "multiplayer": "多人联机",
    "singleplayer": "单人剧情",
    "story rich": "剧情向",
    "visual novel": "视觉小说",
    "anime": "二次元",
    "card": "卡牌",
    "deckbuilder": "卡牌构筑",
    "rhythm": "音游",
    "music": "音乐",
    "vr": "VR游戏",
    "completed": "已通关",
    "finished": "已通关",
    "beaten": "已通关",
    "playing": "正在玩",
    "now playing": "正在玩",
    "backlog": "待玩清单",
    "to play": "待玩清单",
    "wishlist": "愿望单",
    "favorites": "常玩精选",
    "dropped": "已弃坑",
    "100%": "全成就",
    "platinum": "全成就",
    "coop / multiplayer": "多人合作",
    "party": "聚会派对",
    "mmo": "大型多人在线",
    "mmorpg": "大型多人在线RPG",
    "management": "模拟经营",
    "city builder": "城市建造",
    "tower defense": "塔防",
    "hack and slash": "砍杀动作",
    "point & click": "点击解谜",
    "turn-based": "回合制",
    "tactical": "战术策略",
    "free to play": "免费游戏",
    "early access": "抢先体验",
    "demos": "试玩版",
    "tools": "实用工具",
    "software": "实用软件",
    "uncategorized": "未分类",
}


def suggest_zh_collection_name(
    name: str,
    games: list[dict[str, Any]] | None = None,
    *,
    rules_path: Path | None = None,
) -> str | None:
    """Suggest a Chinese name for an English Steam collection name."""
    raw = str(name or "").strip()
    if not raw or has_cjk(raw):
        return None
    low = raw.lower()
    if low in _COMMON_EN_COLLECTION_ZH:
        return _COMMON_EN_COLLECTION_ZH[low]

    rules = load_custom_rules(rules_path)
    hit = _match_curated_rule("", raw, rules)
    if hit:
        return hit

    # If the collection holds 1 game that already has a Chinese name, suggest that.
    if games:
        if len(games) == 1:
            zh = str(games[0].get("zh_name") or "").strip()
            if zh and has_cjk(zh):
                return zh
        else:
            zh_roots = [
                extract_series_root(str(g.get("zh_name") or ""))
                for g in games
                if has_cjk(str(g.get("zh_name") or ""))
            ]
            zh_roots = [r for r in zh_roots if len(r) >= 2 and has_cjk(r)]
            if zh_roots:
                top, cnt = Counter(zh_roots).most_common(1)[0]
                if cnt >= max(2, len(games) // 2):
                    return top
    return None

