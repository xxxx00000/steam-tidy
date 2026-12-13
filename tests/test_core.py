"""Unit tests for Steam Tidy core modules and HTTP security."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from core import collection_manager, collection_sorter, pinyin_util, series_grouper


def test_pinyin_helpers():
    assert pinyin_util.first_letter("艾尔登法环") == "A"
    assert pinyin_util.first_letter("生化危机") == "S"
    assert pinyin_util.first_letter("Cyberpunk 2077") == "C"
    assert pinyin_util.first_letter("123数字") == "0"
    assert pinyin_util.to_pinyin_sortas("艾尔登法环") == "ai er deng fa huan"


def test_collection_sorter_pinyin_and_idempotent_strip():
    cols = [
        {"id": "c1", "name": "生化危机", "count": 5},
        {"id": "c2", "name": "艾尔登法环", "count": 1},
        {"id": "c3", "name": "博德之门", "count": 2},
        {"id": "c4", "name": "三国志", "count": 3},
    ]

    p1 = collection_sorter.sort_collections(cols, mode="pinyin_asc", prefix_style="letter_numeric")
    assert [x.clean_name for x in p1] == ["艾尔登法环", "博德之门", "三国志", "生化危机"]
    assert [x.new_name for x in p1] == [
        "A01. 艾尔登法环",
        "B01. 博德之门",
        "S01. 三国志",
        "S02. 生化危机",
    ]

    # Re-running sort on already prefixed names MUST be idempotent (never stack prefixes).
    prefixed_cols = [{"id": x.id, "name": x.new_name, "count": x.count} for x in p1]
    p2 = collection_sorter.sort_collections(prefixed_cols, mode="pinyin_asc", prefix_style="numeric")
    assert [x.clean_name for x in p2] == ["艾尔登法环", "博德之门", "三国志", "生化危机"]
    assert [x.new_name for x in p2] == [
        "01. 艾尔登法环",
        "02. 博德之门",
        "03. 三国志",
        "04. 生化危机",
    ]

    # Pinning bubbles pinned collection to top with '#' prefix.
    p3 = collection_sorter.sort_collections(
        prefixed_cols, mode="pinyin_asc", prefix_style="numeric", pinned_ids={"c1"}
    )
    assert p3[0].id == "c1"
    assert p3[0].new_name == "#01. 生化危机"
    assert p3[1].new_name == "01. 艾尔登法环"

    # Restoring pure original names strips all prefixes cleanly.
    pinned_cols = [{"id": x.id, "name": x.new_name, "count": x.count} for x in p3]
    p4 = collection_sorter.sort_collections(pinned_cols, mode="pinyin_asc", prefix_style="none")
    assert [x.new_name for x in p4] == ["艾尔登法环", "博德之门", "三国志", "生化危机"]


def test_series_grouper_chinese_first_and_standalone_full_name():
    games = [
        {"appid": 1, "name": "Resident Evil 2", "original_name": "Resident Evil 2", "zh_name": "生化危机 2 重制版"},
        {"appid": 2, "name": "Resident Evil 4", "original_name": "Resident Evil 4", "zh_name": "生化危机 4"},
        {"appid": 3, "name": "Resident Evil Village", "original_name": "Resident Evil Village", "zh_name": ""},
        {"appid": 4, "name": "The Witcher 2", "original_name": "The Witcher 2", "zh_name": "巫师 2：国王刺客"},
        {"appid": 5, "name": "The Witcher 3", "original_name": "The Witcher 3: Wild Hunt", "zh_name": "巫师 3：狂猎"},
        {"appid": 6, "name": "Cyberpunk 2077", "original_name": "Cyberpunk 2077", "zh_name": "赛博朋克 2077"},
        {"appid": 7, "name": "Elden Ring", "original_name": "ELDEN RING", "zh_name": "艾尔登法环"},
        # Unlisted Chinese series detected dynamically
        {"appid": 8, "name": "Foo 1", "original_name": "Foo 1", "zh_name": "星际幻想 1"},
        {"appid": 9, "name": "Foo 2", "original_name": "Foo 2", "zh_name": "星际幻想 2：曙光"},
    ]

    res = series_grouper.build_series_groups(games)
    series_by_name = {g["name"]: g for g in res["series"]}
    solo_by_name = {g["name"]: g for g in res["standalone"]}

    assert "生化危机" in series_by_name
    assert set(series_by_name["生化危机"]["appids"]) == {1, 2, 3}
    assert "巫师" in series_by_name
    assert set(series_by_name["巫师"]["appids"]) == {4, 5}
    assert "星际幻想" in series_by_name
    assert set(series_by_name["星际幻想"]["appids"]) == {8, 9}

    # Standalone games keep their full Chinese name (not truncated).
    assert "赛博朋克 2077" in solo_by_name
    assert solo_by_name["赛博朋克 2077"]["appids"] == [6]
    assert "艾尔登法环" in solo_by_name
    assert solo_by_name["艾尔登法环"]["appids"] == [7]

    # Manual override splits appid 3 out into its own name
    res2 = series_grouper.build_series_groups(games, overrides={"3": "生化危机：村庄"})
    solo2 = {g["name"]: g for g in res2["standalone"]}
    assert "生化危机：村庄" in solo2
    assert solo2["生化危机：村庄"]["appids"] == [3]


def test_suggest_zh_collection_name():
    assert series_grouper.suggest_zh_collection_name("Action") == "动作"
    assert series_grouper.suggest_zh_collection_name("Resident Evil") == "生化危机"
    assert series_grouper.suggest_zh_collection_name("Already中文") is None
    assert (
        series_grouper.suggest_zh_collection_name(
            "MySoloGame", [{"zh_name": "黑神话：悟空"}]
        )
        == "黑神话：悟空"
    )


def test_collection_manager_batch_preserves_dynamic_and_system(tmp_path: Path):
    ns_file = tmp_path / "cloud-storage-namespace-1.json"
    initial = [
        [
            "user-collections.favorite",
            {
                "key": "user-collections.favorite",
                "timestamp": 100,
                "version": "10",
                "value": json.dumps({"id": "favorite", "added": [10, 20], "removed": []}),
            },
        ],
        [
            "user-collections.hidden",
            {
                "key": "user-collections.hidden",
                "timestamp": 100,
                "version": "11",
                "value": json.dumps({"id": "hidden", "added": [99], "removed": []}),
            },
        ],
        [
            "user-collections.uc-dynamic1",
            {
                "key": "user-collections.uc-dynamic1",
                "timestamp": 100,
                "version": "12",
                "value": json.dumps({
                    "id": "uc-dynamic1",
                    "name": "智能动态夹",
                    "added": [],
                    "removed": [],
                    "filterSpec": {"nFormatVersion": 2, "rgFilterGroups": []},
                }),
            },
        ],
        [
            "user-collections.uc-old1",
            {
                "key": "user-collections.uc-old1",
                "timestamp": 100,
                "version": "13",
                "value": json.dumps({"id": "uc-old1", "name": "Action", "added": [1, 2], "removed": []}),
            },
        ],
        [
            "user-collections.uc-old2",
            {
                "key": "user-collections.uc-old2",
                "timestamp": 100,
                "version": "14",
                "value": json.dumps({"id": "uc-old2", "name": "OldJunk", "added": [3], "removed": []}),
            },
        ],
    ]
    ns_file.write_text(json.dumps(initial), encoding="utf-8")

    snap = collection_manager.read_collections_snapshot(ns_file, meta={})
    assert snap["favorites"] == [10, 20]
    assert snap["hidden"] == [99]
    assert len(snap["dynamic"]) == 1
    assert len(snap["static"]) == 2

    ns_data = json.loads(ns_file.read_text(encoding="utf-8"))
    created, updated, deleted, unchanged, clean_map = collection_manager._mutate_namespace_batch(
        ns_data,
        desired_static=[
            {"id": "uc-old1", "name": "A01. 动作", "clean_name": "动作", "appids": [1, 2, 4]},
            {"id": "", "name": "S01. 生化危机", "clean_name": "生化危机", "appids": [5, 6]},
        ],
        replace_all_static=True,
    )
    assert (created, updated, deleted, unchanged) == (1, 1, 1, 0)
    assert clean_map["uc-old1"] == "动作"

    ns_file.write_text(json.dumps(ns_data), encoding="utf-8")
    snap2 = collection_manager.read_collections_snapshot(ns_file, meta={"clean_names": clean_map})
    # System and dynamic collections MUST remain intact.
    assert snap2["favorites"] == [10, 20]
    assert snap2["hidden"] == [99]
    assert len(snap2["dynamic"]) == 1
    assert {c["name"] for c in snap2["static"]} == {"A01. 动作", "S01. 生化危机"}


def test_http_server_requires_token():
    from app.server import create_server

    class DummyBackend:
        def bootstrap_payload(self):
            return {"ok": True, "games": []}

    srv, token = create_server(DummyBackend(), host="127.0.0.1", port=0)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        # Without token -> 403
        with pytest.raises(urllib.error.HTTPError) as exc:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/api/bootstrap", timeout=5)
        assert exc.value.code == 403

        # With valid token -> 200
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/bootstrap",
            headers={"X-Tidy-Token": token},
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            assert resp.status == 200
            data = json.loads(resp.read().decode("utf-8"))
            assert data["ok"] is True

        # /favicon.ico -> 200 (icon.ico present)
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/favicon.ico", timeout=5) as ico_resp:
            assert ico_resp.status == 200
            assert len(ico_resp.read()) > 100
    finally:
        srv.shutdown()
        srv.server_close()


def test_compose_sort_collections_edit_delete_create():
    from app.server import AppBackend

    snap = {
        "static": [
            {"id": "c1", "name": "生化危机", "clean_name": "生化危机", "appids": [1, 2], "count": 2, "pinned": False},
            {"id": "c2", "name": "待删夹", "clean_name": "待删夹", "appids": [3], "count": 1, "pinned": False},
        ]
    }
    body = {
        "delete_ids": ["c2"],
        "appids_overrides": {"c1": [1, 2, 99]},
        "new_collections": [
            {"id": "__new_1", "name": "新建中文夹", "clean_name": "新建中文夹", "appids": [10, 20]},
        ],
    }
    working, deleted = AppBackend._compose_sort_collections(snap, body)
    assert deleted == {"c2"}
    assert [w["id"] for w in working] == ["c1", "__new_1"]
    assert working[0]["appids"] == [1, 2, 99]
    assert working[0]["count"] == 3
    assert working[0]["games_changed"] is True
    assert working[1]["is_new"] is True
    assert working[1]["appids"] == [10, 20]
    assert working[1]["count"] == 2


def test_appinfo_preserves_4byte_entry_terminator(tmp_path: Path):
    import hashlib
    import struct
    from steam_zh.appinfo import AppInfo, ENTRY_META_SIZE, HEADER_SIZE, MAGIC_V29

    # Minimal valid v29 appinfo.vdf with 1 entry + 4-byte 0x00000000 terminator + string table.
    keys = ["appinfo", "common", "name", "sortas"]
    str_table = struct.pack("<I", len(keys)) + b"".join(k.encode() + b"\x00" for k in keys)
    # VDF: T_OBJECT(0) key=0("appinfo") -> T_OBJECT(0) key=1("common") -> T_STRING(1) key=2("name") "Test\0" -> END(8) END(8) END(8)
    vdf = (
        b"\x00" + struct.pack("<I", 0)
        + b"\x00" + struct.pack("<I", 1)
        + b"\x01" + struct.pack("<I", 2) + b"Test\x00"
        + b"\x08\x08\x08"
    )
    size = ENTRY_META_SIZE + len(vdf)
    sha = hashlib.sha1(vdf).digest()
    entry = (
        struct.pack("<IIII", 12345, size, 2, 1700000000)
        + b"\x00" * 8
        + b"\x00" * 20
        + struct.pack("<I", 1)
        + sha
        + vdf
    )
    pad = b"\x00\x00\x00\x00"
    table_off = HEADER_SIZE + len(entry) + len(pad)
    raw = struct.pack("<IIQ", MAGIC_V29, 1, table_off) + entry + pad + str_table

    p = tmp_path / "appinfo.vdf"
    p.write_bytes(raw)

    ai = AppInfo.load(p)
    assert ai.entry_pad == pad
    assert ai.build() == raw

    ai.set_name(12345, "测试游戏")
    ai.set_sortas(12345, "ce shi you xi")
    rebuilt = ai.build()
    # Verify terminator is still present right before string_table_off.
    _, _, new_off = struct.unpack_from("<IIQ", rebuilt, 0)
    assert rebuilt[new_off - 4:new_off] == b"\x00\x00\x00\x00"
    assert rebuilt[new_off:] == str_table

    ai2 = AppInfo.from_bytes(rebuilt, p)
    assert ai2.get_name(12345) == "测试游戏"
    assert ai2.get_sortas(12345) == "ce shi you xi"

