#!/usr/bin/env bash
# =============================================================================
# HKU GEA Corridor Sentinel — Raspberry Pi 5 (Bookworm) Setup
# =============================================================================
# Aligns with the official HKU GEA Training AI Workshop hardware kit:
#   - Board       : Raspberry Pi 5 (Bookworm, PEP-668)
#   - Servo Bus   : ESP32 servo driver (auto-detects /dev/ttyUSB*, /dev/ttyACM*, by-id)
#   - Servos      : 2x Feetech/Waveshare STS3215 (ID 1 Yaw, ID 2 Pitch @ 115200)
#   - Virtualenv  : <repo>/.venv (PEP-668 compliant isolated venv; override via --venv)
#
# NOTE (Raspberry Pi OS Bookworm / Debian 12+ PEP-668):
#   System Python marks the global environment as externally-managed (PEP 668),
#   so bare `pip install` fails. This script ALWAYS creates/activates an isolated
#   repo-local `.venv` (matching `source .venv/bin/activate` in README.md) and links
#   `~/gimbal` into site-packages when present so `scservo_sdk` is always importable.
#
# Usage:
#   bash scripts/setup_pi.sh                 # Default: creates/uses <repo>/.venv
#   bash scripts/setup_pi.sh --gimbal-venv   # Uses ~/gimbal/.venv instead
#   bash scripts/setup_pi.sh --venv /path    # Custom virtualenv path
#   bash scripts/setup_pi.sh --check         # Also run 5s Pi 5 hardware self-test
#   bash scripts/setup_pi.sh --skip-apt      # Skip apt-get package installation
#   bash scripts/setup_pi.sh --skip-frontend # Skip optional frontend npm build
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

VENV_DIR="${SENTINEL_VENV:-${PROJECT_ROOT}/.venv}"
SKIP_APT=0
SKIP_FRONTEND=0
SKIP_DESKTOP=0
RUN_CHECK=0

usage() {
    cat <<'EOF'
HKU GEA Corridor Sentinel — Raspberry Pi 5 (Bookworm) Setup

Options:
  --venv PATH       Virtual environment directory (default: <project_root>/.venv)
  --local           Create/use <project_root>/.venv (default)
  --gimbal-venv     Create/use ~/gimbal/.venv instead of <project_root>/.venv
  --check           Run scripts/check_pi5_hardware.py after installation
  --skip-apt        Skip sudo apt-get system dependency installation
  --skip-frontend   Skip building frontend/dist even if npm is available
  --skip-desktop    Skip creating ~/Desktop/Corridor-Sentinel.desktop shortcut
  -h, --help        Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --venv)
            [[ $# -ge 2 ]] || { echo "ERROR: --venv requires a path argument." >&2; exit 1; }
            VENV_DIR="$2"
            shift 2
            ;;
        --local)
            VENV_DIR="${PROJECT_ROOT}/.venv"
            shift
            ;;
        --gimbal-venv)
            VENV_DIR="${HOME}/gimbal/.venv"
            shift
            ;;
        --check)
            RUN_CHECK=1
            shift
            ;;
        --skip-apt)
            SKIP_APT=1
            shift
            ;;
        --skip-frontend)
            SKIP_FRONTEND=1
            shift
            ;;
        --skip-desktop)
            SKIP_DESKTOP=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "ERROR: Unknown option: $1" >&2
            usage >&2
            exit 1
            ;;
    esac
done

echo "========================================================================"
echo "  HKU GEA Corridor Sentinel — Raspberry Pi 5 (Bookworm) Setup"
echo "========================================================================"
if [[ -r /proc/device-tree/model ]]; then
    echo "  Host Board   : $(tr -d '\0' </proc/device-tree/model)"
fi
echo "  Project Root : ${PROJECT_ROOT}"
echo "  Target Venv  : ${VENV_DIR} (PEP-668 compliant .venv)"
echo "------------------------------------------------------------------------"

# 1. System packages (Python venv, OpenCV runtime libs, V4L2 camera tools)
if [[ "${SKIP_APT}" -eq 0 ]] && command -v apt-get >/dev/null 2>&1; then
    echo "[1/5] Installing Pi 5 Bookworm system dependencies via apt-get..."
    sudo apt-get update
    sudo apt-get install -y \
        python3 \
        python3-pip \
        python3-venv \
        python3-full \
        v4l-utils \
        libglib2.0-0 \
        libgl1 2>/dev/null || \
    sudo apt-get install -y \
        python3 \
        python3-pip \
        python3-venv \
        v4l-utils \
        libglib2.0-0
else
    echo "[1/5] Skipping apt-get installation."
