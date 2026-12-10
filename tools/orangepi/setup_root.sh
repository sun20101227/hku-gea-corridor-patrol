#!/bin/bash
# Run ON the Orange Pi with sudo (once): sudo bash /opt/npu/app/setup_root.sh
#  1) NPU service serves X v2 (pooled over the 3 cores) + the team's pile model (fusion)
#  2) the USB-C port boots in device mode, so the Pi 5 always sees the ADB link
set -e
UNIT=/etc/systemd/system/npu-server.service
sed -i 's#^ExecStart=.*#ExecStart=/opt/npu/bin/python /opt/npu/app/npu_server.py --model /opt/npu/app/yolo_world_x_416_v2_fp16.rknn --model /opt/npu/app/blockage_fp16.rknn --imgsz 416 --imgsz-extra 320 --port 9000#' "$UNIT"

cat > /etc/systemd/system/usb-otg-device.service <<'UNIT'
[Unit]
Description=USB-C OTG in device mode (ADB link to the Raspberry Pi 5)
After=usbdevice.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'mountpoint -q /sys/kernel/debug || mount -t debugfs none /sys/kernel/debug; sleep 3; echo device > /sys/kernel/debug/usb/fc000000.usb/mode; sleep 2; systemctl restart usbdevice'

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable usb-otg-device.service
systemctl restart usb-otg-device.service
systemctl restart npu-server
echo "USB mode: $(cat /sys/kernel/debug/usb/fc000000.usb/mode 2>/dev/null)  UDC: $(ls /sys/class/udc/)"
for i in $(seq 1 60); do curl -sf localhost:9000/health >/dev/null && break; sleep 2; done
curl -s localhost:9000/health; echo
echo SETUP-DONE
