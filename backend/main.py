"""CLI entrypoint for HKU GEA Corridor Sentinel backend server.

Usage examples:
    python3 -m backend.main --port 8000 --sim --open
    python3 -m backend.main --port 8000 --serial auto --cam 0 --model best.pt
    python3 -m backend.main --port 8000 --serial auto --kiosk
    python3 -m backend.main --port 8000 --no-open
"""

from __future__ import annotations

import argparse
import logging
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from typing import Mapping, Sequence

from backend.config import Settings, set_settings

logger = logging.getLogger("sentinel.main")


def _parse_env_bool(raw: str | None) -> bool | None:
    if raw is None or not raw.strip():
        return None
    val = raw.strip().lower()
    if val in {"1", "true", "yes", "y", "on"}:
        return True
    if val in {"0", "false", "no", "n", "off"}:
        return False
    return None


def _should_auto_open(
    cli_open: bool | None,
    *,
    kiosk: bool = False,
    env: Mapping[str, str] | None = None,
    platform_name: str | None = None,
) -> bool:
    """Resolve whether to automatically launch the preview browser window.

    Precedence:
    1. Explicit CLI `--open` (True) or `--no-open` / `--no-browser` (False).
    2. `SENTINEL_AUTO_OPEN` environment variable when explicitly set.
    3. `--kiosk` / `SENTINEL_KIOSK=1` enables auto-open unless `--no-open` was set.
    4. Default ON on Linux GUI desktops (`DISPLAY` or `WAYLAND_DISPLAY` set,
       such as Raspberry Pi 5 connected to an HDMI monitor); OFF otherwise.
    """
    if cli_open is not None:
        return bool(cli_open)

    active_env = os.environ if env is None else env
    env_flag = _parse_env_bool(active_env.get("SENTINEL_AUTO_OPEN"))
    if env_flag is not None:
        return env_flag

    if kiosk:
        return True

    plat = sys.platform if platform_name is None else platform_name
    if plat.startswith("linux"):
        return bool(active_env.get("DISPLAY") or active_env.get("WAYLAND_DISPLAY"))
    return False


def _derive_status_url(url: str) -> str:
    parsed = urllib.parse.urlparse(url)
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    scheme = parsed.scheme or "http"
    return f"{scheme}://127.0.0.1:{port}/api/status"


def _wait_for_server_ready(
    status_url: str,
    timeout_sec: float = 15.0,
    poll_interval_sec: float = 0.25,
) -> bool:
    """Poll `GET /api/status` until HTTP 200 or timeout."""
    deadline = time.monotonic() + max(0.1, float(timeout_sec))
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(status_url, timeout=1.0) as resp:
                if getattr(resp, "status", 0) == 200:
                    return True
        except (urllib.error.URLError, OSError, TimeoutError, ValueError):
            pass
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        time.sleep(min(poll_interval_sec, remaining))
    return False


def _build_browser_command(
    url: str,
    kiosk: bool = False,
    *,
    platform_name: str | None = None,
    which: object = None,
) -> list[str] | None:
    """Build native app-mode Chromium/xdg-open command on Linux/Pi 5, or None for webbrowser."""
    plat = sys.platform if platform_name is None else platform_name
    if not plat.startswith("linux"):
        return None

    which_fn = which if callable(which) else shutil.which
    for candidate in ("chromium", "chromium-browser"):
        exe = which_fn(candidate)
        if exe:
            cmd = [
                str(exe),
                f"--app={url}",
                "--start-maximized",
                "--noerrdialogs",
                "--disable-infobars",
                "--disable-session-crashed-bubble",
            ]
            if kiosk:
                cmd.append("--kiosk")
            return cmd

    xdg_open = which_fn("xdg-open")
    if xdg_open:
        return [str(xdg_open), url]
    return None


