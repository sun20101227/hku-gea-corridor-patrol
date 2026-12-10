#!/usr/bin/env bash
# =============================================================================
# HKU GEA Corridor Sentinel — Linux / Raspberry Pi 5 Launcher
# =============================================================================
# Auto-discovers the PEP-668 compliant Python `.venv` (<repo>/.venv or ~/gimbal/.venv),
# defaults to `--serial auto` for automatic ESP32 CH340/CP210x/CDC port discovery,
# automatically opens the full preview window on Raspberry Pi 5 GUI desktops
# (`$DISPLAY` or `$WAYLAND_DISPLAY` set, with `--kiosk` / `--no-browser` options),
# optionally runs the 5-second Pi 5 hardware self-test (`--check` / `--check-only`),
# and launches `python3 -m backend.main`.
#
# Usage examples:
#   bash scripts/run_sentinel.sh
#   bash scripts/run_sentinel.sh --kiosk
#   bash scripts/run_sentinel.sh --no-browser
#   bash scripts/run_sentinel.sh --sim
#   bash scripts/run_sentinel.sh --check
#   bash scripts/run_sentinel.sh --check-only
#   bash scripts/run_sentinel.sh --port 8000 --serial auto --cam 0 --model best.pt --imgsz 416
#   bash scripts/run_sentinel.sh --build-ui --sim
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

BUILD_UI=0
SIM_FLAG=0
RUN_CHECK=0
CHECK_ONLY=0
OPEN_MODE="auto"    # auto | open | no-open
KIOSK_FLAG=0
PORT="8000"
HOST="0.0.0.0"
SERIAL_PORT="auto"
CAM_INDEX="0"
MODEL_PATH="best.pt"
EXTRA_ARGS=()

usage() {
    cat <<'EOF'
HKU GEA Corridor Sentinel — Linux / Raspberry Pi 5 Launcher

Options:
  --sim               Force Simulation Mode (synthetic corridor + virtual STS3215)
  --host HOST         Server bind host (default: 0.0.0.0)
  --port PORT         Server TCP port (default: 8000)
  --serial DEV        ESP32 serial device or 'auto' (default: auto)
  --cam INDEX         OpenCV USB camera index (default: 0; auto-probes 0..3)
  --model PATH        Custom 2-class flammable/non-flammable YOLO model path (default: best.pt)
  --open              Always auto-open full preview browser window when ready
  --kiosk             Open frameless full-screen kiosk preview window (Pi 5 stage)
  --no-browser        Disable browser auto-open (headless SSH; alias: --no-open)
  --check             Run 5-second Pi 5 hardware self-test before launching
  --check-only        Run 5-second Pi 5 hardware self-test and exit
  --build-ui          Run `npm run build` in frontend/ before launching server
  -h, --help          Show this help message

Any additional flags (such as `--imgsz 416` or `--conf 0.4`) are forwarded
directly to `python3 -m backend.main`.
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --sim|--force-sim)
            SIM_FLAG=1
            shift
            ;;
        --host)
            [[ $# -ge 2 ]] || { echo "ERROR: --host requires a value." >&2; exit 1; }
            HOST="$2"
            shift 2
            ;;
        --port)
            [[ $# -ge 2 ]] || { echo "ERROR: --port requires a value." >&2; exit 1; }
            PORT="$2"
            shift 2
            ;;
        --serial|--serial-port)
            [[ $# -ge 2 ]] || { echo "ERROR: --serial requires a device path or 'auto'." >&2; exit 1; }
            SERIAL_PORT="$2"
            shift 2
            ;;
        --cam|--camera)
            [[ $# -ge 2 ]] || { echo "ERROR: --cam requires an index." >&2; exit 1; }
            CAM_INDEX="$2"
            shift 2
            ;;
        --model|--ebike-model)
            [[ $# -ge 2 ]] || { echo "ERROR: --model requires a path." >&2; exit 1; }
            MODEL_PATH="$2"
            shift 2
            ;;
        --open)
            OPEN_MODE="open"
            shift
            ;;
        --no-browser|--no-open)
            OPEN_MODE="no-open"
            shift
            ;;
        --kiosk)
            KIOSK_FLAG=1
            if [[ "${OPEN_MODE}" == "auto" ]]; then
                OPEN_MODE="open"
            fi
            shift
            ;;
        --check)
            RUN_CHECK=1
            shift
            ;;
        --check-only)
            RUN_CHECK=1
            CHECK_ONLY=1
            shift
            ;;
        --build-ui)
            BUILD_UI=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            EXTRA_ARGS+=("$1")
            shift
            ;;
    esac
done

cd "${PROJECT_ROOT}"

# 1. Resolve Python interpreter (reuse workshop ~/gimbal/.venv via .venv symlink when present)
if [[ ! -e "${PROJECT_ROOT}/.venv" && -x "${HOME}/gimbal/.venv/bin/python" ]]; then
    ln -s "${HOME}/gimbal/.venv" "${PROJECT_ROOT}/.venv" 2>/dev/null || true
