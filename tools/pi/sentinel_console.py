"""Corridor patrol management console: a stand-alone desktop window (not a browser).

Shows the management page of the local backend in its own application window on
the Pi's display (PyQt6 + Qt WebEngine): no address bar, no tabs, its own icon
and title. Waits for the backend to come up, keeps the admin login between runs,
and only one copy runs at a time (a second launch brings the first to the front).

    ~/.local/console-venv/bin/python tools/pi/sentinel_console.py [--url URL] [--fullscreen]

F11 toggles full screen, F5 reloads, Ctrl+Q quits.
"""

from __future__ import annotations

import argparse
import sys
import urllib.request
from pathlib import Path

from PyQt6.QtCore import QTimer, QUrl, Qt
from PyQt6.QtGui import QIcon, QKeySequence, QShortcut
from PyQt6.QtNetwork import QLocalServer, QLocalSocket
from PyQt6.QtWebEngineCore import QWebEnginePage, QWebEngineProfile, QWebEngineSettings
from PyQt6.QtWebEngineWidgets import QWebEngineView
from PyQt6.QtWidgets import QApplication, QMainWindow

APP_ID = "hku-gea-sentinel-console"
TITLE = "Burn List · 管理控制台"
WAIT_HTML = """
<html><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;
background:#F5F5F7;font-family:'Noto Sans CJK SC',sans-serif;color:#1d1d1f">
<div style="text-align:center"><div style="font-size:28px;font-weight:700">Burn List</div><div style="margin-top:4px;font-size:15px;color:#6e6e73">楼道易燃物巡检</div>
<div style="margin-top:12px;font-size:16px;color:#6e6e73">正在等待巡检后端启动…（{n} 秒）</div>
<div style="margin-top:6px;font-size:13px;color:#86868b">后端日志在「巡检后端」终端窗口里</div></div>
</body></html>
"""


def backend_up(url: str) -> bool:
    try:
        with urllib.request.urlopen(url.rstrip("/") + "/api/health", timeout=1.5) as r:  # noqa: S310 - local
            return r.status == 200
    except Exception:  # noqa: BLE001
        return False


class Console(QMainWindow):
    def __init__(self, url: str, fullscreen: bool) -> None:
        super().__init__()
        self.url = url
        self.setWindowTitle(TITLE)
        icon = Path(__file__).with_name("sentinel_icon.svg")
        if icon.exists():
            self.setWindowIcon(QIcon(str(icon)))
        self.resize(1440, 900)

        # Persistent profile: keeps the admin login cookie and settings between runs.
        store = Path.home() / ".local" / "share" / APP_ID
        self.profile = QWebEngineProfile(APP_ID, self)
        self.profile.setPersistentStoragePath(str(store / "storage"))
        self.profile.setCachePath(str(store / "cache"))
        self.profile.setPersistentCookiesPolicy(QWebEngineProfile.PersistentCookiesPolicy.ForcePersistentCookies)
        self.view = QWebEngineView(self)
        self.view.setPage(QWebEnginePage(self.profile, self.view))
        s = self.view.settings()
        s.setAttribute(QWebEngineSettings.WebAttribute.PlaybackRequiresUserGesture, False)
        s.setAttribute(QWebEngineSettings.WebAttribute.ScrollAnimatorEnabled, True)

        self.setCentralWidget(self.view)

        QShortcut(QKeySequence("F11"), self, activated=self.toggle_fullscreen)
        QShortcut(QKeySequence("F5"), self, activated=self.view.reload)
        QShortcut(QKeySequence("Ctrl+Q"), self, activated=self.close)

        self.waited = 0
        self.timer = QTimer(self)
        self.timer.timeout.connect(self.poll)
        self.timer.start(1000)
        self.poll()
        if fullscreen:
            self.showFullScreen()
        else:
            self.showMaximized()

    def poll(self) -> None:
        if backend_up(self.url):
            self.timer.stop()
            self.view.load(QUrl(self.url))
            return
        self.view.setHtml(WAIT_HTML.format(n=self.waited))
        self.waited += 1

    def toggle_fullscreen(self) -> None:
        if self.isFullScreen():
            self.showMaximized()
        else:
            self.showFullScreen()

    def bring_to_front(self) -> None:
        self.setWindowState((self.windowState() & ~Qt.WindowState.WindowMinimized) | Qt.WindowState.WindowActive)
        self.raise_()
        self.activateWindow()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://localhost:8000/")
    ap.add_argument("--fullscreen", action="store_true")
    args = ap.parse_args()

    app = QApplication(sys.argv)
    app.setApplicationName(TITLE)
    app.setDesktopFileName("sentinel-console")

    # Single instance: if one is already open, ask it to come forward and quit.
    probe = QLocalSocket()
    probe.connectToServer(APP_ID)
    if probe.waitForConnected(300):
        probe.write(b"show")
        probe.flush()
        probe.waitForBytesWritten(300)
        return 0
    QLocalServer.removeServer(APP_ID)
    server = QLocalServer()
    server.listen(APP_ID)

    win = Console(args.url, args.fullscreen)
    server.newConnection.connect(lambda: (server.nextPendingConnection(), win.bring_to_front()))
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