def _launch_preview_browser(
    url: str,
    kiosk: bool = False,
    *,
    status_url: str | None = None,
    timeout_sec: float = 15.0,
    poll_interval_sec: float = 0.25,
    platform_name: str | None = None,
) -> bool:
    """Wait until backend `/api/status` returns 200, then open the preview console."""
    probe_url = status_url or _derive_status_url(url)
    if not _wait_for_server_ready(
        probe_url,
        timeout_sec=timeout_sec,
        poll_interval_sec=poll_interval_sec,
    ):
        logger.warning(
            "Preview browser auto-open skipped: %s did not return HTTP 200 within %.1fs.",
            probe_url,
            timeout_sec,
        )
        return False

    cmd = _build_browser_command(url, kiosk=kiosk, platform_name=platform_name)
    if cmd is not None:
        try:
            popen_kwargs: dict[str, object] = {
                "stdout": subprocess.DEVNULL,
                "stderr": subprocess.DEVNULL,
            }
            if os.name != "nt":
                popen_kwargs["start_new_session"] = True
            subprocess.Popen(cmd, **popen_kwargs)
            logger.info("Launched preview browser: %s", " ".join(cmd))
            return True
        except OSError as exc:
            logger.warning(
                "Could not launch %s (%s); falling back to webbrowser.open.",
                cmd[0],
                exc,
            )

    try:
        opened = bool(webbrowser.open(url))
        logger.info("Opened preview URL via system browser: %s (ok=%s)", url, opened)
        return opened
    except Exception as exc:
        logger.warning("System browser auto-open failed for %s: %s", url, exc)
        return False


def _start_preview_browser_thread(
    url: str,
    kiosk: bool = False,
    *,
    status_url: str | None = None,
) -> threading.Thread:
    thread = threading.Thread(
        target=_launch_preview_browser,
        args=(url,),
        kwargs={"kiosk": kiosk, "status_url": status_url},
        name="sentinel-preview-launcher",
        daemon=True,
    )
    thread.start()
    return thread


def _detect_lan_ip() -> str:
    """Best-effort local LAN IP discovery for printing Raspberry Pi access URL."""
    sock: socket.socket | None = None
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(0.2)
        sock.connect(("8.8.8.8", 80))
        return str(sock.getsockname()[0])
    except OSError:
        return "127.0.0.1"
    finally:
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass


