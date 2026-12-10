"""Pydantic v2 request and response schemas for Corridor Sentinel REST & WebSocket API.

Strictly mirrors Section 3 of the Unified Architecture Contract so backend JSON
payloads match `frontend/src/types/sentinel.ts` field-for-field.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

# ---------------------------------------------------------------------------
# Shared Literal Types
# ---------------------------------------------------------------------------

SystemMode = Literal["patrol", "track", "manual"]
DetectionState = Literal[
    "CLEAR",
    "CHECKING",
    "BLOCKED",
    "UNREADABLE",
    "MISALIGNED",
    "NO_REF",
]
PriorityLevel = Literal["NONE", "P1_FLAMMABLE", "P2_OBSTACLE", "P3_REVIEW"]
OverlayMode = Literal["hud", "diff", "raw"]
SimScenario = Literal[
    # V3 Guide 6 Flammable Corridor Patrol scenarios
    "clear",
    "metal_chair",
    "cardboard_boxes",
    "mixed_compare",
    "unknown_item",
    "occluded",
    "dim_light",
    "unknown_spot",
    # Legacy backwards-compat aliases
    "box",
    "ebike",
    "bicycle",
    "person",
    "hard_shadow",
]
ReviewAction = Literal["confirmed_cleared", "false_positive", "facility_updated"]
ReviewStatus = Literal[
    "pending",
    "confirmed_cleared",
    "false_positive",
    "facility_updated",
]
ConnectionStatus = Literal["live_hardware", "backend_sim", "standalone_demo"]
DetectionCategory = Literal[
    "flammable",
    "non_flammable",
    "ebike",
    "bicycle",
    "person",
    "unknown",
]
CalibrationAxis = Literal["both", "yaw", "pitch"]

# V3 Flammable Corridor Patrol Literal Types (`openspec/changes/flammable-patrol-v3`)
FlammableCategory = Literal["flammable", "non_flammable", "unknown"]
RecognitionMode = Literal["auto", "orb", "aruco"]
CleanupAction = Literal[
    "confirm_correct",
    "mark_wrong",
    "new_facility",
    "mark_cleared",
]
CleanupReviewStatus = Literal[
    "pending",
    "confirm_correct",
    "mark_wrong",
    "new_facility",
    "mark_cleared",
]
PatrolStateV3 = Literal[
    "CLEAR",
    "DETECTED",
    "UNKNOWN_OBJ",
    "UNREADABLE",
    "UNKNOWN_SPOT",
    "MISALIGNED",
    "NO_REF",
]
SpotMatchMethod = Literal["aruco", "orb", "pose", "manual", "none"]


# ---------------------------------------------------------------------------
# Telemetry & Domain State Schemas (Section 3)
# ---------------------------------------------------------------------------


class GimbalTelemetry(BaseModel):
    model_config = ConfigDict(extra="ignore")

    yaw: int = Field(..., ge=0, le=4095, description="Servo 1 tick (0..4095, center 2048)")
    pitch: int = Field(..., ge=0, le=4095, description="Servo 2 tick (0..4095, center 2048)")
    yaw_deg: float = Field(..., description="Horizontal angle in degrees (-180..+180)")
    pitch_deg: float = Field(..., description="Vertical tilt angle in degrees (-90..+90)")
    connected: bool
    simulated: bool
    torque_enabled: bool
    moving: bool
    last_error: str | None = None
    # V2 Pi 5 + ESP32 + STS3215 extended hardware telemetry (defaulted for backwards compat)
    port: str = Field(default="/dev/ttyUSB0", description="Active serial device or SIM-BUS")
    detected_ids: list[int] = Field(
        default_factory=lambda: [1, 2],
        description="Detected STS3215 servo IDs on bus (e.g. [1, 2])",
    )
    yaw_voltage_v: float = Field(default=12.0, description="Servo 1 bus supply voltage (V)")
    pitch_voltage_v: float = Field(default=12.0, description="Servo 2 bus supply voltage (V)")
    yaw_temp_c: float = Field(default=34.0, description="Servo 1 internal temperature (°C)")
    pitch_temp_c: float = Field(default=35.0, description="Servo 2 internal temperature (°C)")
    yaw_load_pct: float = Field(default=0.0, description="Servo 1 normalized load (0..100%)")
    pitch_load_pct: float = Field(default=0.0, description="Servo 2 normalized load (0..100%)")
    host_platform: str = Field(
        default="Unknown",
        description="Host board/OS identifier (e.g. Raspberry Pi 5 Model B)",
    )


class QualityMetrics(BaseModel):
    model_config = ConfigDict(extra="ignore")

    ok: bool
    brightness: float = Field(..., description="Mean frame luma (0..255)")
    sharpness: float = Field(..., description="Laplacian variance")
    alignment_ok: bool
    alignment_score: float = Field(..., ge=0.0, le=1.0)
    reason: str | None = None


class DetectionBox(BaseModel):
    model_config = ConfigDict(extra="ignore")

    label: str
    confidence: float = Field(..., ge=0.0, le=1.0)
    bbox: tuple[float, float, float, float] = Field(
        ...,
        description="Normalized [x1, y1, x2, y2] in 0.0..1.0",
    )
    category: DetectionCategory
    in_zone: bool = False


class PresetSpotSchema(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    name: str
    floor: str
    yaw: int = Field(..., ge=0, le=4095)
    pitch: int = Field(..., ge=0, le=4095)
    zone: tuple[float, float, float, float] = Field(
        ...,
        description="Normalized ROI [x1, y1, x2, y2] in 0.0..1.0",
    )
    has_reference: bool
    last_state: DetectionState
    last_checked: str | None = None
    occupancy_ratio: float = Field(..., ge=0.0, le=1.0)
    # V3 Flammable Patrol spot metadata (optional for backwards compatibility)
    location_coeff: float | None = Field(default=None, ge=0.0)
    aruco_id: int | None = Field(default=None, ge=0)
    redump_count: int | None = Field(default=None, ge=0)
    repeat_dumping: bool | None = None
    polygon: list[tuple[float, float]] | None = None


class SpotMatchInfo(BaseModel):
    model_config = ConfigDict(extra="ignore")

    method: SpotMatchMethod = "none"
    match_count: int = Field(default=0, ge=0)
    runner_up_count: int = Field(default=0, ge=0)
    recognized_spot_id: str | None = None
    stable: bool = True


class CleanupItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    rank: int = Field(..., ge=1)
    hazard_score: float = Field(..., ge=0.0)
    spot_id: str
    spot_name: str
    category: FlammableCategory
    label: str
    confidence: float = Field(..., ge=0.0, le=1.0)
    occupancy_pct: float = Field(..., ge=0.0, le=100.0)
    flammable_coeff: float = Field(..., ge=0.0)
    location_coeff: float = Field(..., ge=0.0)
    rounds_present: int = Field(..., ge=1)
    round_coeff: float = Field(..., ge=1.0, le=2.0)
    first_seen: str
    flags: list[str] = Field(default_factory=list)
    sound_alert: bool = False
    review_status: CleanupReviewStatus = "pending"
    snapshot_url: str | None = None
    is_simulated: bool = False
    person_snapshot_url: str | None = None
    persistence: dict[str, Any] | None = None
    danger_level: int | None = None
    deadline: str | None = None
    overdue: bool = False


class IncidentRecordSchema(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    timestamp: str
    spot_id: str
    spot_name: str
    state: DetectionState
    priority: PriorityLevel
    label: str
    occupancy_ratio: float = Field(..., ge=0.0, le=1.0)
    streak: int = Field(..., ge=0)
    snapshot_url: str | None = None
    review_status: ReviewStatus
    is_simulated: bool


class WeeklyHotspotSchema(BaseModel):
    model_config = ConfigDict(extra="ignore")

    spot_id: str
    spot_name: str
    floor: str
    total_blocks: int = Field(..., ge=0)
    ebike_blocks: int = Field(..., ge=0)
    avg_duration_min: float = Field(..., ge=0.0)
    daily_counts: list[int] = Field(..., min_length=7, max_length=7)
    is_simulated: bool


class PidConfigSchema(BaseModel):
    model_config = ConfigDict(extra="ignore")

    kp_x: float
    ki_x: float
    kd_x: float
    kp_y: float
    ki_y: float
    kd_y: float
    deadzone: int
    max_output: int
    reverse_x: bool
    reverse_y: bool


class ThresholdConfigSchema(BaseModel):
    model_config = ConfigDict(extra="ignore")

    check_interval_sec: float
    ebike_conf: float
    min_brightness: float
    min_sharpness: float
    enable_align: bool


class SentinelState(BaseModel):
    model_config = ConfigDict(extra="ignore")

    connection: ConnectionStatus
    # Set when the real camera has no real gimbal: motion is refused, with this reason.
    gimbal_unavailable: str | None = None
    mode: SystemMode
    patrol_running: bool
    active_spot_id: str
    state: DetectionState
    priority: PriorityLevel
    primary_label: str
    occupancy_ratio: float = Field(..., ge=0.0, le=1.0)
    streak: int = Field(..., ge=0)
    fps: float = Field(..., ge=0.0)
    latency_ms: float = Field(..., ge=0.0)
    local_alert_active: bool
    sim_scenario: SimScenario
    gimbal: GimbalTelemetry
    quality: QualityMetrics
    detections: list[DetectionBox]
    presets: list[PresetSpotSchema]
    incidents: list[IncidentRecordSchema]
    weekly_hotspots: list[WeeklyHotspotSchema]
    pid: PidConfigSchema
    thresholds: ThresholdConfigSchema
    negative_bank_count: int = Field(..., ge=0)
    updated_at: str
    # V3 Flammable Corridor Patrol state fields (optional for backwards safety)
    v3_state: PatrolStateV3 | None = None
    patrol_round: int | None = Field(default=None, ge=0)
    next_spot_id: str | None = None
    patrol_schedule: list[str] | None = None
    repeat_threshold: int | None = Field(default=None, ge=1)
    recognition_mode: RecognitionMode | None = None
    spot_match: SpotMatchInfo | None = None
    sound_alert_active: bool | None = None
    cleanup_queue: list[CleanupItem] | None = None
    # Overall danger level (backend/vision/danger_level.py): level 0..4, key,
    # grade, zh/en names, action, reason, per-spot levels.
    danger_level: dict[str, Any] | None = None
    # Low-light assist state of a real USB camera (gain / backlight / brightness step).
    camera_exposure: dict[str, Any] | None = None


# ---------------------------------------------------------------------------
# REST Request Schemas (Section 3)
# ---------------------------------------------------------------------------


class ModeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: SystemMode


class PatrolToggleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    running: bool


class ZoneUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    zone: tuple[float, float, float, float] = Field(
        ...,
        description="Normalized ROI coordinates [x1, y1, x2, y2] within [0.0, 1.0]",
    )

    @field_validator("zone")
    @classmethod
    def validate_normalized_zone(
        cls, value: tuple[float, float, float, float]
    ) -> tuple[float, float, float, float]:
        x1, y1, x2, y2 = value
        for coord in (x1, y1, x2, y2):
            if not (0.0 <= coord <= 1.0):
                raise ValueError("All zone coordinates must be within [0.0, 1.0]")
        if x2 <= x1 or y2 <= y1:
            raise ValueError("Zone must satisfy x1 < x2 and y1 < y2")
        if (x2 - x1) < 0.05 or (y2 - y1) < 0.05:
            raise ValueError("Zone width and height must each be at least 0.05")
        return (round(x1, 4), round(y1, 4), round(x2, 4), round(y2, 4))


class CaptureRefRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    spot_id: str | None = None
    # Override the "spot still has tracked hazards" guard; requires a reason.
    force: bool = False
    reason: str | None = Field(default=None, max_length=200)


class GimbalMoveRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    yaw: int | None = Field(default=None, ge=0, le=4095)
    pitch: int | None = Field(default=None, ge=0, le=4095)
    speed: int | None = Field(default=None, ge=1, le=4095)
    acc: int | None = Field(default=None, ge=0, le=255)


class GimbalJogRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    delta_yaw: int = Field(default=0, ge=-4095, le=4095)
    delta_pitch: int = Field(default=0, ge=-4095, le=4095)
    speed: int | None = Field(default=None, ge=1, le=4095)
    acc: int | None = Field(default=None, ge=0, le=255)


class CalibrateRequest(BaseModel):
    """STS3215 EEPROM midpoint calibration request.

    `confirm` is accepted as any string so that a missing/wrong token returns a
    structured `{ok: false, message: ...}` response rather than an opaque 422,
    while still strictly rejecting EEPROM writes unless `confirm == "YES"`.
    """

    model_config = ConfigDict(extra="ignore")

    axis: CalibrationAxis = "both"
    confirm: str = ""


class TorqueRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool


class PidUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    kp_x: float | None = Field(default=None, ge=0.0, le=5.0)
    ki_x: float | None = Field(default=None, ge=0.0, le=2.0)
    kd_x: float | None = Field(default=None, ge=0.0, le=2.0)
    kp_y: float | None = Field(default=None, ge=0.0, le=5.0)
    ki_y: float | None = Field(default=None, ge=0.0, le=2.0)
    kd_y: float | None = Field(default=None, ge=0.0, le=2.0)
    deadzone: int | None = Field(default=None, ge=0, le=200)
    max_output: int | None = Field(default=None, ge=10, le=2048)
    smoothing: float | None = Field(default=None, ge=0.0, le=1.0)
    reverse_x: bool | None = None
    reverse_y: bool | None = None


class ThresholdUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    # Upper bounds keep any single request from blinding the system (e.g. brightness 255).
    check_interval_sec: float | None = Field(default=None, ge=0.1, le=10.0)
    ebike_conf: float | None = Field(default=None, ge=0.05, le=0.8)
    min_brightness: float | None = Field(default=None, ge=0.0, le=80.0)
    min_sharpness: float | None = Field(default=None, ge=0.0, le=200.0)
    enable_align: bool | None = None
    min_area_frac: float | None = Field(default=None, ge=0.001, le=0.3)
    min_ebike_overlap: float | None = Field(default=None, ge=0.01, le=1.0)


class ReviewIncidentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: ReviewAction


class SimScenarioRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scenario: SimScenario


class CleanupActionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: CleanupAction


class RecognitionConfigRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    mode: RecognitionMode | None = None
    repeat_threshold: int | None = Field(default=None, ge=1, le=20)


# ---------------------------------------------------------------------------
# REST Response Schemas
# ---------------------------------------------------------------------------


class OkResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    message: str | None = None


class ModeResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    mode: SystemMode


class PatrolToggleResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    patrol_running: bool


class GotoPresetResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    active_spot_id: str


class SavePoseResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    spot_id: str
    yaw: int
    pitch: int


class ZoneUpdateResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    spot_id: str
    zone: tuple[float, float, float, float]


class CaptureRefResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    spot_id: str
    message: str | None = None


class GimbalActionResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    gimbal: GimbalTelemetry


class TorqueResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    torque_enabled: bool
    gimbal: GimbalTelemetry


class CalibrateResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool
    yaw: int = 2048
    pitch: int = 2048
    yaw_offset: int = 0
    pitch_offset: int = 0
    message: str = ""


class PidUpdateResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    pid: PidConfigSchema


class ThresholdUpdateResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    thresholds: ThresholdConfigSchema


class ReviewIncidentResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    incident_id: str
    action: ReviewAction
    negative_bank_count: int | None = None


class SimScenarioResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    scenario: SimScenario


class AdvanceRoundResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    patrol_round: int
    active_spot_id: str | None = None
    next_spot_id: str | None = None


class CleanupActionResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    item_id: str
    action: CleanupAction
    negative_bank_count: int | None = None


class RecognitionConfigResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    recognition_mode: RecognitionMode
    repeat_threshold: int


# Friendly aliases matching Section 3 names
PresetSpot = PresetSpotSchema
IncidentRecord = IncidentRecordSchema
WeeklyHotspot = WeeklyHotspotSchema
PidConfig = PidConfigSchema
ThresholdConfig = ThresholdConfigSchema

__all__ = [
    "SystemMode",
    "DetectionState",
    "PriorityLevel",
    "OverlayMode",
    "SimScenario",
    "ReviewAction",
    "ReviewStatus",
    "ConnectionStatus",
    "DetectionCategory",
    "CalibrationAxis",
    "FlammableCategory",
    "RecognitionMode",
    "CleanupAction",
    "CleanupReviewStatus",
    "PatrolStateV3",
    "SpotMatchMethod",
    "GimbalTelemetry",
    "QualityMetrics",
    "DetectionBox",
    "PresetSpotSchema",
    "SpotMatchInfo",
    "CleanupItem",
    "IncidentRecordSchema",
    "WeeklyHotspotSchema",
    "PidConfigSchema",
    "ThresholdConfigSchema",
    "PresetSpot",
    "IncidentRecord",
    "WeeklyHotspot",
    "PidConfig",
    "ThresholdConfig",
    "SentinelState",
    "ModeRequest",
    "PatrolToggleRequest",
    "ZoneUpdateRequest",
    "CaptureRefRequest",
    "GimbalMoveRequest",
    "GimbalJogRequest",
    "CalibrateRequest",
    "TorqueRequest",
    "PidUpdateRequest",
    "ThresholdUpdateRequest",
    "ReviewIncidentRequest",
    "SimScenarioRequest",
    "CleanupActionRequest",
    "RecognitionConfigRequest",
    "OkResponse",
    "ModeResponse",
    "PatrolToggleResponse",
    "GotoPresetResponse",
    "SavePoseResponse",
    "ZoneUpdateResponse",
    "CaptureRefResponse",
    "GimbalActionResponse",
    "TorqueResponse",
    "CalibrateResponse",
    "PidUpdateResponse",
    "ThresholdUpdateResponse",
    "ReviewIncidentResponse",
    "SimScenarioResponse",
    "AdvanceRoundResponse",
    "CleanupActionResponse",
    "RecognitionConfigResponse",
]