fi

# 2. Ensure serial (/dev/ttyUSB*, /dev/ttyACM*) and camera (/dev/video*) permissions
echo "[2/5] Checking hardware device permissions (dialout & video groups)..."
if command -v usermod >/dev/null 2>&1 && [[ -n "${USER:-}" ]]; then
    NEED_RELOGIN=0
    for grp in dialout video; do
        if getent group "${grp}" >/dev/null 2>&1; then
            if ! id -nG "${USER}" | tr ' ' '\n' | grep -qx "${grp}"; then
                echo "      Adding user '${USER}' to group '${grp}'..."
                sudo usermod -aG "${grp}" "${USER}" || true
                NEED_RELOGIN=1
            fi
        fi
    done
    if [[ "${NEED_RELOGIN}" -eq 1 ]]; then
        echo "      NOTE: Log out and back in (or run 'newgrp dialout') for group changes to apply."
    fi
fi

# 3. Reuse existing workshop ~/gimbal/.venv via symlink (saves ~2.5 GB on Pi 5 SD)
#    or create a fresh PEP-668 compliant repo-local `.venv`.
echo "[3/5] Preparing Python .venv at ${VENV_DIR} (PEP-668 safe)..."
GIMBAL_VENV="${HOME}/gimbal/.venv"
if [[ "${VENV_DIR}" == "${PROJECT_ROOT}/.venv" ]] && [[ ! -e "${VENV_DIR}" ]] && [[ -x "${GIMBAL_VENV}/bin/python" ]]; then
    echo "      Found preinstalled workshop venv at ${GIMBAL_VENV}; symlinking ${VENV_DIR} -> ${GIMBAL_VENV}."
    ln -s "${GIMBAL_VENV}" "${VENV_DIR}"
elif [[ -L "${VENV_DIR}" ]] && [[ -x "${VENV_DIR}/bin/python" ]]; then
    echo "      Reusing linked venv: ${VENV_DIR} -> $(readlink -f "${VENV_DIR}")"
elif [[ ! -x "${VENV_DIR}/bin/python" ]]; then
    mkdir -p "$(dirname "${VENV_DIR}")"
    python3 -m venv --system-site-packages "${VENV_DIR}"
fi

# shellcheck disable=SC1091
source "${VENV_DIR}/bin/activate"

# Expose ~/gimbal on sys.path when present (official HKU GEA workshop SDK location)
if [[ -d "${HOME}/gimbal" ]]; then
    SITE_PKG="$(python -c 'import site; print(site.getsitepackages()[0])')"
    echo "${HOME}/gimbal" > "${SITE_PKG}/hku_gea_gimbal.pth"
fi

# 4. Install ONLY missing lightweight dependencies (--no-cache-dir to protect Pi 5 SD space;
#    never reinstall preinstalled torch/ultralytics/cv2/scservo_sdk if already importable).
echo "[4/5] Checking required Python packages (installing only missing ones)..."
MISSING_PKGS=()
while IFS= read -r spec; do
    [[ -n "${spec}" ]] && MISSING_PKGS+=("${spec}")
done < <(python - <<'PY'
import importlib
checks = [
    ("fastapi", "fastapi>=0.115.0,<1.0.0"),
    ("uvicorn", "uvicorn[standard]>=0.30.0,<1.0.0"),
    ("pydantic", "pydantic>=2.7.0,<3.0.0"),
    ("multipart", "python-multipart>=0.0.9"),
    ("serial", "pyserial>=3.5"),
    ("numpy", "numpy>=1.26.0"),
    ("cv2", "opencv-python-headless>=4.10.0"),
]
for mod, spec in checks:
    try:
        importlib.import_module(mod)
    except Exception:
        print(spec)
PY
)