def build_arg_parser(defaults: Settings) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python3 -m backend.main",
        description=(
            "HKU GEA Corridor Sentinel — Autonomous Dual-Axis STS3215 Gimbal "
            "Vision Console & Edge API Server"
        ),
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument(
        "--host",
        default=defaults.host,
        help="Bind host address for Uvicorn HTTP/WebSocket server.",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=defaults.port,
        help="Bind TCP port for Uvicorn HTTP/WebSocket server.",
    )
    parser.add_argument(
        "--sim",
        "--force-sim",
        dest="sim",
        action="store_true",
        default=defaults.force_sim,
        help="Force Simulation Mode (synthetic corridor camera + virtual STS3215 gimbal).",
    )
    parser.add_argument(
        "--cam-fps",
        dest="camera_fps",
        type=int,
        default=None,
        help="Requested camera frame rate (default 30; the kit's SIGMA-W420 maxes out at 30).",
    )
    parser.add_argument(
        "--set-admin-password",
        dest="set_admin_password",
        action="store_true",
        default=False,
        help="Set the web console 'admin' password (prompted, stored hashed in data/auth.json) and exit.",
    )
    parser.add_argument(
        "--allow-no-model",
        dest="allow_no_model",
        action="store_true",
        default=False,
        help=(
            "Start even if the YOLO model cannot be loaded with a real camera "
            "(detector disabled, red banner in the UI). Without it that is a startup error."
        ),
    )
    parser.add_argument(
        "--round-interval",
        dest="round_min_interval_sec",
        type=float,
        default=None,
        help="Minimum seconds between two counted patrol rounds at one spot (default 30).",
    )
    parser.add_argument(
        "--pitch-sweep",
        dest="pitch_sweep_ticks",
        type=int,
        default=None,
        help="Vertical look-around at each patrol spot, +/- servo ticks (default 300, 0 = off).",
    )
    parser.add_argument(
        "--serial",
        "--serial-port",
        dest="serial_port",
        default=defaults.serial_port,
        help=(
            "ESP32 STS3215 servo driver serial device (`auto` probes "
            "/dev/serial/by-id/*, /dev/ttyUSB*, /dev/ttyACM*; or e.g. /dev/ttyUSB0 / COM3)."
        ),
    )
    parser.add_argument(
        "--baudrate",
        type=int,
        default=defaults.baudrate,
        help="Serial baudrate for ESP32 STS3215 bus.",
    )
    parser.add_argument(
        "--cam",
        "--camera",
        dest="camera_index",
        type=int,
        default=defaults.camera_index,
        help="OpenCV USB camera device index.",
    )
    parser.add_argument(
        "--width",
        type=int,
        default=defaults.frame_width,
        help="Camera capture width in pixels.",
    )
    parser.add_argument(
        "--height",
        type=int,
        default=defaults.frame_height,
        help="Camera capture height in pixels.",
    )
    parser.add_argument(
        "--model",
        "--ebike-model",
        dest="ebike_model_path",
        default=defaults.ebike_model_path,
        help="Path to custom e-bike/bicycle YOLO weights.",
    )
    parser.add_argument(
        "--people-model",
        dest="people_model_path",
        default=defaults.people_model_path,
        help="Path to person-detection YOLO weights.",
    )
    parser.add_argument(
        "--imgsz",
        "--yolo-imgsz",
        dest="yolo_imgsz",
        type=int,
        default=defaults.yolo_imgsz,
        help="YOLO inference image size (omit for auto: 416 on ARM/Pi 5, 640 on x86).",
    )
    parser.add_argument(
        "--data-dir",
        default=str(defaults.data_dir),
        help="Directory for refs, alert snapshots, negative bank, SQLite DB & CSV logs.",
    )
    parser.add_argument(
        "--interval",
        "--check-interval",
        dest="check_interval_sec",
        type=float,
        default=defaults.check_interval_sec,
        help="Periodic CV inspection interval in seconds.",
    )
    parser.add_argument(
        "--conf",
        "--ebike-conf",
        dest="ebike_conf",
        type=float,
        default=defaults.ebike_conf,
        help="YOLO confidence threshold for hazard classification.",
    )
    parser.add_argument(
        "--recognition-mode",
        choices=("auto", "orb", "aruco"),
        default=defaults.recognition_mode,
        help="Spot recognition strategy (auto tries ArUco 0-1-2 then ORB feature match).",
    )
    parser.add_argument(
        "--repeat-threshold",
        type=int,
        default=defaults.repeat_threshold,
        help="Clear-and-redump count to flag repeat dumping (2 for demo, 3 for 7-day deploy).",
    )
    parser.add_argument(
        "--log-level",
        choices=("debug", "info", "warning", "error"),
        default="info",
        help="Uvicorn and application log verbosity.",
    )
    parser.add_argument(
        "--reload",
        action="store_true",
        default=False,
        help="Enable Uvicorn auto-reload for backend development.",
    )
    browser_group = parser.add_mutually_exclusive_group()
    browser_group.add_argument(
        "--open",
        dest="auto_open",
        action="store_true",
        default=None,
        help=(
            "Automatically open the full preview console once ready "
            "(default ON on Linux/Raspberry Pi 5 desktop with DISPLAY/WAYLAND_DISPLAY)."
        ),
    )
    browser_group.add_argument(
        "--no-open",
        "--no-browser",
        dest="auto_open",
        action="store_false",
        default=argparse.SUPPRESS,
        help="Disable automatic browser launch (recommended for headless SSH sessions).",
    )
    kiosk_default = bool(_parse_env_bool(os.environ.get("SENTINEL_KIOSK")))
    parser.add_argument(
        "--kiosk",
        action="store_true",
        default=kiosk_default,
        help="Launch Chromium preview in frameless fullscreen --kiosk mode on Pi 5.",
    )
    return parser


