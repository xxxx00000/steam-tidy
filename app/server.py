"""Local loopback REST API & static asset server for Steam Tidy."""

from __future__ import annotations

import json
import mimetypes
import secrets
import threading
import time
import traceback
from dataclasses import dataclass, field
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

from core import (
    collection_manager,
    collection_schemes,
    collection_sorter,
    cover_resolver,
    pinyin_util,
    playtime,
    series_grouper,
)
from steam_zh import (
    apply,
    cache,
    collection_actions,
    guard,
    paths,
    service,
    steamenv,
)
from steam_zh.state import State, now_ts


WEB_DIR = paths.resource_dir() / "web"


@dataclass
class TaskState:
    id: str
    kind: str
    status: str = "running"  # running | done | error
    progress_done: int = 0
    progress_total: int = 0
    message: str = ""
    logs: list[str] = field(default_factory=list)
    result: Any = None
    error: str = ""
    created_at: float = field(default_factory=time.time)

    def append_log(self, msg: str) -> None:
        self.message = msg
        self.logs.append(f"[{time.strftime('%H:%M:%S')}] {msg}")
        if len(self.logs) > 300:
            self.logs = self.logs[-300:]

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "status": self.status,
            "progress_done": self.progress_done,
            "progress_total": self.progress_total,
            "message": self.message,
            "logs": self.logs[-80:],
            "result": self.result,
            "error": self.error,
        }


