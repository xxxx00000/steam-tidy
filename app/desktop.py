"""Desktop launcher powered by pywebview (Edge WebView2) with browser fallback."""

from __future__ import annotations

import ctypes
import threading
import webbrowser

from app.server import AppBackend, create_server
from steam_zh import paths


APP_TITLE = "Steam 库管家 · Steam Tidy"
APP_USER_MODEL_ID = "SteamTidy.Desktop.App"


def _set_windows_app_id() -> None:
    try:
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_USER_MODEL_ID)
    except Exception:
        pass


def _resolve_icon_path() -> str | None:
    icon_path = paths.resource_dir() / "assets" / "icon.ico"
    if icon_path.is_file():
        return str(icon_path)
    return None


def _detect_windows_bg() -> str:
    """Match native window flash background with Windows Light/Dark app preference."""
    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
        ) as key:
            val, _ = winreg.QueryValueEx(key, "AppsUseLightTheme")
            return "#f7f7f8" if int(val) == 1 else "#0d0d0f"
    except Exception:
        return "#f7f7f8"


def launch(*, browser_only: bool = False, port: int = 0) -> int:
    _set_windows_app_id()
    backend = AppBackend()
    server, _token = create_server(backend, host="127.0.0.1", port=port)
    actual_port = server.server_address[1]
    url = f"http://127.0.0.1:{actual_port}/"

    thread = threading.Thread(target=server.serve_forever, name="tidy-http", daemon=True)
    thread.start()

    if not browser_only:
        try:
            import webview

            webview.create_window(
                APP_TITLE,
                url=url,
                width=1380,
                height=880,
                min_size=(900, 640),
                background_color=_detect_windows_bg(),
            )
            webview.start(
                gui="edgechromium",
                debug=False,
                icon=_resolve_icon_path(),
            )
            server.shutdown()
            return 0
        except Exception as exc:
            print(f"[Steam Tidy] pywebview 启动失败，自动切换为浏览器打开: {exc}")

    print(f"[Steam Tidy] 服务已启动: {url}")
    print("按 Ctrl+C 停止服务。")
    webbrowser.open(url)
    try:
        thread.join()
    except KeyboardInterrupt:
        pass
    finally:
        server.shutdown()
    return 0