def _export_env(settings: Settings) -> None:
    """Sync CLI settings into `SENTINEL_*` env vars (needed for `--reload` workers)."""
    os.environ["SENTINEL_HOST"] = settings.host
    os.environ["SENTINEL_PORT"] = str(settings.port)
    os.environ["SENTINEL_SERIAL_PORT"] = settings.serial_port
    os.environ["SENTINEL_BAUDRATE"] = str(settings.baudrate)
    os.environ["SENTINEL_CAM_INDEX"] = str(settings.camera_index)
    os.environ["SENTINEL_FRAME_WIDTH"] = str(settings.frame_width)
    os.environ["SENTINEL_FRAME_HEIGHT"] = str(settings.frame_height)
    os.environ["SENTINEL_CAMERA_FPS"] = str(settings.camera_fps)
    os.environ["SENTINEL_MODEL"] = settings.ebike_model_path
    os.environ["SENTINEL_PEOPLE_MODEL"] = settings.people_model_path
    if settings.yolo_imgsz is not None:
        os.environ["SENTINEL_IMGSZ"] = str(settings.yolo_imgsz)
    else:
        os.environ.pop("SENTINEL_IMGSZ", None)
    os.environ["SENTINEL_FORCE_SIM"] = "1" if settings.force_sim else "0"
    os.environ["SENTINEL_ALLOW_NO_MODEL"] = "1" if settings.allow_no_model else "0"
    os.environ["SENTINEL_ROUND_MIN_INTERVAL_SEC"] = str(settings.round_min_interval_sec)
    os.environ["SENTINEL_OBSTRUCTION_MIN_PCT"] = str(settings.obstruction_min_pct)
    os.environ["SENTINEL_PITCH_SWEEP"] = str(settings.pitch_sweep_ticks)
    os.environ["SENTINEL_DATA_DIR"] = str(settings.data_dir)
    os.environ["SENTINEL_CHECK_INTERVAL_SEC"] = str(settings.check_interval_sec)
    os.environ["SENTINEL_EBIKE_CONF"] = str(settings.ebike_conf)
    os.environ["SENTINEL_RECOGNITION_MODE"] = settings.recognition_mode
    os.environ["SENTINEL_REPEAT_THRESHOLD"] = str(settings.repeat_threshold)


