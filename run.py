"""Main entry point for Steam Tidy (Steam 库管家)."""

from __future__ import annotations

import argparse
import io
import json
import sys


def _ensure_stdio() -> None:
    """Protect --windowed PyInstaller builds where stdout/stderr may be None."""
    if sys.stdout is not None and sys.stderr is not None:
        return
    stream = io.StringIO()
    if sys.stdout is None:
        sys.stdout = stream
    if sys.stderr is None:
        sys.stderr = stream


def main(argv: list[str] | None = None) -> int:
    _ensure_stdio()
    from steam_zh import paths

    paths.ensure_data()
    parser = argparse.ArgumentParser(description="Steam 库管家 (Steam Tidy)")
    parser.add_argument("--browser", action="store_true", help="在默认浏览器中打开而非桌面窗口")
    parser.add_argument("--port", type=int, default=0, help="指定本地服务端口（默认自动分配）")
    parser.add_argument("--check-scan", action="store_true", help="只读扫描本机 Steam 库并打印摘要后退出")
    parser.add_argument("--check-out", metavar="FILE", help="配合 --check-scan 将结果写入指定 JSON 文件")
    args = parser.parse_args(argv)

    if args.check_scan:
        from app.server import AppBackend

        backend = AppBackend()
        data = backend.bootstrap_payload()
        summary = {
            "ok": data.get("ok"),
            "error": data.get("error"),
            "env": data.get("env"),
            "stats": data.get("stats"),
            "sample_games": [
                {"appid": g["appid"], "name": g["name"], "zh_name": g["zh_name"], "installed": g["installed"]}
                for g in (data.get("games") or [])[:5]
            ],
            "sample_collections": [
                {"id": c["id"], "name": c["name"], "count": c["count"]}
                for c in ((data.get("collections") or {}).get("static") or [])[:8]
            ],
        }
        text = json.dumps(summary, ensure_ascii=False, indent=2)
        if args.check_out:
            from pathlib import Path
            Path(args.check_out).write_text(text, encoding="utf-8")
        else:
            print(text)
        return 0 if data.get("ok") else 1

    from app.desktop import launch

    return launch(browser_only=args.browser, port=args.port)


if __name__ == "__main__":
    raise SystemExit(main())
