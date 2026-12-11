#!/bin/bash
# Run once on the Pi 5 (no sudo): at desktop login open
#   1. the backend in its own terminal window ("巡检后端", live Python log), and
#   2. the management console as a stand-alone app window (not a browser);
# and put shortcuts for both on the desktop. Needs ~/.local/console-venv with PyQt6-WebEngine.
set -eu
REPO=~/hku-gea-corridor-patrol
cp "$REPO/tools/orangepi/start_sentinel.sh" ~/start_sentinel.sh && chmod +x ~/start_sentinel.sh
PY=~/.local/console-venv/bin/python
ICON=$REPO/tools/pi/sentinel_icon.svg
DESK=$(xdg-user-dir DESKTOP 2>/dev/null || echo ~/Desktop); mkdir -p "$DESK" ~/.config/autostart

backend_entry() { cat <<E
[Desktop Entry]
Type=Application
Name=巡检后端（Python 终端）
Comment=Corridor patrol backend with live log
Exec=lxterminal --title=巡检后端 --geometry=110x30 -e bash -c "\$HOME/start_sentinel.sh --foreground"
Icon=utilities-terminal
Terminal=false
E
}
console_entry() { cat <<E
[Desktop Entry]
Type=Application
Name=Burn List 控制台
Comment=Corridor flammable patrol management console
Exec=$PY $REPO/tools/pi/sentinel_console.py
Icon=$ICON
Terminal=false
StartupWMClass=sentinel-console
E
}

backend_entry > ~/.config/autostart/sentinel-backend.desktop
console_entry > ~/.config/autostart/sentinel-console.desktop
backend_entry > "$DESK/sentinel-backend.desktop"
console_entry > "$DESK/sentinel-console.desktop"
chmod +x "$DESK"/sentinel-*.desktop ~/.config/autostart/sentinel-*.desktop
# Let the file manager launch them without the "execute this file?" prompt.
for f in "$DESK"/sentinel-*.desktop; do gio set "$f" metadata::trusted true 2>/dev/null || true; done
mkdir -p ~/.local/share/applications && console_entry > ~/.local/share/applications/sentinel-console.desktop

# Without a desktop login the backend still starts (headless), 90 s after boot,
# unless the terminal window already started it.
( crontab -l 2>/dev/null | grep -v start_sentinel || true
  echo "@reboot sleep 90 && (curl -sf -m 3 http://localhost:8000/api/health >/dev/null || \$HOME/start_sentinel.sh >> \$HOME/start_sentinel.log 2>&1)" ) | crontab -
echo "installed:"; ls ~/.config/autostart/ "$DESK"; crontab -l | grep start_sentinel
