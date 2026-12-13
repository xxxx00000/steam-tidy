"""Full-featured Steam collection snapshot reader and atomic batch writer."""

from __future__ import annotations

import json
import shutil
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from core.collection_sorter import resolve_clean_name, strip_sort_prefix
from core.pinyin_util import has_cjk, sort_key_pinyin
from steam_zh import collection_actions, collections, paths, steamenv


META_FILENAME = "tidy_meta.json"


def meta_path() -> Path:
    return paths.data_dir() / META_FILENAME


def load_tidy_meta() -> dict[str, Any]:
    p = meta_path()
    default = {
        "clean_names": {},
        "pinned_ids": [],
        "custom_order": [],
        "sort_mode": "pinyin_asc",
        "prefix_style": "letter_numeric",
        "write_sortas": True,
    }
    if not p.is_file():
        return default
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            out = dict(default)
            out.update(raw)
            if not isinstance(out["clean_names"], dict):
                out["clean_names"] = {}
            if not isinstance(out["pinned_ids"], list):
                out["pinned_ids"] = []
            if not isinstance(out["custom_order"], list):
                out["custom_order"] = []
            return out
    except Exception:
        pass
    return default


def save_tidy_meta(meta: dict[str, Any]) -> None:
    p = meta_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(p)


def read_collections_snapshot(
    namespace_path: Path,
    meta: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Read static, dynamic, and system collections from cloud-storage-namespace-1.json."""
    namespace = collections.load_json_array(namespace_path)
    m = meta if meta is not None else load_tidy_meta()
    saved_clean: dict[str, str] = m.get("clean_names") or {}
    pinned_set = set(m.get("pinned_ids") or [])

    static_list: list[dict[str, Any]] = []
    dynamic_list: list[dict[str, Any]] = []
    favorites: list[int] = []
    hidden: list[int] = []

    for item in namespace:
        if not (
            isinstance(item, list)
            and len(item) == 2
            and isinstance(item[0], str)
            and isinstance(item[1], dict)
        ):
            continue
        key, rec = item[0], item[1]
        if not key.startswith(collections.COLLECTION_PREFIX):
            continue
        if rec.get("is_deleted"):
            continue
        cid = key[len(collections.COLLECTION_PREFIX):]
        raw_val = rec.get("value")
        if not isinstance(raw_val, str):
            continue
        try:
            obj = json.loads(raw_val)
        except (TypeError, json.JSONDecodeError):
            continue
        if not isinstance(obj, dict):
            continue

        added = sorted({
            int(x) for x in obj.get("added", [])
            if str(x).lstrip("-").isdigit() and int(x) > 0
        })
        if cid == "favorite":
            favorites = added
            continue
        if cid == "hidden":
            hidden = added
            continue

        name = str(obj.get("name") or "").strip()
        is_dynamic = "filterSpec" in obj
        entry = {
            "id": cid,
            "key": key,
            "name": name,
            "clean_name": resolve_clean_name({"id": cid, "name": name}, saved_clean),
            "appids": added,
            "count": len(added),
            "dynamic": is_dynamic,
            "pinned": cid in pinned_set,
            "has_cjk": has_cjk(name),
            "timestamp": int(rec.get("timestamp") or 0),
            "version": int(rec.get("version") or 0) if str(rec.get("version") or "").isdigit() else 0,
        }
        if is_dynamic:
            dynamic_list.append(entry)
        else:
            static_list.append(entry)

    # Sort static list in the order Steam displays (roughly ASCII/codepoint),
    # while returning clean metadata so the frontend can sort/reorder freely.
    static_list.sort(key=lambda c: (c["name"].casefold(), c["id"]))
    dynamic_list.sort(key=lambda c: sort_key_pinyin(c["name"]))

    return {
        "static": static_list,
        "dynamic": dynamic_list,
        "favorites": favorites,
        "hidden": hidden,
    }


@dataclass
class BatchSyncResult:
    backup: Path
    created: int = 0
    updated: int = 0
    deleted: int = 0
    unchanged: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "backup": str(self.backup),
            "created": self.created,
            "updated": self.updated,
            "deleted": self.deleted,
            "unchanged": self.unchanged,
        }


def _mutate_namespace_batch(
    namespace: list,
    desired_static: list[dict[str, Any]],
    *,
    delete_ids: set[str] | None = None,
    replace_all_static: bool = False,
) -> tuple[int, int, int, int, dict[str, str]]:
    """Apply a desired list of static collections to ``namespace`` in place.

    Each entry in ``desired_static`` is:
        {'id': optional str, 'name': str, 'appids': list[int], 'clean_name': optional str}

    Returns:
        (created, updated, deleted, unchanged, id_to_clean_name)
    """
    now = int(time.time())
    version = collections.max_version(namespace)
    by_key = {
        item[0]: item[1]
        for item in namespace
        if isinstance(item, list) and len(item) == 2 and isinstance(item[0], str) and isinstance(item[1], dict)
    }

    # Index existing live static collections by cid and by casefolded name.
    live_static_by_id: dict[str, tuple[str, dict, dict]] = {}
    live_static_by_name: dict[str, list[str]] = {}
    for key, rec in by_key.items():
        if not key.startswith(collections.COLLECTION_PREFIX) or rec.get("is_deleted"):
            continue
        cid = key[len(collections.COLLECTION_PREFIX):]
        if cid in collections.SYSTEM_IDS:
            continue
        try:
            obj = json.loads(rec.get("value") or "{}")
        except (TypeError, json.JSONDecodeError):
            continue
        if not isinstance(obj, dict) or "filterSpec" in obj:
            continue
        live_static_by_id[cid] = (key, rec, obj)
        cname = str(obj.get("name") or "").strip().casefold()
        if cname:
            live_static_by_name.setdefault(cname, []).append(cid)

    created = 0
    updated = 0
    deleted = 0
    unchanged = 0
    kept_ids: set[str] = set()
    clean_map: dict[str, str] = {}

    for spec in desired_static:
        name = collection_actions._normalize_name(spec.get("name", ""))
        appids = sorted({
            int(x) for x in (spec.get("appids") or [])
            if str(x).lstrip("-").isdigit() and int(x) > 0
        })
        req_id = str(spec.get("id") or "").strip()
        clean = str(spec.get("clean_name") or "").strip() or strip_sort_prefix(name)

        target_cid: str | None = None
        if req_id and req_id in live_static_by_id:
            target_cid = req_id
        else:
            # Reuse existing collection with identical name if not already claimed.
            for cand in live_static_by_name.get(name.casefold(), []):
                if cand not in kept_ids:
                    target_cid = cand
                    break

        if target_cid is not None:
            kept_ids.add(target_cid)
            clean_map[target_cid] = clean
            _key, rec, obj = live_static_by_id[target_cid]
            cur_name = str(obj.get("name") or "").strip()
            cur_added = sorted({
                int(x) for x in obj.get("added", [])
                if str(x).lstrip("-").isdigit() and int(x) > 0
            })
            if cur_name == name and cur_added == appids and not obj.get("removed"):
                unchanged += 1
                continue
            obj["name"] = name
            obj["added"] = appids
            obj["removed"] = []
            version += 1
            collection_actions._touch(rec, version, obj, now)
            updated += 1
        else:
            cid = collections.new_collection_id(set(by_key))
            key = collections.COLLECTION_PREFIX + cid
            version += 1
            value = {"id": cid, "name": name, "added": appids, "removed": []}
            record = {
                "key": key,
                "timestamp": now,
                "value": json.dumps(value, ensure_ascii=False, separators=(",", ":")),
                "version": str(version),
                "conflictResolutionMethod": "custom",
                "strMethodId": "union-collections",
            }
            namespace.append([key, record])
            by_key[key] = record
            kept_ids.add(cid)
            clean_map[cid] = clean
            created += 1

    to_delete: set[str] = set(delete_ids or ())
    if replace_all_static:
        to_delete |= (set(live_static_by_id) - kept_ids)
    else:
        to_delete -= kept_ids

    for cid in sorted(to_delete):
        entry = live_static_by_id.get(cid)
        if not entry:
            continue
        key, rec, _obj = entry
        version += 1
        rec.clear()
        rec.update({
            "key": key,
            "timestamp": now,
            "is_deleted": True,
            "version": str(version),
        })
        deleted += 1

    return created, updated, deleted, unchanged, clean_map


def apply_collection_batch(
    ctx,
    desired_static: list[dict[str, Any]],
    *,
    delete_ids: set[str] | None = None,
    replace_all_static: bool = False,
    meta_updates: dict[str, Any] | None = None,
    restart: bool = True,
    log: Callable[[str], None] | None = None,
) -> BatchSyncResult:
    """Atomically back up, close Steam if running, apply all collection edits, and restart."""
    stats_holder: dict[str, Any] = {}

    def mutate(namespace: list):
        created, updated, deleted, unchanged, clean_map = _mutate_namespace_batch(
            namespace,
            desired_static,
            delete_ids=delete_ids,
            replace_all_static=replace_all_static,
        )
        stats_holder["created"] = created
        stats_holder["updated"] = updated
        stats_holder["deleted"] = deleted
        stats_holder["unchanged"] = unchanged
        stats_holder["clean_map"] = clean_map
        return collection_actions.ActionResult(Path(), changed=updated + deleted, created=created)

    backup_path = collection_actions._backup(ctx)
    if log:
        log(f"已备份收藏集到 {backup_path}")

    running = steamenv.steam_running()
    if running:
        if log:
            log("Steam 正在运行，正在关闭 ...")
        steamenv.close_steam(ctx.env, log=log)
        time.sleep(2.0)

    try:
        namespace = collections.load_json_array(ctx.env.namespace_file)
        mutate(namespace)
        collections.write_json_array(ctx.env.namespace_file, namespace)
        collections.update_namespaces_version(
            ctx.env.namespaces_file, 1, collections.max_version(namespace)
        )
        if restart and not steamenv.steam_running():
            try:
                steamenv.start_steam(ctx.env)
            except Exception:
                pass
    except Exception:
        try:
            for fname in ("cloud-storage-namespace-1.json", "cloud-storage-namespaces.json"):
                src = backup_path / fname
                if src.is_file():
                    shutil.copy2(src, ctx.env.cloudstorage / fname)
        except Exception:
            pass
        if (running or restart) and not steamenv.steam_running():
            try:
                steamenv.start_steam(ctx.env)
            except Exception:
                pass
        raise

    meta = load_tidy_meta()
    clean_names = dict(meta.get("clean_names") or {})
    clean_names.update(stats_holder.get("clean_map") or {})
    if delete_ids:
        for cid in delete_ids:
            clean_names.pop(cid, None)
    meta["clean_names"] = clean_names
    if meta_updates:
        for k, v in meta_updates.items():
            meta[k] = v
    save_tidy_meta(meta)
    return BatchSyncResult(
        backup=backup_path,
        created=stats_holder.get("created", 0),
        updated=stats_holder.get("updated", 0),
        deleted=stats_holder.get("deleted", 0),
        unchanged=stats_holder.get("unchanged", 0),
    )
