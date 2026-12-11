#!/bin/bash
# Start the patrol backend on the Pi 5, with the Orange Pi NPU when it is there.
# usage: start_sentinel.sh [--foreground] [model file in models/]
#   --foreground  run in this terminal and show the Python log live (the desktop
#                 autostart opens it in its own terminal window); otherwise detached.
#
# The backend itself keeps the NPU link alive (backend/vision/npu_link.py): it
# re-creates the USB adb forward whenever the Orange Pi appears, prefers USB,
# falls back to Wi-Fi and switches routes on failure, so the Orange Pi may be
# plugged in or powered on after this script ran. This script only finds the
# Orange Pi's Wi-Fi address (the hotspot may hand out a new one).
cd ~/hku-gea-corridor-patrol
FG=""
if [ "${1:-}" = "--foreground" ]; then FG=1; shift; fi
M=$PWD/models/${1:-yolo_world_x_416_v2.onnx}
[ -f "$M" ] || { echo "missing $M"; exit 1; }
ADB=~/.local/bin-adb.sh
[ -x "$ADB" ] && "$ADB" start-server >/dev/null 2>&1 || ADB=""

# Orange Pi on Wi-Fi: last known address first, else scan the Pi's /24 (~3 s).
WIFI=""
for ip in $(cat ~/.npu_wifi_ip 2>/dev/null); do
  curl -sf -m 2 "http://$ip:9000/health" | grep -q '"ok": true' && WIFI=$ip
done
if [ -z "$WIFI" ]; then
  NET=$(ip -4 -o addr show wlan0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | cut -d. -f1-3)
  [ -n "$NET" ] && WIFI=$(seq 1 254 | xargs -P 64 -I{} sh -c "curl -sf -m 1 http://$NET.{}:9000/health | grep -q '\"ok\": true' && echo $NET.{}" 2>/dev/null | head -1)
fi
[ -n "$WIFI" ] && echo "$WIFI" > ~/.npu_wifi_ip && echo "Orange Pi NPU on Wi-Fi: $WIFI"

pkill -u group2 -f "[b]ackend\.main --port"; sleep 2; pkill -9 -u group2 -f "[b]ackend\.main --port"
echo "===== restart $(date '+%F %T') model=$(basename $M) adb=${ADB:+yes} wifi=${WIFI:-none} =====" >> data/logs/server.log
FUSE=$PWD/models/blockage.onnx; [ -f "$FUSE" ] || FUSE=""
export SENTINEL_ADB=$ADB SENTINEL_NPU_WIFI_FILE=~/.npu_wifi_ip SENTINEL_NPU_URL=http://127.0.0.1:9000 \
  SENTINEL_FUSE_MODEL=$FUSE SENTINEL_LIVE_DETECT_HZ=10 SENTINEL_MODEL=$M \
  SENTINEL_PHOTO_MODEL=$PWD/models/yolo_world_x_416_v2.onnx SENTINEL_PEOPLE_MODEL=$PWD/models/people_yolo11n_320.onnx \
  PYTHONUNBUFFERED=1
ARGS="--port 8000 --serial auto --no-open --width 640 --height 360"
if [ -n "$FG" ]; then
  echo "楼道巡检后端 · 日志同时写入 data/logs/server.log · 关闭本窗口即停止后端"
  .venv/bin/python -m backend.main $ARGS 2>&1 | tee -a data/logs/server.log
  echo "后端已退出。按回车关闭窗口。"; read -r _
  exit 0
fi
setsid nohup .venv/bin/python -m backend.main $ARGS >> data/logs/server.log 2>&1 < /dev/null &
for i in $(seq 1 90); do curl -sf -o /dev/null http://localhost:8000/api/health && break; sleep 1; done
sleep 10
curl -s -m 5 localhost:8000/api/status | python3 -c "
import json,sys; s=json.load(sys.stdin); l=s.get('live_detection',{}); d=l.get('detections') or []; det=s.get('detector') or {}; n=det.get('npu') or {}
print('conn', s['connection'], '| cam fps', s['fps'], '| live', l.get('fps'), l.get('infer_ms'), 'ms | boxes', len(d), '| gimbal', s.get('gimbal_unavailable') or 'ok')
print('npu', n.get('last_backend'), n.get('via'), n.get('url'), '| adb', n.get('adb'), '| routes', [(r['via'], r['ok'], r['models']) for r in n.get('routes', [])])
print('fusion', det.get('fuse_model_path'), det.get('fuse_backend'))"