def _print_banner(
    settings: Settings,
    *,
    auto_open: bool = False,
    kiosk: bool = False,
) -> None:
    lan_ip = _detect_lan_ip()
    local_url = f"http://localhost:{settings.port}"
    lan_url = f"http://{lan_ip}:{settings.port}"
    spa_ready = (settings.frontend_dist_dir / "index.html").is_file()
    mode_label = (
        "SIMULATION (Forced via --sim / SENTINEL_FORCE_SIM)"
        if settings.force_sim
        else "AUTO-DETECT (Live STS3215 + USB Cam -> graceful sim fallback)"
    )
    spa_label = (
        f"MOUNTED ({settings.frontend_dist_dir})"
        if spa_ready
        else "NOT BUILT (run `npm run build` in frontend/ or Vite dev :5173)"
    )

    imgsz_label = (
        f"{settings.yolo_imgsz}px"
        if settings.yolo_imgsz is not None
        else f"{settings.resolved_yolo_imgsz}px (auto)"
    )
    if auto_open:
        preview_label = (
            "AUTO-OPEN (Fullscreen Kiosk Mode)"
            if kiosk
            else "AUTO-OPEN (Desktop App Window)"
        )
    else:
        preview_label = "MANUAL (Pass --open to auto-launch browser)"

    border = "=" * 72
    lines = [
        "",
        border,
        "  HKU GEA CORRIDOR SENTINEL  |  Dual-Axis STS3215 Vision Console",
        border,
        f"  Hardware Mode : {mode_label}",
        f"  Servo Bus     : {settings.serial_port} @ {settings.baudrate} baud (ID1 Yaw / ID2 Pitch)",
        f"  Camera Input  : index={settings.camera_index} ({settings.frame_width}x{settings.frame_height})",
        f"  YOLO Models   : primary={settings.ebike_model_path} | aux={settings.people_model_path} | imgsz={imgsz_label}",
        f"  Spot Patrol   : mode={settings.recognition_mode} | repeat_threshold={settings.repeat_threshold}",
        f"  Data Storage  : {settings.data_dir}",
        f"  Web Console   : {spa_label}",
        f"  Preview UI    : {preview_label}",
        "-" * 72,
        f"  Local URL     : {local_url}",
        f"  LAN URL       : {lan_url}",
        f"  API Status    : {local_url}/api/status",
        f"  MJPEG Stream  : {local_url}/api/stream?overlay=hud",
        f"  Telemetry WS  : ws://localhost:{settings.port}/ws/telemetry",
        f"  OpenAPI Docs  : {local_url}/docs",
        border,
        "",
    ]
    print("\n".join(lines), flush=True)


def _set_admin_password_interactive(settings: Settings) -> int:
    """Prompt twice for the admin password and store its PBKDF2 hash in data/auth.json."""
    import getpass

    from backend.server.auth import MIN_PASSWORD_LEN, AuthManager

    mgr = AuthManager(settings.auth_file)
    print(f"Setting the password for user 'admin' (stored as a hash in {settings.auth_file}).")
    pw1 = os.environ.get("SENTINEL_NEW_ADMIN_PASSWORD") or getpass.getpass("New admin password: ")
    pw2 = os.environ.get("SENTINEL_NEW_ADMIN_PASSWORD") or getpass.getpass("Repeat password: ")
    if pw1 != pw2:
        print("Passwords do not match; nothing changed.")
        return 1
    try:
        mgr.set_password(pw1)
    except ValueError as exc:
        print(f"{exc} (minimum {MIN_PASSWORD_LEN} characters); nothing changed.")
        return 1
    print("Admin password saved. Start the server and log in as 'admin' in the web console.")
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    env_defaults = Settings.from_env()
    parser = build_arg_parser(env_defaults)
    args = parser.parse_args(argv)

    settings = Settings.from_env(
        host=args.host,
        port=args.port,
        serial_port=args.serial_port,
        baudrate=args.baudrate,
        camera_index=args.camera_index,
        frame_width=args.width,
        frame_height=args.height,
        camera_fps=args.camera_fps,
        ebike_model_path=args.ebike_model_path,
        people_model_path=args.people_model_path,
        yolo_imgsz=args.yolo_imgsz,
        force_sim=bool(args.sim),
        allow_no_model=True if args.allow_no_model else None,
        round_min_interval_sec=args.round_min_interval_sec,
        pitch_sweep_ticks=args.pitch_sweep_ticks,
        data_dir=args.data_dir,
        check_interval_sec=args.check_interval_sec,
        ebike_conf=args.ebike_conf,
        recognition_mode=args.recognition_mode,
        repeat_threshold=max(1, int(args.repeat_threshold)),
    )
    settings.ensure_data_dirs()
    if getattr(args, "set_admin_password", False):
        return _set_admin_password_interactive(settings)
    set_settings(settings)
    _export_env(settings)

    kiosk = bool(args.kiosk)
    auto_open = _should_auto_open(args.auto_open, kiosk=kiosk)

    logging.basicConfig(
        level=getattr(logging, args.log_level.upper(), logging.INFO),
        format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
    )

    _print_banner(settings, auto_open=auto_open, kiosk=kiosk)

    try:
        import uvicorn
    except ImportError:
        print(
            "ERROR: `uvicorn` is not installed. Install backend dependencies via:\n"
            "  pip install -r backend/requirements.txt",
            file=sys.stderr,
        )
        return 1

    if auto_open:
        _start_preview_browser_thread(
            url=f"http://localhost:{settings.port}",
            kiosk=kiosk,
            status_url=f"http://127.0.0.1:{settings.port}/api/status",
        )

    if args.reload:
        uvicorn.run(
            "backend.server.app:app",
            host=settings.host,
            port=settings.port,
            log_level=args.log_level,
            reload=True,
        )
    else:
        from backend.server.app import create_app

        application = create_app(settings=settings)
        listen_sock = _low_latency_listen_socket(settings.host, settings.port)
        # Video gets a second port (default port+1): a browser allows 6 connections
        # per address across all its tabs, and every open MJPEG stream holds one.
        stream_port = int(os.environ.get("SENTINEL_STREAM_PORT", str(settings.port + 1)) or 0)
        stream_sock = _low_latency_listen_socket(settings.host, stream_port) if (listen_sock and stream_port) else None
        if stream_sock is not None:
            os.environ["SENTINEL_STREAM_PORT"] = str(stream_port)
        else:
            os.environ.pop("SENTINEL_STREAM_PORT", None)
        # Open MJPEG streams and telemetry sockets never close on their own, so a
        # graceful shutdown would wait forever (seen on the Pi: a restart hung in
        # "Waiting for connections to close"). Give them 3 s, then exit.
        if listen_sock is not None:
            config = uvicorn.Config(application, log_level=args.log_level, timeout_graceful_shutdown=3)
            server = uvicorn.Server(config)
            server.run(sockets=[s for s in (listen_sock, stream_sock) if s is not None])
        else:
            uvicorn.run(
                application,
                host=settings.host,
                port=settings.port,
                log_level=args.log_level,
                timeout_graceful_shutdown=3,
            )

    return 0