if [[ ${#MISSING_PKGS[@]} -gt 0 ]]; then
    echo "      Installing missing packages: ${MISSING_PKGS[*]}"
    python -m pip install --no-cache-dir "${MISSING_PKGS[@]}"
else
    echo "      All core backend packages already importable — skipping pip install."
fi

if ! python -c 'import scservo_sdk' >/dev/null 2>&1; then
    echo "      scservo_sdk not found; installing ftservo-python-sdk..."
    python -m pip install --no-cache-dir ftservo-python-sdk || {
        echo "      WARNING: ftservo-python-sdk install failed; simulation fallback remains available." >&2
    }
fi

# Verify critical imports cleanly
python - <<'PY'
import importlib
for pkg in ("fastapi", "uvicorn", "pydantic", "cv2", "numpy", "serial"):
    try:
        mod = importlib.import_module(pkg)
        ver = getattr(mod, "__version__", "ok")
        print(f"      [OK] {pkg} ({ver})")
    except Exception as exc:
        print(f"      [WARN] {pkg}: {exc}")
for opt in ("scservo_sdk", "ultralytics"):
    try:
        importlib.import_module(opt)
        print(f"      [OK] {opt} (hardware/AI ready)")
    except Exception as exc:
        print(f"      [INFO] {opt} optional fallback: {exc}")
PY

# 5. Optional frontend production build (so Pi 5 serves the web console on :8000)
if [[ "${SKIP_FRONTEND}" -eq 0 ]] && [[ -f "${PROJECT_ROOT}/frontend/package.json" ]]; then
    if command -v npm >/dev/null 2>&1; then
        echo "[5/5] Building frontend SPA (frontend/dist)..."
        (
            cd "${PROJECT_ROOT}/frontend"
            if [[ -f package-lock.json ]]; then
                npm ci
            else
                npm install
            fi
            npm run build
        )
    else
        echo "[5/5] npm not found; skipping frontend build."
        echo "      TIP: Build frontend/dist on a laptop and copy it to ${PROJECT_ROOT}/frontend/dist,"
        echo "           or install Node.js 20+ on the Pi to build locally."
    fi
else
    echo "[5/5] Skipping frontend build."
fi

# Ensure runtime data directories exist
mkdir -p "${PROJECT_ROOT}/data/refs" \
         "${PROJECT_ROOT}/data/alerts" \
         "${PROJECT_ROOT}/data/negatives" \
         "${PROJECT_ROOT}/data/logs"

# Model weights: the backend never downloads weights at runtime.
#  - yolo11n.pt (COCO person model) masks passers-by; without it a person standing
#    in a spot becomes an "unknown" object.
#  - best.pt (team-trained 2-class model) must be copied in by hand.
echo "[MODELS] Checking YOLO weights in ${PROJECT_ROOT} and ${PROJECT_ROOT}/models ..."
mkdir -p "${PROJECT_ROOT}/models"
if [[ ! -f "${PROJECT_ROOT}/yolo11n.pt" ]] && [[ ! -f "${PROJECT_ROOT}/models/yolo11n.pt" ]]; then
    if [[ -f "${HOME}/gimbal/yolo11n.pt" ]]; then
        cp "${HOME}/gimbal/yolo11n.pt" "${PROJECT_ROOT}/models/yolo11n.pt"
        echo "      Copied yolo11n.pt from ~/gimbal."
    elif command -v curl >/dev/null 2>&1; then
        echo "      Downloading yolo11n.pt (Ultralytics official release asset, ~5.4 MB)..."
        curl -fL --retry 3 -o "${PROJECT_ROOT}/models/yolo11n.pt.part" \
            "https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n.pt" \
            && mv "${PROJECT_ROOT}/models/yolo11n.pt.part" "${PROJECT_ROOT}/models/yolo11n.pt" \
            || { rm -f "${PROJECT_ROOT}/models/yolo11n.pt.part"; echo "      [WARN] Download failed: copy yolo11n.pt into ${PROJECT_ROOT}/models/ by hand."; }
    fi
fi
for w in blockage.onnx; do
    [[ -f "${PROJECT_ROOT}/models/${w}" ]] && echo "      [OK] ${w}  sha256=$(sha256sum "${PROJECT_ROOT}/models/${w}" | cut -c1-16)…  (start with SENTINEL_MODEL=models/${w})"
done
for w in yolo11n.pt best.pt; do
    f=""
    [[ -f "${PROJECT_ROOT}/${w}" ]] && f="${PROJECT_ROOT}/${w}"
    [[ -z "${f}" && -f "${PROJECT_ROOT}/models/${w}" ]] && f="${PROJECT_ROOT}/models/${w}"
    if [[ -n "${f}" ]]; then
        echo "      [OK] ${w}  sha256=$(sha256sum "${f}" | cut -c1-16)…  (${f})"
    else
        echo "      [MISSING] ${w} — with a real camera the server refuses to start without best.pt"
        echo "                (or start with --allow-no-model; the UI then shows 'detector disabled')."
    fi
done

# USB camera autosuspend: the kernel default (power/control=auto, 2 s) can put the
# UVC camera to sleep between a release and a reopen, after which it may never
# deliver frames again until it is physically re-plugged. Pin UVC devices "on".
UDEV_RULE=/etc/udev/rules.d/99-sentinel-usb-camera.rules
UDEV_LINE='ACTION=="add", SUBSYSTEM=="usb", ATTR{bInterfaceClass}=="0e", RUN+="/bin/sh -c '"'"'echo on > /sys$env{DEVPATH}/../power/control'"'"'"'
if [[ -f "${UDEV_RULE}" ]]; then
    echo "      [OK] USB camera autosuspend rule present (${UDEV_RULE})."
elif sudo -n true 2>/dev/null; then
    echo "${UDEV_LINE}" | sudo tee "${UDEV_RULE}" >/dev/null && sudo udevadm control --reload-rules \
        && sudo udevadm trigger --subsystem-match=usb && echo "      [OK] Installed USB camera autosuspend rule."
    for d in /sys/bus/usb/devices/*; do
        [[ -f "$d/bInterfaceClass" ]] && grep -q "^0e$" "$d/bInterfaceClass" 2>/dev/null \
            && echo on | sudo tee "$d/../power/control" >/dev/null || true
    done
else
    echo "      [ACTION] Run once with sudo to stop the USB camera from autosuspending:"
    echo "               echo '${UDEV_LINE}' | sudo tee ${UDEV_RULE}"
    echo "               sudo udevadm control --reload-rules && sudo udevadm trigger --subsystem-match=usb"
fi

# Make launcher and field benchmark scripts executable
chmod +x "${PROJECT_ROOT}/scripts/run_sentinel.sh" \
         "${PROJECT_ROOT}/scripts/setup_pi.sh" \
         "${PROJECT_ROOT}/scripts/check_pi5_hardware.py" \
         "${PROJECT_ROOT}/scripts/test_spot_recognition.py" \
         "${PROJECT_ROOT}/scripts/run_30min_test.py" 2>/dev/null || true

# Optional 1-click Raspberry Pi 5 Desktop Launcher shortcut
DESKTOP_SHORTCUT=""
if [[ "${SKIP_DESKTOP}" -eq 0 ]] && [[ -d "${HOME}/Desktop" ]]; then
    DESKTOP_SHORTCUT="${HOME}/Desktop/Corridor-Sentinel.desktop"
    cat > "${DESKTOP_SHORTCUT}" <<EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=Corridor Sentinel (HKU GEA)
Comment=Launch HKU GEA Corridor Sentinel Dual-Axis Gimbal Vision Console
Exec=bash -lc 'cd "${PROJECT_ROOT}" && bash "${PROJECT_ROOT}/scripts/run_sentinel.sh"'
Path=${PROJECT_ROOT}
Icon=camera-web
Terminal=true
Categories=Utility;Development;
StartupNotify=true
EOF
    chmod +x "${DESKTOP_SHORTCUT}"
    if command -v gio >/dev/null 2>&1; then
        gio set "${DESKTOP_SHORTCUT}" metadata::trusted true 2>/dev/null || true
    fi
    echo "[DESKTOP] Created 1-click desktop launcher: ${DESKTOP_SHORTCUT}"
fi

# Optional 5-second Pi 5 hardware self-test
if [[ "${RUN_CHECK}" -eq 1 ]] && [[ -f "${PROJECT_ROOT}/scripts/check_pi5_hardware.py" ]]; then
    echo ""
    echo "[CHECK] Running 5-second Raspberry Pi 5 hardware self-test..."
    python "${PROJECT_ROOT}/scripts/check_pi5_hardware.py" --serial auto --cam-seconds 1.5 || true
fi

echo ""
echo "========================================================================"
echo "  Setup Complete!"
echo "========================================================================"
echo "  Detected serial ports : $(ls /dev/serial/by-id/* /dev/ttyUSB* /dev/ttyACM* 2>/dev/null | tr '\n' ' ' || echo 'none')"
echo "  Detected video inputs : $(ls /dev/video* 2>/dev/null | tr '\n' ' ' || echo 'none')"
if [[ -n "${DESKTOP_SHORTCUT}" ]]; then
    echo "  Desktop Shortcut      : ${DESKTOP_SHORTCUT}"
fi
echo ""
echo "  Next Steps:"
echo "    1. Hardware self-test : ${VENV_DIR}/bin/python scripts/check_pi5_hardware.py"
echo "    2. Live Pi 5 mode     : bash scripts/run_sentinel.sh          (auto-opens preview on HDMI)"
echo "    3. Stage Kiosk mode   : bash scripts/run_sentinel.sh --kiosk  (frameless full-screen)"
echo "    4. Headless SSH mode  : bash scripts/run_sentinel.sh --no-browser"
echo "    5. Simulation demo    : bash scripts/run_sentinel.sh --sim"
echo "    6. Safety notice      : Keep fingers clear of STS3215 gears before powering 12V."
echo "========================================================================"