class AppBackend:
    """Thread-safe controller wrapping steam_zh + core modules."""

    def __init__(self) -> None:
        paths.ensure_data()
        self._lock = threading.RLock()
        self._tasks: dict[str, TaskState] = {}
        self._cancel_flags: dict[str, threading.Event] = {}
        self._ctx: service.Context | None = None
        self._playtimes: dict[int, dict[str, int]] = {}
        self._last_error: str = ""
        self.reload()

    def reload(
        self,
        *,
        account: str | None = None,
        steam_root: str | None = None,
        all_known: bool | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            settings = State.load_settings()
            changed_settings = False
            if account is not None:
                settings["account"] = str(account).strip()
                changed_settings = True
            if steam_root is not None:
                settings["steam_root"] = str(steam_root).strip()
                changed_settings = True
            if all_known is not None:
                settings["all_known"] = bool(all_known)
                changed_settings = True

            try:
                ctx = service.load_context(settings)
                if changed_settings:
                    ctx.state.data["settings"].update(settings)
                    ctx.state.save_settings(settings)
                self._ctx = ctx
                self._playtimes = playtime.read_playtimes(ctx.env)
                self._last_error = ""
            except Exception as exc:
                self._ctx = None
                self._playtimes = {}
                self._last_error = str(exc)
            return self.bootstrap_payload()

    def _require_ctx(self) -> service.Context:
        if self._ctx is None:
            raise RuntimeError(self._last_error or "未检测到本地 Steam 目录，请在设置中手动指定")
        return self._ctx

    def _game_dict(self, g, rec: dict[str, Any], col_map: dict[int, list[str]], hidden_set: set[int], fav_set: set[int], drifted_set: set[int]) -> dict[str, Any]:
        pt = self._playtimes.get(g.appid, {})
        zh = str(rec.get("zh_name") or "").strip()
        orig = str(rec.get("orig_name") or g.original_name or g.name or "").strip()
        effective = zh or (g.name if pinyin_util.has_cjk(g.name) else orig or g.name)
        has_zh = bool(zh) or pinyin_util.has_cjk(g.name)
        return {
            "appid": g.appid,
            "name": g.name,
            "original_name": orig,
            "zh_name": zh,
            "effective_name": effective,
            "pinyin_key": pinyin_util.to_pinyin_sortas(effective),
            "initial": pinyin_util.first_letter(effective),
            "has_zh": has_zh,
            "source": str(rec.get("source") or ""),
            "name_selected_source": str(rec.get("name_selected_source") or ""),
            "name_confidence": float(rec.get("name_confidence") or 0.0),
            "candidates_count": len(rec.get("name_candidates") or []),
            "locked": bool(rec.get("locked")),
            "applied": bool(rec.get("applied")),
            "skipped": bool(rec.get("skipped")),
            "installed": bool(g.installed),
            "owned": bool(g.owned),
            "hidden": g.appid in hidden_set,
            "favorite": g.appid in fav_set,
            "drifted": g.appid in drifted_set,
            "playtime_minutes": int(pt.get("playtime_minutes", 0)),
            "last_played": int(pt.get("last_played", 0)),
            "genres": list(g.genre_names_zh),
            "tags": list(g.tag_names[:12]),
            "developers": list(g.developers),
            "publishers": list(g.publishers),
            "franchises": list(g.franchises),
            "collections": col_map.get(g.appid, []),
            "description": str(g.description or ""),
        }

    def bootstrap_payload(self) -> dict[str, Any]:
        with self._lock:
            meta = collection_manager.load_tidy_meta()
            if self._ctx is None:
                return {
                    "ok": False,
                    "error": self._last_error or "未找到 Steam 安装目录",
                    "env": None,
                    "meta": meta,
                    "games": [],
                    "collections": {"static": [], "dynamic": [], "favorites": [], "hidden": []},
                }

            ctx = self._ctx
            snap = collection_manager.read_collections_snapshot(ctx.env.namespace_file, meta)
            col_map: dict[int, list[str]] = {}
            for col in snap["static"]:
                for aid in col["appids"]:
                    col_map.setdefault(aid, []).append(col["id"])

            hidden_set = set(snap["hidden"])
            fav_set = set(snap["favorites"])
            try:
                drift = guard.scan_drift(ctx.env, ctx.state)
                drifted_set = set(drift.drifted.keys())
            except Exception:
                drifted_set = set()

            try:
                locked_cnt, total_cache = guard.lock_state(ctx.env)
            except Exception:
                locked_cnt, total_cache = 0, 0

            accounts = []
            try:
                for aid in steamenv.list_accounts(ctx.env.root):
                    accounts.append({
                        "id": aid,
                        "persona": steamenv.account_persona(ctx.env.root, aid) or aid,
                        "active": aid == ctx.env.account,
                    })
            except Exception:
                pass

            cache_info = cache.AppInfoCache.detect(ctx.env)
            games_out = [
                self._game_dict(g, ctx.state.get_app(g.appid), col_map, hidden_set, fav_set, drifted_set)
                for g in ctx.games
            ]
            games_out.sort(key=lambda x: pinyin_util.sort_key_pinyin(x["effective_name"]))

            dups = collection_schemes.find_duplicate_memberships(
                snap["static"],
                {g["appid"]: g for g in games_out},
            )
            settings = ctx.state.to_settings()
            return {
                "ok": True,
                "error": "",
                "env": {
                    "steam_root": str(ctx.env.root),
                    "account": ctx.env.account,
                    "persona": ctx.env.persona or ctx.env.account,
                    "accounts": accounts,
                    "cache_desc": cache_info.describe(),
                    "steam_running": steamenv.steam_running(),
                    "locked_files": locked_cnt,
                    "total_cache_files": total_cache,
                    "warnings": list(getattr(ctx, "warnings", [])),
                },
                "settings": {
                    "lock_appinfo": bool(settings.get("lock_appinfo", True)),
                    "restart_steam": bool(settings.get("restart_steam", True)),
                    "all_known": bool(settings.get("all_known", False)),
                    "proxy": str(settings.get("proxy") or ""),
                    "write_sortas": bool(meta.get("write_sortas", True)),
                },
                "meta": meta,
                "games": games_out,
                "collections": snap,
                "stats": {
                    "total_games": len(games_out),
                    "translated_games": sum(1 for g in games_out if g["has_zh"]),
                    "missing_zh": sum(1 for g in games_out if not g["has_zh"] and not g["skipped"]),
                    "applied_games": sum(1 for g in games_out if g["applied"]),
                    "drifted_games": len(drifted_set),
                    "static_collections": len(snap["static"]),
                    "uncategorized_games": sum(1 for g in games_out if not g["collections"] and not g["hidden"]),
                    "duplicate_games": len(dups),
                },
            }

    def get_cover_path(self, appid: int) -> Path | None:
        with self._lock:
            if self._ctx is None:
                return None
            return cover_resolver.find_cover(self._ctx.env.root, appid)

    def get_game_candidates(self, appid: int) -> dict[str, Any]:
        with self._lock:
            ctx = self._require_ctx()
            rec = ctx.state.get_app(appid)
            g = next((x for x in ctx.games if x.appid == appid), None)
            if g is None:
                raise KeyError(f"未找到游戏 {appid}")
            return {
                "appid": appid,
                "name": g.name,
                "original_name": str(rec.get("orig_name") or g.original_name or g.name),
                "zh_name": str(rec.get("zh_name") or ""),
                "source": str(rec.get("source") or ""),
                "locked": bool(rec.get("locked")),
                "skipped": bool(rec.get("skipped")),
                "candidates": list(rec.get("name_candidates") or []),
                "errors": list(rec.get("name_provider_errors") or []),
                "description": str(g.description or ""),
                "tags": list(g.tag_names or []),
            }

    def fetch_single_game_candidates(self, appid: int) -> dict[str, Any]:
        with self._lock:
            ctx = self._require_ctx()
            g = next((x for x in ctx.games if x.appid == appid), None)
            if g is None:
                raise KeyError(f"未找到游戏 {appid}")
            settings = ctx.state.to_settings()
            # Temporarily allow re-fetching if not manually edited.
            rec = ctx.state.get_app(appid)
            was_locked = bool(rec.get("locked"))
            if was_locked and rec.get("source") != "manual":
                rec["locked"] = False
            service.auto_translate(
                ctx,
                use_network=True,
                proxy=str(settings.get("proxy") or "") or None,
                games=[g],
                priority_order=settings.get("source_priority"),
            )
            ctx.state.save()
            return self.get_game_candidates(appid)

    def update_game_name(self, appid: int, body: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            ctx = self._require_ctx()
            rec = ctx.state.get_app(appid)
            if "skipped" in body:
                rec["skipped"] = bool(body["skipped"])
            if "zh_name" in body:
                zh = str(body["zh_name"] or "").strip()
                source = str(body.get("source") or "manual").strip() or "manual"
                rec["zh_name"] = zh
                rec["source"] = source
                rec["name_selected_source"] = source
                rec["name_selected_by"] = "manual"
                rec["locked"] = bool(body.get("locked", bool(zh)))
                rec["translated_at"] = now_ts()
            elif "locked" in body:
                rec["locked"] = bool(body["locked"])
            ctx.state.save()
            return self.get_game_candidates(appid)

    def update_settings(self, body: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            ctx = self._require_ctx()
            settings = ctx.state.to_settings()
            for key in ("lock_appinfo", "restart_steam", "all_known", "proxy"):
                if key in body:
                    settings[key] = body[key]
            ctx.state.save_settings(settings)
            meta = collection_manager.load_tidy_meta()
            if "write_sortas" in body:
                meta["write_sortas"] = bool(body["write_sortas"])
                collection_manager.save_tidy_meta(meta)
            return self.reload()

    # -------------------------------------------------------------- tasks
    def _spawn_task(self, kind: str, runner: Callable[[TaskState, threading.Event], Any]) -> str:
        tid = secrets.token_hex(8)
        task = TaskState(id=tid, kind=kind)
        cancel = threading.Event()
        with self._lock:
            self._tasks[tid] = task
            self._cancel_flags[tid] = cancel

        def worker() -> None:
            try:
                res = runner(task, cancel)
                task.result = res
                task.status = "done"
            except Exception as exc:
                task.error = str(exc) or exc.__class__.__name__
                task.append_log(f"失败: {task.error}")
                task.append_log(traceback.format_exc(limit=3))
                task.status = "error"

        t = threading.Thread(target=worker, name=f"tidy-{kind}-{tid[:6]}", daemon=True)
        t.start()
        return tid

    def get_task(self, tid: str) -> dict[str, Any]:
        with self._lock:
            task = self._tasks.get(tid)
            if not task:
                raise KeyError(f"任务不存在: {tid}")
            return task.to_dict()

    def cancel_task(self, tid: str) -> bool:
        with self._lock:
            ev = self._cancel_flags.get(tid)
            if ev:
                ev.set()
                return True
            return False

    def start_translate(self, body: dict[str, Any]) -> str:
        appids = body.get("appids")
        use_network = bool(body.get("use_network", True))

        def runner(task: TaskState, cancel: threading.Event):
            with self._lock:
                ctx = self._require_ctx()
                settings = ctx.state.to_settings()
                if isinstance(appids, list) and appids:
                    wanted = {int(x) for x in appids}
                    target_games = [g for g in ctx.games if g.appid in wanted]
                else:
                    target_games = list(ctx.games)

            task.progress_total = len(target_games)
            task.append_log(f"开始抓取中文游戏名（共 {len(target_games)} 款）...")

            def on_prog(done: int, total: int, label: str) -> None:
                task.progress_done = done
                task.progress_total = total
                task.message = f"正在处理 ({done}/{total}): {label}"

            res = service.auto_translate(
                ctx,
                use_network=use_network,
                proxy=str(settings.get("proxy") or "") or None,
                progress=on_prog,
                should_stop=cancel.is_set,
                games=target_games,
                priority_order=settings.get("source_priority"),
                log=task.append_log,
            )
            with self._lock:
                ctx.state.save()
            task.append_log(f"翻译完成：共更新 {len(res)} 款游戏中文名")
            return {"updated": len(res), "cancelled": cancel.is_set()}

        return self._spawn_task("translate", runner)

    def start_apply_names(self, body: dict[str, Any]) -> str:
        raw_ids = body.get("appids")
        selected = {int(x) for x in raw_ids} if isinstance(raw_ids, list) and raw_ids else None
        restart = body.get("restart")
        lock_appinfo = body.get("lock_appinfo")
        write_sortas = body.get("write_sortas")

        def runner(task: TaskState, _cancel: threading.Event):
            with self._lock:
                ctx = self._require_ctx()
                settings = ctx.state.to_settings()
                meta = collection_manager.load_tidy_meta()
            do_restart = bool(settings.get("restart_steam", True)) if restart is None else bool(restart)
            do_lock = bool(settings.get("lock_appinfo", True)) if lock_appinfo is None else bool(lock_appinfo)
            do_sortas = bool(meta.get("write_sortas", True)) if write_sortas is None else bool(write_sortas)

            task.append_log("准备备份并写入游戏中文名到 Steam 缓存 ...")
            res = service.do_apply_names(
                ctx,
                selected=selected,
                restart=do_restart,
                lock_appinfo=do_lock,
                progress=task.append_log,
                log=task.append_log,
                write_sortas=do_sortas,
                should_stop=_cancel.is_set,
            )
            self.reload()
            return {
                "names_applied": res.names_applied,
                "names_expected": res.names_expected,
                "acfs_updated": res.acfs_updated,
                "locked_shards": res.locked_shards,
                "backup": str(res.backup) if res.backup else "",
                "warnings": list(res.warnings),
            }

        return self._spawn_task("apply_names", runner)

    # ------------------------------------------------- series & multi-schemes
    def _candidate_games_for_scheme(
        self,
        ctx: service.Context,
        snap: dict[str, Any],
        *,
        scope: str = "all",
        ignore_hidden: bool = True,
    ) -> list[dict[str, Any]]:
        categorized_ids: set[int] = set()
        for col in snap["static"]:
            categorized_ids.update(col["appids"])
        hidden_ids = set(snap["hidden"])

        candidates: list[dict[str, Any]] = []
        for g in ctx.games:
            rec = ctx.state.get_app(g.appid)
            if rec.get("skipped"):
                continue
            if ignore_hidden and g.appid in hidden_ids:
                continue
            if scope == "uncategorized" and g.appid in categorized_ids:
                continue
            pt = self._playtimes.get(g.appid, {})
            zh = str(rec.get("zh_name") or "").strip()
            orig = str(rec.get("orig_name") or g.original_name or g.name).strip()
            effective = zh or (g.name if pinyin_util.has_cjk(g.name) else orig or g.name)
            candidates.append({
                "appid": g.appid,
                "name": g.name,
                "original_name": orig,
                "zh_name": zh,
                "effective_name": effective,
                "genres": list(g.genre_names_zh),
                "tags": list(g.tag_names),
                "developers": list(g.developers),
                "publishers": list(g.publishers),
                "franchises": list(g.franchises),
                "installed": bool(g.installed),
                "playtime_minutes": int(pt.get("playtime_minutes", 0)),
            })
        return candidates

    def preview_series_groups(self, body: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            ctx = self._require_ctx()
            meta = collection_manager.load_tidy_meta()
            snap = collection_manager.read_collections_snapshot(ctx.env.namespace_file, meta)

            scope = str(body.get("scope") or "all")
            ignore_hidden = bool(body.get("ignore_hidden", True))
            series_suffix = str(body.get("series_suffix") or "")
            standalone_mode = str(body.get("standalone_mode") or "own_name")
            single_series_to_series = bool(body.get("single_series_to_series", True))
            overrides = body.get("overrides") if isinstance(body.get("overrides"), dict) else None

            candidates = self._candidate_games_for_scheme(
                ctx, snap, scope=scope, ignore_hidden=ignore_hidden
            )
            rules_path = paths.data_dir() / "series_rules.json"
            return series_grouper.build_series_groups(
                candidates,
                rules_path=rules_path,
                series_suffix=series_suffix,
                standalone_mode=standalone_mode,
                single_series_to_series=single_series_to_series,
                overrides=overrides,
            )

    def preview_scheme(self, body: dict[str, Any]) -> dict[str, Any]:
        scheme = str(body.get("scheme") or "series")
        if scheme == "series":
            return self.preview_series_groups(body)

        with self._lock:
            ctx = self._require_ctx()
            meta = collection_manager.load_tidy_meta()
            snap = collection_manager.read_collections_snapshot(ctx.env.namespace_file, meta)
            scope = str(body.get("scope") or "all")
            ignore_hidden = bool(body.get("ignore_hidden", True))
            candidates = self._candidate_games_for_scheme(
                ctx, snap, scope=scope, ignore_hidden=ignore_hidden
            )

            if scheme == "genre":
                return collection_schemes.build_genre_scheme(
                    candidates,
                    selected_types=body.get("selected_types") or [],
                    source=str(body.get("source") or "both"),
                    exclusive_primary=bool(body.get("exclusive_primary", False)),
                    min_count=int(body.get("min_count") or 1),
                )
            if scheme == "studio":
                return collection_schemes.build_studio_scheme(
                    candidates,
                    role=str(body.get("role") or "publisher"),
                    selected_studios=body.get("selected_studios") or [],
                    min_count=int(body.get("min_count") or 2),
                    exclusive_primary=bool(body.get("exclusive_primary", True)),
                )
            if scheme == "playstate":
                return collection_schemes.build_playstate_scheme(
                    candidates,
                    selected_buckets=body.get("selected_buckets") or [],
                    exclusive_primary=bool(body.get("exclusive_primary", True)),
                )
            raise ValueError(f"不支持的分类方案: {scheme}")

    @staticmethod
    def _merge_scheme_groups(
        existing_static: list[dict[str, Any]],
        groups: list[dict[str, Any]],
        *,
        replace_all: bool,
        exclusive: bool,
    ) -> tuple[list[dict[str, Any]], set[str]]:
        """Merge desired scheme groups onto existing static collections.

        When ``exclusive=True`` and ``replace_all=False``, incoming appids are
        removed from all other existing static collections, and any existing
        collection that becomes empty is scheduled for deletion.
        """
        merged: dict[str, dict[str, Any]] = {}
        originally_nonempty: set[str] = set()
        if not replace_all:
            for col in existing_static:
                cname = col["clean_name"]
                aids = list(col["appids"])
                if aids:
                    originally_nonempty.add(str(col["id"]))
                merged[cname.casefold()] = {
                    "id": col["id"],
                    "name": col["name"],
                    "clean_name": cname,
                    "appids": aids,
                    "pinned": bool(col["pinned"]),
                }

        incoming_map: dict[str, set[int]] = {}
        incoming_all: set[int] = set()
        for idx, grp in enumerate(groups):
            raw_name = str(grp.get("name") or "").strip()
            if not raw_name:
                continue
            clean = collection_sorter.strip_sort_prefix(raw_name) or raw_name
            appids = sorted({int(x) for x in (grp.get("appids") or []) if str(x).isdigit() and int(x) > 0})
            if not appids:
                continue
            key = clean.casefold()
            incoming_all.update(appids)
            incoming_map.setdefault(key, set()).update(appids)
            if key in merged:
                merged[key]["appids"] = sorted(set(merged[key]["appids"]) | set(appids))
            else:
                merged[key] = {
                    "id": f"__new_{idx}",
                    "name": clean,
                    "clean_name": clean,
                    "appids": appids,
                    "pinned": False,
                }

        auto_delete_ids: set[str] = set()
        if exclusive and not replace_all and incoming_all:
            kept_items: list[dict[str, Any]] = []
            for key, item in merged.items():
                allowed_for_this = incoming_map.get(key, set())
                to_strip = incoming_all - allowed_for_this
                if to_strip:
                    item["appids"] = [aid for aid in item["appids"] if aid not in to_strip]
                cid = str(item["id"])
                if not item["appids"] and cid in originally_nonempty and key not in incoming_map:
                    auto_delete_ids.add(cid)
                    continue
                kept_items.append(item)
            return kept_items, auto_delete_ids

        return list(merged.values()), auto_delete_ids

    def start_apply_series_groups(self, body: dict[str, Any]) -> str:
        groups = body.get("groups") or []
        replace_all = bool(body.get("replace_all_static", False))
        exclusive = bool(body.get("exclusive", True))
        auto_sort = bool(body.get("auto_sort", True))
        sort_mode = str(body.get("sort_mode") or "pinyin_asc")
        prefix_style = str(body.get("prefix_style") or "letter_numeric")
        restart = body.get("restart")

        def runner(task: TaskState, _cancel: threading.Event):
            with self._lock:
                ctx = self._require_ctx()
                settings = ctx.state.to_settings()
                meta = collection_manager.load_tidy_meta()
                snap = collection_manager.read_collections_snapshot(ctx.env.namespace_file, meta)

            do_restart = bool(settings.get("restart_steam", True)) if restart is None else bool(restart)
            items, auto_delete_ids = self._merge_scheme_groups(
                snap["static"],
                groups,
                replace_all=replace_all,
                exclusive=exclusive,
            )

            if auto_sort and items:
                preview = collection_sorter.sort_collections(
                    [{"id": x["id"], "name": x["clean_name"], "count": len(x["appids"]), "pinned": x["pinned"]} for x in items],
                    mode=sort_mode,
                    prefix_style=prefix_style,
                    pinned_ids={x["id"] for x in items if x["pinned"]},
                    saved_clean={x["id"]: x["clean_name"] for x in items},
                )
                by_id = {x["id"]: x for x in items}
                desired = []
                for p in preview:
                    src = by_id[p.id]
                    desired.append({
                        "id": "" if p.id.startswith("__new_") else p.id,
                        "name": p.new_name,
                        "clean_name": p.clean_name,
                        "appids": src["appids"],
                    })
                meta_updates = {"sort_mode": sort_mode, "prefix_style": prefix_style}
            else:
                desired = [
                    {
                        "id": "" if x["id"].startswith("__new_") else x["id"],
                        "name": x["name"],
                        "clean_name": x["clean_name"],
                        "appids": x["appids"],
                    }
                    for x in items
                ]
                meta_updates = None

            task.append_log(
                f"正在写入 {len(desired)} 个收藏夹到 Steam"
                + (f"（自动清理 {len(auto_delete_ids)} 个空旧夹）" if auto_delete_ids else "")
                + " ..."
            )
            res = collection_manager.apply_collection_batch(
                ctx,
                desired,
                delete_ids=auto_delete_ids,
                replace_all_static=replace_all,
                meta_updates=meta_updates,
                restart=do_restart,
                log=task.append_log,
            )
            self.reload()
            task.append_log(
                f"完成：新建 {res.created} 个，更新 {res.updated} 个，删除 {res.deleted} 个"
            )
            return res.to_dict()

        return self._spawn_task("apply_series", runner)

    def get_duplicate_memberships(self) -> dict[str, Any]:
        with self._lock:
            ctx = self._require_ctx()
            meta = collection_manager.load_tidy_meta()
            snap = collection_manager.read_collections_snapshot(ctx.env.namespace_file, meta)
            games_map = {}
            for g in ctx.games:
                rec = ctx.state.get_app(g.appid)
                zh = str(rec.get("zh_name") or "").strip()
                orig = str(rec.get("orig_name") or g.original_name or g.name).strip()
                effective = zh or (g.name if pinyin_util.has_cjk(g.name) else orig or g.name)
                games_map[g.appid] = {
                    "appid": g.appid,
                    "name": g.name,
                    "zh_name": zh,
                    "effective_name": effective,
                }
            dups = collection_schemes.find_duplicate_memberships(snap["static"], games_map)
            return {"duplicates": dups, "count": len(dups)}

    def start_deduplicate_collections(self, body: dict[str, Any]) -> str:
        keep_map_in = body.get("keep_map") if isinstance(body.get("keep_map"), dict) else {}
        delete_empty = bool(body.get("delete_empty", True))
        restart = body.get("restart")

        def runner(task: TaskState, _cancel: threading.Event):
            with self._lock:
                ctx = self._require_ctx()
                settings = ctx.state.to_settings()
                meta = collection_manager.load_tidy_meta()
                snap = collection_manager.read_collections_snapshot(ctx.env.namespace_file, meta)

            do_restart = bool(settings.get("restart_steam", True)) if restart is None else bool(restart)
            dups = self.get_duplicate_memberships()["duplicates"]
            keep_by_app = {d["appid"]: d["recommended_id"] for d in dups}
            for k, v in keep_map_in.items():
                if str(k).isdigit() and str(v).strip():
                    keep_by_app[int(k)] = str(v).strip()

            desired: list[dict[str, Any]] = []
            delete_ids: set[str] = set()
            for col in snap["static"]:
                cid = str(col["id"])
                new_aids = [
                    aid for aid in col["appids"]
                    if aid not in keep_by_app or keep_by_app[aid] == cid
                ]
                if not new_aids and delete_empty and col["appids"]:
                    delete_ids.add(cid)
                else:
                    desired.append({
                        "id": cid,
                        "name": col["name"],
                        "clean_name": col["clean_name"],
                        "appids": new_aids,
                    })

            task.append_log(f"正在去重 {len(keep_by_app)} 款重复游戏，清理 {len(delete_ids)} 个空收藏夹 ...")
            res = collection_manager.apply_collection_batch(
                ctx,
                desired,
                delete_ids=delete_ids,
                restart=do_restart,
                log=task.append_log,
            )
            self.reload()
            task.append_log(f"去重完成：更新 {res.updated} 个收藏夹，删除 {res.deleted} 个空收藏夹")
            return res.to_dict()

        return self._spawn_task("deduplicate", runner)

    # --------------------------------------------------------- collections
    def start_apply_collections(self, body: dict[str, Any]) -> str:
        desired = body.get("collections") or []
        delete_ids = {str(x) for x in (body.get("delete_ids") or []) if str(x).strip()}
        restart = body.get("restart")

        def runner(task: TaskState, _cancel: threading.Event):
            with self._lock:
                ctx = self._require_ctx()
                settings = ctx.state.to_settings()
            do_restart = bool(settings.get("restart_steam", True)) if restart is None else bool(restart)
            task.append_log(f"正在保存 {len(desired)} 个收藏夹变更 ...")
            res = collection_manager.apply_collection_batch(
                ctx,
                desired,
                delete_ids=delete_ids,
                replace_all_static=False,
                restart=do_restart,
                log=task.append_log,
            )
            self.reload()
            task.append_log(
                f"收藏夹同步完成：新建 {res.created}，更新 {res.updated}，删除 {res.deleted}"
            )
            return res.to_dict()

        return self._spawn_task("apply_collections", runner)

    def suggest_zh_collections(self) -> dict[str, Any]:
        with self._lock:
            ctx = self._require_ctx()
            meta = collection_manager.load_tidy_meta()
            snap = collection_manager.read_collections_snapshot(ctx.env.namespace_file, meta)
            games_by_id = {}
            for g in ctx.games:
                rec = ctx.state.get_app(g.appid)
                games_by_id[g.appid] = {
                    "appid": g.appid,
                    "name": g.name,
                    "zh_name": str(rec.get("zh_name") or (g.name if pinyin_util.has_cjk(g.name) else "")),
                }
            rules_path = paths.data_dir() / "series_rules.json"
            suggestions: list[dict[str, Any]] = []
            for col in snap["static"]:
                clean = col["clean_name"]
                if pinyin_util.has_cjk(clean):
                    continue
                col_games = [games_by_id[aid] for aid in col["appids"] if aid in games_by_id]
                zh = series_grouper.suggest_zh_collection_name(clean, col_games, rules_path=rules_path)
                if zh:
                    suggestions.append({
                        "id": col["id"],
                        "current_name": col["name"],
                        "clean_name": clean,
                        "suggested_zh": zh,
                    })
            return {"suggestions": suggestions}

    # -------------------------------------------------------------- sorting
    @staticmethod
    def _compose_sort_collections(
        snap: dict[str, Any],
        body: dict[str, Any],
    ) -> tuple[list[dict[str, Any]], set[str]]:
        """Combine existing static collections with draft delete/game-edit/new changes."""
        delete_ids = {str(x) for x in (body.get("delete_ids") or []) if str(x).strip()}
        raw_overrides = body.get("appids_overrides")
        appids_overrides: dict[str, list[int]] = {}
        if isinstance(raw_overrides, dict):
            for cid, aids in raw_overrides.items():
                if isinstance(aids, list):
                    appids_overrides[str(cid)] = sorted({
                        int(x) for x in aids if str(x).isdigit() and int(x) > 0
                    })

        working: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        for col in snap["static"]:
            cid = str(col["id"])
            if cid in delete_ids:
                continue
            appids = appids_overrides.get(cid, list(col["appids"]))
            working.append({
                "id": cid,
                "name": col["name"],
                "clean_name": col["clean_name"],
                "appids": appids,
                "count": len(appids),
                "pinned": bool(col.get("pinned")),
                "games_changed": cid in appids_overrides,
                "is_new": False,
            })
            seen_ids.add(cid)

        for nc in (body.get("new_collections") or []):
            if not isinstance(nc, dict):
                continue
            cid = str(nc.get("id") or "").strip()
            name = str(nc.get("name") or "").strip()
            if not cid or not name or cid in delete_ids or cid in seen_ids:
                continue
            raw_aids = appids_overrides.get(cid, nc.get("appids") or [])
            appids = sorted({int(x) for x in raw_aids if str(x).isdigit() and int(x) > 0})
            clean = str(nc.get("clean_name") or name).strip()
            working.append({
                "id": cid,
                "name": name,
                "clean_name": clean,
                "appids": appids,
                "count": len(appids),
                "pinned": bool(nc.get("pinned")),
                "games_changed": True,
                "is_new": True,
            })
            seen_ids.add(cid)

        return working, delete_ids

    def preview_sort(self, body: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            ctx = self._require_ctx()
            meta = collection_manager.load_tidy_meta()
            snap = collection_manager.read_collections_snapshot(ctx.env.namespace_file, meta)
            if isinstance(body.get("collections"), list):
                items = body["collections"]
            else:
                items, _del = self._compose_sort_collections(snap, body)
            mode = str(body.get("mode") or meta.get("sort_mode") or "pinyin_asc")
            prefix_style = str(body.get("prefix_style") or meta.get("prefix_style") or "letter_numeric")
            pinned_ids = set(body.get("pinned_ids") if body.get("pinned_ids") is not None else (meta.get("pinned_ids") or []))
            custom_order = list(body.get("custom_order") if body.get("custom_order") is not None else (meta.get("custom_order") or []))
            english_first = bool(body.get("english_first", False))
            saved_clean = dict(meta.get("clean_names") or {})
            for col in items:
                if col.get("is_new") and col.get("clean_name"):
                    saved_clean[str(col["id"])] = str(col["clean_name"])
            if isinstance(body.get("clean_overrides"), dict):
                saved_clean.update({str(k): str(v) for k, v in body["clean_overrides"].items()})

            preview = collection_sorter.sort_collections(
                items,
                mode=mode,
                prefix_style=prefix_style,
                pinned_ids=pinned_ids,
                custom_order=custom_order,
                saved_clean=saved_clean,
                english_first=english_first,
            )
            by_id = {str(c["id"]): c for c in items}
            out_items: list[dict[str, Any]] = []
            for p in preview:
                d = p.to_dict()
                src = by_id.get(p.id, {})
                d["appids"] = list(src.get("appids") or [])
                d["games_changed"] = bool(src.get("games_changed", False))
                d["is_new"] = bool(src.get("is_new", False))
                out_items.append(d)
            return {
                "items": out_items,
                "changed_count": sum(1 for p in preview if p.changed),
            }

    def start_apply_sort(self, body: dict[str, Any]) -> str:
        mode = str(body.get("mode") or "pinyin_asc")
        prefix_style = str(body.get("prefix_style") or "letter_numeric")
        pinned_ids = [str(x) for x in (body.get("pinned_ids") or [])]
        custom_order = [str(x) for x in (body.get("custom_order") or [])]
        english_first = bool(body.get("english_first", False))
        clean_overrides = body.get("clean_overrides") if isinstance(body.get("clean_overrides"), dict) else {}
        restart = body.get("restart")

        def runner(task: TaskState, _cancel: threading.Event):
            with self._lock:
                ctx = self._require_ctx()
                settings = ctx.state.to_settings()
                meta = collection_manager.load_tidy_meta()
                snap = collection_manager.read_collections_snapshot(ctx.env.namespace_file, meta)

            do_restart = bool(settings.get("restart_steam", True)) if restart is None else bool(restart)
            items, delete_ids = self._compose_sort_collections(snap, body)
            saved_clean = dict(meta.get("clean_names") or {})
            for col in items:
                if col.get("is_new") and col.get("clean_name"):
                    saved_clean[str(col["id"])] = str(col["clean_name"])
            saved_clean.update({str(k): str(v) for k, v in clean_overrides.items()})

            preview = collection_sorter.sort_collections(
                items,
                mode=mode,
                prefix_style=prefix_style,
                pinned_ids=set(pinned_ids),
                custom_order=custom_order,
                saved_clean=saved_clean,
                english_first=english_first,
            )
            by_id = {str(c["id"]): c for c in items}
            desired = [
                {
                    "id": "" if by_id[p.id].get("is_new") or p.id.startswith("__new_") else p.id,
                    "name": p.new_name,
                    "clean_name": p.clean_name,
                    "appids": by_id[p.id]["appids"],
                }
                for p in preview
                if p.id in by_id
            ]
            clean_pins = [x for x in pinned_ids if x not in delete_ids and not x.startswith("__new_")]
            clean_order = [p.id for p in preview if p.id not in delete_ids and not p.id.startswith("__new_")]
            task.append_log(
                f"正在同步 {len(desired)} 个收藏夹（删除 {len(delete_ids)} 个，模式 {mode} / {prefix_style}）..."
            )
            res = collection_manager.apply_collection_batch(
                ctx,
                desired,
                delete_ids=delete_ids,
                meta_updates={
                    "sort_mode": mode,
                    "prefix_style": prefix_style,
                    "pinned_ids": clean_pins,
                    "custom_order": clean_order,
                },
                restart=do_restart,
                log=task.append_log,
            )
            self.reload()
            task.append_log(
                f"收藏夹同步完成：新建 {res.created}，更新 {res.updated}，删除 {res.deleted}，未变化 {res.unchanged}"
            )
            return res.to_dict()

        return self._spawn_task("apply_sort", runner)

    # -------------------------------------------------------------- safety
    def safety_status(self) -> dict[str, Any]:
        with self._lock:
            backups = []
            if apply.BACKUP_ROOT.is_dir():
                for d in sorted(apply.BACKUP_ROOT.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
                    if not d.is_dir():
                        continue
                    has_ns = (d / "cloud-storage-namespace-1.json").is_file()
                    has_app = (d / "appinfo.vdf").is_file() or (d / "appinfo").is_dir()
                    kind = "full" if (has_app and has_ns) else ("collections" if has_ns else "appinfo")
                    backups.append({
                        "name": d.name,
                        "path": str(d),
                        "kind": kind,
                        "mtime": int(d.stat().st_mtime),
                    })
                    if len(backups) >= 20:
                        break
            if self._ctx is None:
                return {
                    "drifted": [],
                    "drift_summary": self._last_error or "未检测到 Steam 缓存（可先从下方备份恢复）",
                    "locked_files": 0,
                    "total_cache_files": 0,
                    "backups": backups,
                }
            ctx = self._ctx
            drift = guard.scan_drift(ctx.env, ctx.state)
            drifted_items = []
            for appid, cur_name in sorted(drift.drifted.items()):
                rec = ctx.state.get_app(appid)
                drifted_items.append({
                    "appid": appid,
                    "expected_zh": str(rec.get("zh_name") or ""),
                    "current_name": cur_name,
                    "refreshed": appid in drift.refreshed_drifted,
                })
            locked, total = guard.lock_state(ctx.env)
            return {
                "drifted": drifted_items,
                "drift_summary": drift.summary(),
                "locked_files": locked,
                "total_cache_files": total,
                "backups": backups,
            }

    def start_repair_drift(self, body: dict[str, Any]) -> str:
        restart = bool(body.get("restart", True))
        lock = bool(body.get("lock", True))

        def runner(task: TaskState, _cancel: threading.Event):
            with self._lock:
                ctx = self._require_ctx()
            report = guard.scan_drift(ctx.env, ctx.state)
            task.append_log(report.summary())
            res = service.do_repair_drift(
                ctx, report, restart=restart, lock=lock, allow_close=restart, log=task.append_log
            )
            self.reload()
            return {"repaired": res.repaired, "locked": res.locked, "failed": res.failed}

        return self._spawn_task("repair_drift", runner)

    def toggle_lock(self, lock: bool) -> dict[str, Any]:
        with self._lock:
            ctx = self._require_ctx()
            if lock:
                n = service.do_lock_names(ctx)
                return {"locked": n}
            n = service.do_unlock_names(ctx)
            return {"unlocked": n}

    def start_restore_backup(self, body: dict[str, Any]) -> str:
        bname = str(body.get("name") or "").strip()
        restart = bool(body.get("restart", True))

        def runner(task: TaskState, _cancel: threading.Event):
            with self._lock:
                ctx = self._require_ctx()
            target = (apply.BACKUP_ROOT / bname).resolve()
            if not target.is_dir() or apply.BACKUP_ROOT.resolve() not in target.parents:
                raise ValueError("无效的备份目录")
            has_app = (target / "appinfo.vdf").is_file() or (target / "appinfo").is_dir()
            if has_app:
                service.do_restore(ctx, target, restart=restart, log=task.append_log)
            else:
                collection_actions.restore_backup(ctx, target, log=task.append_log, restart=restart)
            self.reload()
            task.append_log(f"已从备份 {bname} 恢复")
            return {"restored": bname}

        return self._spawn_task("restore_backup", runner)

    # ------------------------------------------------------- export/import
    def export_profile(self) -> dict[str, Any]:
        with self._lock:
            ctx = self._require_ctx()
            meta = collection_manager.load_tidy_meta()
            snap = collection_manager.read_collections_snapshot(ctx.env.namespace_file, meta)
            zh_names = {}
            for k, rec in ctx.state.apps.items():
                if isinstance(rec, dict) and rec.get("zh_name"):
                    zh_names[str(k)] = {
                        "zh_name": str(rec.get("zh_name") or ""),
                        "source": str(rec.get("source") or "manual"),
                        "locked": bool(rec.get("locked")),
                    }
            return {
                "format": "steam-tidy-profile",
                "version": 1,
                "exported_at": int(time.time()),
                "account": ctx.env.account,
                "zh_names": zh_names,
                "collections": [
                    {"name": c["name"], "clean_name": c["clean_name"], "appids": c["appids"], "pinned": c["pinned"]}
                    for c in snap["static"]
                ],
                "meta": meta,
            }

    def import_profile(self, body: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            ctx = self._require_ctx()
            if body.get("format") != "steam-tidy-profile":
                raise ValueError("不是有效的 Steam Tidy 方案文件")
            imported_names = 0
            zh_names = body.get("zh_names") or {}
            if isinstance(zh_names, dict):
                for appid_str, info in zh_names.items():
                    if not str(appid_str).isdigit() or not isinstance(info, dict):
                        continue
                    zh = str(info.get("zh_name") or "").strip()
                    if not zh:
                        continue
                    ctx.state.set_app(
                        int(appid_str),
                        zh_name=zh,
                        source=str(info.get("source") or "manual"),
                        locked=bool(info.get("locked", True)),
                        translated_at=now_ts(),
                    )
                    imported_names += 1
                ctx.state.save()
            meta_in = body.get("meta")
            if isinstance(meta_in, dict):
                meta = collection_manager.load_tidy_meta()
                for k in ("sort_mode", "prefix_style", "write_sortas"):
                    if k in meta_in:
                        meta[k] = meta_in[k]
                collection_manager.save_tidy_meta(meta)
            return {
                "imported_names": imported_names,
                "collections_in_file": len(body.get("collections") or []),
            }


def create_server(backend: AppBackend, *, host: str = "127.0.0.1", port: int = 0) -> tuple[ThreadingHTTPServer, str]:
    """Create a local HTTP server bound to loopback with per-session CSRF token."""
    token = secrets.token_urlsafe(24)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:  # noqa: A002
            return  # Quiet console in desktop mode.

        def _send_json(self, payload: Any, status: int = 200) -> None:
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def _send_bytes(self, data: bytes, content_type: str, cache_ctrl: str = "no-cache") -> None:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", cache_ctrl)
            self.end_headers()
            self.wfile.write(data)

        def _check_token(self) -> bool:
            if self.headers.get("X-Tidy-Token") != token:
                self._send_json({"error": "Invalid session token"}, status=403)
                return False
            return True

        def _read_json(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            if length > 20 * 1024 * 1024:
                raise ValueError("请求体过大")
            raw = self.rfile.read(length)
            data = json.loads(raw.decode("utf-8"))
            if not isinstance(data, dict):
                raise ValueError("JSON 请求体必须为对象")
            return data

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path

            try:
                if path == "/" or path == "/index.html":
                    idx = (WEB_DIR / "index.html").read_text(encoding="utf-8")
                    idx = idx.replace("__TIDY_TOKEN__", token)
                    self._send_bytes(idx.encode("utf-8"), "text/html; charset=utf-8", "no-store")
                    return

                if path == "/favicon.ico":
                    ico = paths.resource_dir() / "assets" / "icon.ico"
                    if not ico.is_file():
                        self.send_error(404)
                        return
                    self._send_bytes(ico.read_bytes(), "image/x-icon", "public, max-age=86400")
                    return

                if path.startswith("/api/cover/"):
                    raw_id = path.split("/")[-1]
                    if not raw_id.isdigit():
                        self.send_error(404)
                        return
                    img = backend.get_cover_path(int(raw_id))
                    if img is None or not img.is_file():
                        self.send_error(404)
                        return
                    ctype = mimetypes.guess_type(img.name)[0] or "image/jpeg"
                    self._send_bytes(img.read_bytes(), ctype, "public, max-age=3600")
                    return

                if path == "/api/bootstrap":
                    if not self._check_token():
                        return
                    self._send_json(backend.bootstrap_payload())
                    return

                if path.startswith("/api/game/") and path.endswith("/candidates"):
                    if not self._check_token():
                        return
                    parts = path.strip("/").split("/")
                    if len(parts) == 4 and parts[2].isdigit():
                        self._send_json(backend.get_game_candidates(int(parts[2])))
                        return
                    self.send_error(404)
                    return

                if path.startswith("/api/tasks/"):
                    if not self._check_token():
                        return
                    tid = path.split("/")[-1]
                    self._send_json(backend.get_task(tid))
                    return

                if path == "/api/safety/status":
                    if not self._check_token():
                        return
                    self._send_json(backend.safety_status())
                    return

                if path == "/api/export/profile":
                    if not self._check_token():
                        return
                    self._send_json(backend.export_profile())
                    return

                if path == "/api/collections/duplicates":
                    if not self._check_token():
                        return
                    self._send_json(backend.get_duplicate_memberships())
                    return

                # Static assets under web/
                rel = path.lstrip("/")
                target = (WEB_DIR / rel).resolve()
                if WEB_DIR.resolve() in target.parents and target.is_file():
                    ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
                    if target.suffix == ".js":
                        ctype = "application/javascript; charset=utf-8"
                    elif target.suffix == ".css":
                        ctype = "text/css; charset=utf-8"
                    self._send_bytes(target.read_bytes(), ctype, "no-cache")
                    return

                self.send_error(404)
            except KeyError as exc:
                self._send_json({"error": str(exc)}, status=404)
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=500)

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            if not self._check_token():
                return
            try:
                body = self._read_json()

                if path == "/api/rescan":
                    self._send_json(
                        backend.reload(
                            account=body.get("account"),
                            steam_root=body.get("steam_root"),
                            all_known=body.get("all_known"),
                        )
                    )
                    return
                if path == "/api/settings":
                    self._send_json(backend.update_settings(body))
                    return
                if path.startswith("/api/game/") and path.endswith("/name"):
                    parts = path.strip("/").split("/")
                    if len(parts) == 4 and parts[2].isdigit():
                        self._send_json(backend.update_game_name(int(parts[2]), body))
                        return
                if path.startswith("/api/game/") and path.endswith("/fetch"):
                    parts = path.strip("/").split("/")
                    if len(parts) == 4 and parts[2].isdigit():
                        self._send_json(backend.fetch_single_game_candidates(int(parts[2])))
                        return
                if path == "/api/translate/start":
                    self._send_json({"task_id": backend.start_translate(body)})
                    return
                if path == "/api/apply/names":
                    self._send_json({"task_id": backend.start_apply_names(body)})
                    return
                if path == "/api/series/preview":
                    self._send_json(backend.preview_series_groups(body))
                    return
                if path == "/api/series/apply":
                    self._send_json({"task_id": backend.start_apply_series_groups(body)})
                    return
                if path == "/api/schemes/preview":
                    self._send_json(backend.preview_scheme(body))
                    return
                if path == "/api/schemes/apply":
                    self._send_json({"task_id": backend.start_apply_series_groups(body)})
                    return
                if path == "/api/collections/apply":
                    self._send_json({"task_id": backend.start_apply_collections(body)})
                    return
                if path == "/api/collections/deduplicate":
                    self._send_json({"task_id": backend.start_deduplicate_collections(body)})
                    return
                if path == "/api/collections/translate-names":
                    self._send_json(backend.suggest_zh_collections())
                    return
                if path == "/api/sort/preview":
                    self._send_json(backend.preview_sort(body))
                    return
                if path == "/api/sort/apply":
                    self._send_json({"task_id": backend.start_apply_sort(body)})
                    return
                if path == "/api/safety/repair-drift":
                    self._send_json({"task_id": backend.start_repair_drift(body)})
                    return
                if path == "/api/safety/lock":
                    self._send_json(backend.toggle_lock(True))
                    return
                if path == "/api/safety/unlock":
                    self._send_json(backend.toggle_lock(False))
                    return
                if path == "/api/safety/restore":
                    self._send_json({"task_id": backend.start_restore_backup(body)})
                    return
                if path == "/api/import/profile":
                    self._send_json(backend.import_profile(body))
                    return
                if path.startswith("/api/tasks/") and path.endswith("/cancel"):
                    parts = path.strip("/").split("/")
                    if len(parts) == 4:
                        self._send_json({"cancelled": backend.cancel_task(parts[2])})
                        return

                self._send_json({"error": f"Unknown endpoint: {path}"}, status=404)
            except KeyError as exc:
                self._send_json({"error": str(exc)}, status=404)
            except ValueError as exc:
                self._send_json({"error": str(exc)}, status=400)
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=500)

    server = ThreadingHTTPServer((host, port), Handler)
    return server, token
