#!/bin/bash
# Start the patrol backend with the Orange Pi NPU attached over USB (ADB port forward).
# usage: start_sentinel.sh [model file in models/]   (default: the model picked in the web UI, else X)
cd ~/hku-gea-corridor-patrol
M=$PWD/models/${1:-yolo_world_x_416.onnx}
[ -f "$M" ] || { echo "missing $M"; exit 1; }
# Orange Pi on USB: forward Pi localhost:9000 -> Orange Pi NPU server :9000
~/.local/bin-adb.sh start-server >/dev/null 2>&1
~/.local/bin-adb.sh forward tcp:9000 tcp:9000 >/dev/null 2>&1 && NPU="http://127.0.0.1:9000" || NPU=""
curl -sf -m 3 http://127.0.0.1:9000/health >/dev/null || { echo "Orange Pi NPU not reachable, CPU only"; NPU=""; }
pkill -u group2 -f "[b]ackend\.main --port"; sleep 2; pkill -9 -u group2 -f "[b]ackend\.main --port"
echo "===== restart $(date '+%F %T') model=$(basename $M) npu=${NPU:-none} =====" >> data/logs/server.log
HZ=6; [ -n "$NPU" ] && HZ=10
SENTINEL_LIVE_DETECT_HZ=$HZ SENTINEL_NPU_URL=$NPU SENTINEL_MODEL=$M SENTINEL_PHOTO_MODEL=$PWD/models/yolo_world_x_416.onnx SENTINEL_PEOPLE_MODEL=$PWD/models/people_yolo11n_320.onnx \
  setsid nohup .venv/bin/python -m backend.main --port 8000 --serial auto --no-open --width 640 --height 360 >> data/logs/server.log 2>&1 < /dev/null &
for i in $(seq 1 90); do curl -sf -o /dev/null http://localhost:8000/api/health && break; sleep 1; done
sleep 10
curl -s -m 5 localhost:8000/api/status | python3 -c "
import json,sys; s=json.load(sys.stdin); l=s.get('live_detection',{}); d=l.get('detections') or []; n=(s.get('detector') or {}).get('npu')
print('conn', s['connection'], '| cam fps', s['fps'], '| live', l.get('fps'), l.get('infer_ms'), 'ms | boxes', len(d)); print('npu', n)"
