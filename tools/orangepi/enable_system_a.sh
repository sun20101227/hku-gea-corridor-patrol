#!/bin/bash
# One-time (sudo): let the NPU service also load System A (team-trained gen 2) at 416 px.
set -eu
APP=/opt/npu/app
[ -f $APP/monster_fireguard_g2_416_fp16.rknn ] || { echo "missing $APP/monster_fireguard_g2_416_fp16.rknn"; exit 1; }
sed -i "s#^ExecStart=.*#ExecStart=/opt/npu/bin/python $APP/npu_server.py --model $APP/yolo_world_x_416_v2_fp16.rknn --model $APP/blockage_fp16.rknn@320 --model $APP/monster_fireguard_g2_416_fp16.rknn@416 --imgsz 416 --port 9000#" /etc/systemd/system/npu-server.service
systemctl daemon-reload
systemctl restart npu-server
for i in $(seq 1 60); do curl -sf -m 2 localhost:9000/health >/dev/null && break; sleep 1; done
curl -s localhost:9000/health; echo
echo SYSTEM-A-DONE
