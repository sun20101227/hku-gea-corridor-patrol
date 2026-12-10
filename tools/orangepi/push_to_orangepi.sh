#!/bin/bash
# Run on the Pi 5: install npu_server.py and the RKNN models on the Orange Pi over
# the USB debug link (adb, root on the Orange Pi), then restart its NPU service.
#
# usage: push_to_orangepi.sh MAIN.rknn [EXTRA.rknn ...]
#   MAIN  is pooled over the 3 NPU cores (live video), e.g. yolo_world_x_416_v2_fp16.rknn
#   EXTRA get one copy each, e.g. blockage_fp16.rknn (the team's pile model, fusion)
# Files are looked up in the current directory; npu_server.py next to this script.
set -euo pipefail
ADB=${ADB:-~/.local/bin-adb.sh}
APP=/opt/npu/app
HERE=$(cd "$(dirname "$0")" && pwd)
[ $# -ge 1 ] || { sed -n 2,9p "$0"; exit 1; }
"$ADB" devices | grep -q $'\tdevice$' || { echo "Orange Pi not on USB (adb devices is empty)"; exit 1; }

ARGS=""
for f in "$@"; do
  [ -f "$f" ] || { echo "missing $f"; exit 1; }
  name=$(basename "$f")
  want=$(sha256sum "$f" | cut -c1-64)
  have=$("$ADB" shell "sha256sum $APP/$name 2>/dev/null | cut -c1-64" | tr -d '\r')
  if [ "$want" != "$have" ]; then
    echo "pushing $name ($(du -h "$f" | cut -f1))"
    "$ADB" push "$f" "$APP/$name.part" >/dev/null
    "$ADB" shell "mv $APP/$name.part $APP/$name"
  else
    echo "$name already up to date"
  fi
  ARGS="$ARGS --model $APP/$name"
done
"$ADB" push "$HERE/npu_server.py" "$APP/npu_server.py" >/dev/null

"$ADB" shell "sed -i 's#^ExecStart=.*#ExecStart=/opt/npu/bin/python $APP/npu_server.py$ARGS --imgsz 416 --port 9000#' /etc/systemd/system/npu-server.service && systemctl daemon-reload && systemctl restart npu-server"
echo "waiting for the NPU service..."
for i in $(seq 1 60); do
  "$ADB" shell "curl -sf localhost:9000/health" 2>/dev/null | grep -q '"ok": true' && break
  sleep 2
done
"$ADB" shell "curl -s localhost:9000/health"; echo
