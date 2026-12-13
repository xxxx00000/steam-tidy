"""Desktop launcher powered by pywebview (Edge WebView2) with browser fallback."""

from __future__ import annotations

import threading
import webbrowser

from app.server import AppBackend, create_server


APP_TITLE = "Steam 库管家 · Steam Tidy"


def launch(*, browser_only: bool = False, port: int = 0) -> int:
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
                min_size=(1060, 680),
                background_color="#0e141b",
            )
            webview.start(gui="edgechromium", debug=False)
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