fi
PYTHON_BIN=""
for candidate in \
    "${SENTINEL_VENV:-}/bin/python" \
    "${PROJECT_ROOT}/.venv/bin/python" \
    "${HOME}/gimbal/.venv/bin/python"; do
    if [[ -n "${candidate}" && -x "${candidate}" ]]; then
        PYTHON_BIN="${candidate}"
        break
    fi
done

if [[ -z "${PYTHON_BIN}" ]]; then
    if command -v python3 >/dev/null 2>&1; then
        PYTHON_BIN="$(command -v python3)"
        echo "[INFO] No .venv found; using system python3 (${PYTHON_BIN})."
        echo "       On Raspberry Pi OS Bookworm (PEP-668), run 'bash scripts/setup_pi.sh' to set up .venv."
    else
        echo "ERROR: Python 3 not found. Run 'bash scripts/setup_pi.sh' first." >&2
        exit 1
    fi
fi

if [[ -d "${HOME}/gimbal" ]]; then
    export PYTHONPATH="${HOME}/gimbal${PYTHONPATH:+:${PYTHONPATH}}"
fi

# 2. Optional 5-second Pi 5 hardware self-test
if [[ "${RUN_CHECK}" -eq 1 ]] && [[ -f "${PROJECT_ROOT}/scripts/check_pi5_hardware.py" ]]; then
    echo "[CHECK] Running Raspberry Pi 5 hardware self-test..."
    CHECK_EXIT=0
    "${PYTHON_BIN}" "${PROJECT_ROOT}/scripts/check_pi5_hardware.py" \
        --serial "${SERIAL_PORT}" \
        --cam "${CAM_INDEX}" \
        --model "${MODEL_PATH}" || CHECK_EXIT=$?
    if [[ "${CHECK_ONLY}" -eq 1 ]]; then
        exit "${CHECK_EXIT}"
    fi
fi

# 3. Optional frontend production build
if [[ "${BUILD_UI}" -eq 1 ]]; then
    if ! command -v npm >/dev/null 2>&1; then
        echo "ERROR: --build-ui requested, but 'npm' is not installed." >&2
        exit 1
    fi
    echo "[UI] Building frontend production bundle..."
    (
        cd "${PROJECT_ROOT}/frontend"
        if [[ ! -d node_modules ]]; then
            npm install
        fi
        npm run build
    )
fi

if [[ ! -f "${PROJECT_ROOT}/frontend/dist/index.html" ]]; then
    echo "[INFO] frontend/dist not found; backend API will still run on port ${PORT}."
    echo "       Pass --build-ui to build the web console, or run Vite dev server separately."
fi

# 4. Assemble CLI arguments and exec server cleanly (preserves SIGINT/SIGTERM)
CMD=(
    "${PYTHON_BIN}" -m backend.main
    --host "${HOST}"
    --port "${PORT}"
    --serial "${SERIAL_PORT}"
    --cam "${CAM_INDEX}"
    --model "${MODEL_PATH}"
)

if [[ "${SIM_FLAG}" -eq 1 ]]; then
    CMD+=(--sim)
fi

# 5. Raspberry Pi 5 GUI desktop auto-preview wiring (`$DISPLAY` / `$WAYLAND_DISPLAY`)
HAS_GUI_DISPLAY=0
if [[ -n "${DISPLAY:-}" || -n "${WAYLAND_DISPLAY:-}" ]]; then
    HAS_GUI_DISPLAY=1
fi

if [[ "${OPEN_MODE}" == "no-open" ]]; then
    CMD+=(--no-open)
    echo "[PREVIEW] Auto-open disabled (--no-browser / --no-open)."
elif [[ "${OPEN_MODE}" == "open" ]]; then
    CMD+=(--open)
    if [[ "${KIOSK_FLAG}" -eq 1 ]]; then
        CMD+=(--kiosk)
        echo "[PREVIEW] Kiosk stage preview enabled (--open --kiosk)."
    else
        echo "[PREVIEW] Full preview auto-open enabled (--open)."
    fi
    if [[ "${HAS_GUI_DISPLAY}" -eq 0 ]]; then
        echo "[WARN] No DISPLAY or WAYLAND_DISPLAY detected; browser launch may not appear over SSH."
    fi
else
    if [[ "${HAS_GUI_DISPLAY}" -eq 1 ]]; then
        CMD+=(--open)
        if [[ "${KIOSK_FLAG}" -eq 1 ]]; then
            CMD+=(--kiosk)
        fi
        echo "[PREVIEW] GUI desktop detected — auto-opening preview console once ready (pass --no-browser to skip)."
    else
        CMD+=(--no-open)
        echo "[PREVIEW] Headless session detected (no DISPLAY/WAYLAND_DISPLAY); open http://<pi-ip>:${PORT} from a browser."
    fi
fi

if [[ ${#EXTRA_ARGS[@]} -gt 0 ]]; then
    CMD+=("${EXTRA_ARGS[@]}")
fi

echo "[LAUNCH] Python : ${PYTHON_BIN}"
echo "[LAUNCH] Cmd    : ${CMD[*]}"
exec "${CMD[@]}"
