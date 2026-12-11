"""FastAPI application for HKU GEA Corridor Sentinel.

Provides:
- Complete REST control & telemetry API (Section 3 of architecture contract)
- Async MJPEG live video streaming (`/api/stream?overlay=hud|diff|raw`)
- Path-traversal-protected alert snapshot serving (`/api/alerts/{filename}`)
- 5 Hz + immediate-change WebSocket telemetry broadcast (`/ws/telemetry`)
- Automatic static SPA mount for `frontend/dist` at `/` when built
"""

from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from dataclasses import asdict, is_dataclass
import inspect
import logging
import mimetypes
import os
import threading
import time
from pathlib import Path
from typing import Any, AsyncIterator, Callable

from fastapi import (
    Body,
    FastAPI,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

from backend.config import Settings, get_settings
from backend.server.auth import (
    ADMIN_USERNAME,
    SESSION_COOKIE,
    SESSION_TTL_SEC,
    AuthManager,
    is_loopback,
)
from backend.server.schemas import (
    CalibrateRequest,
    CalibrateResponse,
    CaptureRefRequest,
    CleanupActionRequest,
    GimbalJogRequest,
    GimbalMoveRequest,
    ModeRequest,
    OverlayMode,
    PatrolToggleRequest,
    PidUpdateRequest,
    RecognitionConfigRequest,
    ReviewIncidentRequest,
    SimScenarioRequest,
    ThresholdUpdateRequest,
    TorqueRequest,
    ZoneUpdateRequest,
)

logger = logging.getLogger("sentinel.server")

_ALLOWED_ALERT_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
_STREAM_TARGET_FPS = 18.0
_WS_HEARTBEAT_SEC = 0.20  # ~5 Hz steady telemetry push
_WS_MIN_PUSH_INTERVAL_SEC = 0.05  # Cap immediate burst pushes at <=20 Hz


# ---------------------------------------------------------------------------
# Internal Helpers (serialization, DI wiring, defensive method calls)
# ---------------------------------------------------------------------------


def _to_jsonable(value: Any) -> Any:
    """Recursively convert dataclasses, Pydantic models, Paths, etc. to JSON primitives."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, Path):
        return str(value)
    if hasattr(value, "model_dump") and callable(value.model_dump):
        return _to_jsonable(value.model_dump())
    if is_dataclass(value) and not isinstance(value, type):
        return _to_jsonable(asdict(value))
    if isinstance(value, dict):
        return {str(k): _to_jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_to_jsonable(v) for v in value]
    return str(value)


def _instantiate_with_signature(cls: type[Any], candidates: dict[str, Any]) -> Any:
    """Instantiate `cls` passing only keyword arguments accepted by its `__init__`."""
    sig = inspect.signature(cls.__init__)
    params = sig.parameters
    accepts_var_kw = any(
        p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()
    )
    if accepts_var_kw:
        # Prefer canonical keys when **kwargs is accepted.
        accepted = {k: v for k, v in candidates.items() if k in params}
        if accepted:
            return cls(**accepted)
    kwargs: dict[str, Any] = {}
    for name, param in params.items():
        if name == "self":
            continue
        if name in candidates:
            kwargs[name] = candidates[name]
    return cls(**kwargs)


def _call_patch_method(fn: Callable[..., Any], patch: dict[str, Any]) -> Any:
    """Invoke an engine update helper whether it expects `(patch_dict)` or `(**kwargs)`."""
    sig = inspect.signature(fn)
    params = [p for p in sig.parameters.values() if p.name != "self"]
    if not params:
        return fn()

    has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params)
    positional = [
        p
        for p in params
        if p.kind
        in (
            inspect.Parameter.POSITIONAL_ONLY,
            inspect.Parameter.POSITIONAL_OR_KEYWORD,
        )
    ]

    # Case 1: `def update_pid(self, **kwargs)`
    if has_var_kw and not positional:
        return fn(**patch)

    # Case 2: `def update_pid(self, updates: dict)` / `def update_pid(self, kwargs: dict)`
    if len(positional) == 1 and positional[0].name not in patch:
        return fn(patch)

    # Case 3: explicit keyword parameters
    if has_var_kw:
        return fn(**patch)
    accepted = {k: v for k, v in patch.items() if k in sig.parameters}
    return fn(**accepted)


def _call_optional_kwargs(
    fn: Callable[..., Any],
    required_kwargs: dict[str, Any],
    optional_kwargs: dict[str, Any],
) -> Any:
    """Call `fn` with required kwargs plus any non-None optional kwargs supported by `fn`."""
    sig = inspect.signature(fn)
    has_var_kw = any(
        p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
    )
    kwargs = dict(required_kwargs)
    for key, val in optional_kwargs.items():
        if val is not None and (has_var_kw or key in sig.parameters):
            kwargs[key] = val
    return fn(**kwargs)


# ---------------------------------------------------------------------- #
# Live-model choice (web UI)
# ---------------------------------------------------------------------- #
MODEL_LABELS: dict[str, tuple[str, str]] = {
    "yolo_world_x_416_v2": ("B 系统：YOLO-World-X + 团队词表 v2", "System B: YOLO-World-X + team vocabulary v2"),
    "yolo_world_x_416": ("YOLO-World-X 词表 v1（开放词汇预训练）", "YOLO-World-X vocabulary v1 (open-vocabulary)"),
    "open_vocab": ("YOLO-World-S（开放词汇预训练，快）", "YOLO-World-S (open-vocabulary, fast)"),
    "blockage": ("第 0 代 blockage（组员自训，只认「杂物」，分不出易燃）", "Gen 0 blockage (team, clutter only)"),
    "monster_fireguard_g1_416": ("第 1 代（团队自训）", "Gen 1 (team-trained)"),
    "monster_fireguard_g2_416": ("第 2 代（团队自训 + 公开数据）", "Gen 2 (team + public data)"),
    "monster_fireguard_g3_416": ("第 3 代（X 蒸馏，团队训练）", "Gen 3 (distilled from X, team-trained)"),
}


# The two detection systems the UI offers. A = the team's best self-trained model,
# B = the strongest open-source (open-vocabulary, pretrained) model. Both honest about
# where they come from; files are configurable for when a better generation lands.
SYSTEMS: dict[str, dict[str, str]] = {
    "A": {
        "env": "SENTINEL_SYSTEM_A_MODEL",
        "default": "monster_fireguard_g2_416_int8.onnx",
        "name_zh": "A 系统",
        "name_en": "System A",
        "desc_zh": "团队自研模型：用我们自己的数据集训练，只分易燃 / 不易燃",
        "desc_en": "Team-trained model: trained on our own dataset, flammable / non-flammable only",
    },
    "B": {
        "env": "SENTINEL_SYSTEM_B_MODEL",
        "default": "yolo_world_x_416_v2.onnx",
        "name_zh": "B 系统（增强识别）",
        "name_en": "System B (enhanced)",
        "desc_zh": "以 YOLO-World-X 预训练模型为基础，融合团队自研的杂物堆模型，配合团队设计的 45 类易燃 / 不易燃词表、§5.3 隐患评分和巡查调度，能逐件认出具体物品",
        "desc_en": "Built on the YOLO-World-X pretrained model, fused with the team's own pile model, with the team's 45-class flammable / non-flammable vocabulary, §5.3 hazard scoring and patrol scheduling; recognises individual items",
    },
}


def _system_file(settings: Any, system: str) -> Path:
    spec = SYSTEMS[system]
    name = Path(os.environ.get(spec["env"], "").strip() or spec["default"]).name
    return _model_dir(settings) / name


def _system_of(settings: Any, model_path: str) -> str | None:
    name = Path(str(model_path or "")).name
    for sid in SYSTEMS:
        if name and name == _system_file(settings, sid).name:
            return sid
    return None


def _list_systems(settings: Any) -> list[dict[str, Any]]:
    out = []
    for sid, spec in SYSTEMS.items():
        f = _system_file(settings, sid)
        out.append({
            "id": sid, "file": f.name, "available": f.is_file(),
            "name_zh": spec["name_zh"], "name_en": spec["name_en"],
            "desc_zh": spec["desc_zh"], "desc_en": spec["desc_en"],
        })
    return out


def _model_dir(settings: Any) -> Path:
    return Path(settings.resolved_ebike_model_path).resolve().parent


def _chosen_model_file(settings: Any) -> Path:
    return Path(settings.data_dir) / "active_model.txt"


def _read_chosen_model(settings: Any) -> Path | None:
    try:
        name = _chosen_model_file(settings).read_text(encoding="utf-8").strip()
    except OSError:
        return None
    path = _model_dir(settings) / Path(name).name
    return path if name and path.is_file() else None


def _list_live_models(settings: Any) -> list[dict[str, Any]]:
    from backend.vision.yolo_detector import npu_model_key

    out = []
    for f in sorted(_model_dir(settings).glob("*.onnx")):
        low = f.name.lower()
        if low.startswith("people") or low.endswith("_pre.onnx"):
            continue
        key = npu_model_key(f.name)
        zh, en = MODEL_LABELS.get(key, (f.stem, f.stem))
        out.append({"file": f.name, "key": key, "label_zh": zh, "label_en": en,
                    "size_mb": round(f.stat().st_size / 1e6, 1)})
    return out


def _build_engine(settings: Settings) -> Any:
    """Assemble hardware drivers, CV pipeline, storage, and PatrolEngine."""
    from backend.core.patrol_engine import PatrolEngine
    from backend.core.storage import StorageManager
    from backend.hardware.camera_capture import create_camera
    from backend.hardware.pid_controller import GimbalPIDController
    from backend.hardware.sts3215_driver import create_gimbal_driver
    from backend.vision.baseline_diff import BaselineDiffAnalyzer
    from backend.vision.yolo_detector import create_detector

    settings.ensure_data_dirs()

    gimbal = create_gimbal_driver(
        port=settings.serial_port,
        baudrate=settings.baudrate,
        force_sim=settings.force_sim,
    )
    pid = GimbalPIDController()
    camera = create_camera(
        index=settings.camera_index,
        width=settings.frame_width,
        height=settings.frame_height,
        force_sim=settings.force_sim,
        fps=int(getattr(settings, "camera_fps", 30)),
    )
    analyzer = BaselineDiffAnalyzer(
        min_brightness=settings.min_brightness,
        min_sharpness=settings.min_sharpness,
        min_area_frac=settings.min_area_frac,
        min_ebike_overlap=settings.min_ebike_overlap,
        enable_align=settings.enable_align,
    )
    # A live model picked in the web UI (/api/models/select) wins over the CLI/env default.
    ebike_model_path = settings.resolved_ebike_model_path
    chosen = _read_chosen_model(settings)
    if chosen is not None:
        logger.info("Using the live model chosen in the web UI: %s", chosen)
        ebike_model_path = str(chosen)
    detector = _call_optional_kwargs(
        create_detector,
        {
            "ebike_model_path": ebike_model_path,
            "people_model_path": settings.resolved_people_model_path,
            "camera": camera,
            "force_sim": settings.force_sim,
        },
        {
            "imgsz": settings.yolo_imgsz,
            "yolo_imgsz": settings.yolo_imgsz,
            # Real camera: an unloadable model is fatal unless --allow-no-model.
            "strict": bool(
                not settings.force_sim
                and not getattr(camera, "is_simulated", True)
                and not getattr(settings, "allow_no_model", False)
            ),
        },
    )

    gimbal_sim = bool(
        getattr(gimbal, "is_simulated", None)
        if getattr(gimbal, "is_simulated", None) is not None
        else getattr(gimbal.get_pose(), "simulated", settings.force_sim)
    )
    camera_sim = bool(getattr(camera, "is_simulated", settings.force_sim))
    is_simulated = bool(settings.force_sim or gimbal_sim or camera_sim)

    storage = _instantiate_with_signature(
        StorageManager,
        {
            "data_dir": settings.data_dir,
            "base_dir": settings.data_dir,
            "root_dir": settings.data_dir,
            "simulated": is_simulated,
            "is_simulated": is_simulated,
            "sim_mode": is_simulated,
            "settings": settings,
        },
    )

    engine = _instantiate_with_signature(
        PatrolEngine,
        {
            "gimbal": gimbal,
            "gimbal_driver": gimbal,
            "servo_driver": gimbal,
            "driver": gimbal,
            "pid": pid,
            "pid_controller": pid,
            "camera": camera,
            "cam": camera,
            "analyzer": analyzer,
            "diff_analyzer": analyzer,
            "baseline_analyzer": analyzer,
            "vision_analyzer": analyzer,
            "detector": detector,
            "yolo_detector": detector,
            "yolo": detector,
            "storage": storage,
            "storage_manager": storage,
            "store": storage,
            "settings": settings,
            "config": settings,
            "check_interval_sec": settings.check_interval_sec,
            "ebike_conf": settings.ebike_conf,
            "enable_align": settings.enable_align,
            "recognition_mode": settings.recognition_mode,
            "repeat_threshold": settings.repeat_threshold,
            "target_fps": float(getattr(settings, "camera_fps", 30)),
        },
    )
    return engine


# ---------------------------------------------------------------------------
# WebSocket Telemetry Broadcast Hub
# ---------------------------------------------------------------------------


class _ClientSlot:
    """Latest-only mailbox for one telemetry client.

    A slow link (phone hotspot hiccup) must never get a client silently dropped
    or a send cancelled half-way (that corrupts the socket). The hub only drops
    the newest snapshot into the slot; the client's own sender task sends it when
    the previous send has finished, skipping snapshots it was too slow for.
    """

    __slots__ = ("payload", "pong", "event")

    def __init__(self) -> None:
        self.payload: str | None = None
        self.pong = False
        self.event = asyncio.Event()


class TelemetryHub:
    """Manages `/ws/telemetry` connections and pushes snapshots at ~5 Hz + on change."""

    # A send that has not finished after this long means the TCP link is dead:
    # close the socket so the browser reconnects instead of waiting forever.
    DEAD_SEND_SEC = 20.0

    def __init__(self, get_engine: Callable[[], Any | None]) -> None:
        self._get_engine = get_engine
        self._clients: dict[WebSocket, _ClientSlot] = {}
        self._change_event: asyncio.Event | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._task: asyncio.Task[None] | None = None
        self._running = False
        self._last_push_time = 0.0

    def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._change_event = asyncio.Event()
        self._running = True
        self._task = asyncio.create_task(self._broadcast_loop(), name="ws-telemetry-hub")

    async def stop(self) -> None:
        self._running = False
        if self._change_event is not None:
            self._change_event.set()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

        clients = list(self._clients)
        self._clients.clear()
        for ws in clients:
            try:
                await ws.close(code=1001, reason="Server shutting down")
            except Exception:
                pass

    def register(self, ws: WebSocket) -> _ClientSlot:
        slot = _ClientSlot()
        self._clients[ws] = slot
        return slot

    def unregister(self, ws: WebSocket) -> None:
        slot = self._clients.pop(ws, None)
        if slot is not None:
            slot.event.set()  # wake its sender so it exits

    def is_registered(self, ws: WebSocket) -> bool:
        return ws in self._clients

    def notify_from_any_thread(self, *_args: Any, **_kwargs: Any) -> None:
        """Thread-safe trigger suitable for `PatrolEngine.register_listener(cb)`."""
        loop = self._loop
        event = self._change_event
        if loop is None or event is None or loop.is_closed():
            return
        try:
            loop.call_soon_threadsafe(event.set)
        except RuntimeError:
            pass

    def notify_change(self) -> None:
        """Request an immediate telemetry push from inside the asyncio event loop."""
        if self._change_event is not None:
            self._change_event.set()

    @staticmethod
    def encode(snapshot: Any) -> str:
        return json.dumps(_to_jsonable(snapshot), separators=(",", ":"), ensure_ascii=False)

    async def broadcast_once(self) -> None:
        if not self._clients:
            return
        engine = self._get_engine()
        if engine is None:
            return
        try:
            snapshot = await asyncio.to_thread(engine.get_snapshot_state)
            text = self.encode(snapshot)
        except Exception as exc:
            logger.debug("Telemetry snapshot failed: %s", exc)
            return
        for slot in list(self._clients.values()):
            slot.payload = text  # older unsent snapshot is simply replaced
            slot.event.set()

    async def run_sender(self, ws: WebSocket, slot: _ClientSlot) -> None:
        """Send this client's newest snapshot (and pongs) one at a time."""
        while self.is_registered(ws):
            await slot.event.wait()
            slot.event.clear()
            if not self.is_registered(ws):
                return
            outgoing: list[str] = []
            if slot.pong:
                slot.pong = False
                outgoing.append("pong")
            if slot.payload is not None:
                outgoing.append(slot.payload)
                slot.payload = None
            for text in outgoing:
                try:
                    await asyncio.wait_for(ws.send_text(text), timeout=self.DEAD_SEND_SEC)
                except Exception as exc:
                    logger.info("Telemetry client dropped (%s); closing so it reconnects.", type(exc).__name__)
                    self.unregister(ws)
                    try:
                        await ws.close(code=1011)
                    except Exception:
                        pass
                    return

    async def _broadcast_loop(self) -> None:
        assert self._change_event is not None
        loop = asyncio.get_running_loop()
        while self._running:
            try:
                await asyncio.wait_for(
                    self._change_event.wait(),
                    timeout=_WS_HEARTBEAT_SEC,
                )
            except asyncio.TimeoutError:
                pass
            except asyncio.CancelledError:
                break

            if not self._running:
                break

            self._change_event.clear()
            now = loop.time()
            elapsed = now - self._last_push_time
            if elapsed < _WS_MIN_PUSH_INTERVAL_SEC:
                await asyncio.sleep(_WS_MIN_PUSH_INTERVAL_SEC - elapsed)

            if self._clients:
                await self.broadcast_once()
                self._last_push_time = loop.time()


# ---------------------------------------------------------------------------
# FastAPI Application Factory
# ---------------------------------------------------------------------------


def create_app(
    settings: Settings | None = None,
    engine: Any | None = None,
) -> FastAPI:
    """Create and configure the Corridor Sentinel FastAPI application."""
    cfg = settings if settings is not None else get_settings()
    injected_engine = engine
    engine_holder: dict[str, Any] = {"engine": injected_engine}

    def _get_engine() -> Any | None:
        return engine_holder["engine"]

    def _require_engine() -> Any:
        eng = engine_holder["engine"]
        if eng is None:
            raise HTTPException(
                status_code=503,
                detail="Sentinel patrol engine is not initialized yet.",
            )
        return eng

    hub = TelemetryHub(_get_engine)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        active_cfg = settings if settings is not None else get_settings()
        active_cfg.ensure_data_dirs()

        eng = engine_holder["engine"]
        if eng is None:
            eng = await asyncio.to_thread(_build_engine, active_cfg)
            engine_holder["engine"] = eng

        _app.state.settings = active_cfg
        _app.state.engine = eng
        _app.state.telemetry_hub = hub

        hub.start()
        if hasattr(eng, "register_listener") and callable(eng.register_listener):
            try:
                eng.register_listener(hub.notify_from_any_thread)
            except Exception as exc:
                logger.warning("Could not register engine telemetry listener: %s", exc)

        if hasattr(eng, "start") and callable(eng.start):
            await asyncio.to_thread(eng.start)

        logger.info("Corridor Sentinel engine started.")
        try:
            yield
        finally:
            if hasattr(eng, "unregister_listener") and callable(eng.unregister_listener):
                try:
                    eng.unregister_listener(hub.notify_from_any_thread)
                except Exception:
                    pass
            await hub.stop()
            if hasattr(eng, "stop") and callable(eng.stop):
                try:
                    await asyncio.to_thread(eng.stop)
                except Exception as exc:
                    logger.warning("Error stopping PatrolEngine: %s", exc)
            if injected_engine is None:
                engine_holder["engine"] = None
            logger.info("Corridor Sentinel engine stopped cleanly.")

    fastapi_app = FastAPI(
        title="HKU GEA Corridor Sentinel API",
        version="3.2.0",
        description=(
            "HKU GEA corridor flammable-clutter patrol: 2-axis STS3215 gimbal, "
            "baseline diff + 2-class YOLO (flammable / non_flammable), exit-obstruction alerts."
        ),
        lifespan=lifespan,
    )
    fastapi_app.state.settings = cfg

    from backend.core.patrol_engine import GimbalUnavailableError

    @fastapi_app.exception_handler(GimbalUnavailableError)
    async def _gimbal_unavailable(_request: Request, exc: GimbalUnavailableError) -> JSONResponse:
        # 409: the request is fine, the rig is not (servo board missing).
        return JSONResponse(status_code=409, content={"ok": False, "detail": str(exc), "code": "gimbal_unavailable"})

    # CORS: allow Vite dev server (localhost:5173) and LAN demo clients
    fastapi_app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:4173",
            "http://127.0.0.1:4173",
            "http://localhost:8000",
            "http://127.0.0.1:8000",
        ],
        allow_origin_regex=(
            r"^https?://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?$"
        ),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # -----------------------------------------------------------------------
    # Admin login: every state-changing /api/* request needs a session cookie
    # -----------------------------------------------------------------------
    auth = AuthManager(cfg.auth_file, enabled=bool(getattr(cfg, "auth_enabled", True)))
    initial_pw = os.environ.get("SENTINEL_ADMIN_PASSWORD")
    if auth.enabled and initial_pw and not auth.password_set:
        try:
            auth.set_password(initial_pw)
            logger.info("Admin password initialised from SENTINEL_ADMIN_PASSWORD.")
        except ValueError as exc:
            logger.error("SENTINEL_ADMIN_PASSWORD rejected: %s", exc)
    fastapi_app.state.auth = auth
    control_logger = logging.getLogger("sentinel.control")

    def _client_host(request: Request) -> str:
        return request.client.host if request.client else "unknown"

    @fastapi_app.middleware("http")
    async def require_admin_for_writes(request: Request, call_next: Callable[..., Any]) -> Any:
        path = request.url.path
        mutating = request.method not in ("GET", "HEAD", "OPTIONS")
        # /api/analyze/* only analyses an uploaded photo: no gimbal, patrol or DB state
        # changes, so the stand-alone photo-analysis page works without the admin login.
        read_only_post = path.startswith("/api/auth/") or path.startswith("/api/analyze/")
        if not (mutating and path.startswith("/api/") and not read_only_post):
            return await call_next(request)
        host = _client_host(request)
        if path == "/api/gimbal/calibrate" and not is_loopback(host):
            control_logger.warning("REFUSED %s %s from %s (EEPROM writes are local-only)", request.method, path, host)
            return JSONResponse(
                status_code=403,
                content={"detail": "EEPROM calibration is only allowed from the Raspberry Pi itself.", "code": "local_only"},
            )
        if auth.enabled:
            if not auth.password_set:
                return JSONResponse(
                    status_code=401,
                    content={
                        "detail": "Admin password not set. Run: python -m backend.main --set-admin-password",
                        "code": "password_not_set",
                    },
                )
            if not auth.validate(request.cookies.get(SESSION_COOKIE)):
                return JSONResponse(status_code=401, content={"detail": "Admin login required.", "code": "login_required"})
        control_logger.info("CONTROL %s %s from %s", request.method, path, host)
        return await call_next(request)

    @fastapi_app.get("/api/auth/me", tags=["auth"])
    async def auth_me(request: Request) -> JSONResponse:
        return JSONResponse(
            content={
                "auth_enabled": auth.enabled,
                "password_set": auth.password_set,
                "authenticated": (not auth.enabled) or auth.validate(request.cookies.get(SESSION_COOKIE)),
                "username": ADMIN_USERNAME,
            }
        )

    @fastapi_app.post("/api/auth/login", tags=["auth"])
    async def auth_login(request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            body = {}
        host = _client_host(request)
        wait = auth.retry_after(host)
        if wait > 0:
            return JSONResponse(
                status_code=429,
                content={"detail": f"Too many failed attempts. Try again in {int(wait) + 1} s.", "retry_after": int(wait) + 1},
            )
        if not auth.password_set:
            return JSONResponse(
                status_code=401,
                content={"detail": "Admin password not set on the server.", "code": "password_not_set"},
            )
        token = await asyncio.to_thread(
            auth.login, str(body.get("username", "")), str(body.get("password", "")), host
        )
        if token is None:
            control_logger.warning("LOGIN FAILED from %s", host)
            return JSONResponse(status_code=401, content={"detail": "Wrong username or password.", "code": "bad_credentials"})
        control_logger.info("LOGIN admin from %s", host)
        resp = JSONResponse(content={"ok": True, "username": ADMIN_USERNAME})
        resp.set_cookie(
            SESSION_COOKIE, token, max_age=SESSION_TTL_SEC, httponly=True, samesite="strict", path="/"
        )
        return resp

    @fastapi_app.post("/api/auth/logout", tags=["auth"])
    async def auth_logout(request: Request) -> JSONResponse:
        auth.logout(request.cookies.get(SESSION_COOKIE))
        resp = JSONResponse(content={"ok": True})
        resp.delete_cookie(SESSION_COOKIE, path="/")
        return resp

    # -----------------------------------------------------------------------
    # Status, Health & Live MJPEG Video Stream
    # -----------------------------------------------------------------------

    @fastapi_app.get("/api/debug/threads", tags=["system"])
    async def get_thread_cpu(sample_sec: float = 2.0) -> dict[str, Any]:
        """Per-thread CPU % over a short sample (Linux /proc only); for performance tuning."""
        import threading as _th

        task_dir = Path("/proc/self/task")
        if not task_dir.is_dir():
            return {"ok": False, "error": "needs Linux /proc"}

        def ticks() -> dict[int, int]:
            out: dict[int, int] = {}
            for t in task_dir.iterdir():
                try:
                    fields = (t / "stat").read_text().rsplit(")", 1)[1].split()
                    out[int(t.name)] = int(fields[11]) + int(fields[12])  # utime + stime
                except (OSError, ValueError, IndexError):
                    continue
            return out

        sample = min(10.0, max(0.5, float(sample_sec)))
        a0 = ticks()
        await asyncio.sleep(sample)
        a1 = ticks()
        hz = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100
        names = {getattr(t, "native_id", None): t.name for t in _th.enumerate()}
        rows = []
        for tid, v in a1.items():
            pct = (v - a0.get(tid, v)) / hz / sample * 100.0
            if pct >= 0.5:
                rows.append({"tid": tid, "name": names.get(tid, "native (onnxruntime/opencv)"), "cpu_pct": round(pct, 1)})
        rows.sort(key=lambda r: -r["cpu_pct"])
        return {"ok": True, "sample_sec": sample, "total_pct": round(sum(r["cpu_pct"] for r in rows), 1), "threads": rows}

    @fastapi_app.get("/api/health", tags=["system"])
    async def get_health() -> dict[str, Any]:
        eng = _get_engine()
        return {
            "ok": eng is not None,
            "service": "corridor-sentinel",
            "version": "1.0.0",
            # Video is also served on its own port, so open streams never use up the
            # browser's 6 connections per address that control requests need.
            "stream_port": int(os.environ.get("SENTINEL_STREAM_PORT", "0") or 0) or None,
        }

    @fastapi_app.get("/api/status", tags=["telemetry"])
    async def get_status() -> JSONResponse:
        eng = _require_engine()
        snapshot = await asyncio.to_thread(eng.get_snapshot_state)
        return JSONResponse(content=_to_jsonable(snapshot))

    @fastapi_app.get("/api/stream", tags=["video"])
    async def stream_mjpeg(
        request: Request,
        overlay: OverlayMode = Query(
            default="hud",
            description="Video overlay mode: hud | diff | raw",
        ),
        max_frames: int | None = Query(
            default=None,
            ge=1,
            description="Optional frame cap (primarily for diagnostics/tests; omit for continuous stream).",
        ),
    ) -> StreamingResponse:
        eng = _require_engine()
        # Pace the MJPEG stream at the camera rate (was a fixed 18 FPS).
        stream_fps = max(_STREAM_TARGET_FPS, float(getattr(cfg, "camera_fps", 30) or 30))
        frame_interval = 1.0 / min(60.0, stream_fps)

        async def _mjpeg_generator() -> AsyncIterator[bytes]:
            loop = asyncio.get_running_loop()
            sent = 0
            while True:
                if await request.is_disconnected():
                    break
                tick_start = loop.time()
                try:
                    jpeg_bytes: bytes | None = await asyncio.to_thread(
                        eng.get_jpeg_frame, overlay
                    )
                except asyncio.CancelledError:
                    break
                except Exception as exc:
                    logger.debug("MJPEG frame read error: %s", exc)
                    await asyncio.sleep(0.1)
                    continue

                if jpeg_bytes:
                    header = (
                        b"--frame\r\n"
                        b"Content-Type: image/jpeg\r\n"
                        + f"Content-Length: {len(jpeg_bytes)}\r\n\r\n".encode("ascii")
                    )
                    yield header + jpeg_bytes + b"\r\n"
                    sent += 1
                    if max_frames is not None and sent >= max_frames:
                        break

                elapsed = loop.time() - tick_start
                sleep_for = max(0.01, frame_interval - elapsed)
                try:
                    await asyncio.sleep(sleep_for)
                except asyncio.CancelledError:
                    break

        return StreamingResponse(
            _mjpeg_generator(),
            media_type="multipart/x-mixed-replace; boundary=frame",
            headers={
                "Cache-Control": "no-cache, no-store, must-revalidate",
                # Read-only public stream, fetched from the video port: lets the page
                # sample frames (stall watchdog) across the two ports.
                "Access-Control-Allow-Origin": "*",
                "Pragma": "no-cache",
                "Expires": "0",
                "X-Accel-Buffering": "no",
            },
        )

    @fastapi_app.get("/api/alerts/{filename}", tags=["alerts"])
    async def get_alert_snapshot(filename: str) -> FileResponse:
        # Strict path-traversal validation
        if (
            not filename
            or filename in {".", ".."}
            or "/" in filename
            or "\\" in filename
            or ".." in filename
            or "\x00" in filename
            or filename.startswith(".")
            or Path(filename).name != filename
        ):
            raise HTTPException(status_code=400, detail="Invalid snapshot filename.")

        suffix = Path(filename).suffix.lower()
        if suffix not in _ALLOWED_ALERT_EXTENSIONS:
            raise HTTPException(
                status_code=400,
                detail="Unsupported alert image file extension.",
            )

        active_cfg: Settings = getattr(fastapi_app.state, "settings", cfg)
        alerts_root = active_cfg.alerts_dir.resolve()
        eng = _get_engine()
        if eng is not None and hasattr(eng, "storage"):
            storage_alerts = getattr(eng.storage, "alerts_dir", None)
            if storage_alerts:
                alerts_root = Path(storage_alerts).resolve()

        candidate = (alerts_root / filename).resolve()
        try:
            is_inside = candidate.is_relative_to(alerts_root)
        except AttributeError:
            is_inside = str(candidate).startswith(str(alerts_root))

        if not is_inside or candidate.parent != alerts_root:
            raise HTTPException(status_code=400, detail="Invalid snapshot path.")
        if not candidate.is_file():
            raise HTTPException(status_code=404, detail="Alert snapshot not found.")

        media_type = mimetypes.guess_type(str(candidate))[0] or "image/jpeg"
        return FileResponse(
            path=candidate,
            media_type=media_type,
            headers={"Cache-Control": "public, max-age=3600"},
        )

    # -----------------------------------------------------------------------
    # Mode, Patrol & Preset Waypoints
    # -----------------------------------------------------------------------

    @fastapi_app.post("/api/mode", tags=["control"])
    async def set_mode(body: ModeRequest) -> JSONResponse:
        eng = _require_engine()
        try:
            res = await asyncio.to_thread(eng.set_mode, body.mode)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        hub.notify_change()
        data = _to_jsonable(res)
        if not isinstance(data, dict):
            data = {"ok": True, "mode": body.mode}
        data.setdefault("ok", True)
        data.setdefault("mode", body.mode)
        return JSONResponse(content=data)

    @fastapi_app.post("/api/patrol/toggle", tags=["control"])
    async def toggle_patrol(body: PatrolToggleRequest) -> JSONResponse:
        eng = _require_engine()
        res = await asyncio.to_thread(eng.set_patrol_running, body.running)
        hub.notify_change()
        data = _to_jsonable(res)
        if not isinstance(data, dict):
            data = {"ok": True, "patrol_running": body.running}
        data.setdefault("ok", True)
        data.setdefault("patrol_running", body.running)
        return JSONResponse(content=data)

    @fastapi_app.post("/api/patrol/advance-round", tags=["control"])
    async def advance_patrol_round() -> JSONResponse:
        eng = _require_engine()
        if not hasattr(eng, "advance_round") or not callable(eng.advance_round):
            raise HTTPException(
                status_code=501,
                detail="advance_round is not implemented on patrol engine.",
            )
        res = await asyncio.to_thread(eng.advance_round)
        hub.notify_change()
        data = _to_jsonable(res)
        if not isinstance(data, dict):
            data = {"ok": True}
        data.setdefault("ok", True)
        if "patrol_round" not in data or "next_spot_id" not in data:
            snapshot = await asyncio.to_thread(eng.get_snapshot_state)
            if isinstance(snapshot, dict):
                data.setdefault("patrol_round", snapshot.get("patrol_round", 1))
                data.setdefault("active_spot_id", snapshot.get("active_spot_id"))
                data.setdefault("next_spot_id", snapshot.get("next_spot_id"))
                data.setdefault("patrol_schedule", snapshot.get("patrol_schedule"))
                data.setdefault("sound_alert_active", snapshot.get("sound_alert_active", False))
        return JSONResponse(content=data)

    @fastapi_app.post("/api/presets/{spot_id}/goto", tags=["presets"])
    async def goto_preset(spot_id: str) -> JSONResponse:
        eng = _require_engine()
        try:
            res = await asyncio.to_thread(eng.goto_preset, spot_id)
        except (KeyError, LookupError) as exc:
            raise HTTPException(
                status_code=404, detail=f"Unknown preset spot: {spot_id}"
            ) from exc
        except ValueError as exc:
            status = 404 if "not found" in str(exc).lower() or "unknown" in str(exc).lower() else 400
            raise HTTPException(status_code=status, detail=str(exc)) from exc
        hub.notify_change()
        data = _to_jsonable(res)
        if not isinstance(data, dict):
            data = {"ok": True, "active_spot_id": spot_id}
        if data.get("ok") is False and "not found" in str(data.get("message", "")).lower():
            raise HTTPException(status_code=404, detail=data.get("message"))
        data.setdefault("ok", True)
        data.setdefault("active_spot_id", spot_id)
        return JSONResponse(content=data)

    @fastapi_app.post("/api/presets", tags=["presets"])
    async def add_preset(body: dict[str, Any]) -> JSONResponse:
        """Add a patrol spot (1..5) at the gimbal's current pose."""
        eng = _require_engine()
        try:
            coeff = float(body.get("location_coeff", 2.0))
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail="location_coeff must be a number") from exc
        try:
            res = await asyncio.to_thread(eng.add_spot, str(body.get("name", "")), coeff)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        hub.notify_change()
        return JSONResponse(content=_to_jsonable(res))

    # ---- 360° area scan ------------------------------------------------- #
    @fastapi_app.post("/api/scan/start", tags=["presets"])
    async def start_scan(body: dict[str, Any] | None = Body(default=None)) -> JSONResponse:
        """Sweep the gimbal 360° and add spots where flammables pile up (admin)."""
        eng = _require_engine()
        body = body or {}
        try:
            step = float(body.get("yaw_step_deg", 30.0))
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail="yaw_step_deg must be a number") from exc
        try:
            res = await asyncio.to_thread(eng.start_area_scan, step, (-12.0, 0.0, 12.0),
                                          bool(body.get("add_spots", True)), bool(body.get("replace", False)))
        except RuntimeError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        hub.notify_change()
        return JSONResponse(content=_to_jsonable(res))

    @fastapi_app.post("/api/scan/stop", tags=["presets"])
    async def stop_scan() -> JSONResponse:
        eng = _require_engine()
        res = await asyncio.to_thread(eng.stop_area_scan)
        hub.notify_change()
        return JSONResponse(content=res)

    # ---- auto-recheck + messages -------------------------------------- #
    @fastapi_app.get("/api/recheck", tags=["patrol"])
    async def get_recheck() -> JSONResponse:
        eng = _require_engine()
        return JSONResponse(content=_to_jsonable(eng.get_snapshot_state().get("recheck", {})))

    @fastapi_app.post("/api/recheck", tags=["patrol"])
    async def set_recheck(body: dict[str, Any]) -> JSONResponse:
        """{"after_sec": 300 (0 = off), "webhook_url": "https://..." ("" = none)} (admin)."""
        eng = _require_engine()
        after = body.get("after_sec")
        try:
            after = None if after is None else float(after)
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail="after_sec must be a number") from exc
        url = body.get("webhook_url")
        try:
            res = await asyncio.to_thread(eng.set_recheck_config, after, None if url is None else str(url))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        hub.notify_change()
        return JSONResponse(content=_to_jsonable(res))

    @fastapi_app.post("/api/notify/test", tags=["patrol"])
    async def notify_test() -> JSONResponse:
        eng = _require_engine()
        res = await asyncio.to_thread(eng.test_notification)
        hub.notify_change()
        return JSONResponse(content=_to_jsonable(res))

    # ---- live model choice -------------------------------------------- #
    _model_swap_lock = threading.Lock()

    @fastapi_app.get("/api/models", tags=["vision"])
    async def list_models() -> JSONResponse:
        eng = _require_engine()
        active = os.path.basename(str(getattr(getattr(eng, "detector", None), "_ebike_model_path", "") or ""))
        models = await asyncio.to_thread(_list_live_models, cfg)
        return JSONResponse(content={"active": active, "models": models,
                                     "systems": _list_systems(cfg),
                                     "active_system": _system_of(cfg, active),
                                     "npu_url": os.environ.get("SENTINEL_NPU_URL") or None})

    @fastapi_app.post("/api/system/select", tags=["vision"])
    async def select_system(body: dict[str, Any]) -> JSONResponse:
        """Switch between System A (team-trained) and System B (open-source) (admin)."""
        sid = str(body.get("system", "")).strip().upper()
        if sid not in SYSTEMS:
            raise HTTPException(status_code=400, detail="system must be 'A' or 'B'")
        f = _system_file(cfg, sid)
        if not f.is_file():
            raise HTTPException(status_code=404, detail=f"{SYSTEMS[sid]['name_zh']} 的模型文件不在设备上：{f.name}")
        res = await select_model({"file": f.name})
        payload = json.loads(res.body)
        payload["active_system"] = sid
        return JSONResponse(content=payload)

    @fastapi_app.post("/api/models/select", tags=["vision"])
    async def select_model(body: dict[str, Any]) -> JSONResponse:
        """Hot-swap the live detector (admin). The choice survives a restart."""
        eng = _require_engine()
        if getattr(getattr(eng, "camera", None), "is_simulated", False):
            raise HTTPException(status_code=409, detail="Simulation mode uses the mock detector.")
        name = Path(str(body.get("file", ""))).name
        path = _model_dir(cfg) / name
        if not name.lower().endswith(".onnx") or not path.is_file():
            raise HTTPException(status_code=404, detail=f"Unknown model: {name}")

        def _swap() -> Any:
            from backend.vision.yolo_detector import create_detector

            with _model_swap_lock:
                det = create_detector(
                    ebike_model_path=str(path),
                    people_model_path=str(cfg.resolved_people_model_path),
                    strict=True,
                )
                eng.detector = det
                _chosen_model_file(cfg).write_text(name, encoding="utf-8")
                return det

        try:
            det = await asyncio.to_thread(_swap)
        except Exception as exc:  # noqa: BLE001 - report the load error to the UI
            raise HTTPException(status_code=422, detail=f"Model failed to load: {exc}") from exc
        logger.info("Live model switched to %s from the web UI", name)
        hub.notify_change()
        return JSONResponse(content={"ok": True, "active": name, "detector": _to_jsonable(det.status())})

    @fastapi_app.delete("/api/presets/{spot_id}", tags=["presets"])
    async def delete_preset(spot_id: str) -> JSONResponse:
        """Remove a patrol spot (at least one stays)."""
        eng = _require_engine()
        try:
            res = await asyncio.to_thread(eng.delete_spot, spot_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"Unknown preset spot: {spot_id}") from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        hub.notify_change()
        return JSONResponse(content=_to_jsonable(res))

    @fastapi_app.post("/api/presets/{spot_id}/save-pose", tags=["presets"])
    async def save_preset_pose(spot_id: str) -> JSONResponse:
        eng = _require_engine()
        try:
            res = await asyncio.to_thread(eng.save_preset_pose, spot_id)
        except (KeyError, LookupError) as exc:
            raise HTTPException(
                status_code=404, detail=f"Unknown preset spot: {spot_id}"
            ) from exc
        except ValueError as exc:
            status = 404 if "not found" in str(exc).lower() or "unknown" in str(exc).lower() else 400
            raise HTTPException(status_code=status, detail=str(exc)) from exc
        hub.notify_change()
        data = _to_jsonable(res)
        if not isinstance(data, dict):
            data = {"ok": True, "spot_id": spot_id}
        data.setdefault("ok", True)
        data.setdefault("spot_id", spot_id)
        return JSONResponse(content=data)

    @fastapi_app.post("/api/presets/{spot_id}/zone", tags=["presets"])
    async def update_preset_zone(
        spot_id: str,
        body: ZoneUpdateRequest,
    ) -> JSONResponse:
        eng = _require_engine()
        zone_list = list(body.zone)

        handler: Callable[..., Any] | None = None
        for attr in ("update_preset_zone", "set_preset_zone", "update_zone", "set_zone"):
            candidate = getattr(eng, attr, None)
            if callable(candidate):
                handler = candidate
                break

        if handler is None and hasattr(eng, "storage"):
            for attr in ("update_preset_zone", "set_preset_zone", "update_zone"):
                candidate = getattr(eng.storage, attr, None)
                if callable(candidate):
                    handler = candidate
                    break

        if handler is None:
            raise HTTPException(
                status_code=501,
                detail="Zone update handler is not implemented on patrol engine.",
            )

        try:
            res = await asyncio.to_thread(handler, spot_id, zone_list)
        except (KeyError, LookupError) as exc:
            raise HTTPException(
                status_code=404, detail=f"Unknown preset spot: {spot_id}"
            ) from exc
        except ValueError as exc:
            status = 404 if "not found" in str(exc).lower() or "unknown" in str(exc).lower() else 400
            raise HTTPException(status_code=status, detail=str(exc)) from exc

        hub.notify_change()
        data = _to_jsonable(res)
        if not isinstance(data, dict):
            data = {"ok": True, "spot_id": spot_id, "zone": zone_list}
        data.setdefault("ok", True)
        data.setdefault("spot_id", spot_id)
        data.setdefault("zone", zone_list)
        return JSONResponse(content=data)

    # Photo analysis may use a bigger, slower model than live patrol (one photo can
    # take a few seconds). SENTINEL_PHOTO_MODEL=<path> selects it; it is loaded on
    # the first upload and kept. Unset, or failing to load: the live detector.
    _photo_det_cache: dict[str, Any] = {}
    _photo_det_lock = threading.Lock()

    def _photo_detector(eng: Any) -> Any:
        live = getattr(eng, "detector", None)
        path = os.environ.get("SENTINEL_PHOTO_MODEL", "").strip()
        if not path or getattr(live, "is_simulated", False):
            return live
        # System A analyses photos with the team's own model, like live patrol does.
        if _system_of(cfg, str(getattr(live, "_ebike_model_path", "") or "")) == "A":
            return live
        with _photo_det_lock:
            if path not in _photo_det_cache:
                try:
                    from backend.vision.yolo_detector import create_detector

                    det = create_detector(
                        ebike_model_path=path,
                        people_model_path=os.environ.get("SENTINEL_PEOPLE_MODEL", "yolo11n.pt"),
                        strict=True,
                    )
                    logger.info("Photo-analysis detector loaded: %s", path)
                except Exception as exc:  # noqa: BLE001 - fall back to the live model
                    logger.warning("Photo-analysis model %s failed to load (%s); using the live detector.", path, exc)
                    det = None
                _photo_det_cache[path] = det
            return _photo_det_cache[path] or live

    # ---- where inference runs: Raspberry Pi CPU or Orange Pi NPU ------ #
    def _link() -> Any:
        from backend.vision.npu_link import shared_link

        link = shared_link()
        if link is not None and link.prefer_file is None:
            link.load_prefer(str(Path(cfg.data_dir) / "compute_prefer.txt"))
        return link

    def _compute_state() -> dict[str, Any]:
        eng = _require_engine()
        link = _link()
        det_status = {}
        try:
            det_status = eng.detector.status() if getattr(eng, "detector", None) is not None else {}
        except Exception:  # noqa: BLE001
            det_status = {}
        npu = det_status.get("npu") or {}
        running = "orangepi" if npu.get("active") else "raspberrypi"
        routes = link.status()["routes"] if link is not None else []
        return {
            "running_on": running,
            "via": npu.get("via") if running == "orangepi" else None,
            "remote_ms": npu.get("remote_ms") if running == "orangepi" else None,
            "prefer": link.prefer if link is not None else "cpu",
            "orangepi_present": any(r["ok"] for r in routes),
            "routes": routes,
            "configured": link is not None,
        }

    _link()  # load the saved choice at start-up

    @fastapi_app.get("/api/compute", tags=["vision"])
    async def get_compute() -> JSONResponse:
        return JSONResponse(content=await asyncio.to_thread(_compute_state))

    @fastapi_app.post("/api/compute", tags=["vision"])
    async def set_compute(body: dict[str, Any]) -> JSONResponse:
        """Pin inference to the Pi CPU / Orange Pi (USB / Wi-Fi), or auto (admin)."""
        link = _link()
        if link is None:
            raise HTTPException(status_code=409, detail="No Orange Pi NPU is configured on this device.")
        try:
            link.set_prefer(str(body.get("prefer", "")))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        hub.notify_change()
        return JSONResponse(content=await asyncio.to_thread(_compute_state))

    # ---- human review -> training data (the "learn" step) ------------- #
    def _feedback() -> Any:
        from backend.core.feedback_dataset import FeedbackDataset

        eng = _require_engine()
        if getattr(eng, "feedback", None) is None:
            eng.feedback = FeedbackDataset(cfg.data_dir)
        return eng.feedback

    def _admin_ok(request: Request) -> bool:
        return (not auth.enabled) or bool(auth.validate(request.cookies.get(SESSION_COOKIE)))

    @fastapi_app.get("/api/feedback/stats", tags=["feedback"])
    async def feedback_stats() -> JSONResponse:
        return JSONResponse(content=await asyncio.to_thread(lambda: _feedback().stats()))

    @fastapi_app.get("/api/feedback/export", tags=["feedback"])
    async def feedback_export(request: Request) -> Response:
        """Download the reviewed samples (YOLO format) for the next training run (admin)."""
        if not _admin_ok(request):
            return JSONResponse(status_code=401, content={"detail": "Admin login required.", "code": "login_required"})
        data = await asyncio.to_thread(lambda: _feedback().export_zip())
        name = f"training_feedback_{time.strftime('%Y%m%d_%H%M')}.zip"
        return Response(content=data, media_type="application/zip",
                        headers={"Content-Disposition": f'attachment; filename="{name}"'})

    @fastapi_app.post("/api/feedback/photo", tags=["feedback"])
    async def feedback_photo(
        file: UploadFile = File(...),
        items: str = Form("[]", description='JSON list of {"category": "flammable"|"non_flammable", "bbox": [x1,y1,x2,y2]}'),
    ) -> JSONResponse:
        """Store an operator-corrected photo analysis as a training sample (admin)."""
        raw = await file.read()
        if not raw or len(raw) > 25 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="Empty or oversized image.")
        import cv2
        import numpy as np

        frame = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
        if frame is None:
            raise HTTPException(status_code=400, detail="Not an image.")
        try:
            boxes = [(str(i["category"]), [float(v) for v in i["bbox"]]) for i in json.loads(items)]
        except (ValueError, KeyError, TypeError) as exc:
            raise HTTPException(status_code=400, detail=f"Bad items: {exc}") from exc
        sid = await asyncio.to_thread(
            lambda: _feedback().add(frame, boxes, source="photo", action="photo_report",
                                    meta={"filename": file.filename, "items": len(boxes)}))
        return JSONResponse(content={"ok": bool(sid), "id": sid, "stats": _feedback().stats()})

    @fastapi_app.post("/api/analyze/image", tags=["vision"])
    async def analyze_uploaded_image(
        file: UploadFile = File(..., description="Corridor photo (JPEG / PNG / WebP)"),
        location_coeff: float = Form(3.0, ge=0.0, le=10.0, description="3.0 exit/stairwell, 1.0 corridor"),
        conf: float = Form(0.35, ge=0.05, le=0.95),
    ) -> JSONResponse:
        """Stand-alone photo analysis: detect + §5.3-score every item, full frame.

        Independent of live patrol (no spot matching, no rounds, nothing stored).
        No admin login needed: it changes no system state.
        """
        from backend.vision.photo_analysis import MAX_UPLOAD_BYTES, PhotoAnalysisError, analyze_photo, decode_image

        eng = _require_engine()
        detector = await asyncio.to_thread(_photo_detector, eng)
        if detector is None:
            return JSONResponse(status_code=503, content={"ok": False, "detail": "Detector not available."})
        data = await file.read(MAX_UPLOAD_BYTES + 1)
        try:
            image = decode_image(data)
        except PhotoAnalysisError as exc:
            return JSONResponse(status_code=400, content={"ok": False, "detail": str(exc)})
        result = await asyncio.to_thread(
            analyze_photo,
            image,
            detector,
            location_coeff=location_coeff,
            conf=conf,
            obstruction_base_pct=float(getattr(cfg, "obstruction_min_pct", 15.0)),
        )
        result["filename"] = file.filename
        result["model"] = os.path.basename(str(getattr(detector, "_ebike_model_path", "") or ""))
        return JSONResponse(content=result)

    @fastapi_app.post("/api/reference/capture", tags=["vision"])
    async def capture_reference(
        body: CaptureRefRequest | None = Body(default=None),
    ) -> JSONResponse:
        eng = _require_engine()
        spot_id = body.spot_id if body is not None else None
        force = bool(body.force) if body is not None else False
        if force and not (body and body.reason and body.reason.strip()):
            raise HTTPException(status_code=400, detail="force=true needs a reason.")
        try:
            if force:
                res = await asyncio.to_thread(eng.capture_reference, spot_id, True, body.reason)
            else:
                res = await asyncio.to_thread(eng.capture_reference, spot_id)
        except (KeyError, LookupError) as exc:
            raise HTTPException(
                status_code=404, detail=f"Unknown preset spot: {spot_id}"
            ) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            status = getattr(exc, "status_code", None)
            if isinstance(status, int):
                return JSONResponse(
                    status_code=status,
                    content={"ok": False, "detail": str(exc), "code": getattr(exc, "code", "rejected")},
                )
            raise

        hub.notify_change()
        data = _to_jsonable(res)
        if not isinstance(data, dict):
            data = {"ok": True, "spot_id": spot_id}
        data.setdefault("ok", True)
        return JSONResponse(content=data)

    # -----------------------------------------------------------------------
    # Gimbal Control & Safe STS3215 EEPROM Midpoint Calibration
    # -----------------------------------------------------------------------

    @fastapi_app.post("/api/gimbal/move", tags=["gimbal"])
    async def move_gimbal(body: GimbalMoveRequest) -> JSONResponse:
        eng = _require_engine()
        res = await asyncio.to_thread(
            _call_optional_kwargs,
            eng.move_gimbal,
            {"yaw": body.yaw, "pitch": body.pitch},
            {"speed": body.speed, "acc": body.acc},
        )
        hub.notify_change()
        data = _to_jsonable(res)
        if isinstance(data, dict) and "ok" in data:
            return JSONResponse(content=data)
        return JSONResponse(content={"ok": True, "gimbal": data})

    @fastapi_app.post("/api/gimbal/jog", tags=["gimbal"])
    async def jog_gimbal(body: GimbalJogRequest) -> JSONResponse:
        eng = _require_engine()
        sig = inspect.signature(eng.jog_gimbal)
        params = list(sig.parameters.keys())
        if "delta_yaw" in params or "delta_pitch" in params:
            req_kw = {"delta_yaw": body.delta_yaw, "delta_pitch": body.delta_pitch}
        elif "dy" in params or "dp" in params:
            req_kw = {"dy": body.delta_yaw, "dp": body.delta_pitch}
        else:
            req_kw = {}

        if req_kw:
            res = await asyncio.to_thread(
                _call_optional_kwargs,
                eng.jog_gimbal,
                req_kw,
                {"speed": body.speed, "acc": body.acc},
            )
        else:
            res = await asyncio.to_thread(
                eng.jog_gimbal, body.delta_yaw, body.delta_pitch
            )
        hub.notify_change()
        data = _to_jsonable(res)
        if isinstance(data, dict) and "ok" in data:
            return JSONResponse(content=data)
        return JSONResponse(content={"ok": True, "gimbal": data})

    @fastapi_app.post("/api/gimbal/center", tags=["gimbal"])
    async def center_gimbal() -> JSONResponse:
        eng = _require_engine()
        res = await asyncio.to_thread(eng.center_gimbal)
        hub.notify_change()
        data = _to_jsonable(res)
        if isinstance(data, dict) and "ok" in data:
            return JSONResponse(content=data)
        return JSONResponse(content={"ok": True, "gimbal": data})

    @fastapi_app.post("/api/gimbal/torque", tags=["gimbal"])
    async def set_gimbal_torque(body: TorqueRequest) -> JSONResponse:
        eng = _require_engine()
        if hasattr(eng, "set_torque") and callable(eng.set_torque):
            res = await asyncio.to_thread(eng.set_torque, body.enabled)
            data = _to_jsonable(res)
        elif hasattr(eng, "gimbal") and hasattr(eng.gimbal, "set_torque"):
            ok = await asyncio.to_thread(eng.gimbal.set_torque, body.enabled)
            data = {"ok": bool(ok), "torque_enabled": body.enabled}
        else:
            raise HTTPException(
                status_code=501,
                detail="Torque control is not implemented on patrol engine.",
            )

        hub.notify_change()
        if not isinstance(data, dict):
            data = {"ok": bool(data), "torque_enabled": body.enabled}

        data.setdefault("ok", True)
        if "gimbal" not in data or not isinstance(data["gimbal"], dict):
            snapshot = await asyncio.to_thread(eng.get_snapshot_state)
            if isinstance(snapshot, dict) and isinstance(snapshot.get("gimbal"), dict):
                data["gimbal"] = _to_jsonable(snapshot["gimbal"])
        if "torque_enabled" not in data:
            gimbal_dict = data.get("gimbal") if isinstance(data.get("gimbal"), dict) else {}
            data["torque_enabled"] = bool(gimbal_dict.get("torque_enabled", body.enabled))
        return JSONResponse(content=data)

    @fastapi_app.post(
        "/api/gimbal/calibrate",
        response_model=CalibrateResponse,
        tags=["gimbal"],
    )
    async def calibrate_gimbal(body: CalibrateRequest) -> CalibrateResponse:
        eng = _require_engine()

        # Defense-in-depth safety guard: mirror official gimbal_calibration.py YES check
        if body.confirm != "YES":
            snapshot = await asyncio.to_thread(eng.get_snapshot_state)
            gimbal_state = (
                snapshot.get("gimbal", {}) if isinstance(snapshot, dict) else {}
            )
            return CalibrateResponse(
                ok=False,
                yaw=int(gimbal_state.get("yaw", 2048)),
                pitch=int(gimbal_state.get("pitch", 2048)),
                yaw_offset=0,
                pitch_offset=0,
                message=(
                    'Calibration aborted: confirmation token must be exact "YES" '
                    "before writing STS3215 EEPROM midpoint."
                ),
            )

        res = await asyncio.to_thread(eng.calibrate_gimbal, body.axis, body.confirm)
        hub.notify_change()
        data = _to_jsonable(res)
        if isinstance(data, dict):
            return CalibrateResponse(
                ok=bool(data.get("ok", False)),
                yaw=int(data.get("yaw", 2048)),
                pitch=int(data.get("pitch", 2048)),
                yaw_offset=int(data.get("yaw_offset", 0)),
                pitch_offset=int(data.get("pitch_offset", 0)),
                message=str(data.get("message", "")),
            )
        return CalibrateResponse(ok=True, message="Midpoint calibration completed.")

    # -----------------------------------------------------------------------
    # PID & Vision Threshold Tuning
    # -----------------------------------------------------------------------

    @fastapi_app.post("/api/config/pid", tags=["config"])
    async def update_pid(body: PidUpdateRequest) -> JSONResponse:
        eng = _require_engine()
        patch = body.model_dump(exclude_none=True)
        res = await asyncio.to_thread(_call_patch_method, eng.update_pid, patch)
        hub.notify_change()
        data = _to_jsonable(res)
        if isinstance(data, dict) and "ok" in data:
            return JSONResponse(content=data)
        return JSONResponse(content={"ok": True, "pid": data})

    @fastapi_app.post("/api/config/thresholds", tags=["config"])
    async def update_thresholds(body: ThresholdUpdateRequest) -> JSONResponse:
        eng = _require_engine()
        patch = body.model_dump(exclude_none=True)
        res = await asyncio.to_thread(_call_patch_method, eng.update_thresholds, patch)
        hub.notify_change()
        data = _to_jsonable(res)
        if isinstance(data, dict) and "ok" in data:
            return JSONResponse(content=data)
        return JSONResponse(content={"ok": True, "thresholds": data})

    @fastapi_app.post("/api/config/recognition", tags=["config"])
    async def update_recognition_config(body: RecognitionConfigRequest) -> JSONResponse:
        eng = _require_engine()
        merged: dict[str, Any] = {}

        try:
            if body.mode is not None:
                if hasattr(eng, "set_recognition_mode") and callable(
                    eng.set_recognition_mode
                ):
                    res_mode = await asyncio.to_thread(
                        eng.set_recognition_mode, body.mode
                    )
                    mode_data = _to_jsonable(res_mode)
                    if isinstance(mode_data, dict):
                        merged.update(mode_data)
                else:
                    raise HTTPException(
                        status_code=501,
                        detail="set_recognition_mode is not implemented on patrol engine.",
                    )

            if body.repeat_threshold is not None:
                if hasattr(eng, "set_repeat_threshold") and callable(
                    eng.set_repeat_threshold
                ):
                    res_rep = await asyncio.to_thread(
                        eng.set_repeat_threshold, body.repeat_threshold
                    )
                    rep_data = _to_jsonable(res_rep)
                    if isinstance(rep_data, dict):
                        merged.update(rep_data)
                else:
                    raise HTTPException(
                        status_code=501,
                        detail="set_repeat_threshold is not implemented on patrol engine.",
                    )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        hub.notify_change()
        snapshot = await asyncio.to_thread(eng.get_snapshot_state)
        if isinstance(snapshot, dict):
            merged.setdefault(
                "recognition_mode",
                body.mode or snapshot.get("recognition_mode", "auto"),
            )
            merged.setdefault(
                "repeat_threshold",
                body.repeat_threshold
                if body.repeat_threshold is not None
                else snapshot.get("repeat_threshold", 2),
            )
            if "next_spot_id" in snapshot:
                merged.setdefault("next_spot_id", snapshot.get("next_spot_id"))
            if "patrol_schedule" in snapshot:
                merged.setdefault("patrol_schedule", snapshot.get("patrol_schedule"))
        merged.setdefault("ok", True)
        return JSONResponse(content=merged)

    # -----------------------------------------------------------------------
    # Incidents, Operator Review & Weekly Analytics
    # -----------------------------------------------------------------------

    @fastapi_app.get("/api/incidents", tags=["operations"])
    async def list_incidents() -> JSONResponse:
        eng = _require_engine()
        if hasattr(eng, "get_incidents") and callable(eng.get_incidents):
            incidents = await asyncio.to_thread(eng.get_incidents)
        else:
            snapshot = await asyncio.to_thread(eng.get_snapshot_state)
            incidents = snapshot.get("incidents", []) if isinstance(snapshot, dict) else []
        return JSONResponse(content=_to_jsonable(incidents))

    @fastapi_app.post("/api/incidents/{incident_id}/review", tags=["operations"])
    async def review_incident(
        incident_id: str,
        body: ReviewIncidentRequest,
    ) -> JSONResponse:
        eng = _require_engine()
        try:
            res = await asyncio.to_thread(eng.review_incident, incident_id, body.action)
        except (KeyError, LookupError) as exc:
            raise HTTPException(
                status_code=404, detail=f"Incident not found: {incident_id}"
            ) from exc
        except ValueError as exc:
            status = 404 if "not found" in str(exc).lower() else 400
            raise HTTPException(status_code=status, detail=str(exc)) from exc
        hub.notify_change()
        data = _to_jsonable(res)
        if not isinstance(data, dict):
            data = {"ok": True, "incident_id": incident_id, "action": body.action}
        if data.get("ok") is False and "not found" in str(data.get("message", "")).lower():
            raise HTTPException(status_code=404, detail=data.get("message"))
        data.setdefault("ok", True)
        data.setdefault("incident_id", incident_id)
        data.setdefault("action", body.action)
        return JSONResponse(content=data)

    @fastapi_app.post("/api/cleanup/{item_id}/action", tags=["operations"])
    async def cleanup_item_action(
        item_id: str,
        body: CleanupActionRequest,
    ) -> JSONResponse:
        eng = _require_engine()
        handler = getattr(eng, "review_cleanup_item", None)
        if not callable(handler):
            raise HTTPException(
                status_code=501,
                detail="review_cleanup_item is not implemented on patrol engine.",
            )
        try:
            res = await asyncio.to_thread(handler, item_id, body.action)
        except (KeyError, LookupError) as exc:
            raise HTTPException(
                status_code=404, detail=f"Cleanup item not found: {item_id}"
            ) from exc
        except ValueError as exc:
            status = 404 if "not found" in str(exc).lower() else 400
            raise HTTPException(status_code=status, detail=str(exc)) from exc
        hub.notify_change()
        data = _to_jsonable(res)
        if not isinstance(data, dict):
            data = {"ok": True, "item_id": item_id, "action": body.action}
        if data.get("ok") is False and "not found" in str(data.get("message", "")).lower():
            raise HTTPException(status_code=404, detail=data.get("message"))
        data.setdefault("ok", True)
        data.setdefault("item_id", item_id)
        data.setdefault("action", body.action)
        return JSONResponse(content=data)

    @fastapi_app.get("/api/analytics/weekly", tags=["operations"])
    async def get_weekly_analytics() -> JSONResponse:
        eng = _require_engine()
        if hasattr(eng, "get_weekly_hotspots") and callable(eng.get_weekly_hotspots):
            weekly = await asyncio.to_thread(eng.get_weekly_hotspots)
        else:
            snapshot = await asyncio.to_thread(eng.get_snapshot_state)
            weekly = (
                snapshot.get("weekly_hotspots", []) if isinstance(snapshot, dict) else []
            )
        return JSONResponse(content=_to_jsonable(weekly))

    # -----------------------------------------------------------------------
    # Simulator Scenario Injection
    # -----------------------------------------------------------------------

    @fastapi_app.post("/api/sim/scenario", tags=["simulation"])
    async def set_sim_scenario(body: SimScenarioRequest) -> JSONResponse:
        eng = _require_engine()
        try:
            res = await asyncio.to_thread(eng.set_sim_scenario, body.scenario)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        hub.notify_change()
        data = _to_jsonable(res)
        if not isinstance(data, dict):
            data = {"ok": True, "scenario": body.scenario}
        data.setdefault("ok", True)
        data.setdefault("scenario", body.scenario)
        return JSONResponse(content=data)

    # -----------------------------------------------------------------------
    # WebSocket Real-Time Telemetry (`/ws/telemetry`)
    # -----------------------------------------------------------------------

    @fastapi_app.websocket("/ws/telemetry")
    async def ws_telemetry(websocket: WebSocket) -> None:
        await websocket.accept()
        slot = hub.register(websocket)
        eng = _get_engine()
        if eng is not None:
            try:
                slot.payload = hub.encode(await asyncio.to_thread(eng.get_snapshot_state))
                slot.event.set()
            except Exception as exc:
                logger.debug("Initial telemetry snapshot failed: %s", exc)
        sender = asyncio.create_task(hub.run_sender(websocket, slot), name="ws-telemetry-sender")
        try:
            # All sends go through the sender task (one writer per socket); this
            # loop only reads, so a disconnect is noticed immediately.
            while hub.is_registered(websocket):
                message = (await websocket.receive_text()).strip().lower()
                if message == "ping":
                    slot.pong = True
                    slot.event.set()
                elif message == "refresh":
                    hub.notify_change()
        except WebSocketDisconnect:
            pass
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            logger.debug("WebSocket telemetry client closed: %s", exc)
        finally:
            hub.unregister(websocket)
            sender.cancel()
            try:
                await sender
            except (asyncio.CancelledError, Exception):
                pass

    # -----------------------------------------------------------------------
    # Single-Command Production SPA Mount (`frontend/dist`)
    # -----------------------------------------------------------------------

    dist_dir = cfg.frontend_dist_dir.resolve()
    index_html = dist_dir / "index.html"

    if dist_dir.is_dir() and index_html.is_file():
        assets_dir = dist_dir / "assets"
        if assets_dir.is_dir():
            fastapi_app.mount(
                "/assets",
                StaticFiles(directory=str(assets_dir)),
                name="frontend-assets",
            )

        @fastapi_app.get("/", include_in_schema=False)
        async def serve_spa_root() -> FileResponse:
            return FileResponse(path=index_html, media_type="text/html")

        @fastapi_app.get("/{full_path:path}", include_in_schema=False)
        async def serve_spa_fallback(full_path: str) -> FileResponse:
            # Never hijack unknown API or WebSocket routes with HTML
            if (
                full_path == "api"
                or full_path.startswith("api/")
                or full_path == "ws"
                or full_path.startswith("ws/")
            ):
                raise HTTPException(status_code=404, detail="Not Found")

            candidate = (dist_dir / full_path).resolve()
            try:
                is_inside = candidate.is_relative_to(dist_dir)
            except AttributeError:
                is_inside = str(candidate).startswith(str(dist_dir))

            if is_inside and candidate.is_file():
                return FileResponse(path=candidate)

            return FileResponse(path=index_html, media_type="text/html")
    else:

        @fastapi_app.get("/", include_in_schema=False)
        async def root_status() -> dict[str, Any]:
            return {
                "service": "HKU GEA Corridor Sentinel Backend",
                "version": "1.0.0",
                "frontend_bundle": "not_built",
                "hint": (
                    "Run `npm run build` in `frontend/` to serve the production UI at `/`, "
                    "or use the Vite dev server on http://localhost:5173."
                ),
                "endpoints": {
                    "status": "/api/status",
                    "stream": "/api/stream?overlay=hud",
                    "telemetry_ws": "/ws/telemetry",
                    "docs": "/docs",
                },
            }

    return fastapi_app


# Module-level ASGI app for direct `uvicorn backend.server.app:app` launches.
# Deferred hardware startup inside `lifespan` ensures importing this module has
# zero hardware side effects.
app: FastAPI = create_app()

__all__ = ["TelemetryHub", "app", "create_app"]
