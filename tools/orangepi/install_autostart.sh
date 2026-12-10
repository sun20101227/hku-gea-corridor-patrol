#!/bin/bash
# Run once on the Pi 5: start the patrol backend automatically after every boot
# (user crontab, no sudo needed). Undo: crontab -l | grep -v start_sentinel | crontab -
set -eu
cp "$(dirname "$0")/start_sentinel.sh" ~/start_sentinel.sh
chmod +x ~/start_sentinel.sh
( crontab -l 2>/dev/null | grep -v start_sentinel || true
  echo "@reboot sleep 25 && \$HOME/start_sentinel.sh >> \$HOME/start_sentinel.log 2>&1" ) | crontab -
crontab -l | grep start_sentinel