# Unsent bytes allowed to queue in the kernel per connection before the socket
# reports "not writable". Small, so a slow Wi-Fi viewer back-pressures the MJPEG
# generator (which then skips to the newest frame) instead of the kernel's
# multi-MB autotuned send buffer piling up many seconds of stale frames.
_TCP_NOTSENT_LOWAT_BYTES = 16 * 1024


def _low_latency_listen_socket(host: str, port: int) -> "socket.socket | None":
    """Bind the HTTP listener with TCP_NOTSENT_LOWAT (Linux); None -> plain uvicorn bind."""
    import socket

    if not sys.platform.startswith("linux"):
        return None
    notsent_lowat = getattr(socket, "TCP_NOTSENT_LOWAT", 25)  # 25 = Linux constant
    try:
        family = socket.AF_INET6 if ":" in host else socket.AF_INET
        sock = socket.socket(family, socket.SOCK_STREAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        # Accepted connections inherit the listener's TCP options.
        sock.setsockopt(socket.IPPROTO_TCP, notsent_lowat, _TCP_NOTSENT_LOWAT_BYTES)
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        # A restart races the old process releasing the port: wait for it (≤15 s)
        # rather than falling back to a plain bind without the video port.
        import errno
        import time as _time

        deadline = _time.monotonic() + 15.0
        while True:
            try:
                sock.bind((host, port))
                break
            except OSError as exc:
                if exc.errno != errno.EADDRINUSE or _time.monotonic() > deadline:
                    raise
                _time.sleep(0.5)
        sock.listen(128)
        sock.set_inheritable(True)
        return sock
    except OSError as exc:
        logging.getLogger("sentinel").warning(
            "Low-latency listener unavailable (%s); using default uvicorn bind.", exc
        )
        return None


if __name__ == "__main__":
    raise SystemExit(main())
