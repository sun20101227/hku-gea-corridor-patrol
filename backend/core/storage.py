"""Persistent storage layer for HKU GEA Flammable Corridor Patrol (V3).

Manages:
- Runtime data directories (`data/refs`, `data/alerts`, `data/negatives`, `data/logs`)
- SQLite database (`data/logs/sentinel.db`) with tables:
  `presets`, `incidents`, `cleanup_items`, `negative_bank`, `weekly_stats`
- Headered, state-change-only 14-column §5.7 CSV audit log (`data/logs/events.csv`)
- Per-spot baseline reference image persistence (`data/refs/`)
- Alert JPEG snapshots (`data/alerts/alert_<ts>_<spot>.jpg`)
- Human-in-the-loop operator review feedback & per-spot negative bank (`data/negatives/<spot_id>/`)
"""

from __future__ import annotations

import csv
import json
import logging
import re
import shutil
import sqlite3
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Sequence

import numpy as np

try:
    import cv2
except ImportError:  # pragma: no cover - graceful degradation without OpenCV
    cv2 = None  # type: ignore[assignment]

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Constants (OpenSpec V3: openspec/changes/flammable-patrol-v3/proposal.md)
# ---------------------------------------------------------------------------

# See _SpotLogTracker.last_alert_mono.
INCIDENT_REOPEN_SEC = 120.0

ALERT_STATES: frozenset[str] = frozenset(
    {"BLOCKED", "DETECTED", "UNKNOWN_OBJ", "UNREADABLE", "UNKNOWN_SPOT", "MISALIGNED"}
)
VALID_REVIEW_ACTIONS: frozenset[str] = frozenset(
    {"confirmed_cleared", "false_positive", "facility_updated"}
)
VALID_CLEANUP_ACTIONS: frozenset[str] = frozenset(
    {"confirm_correct", "mark_wrong", "new_facility", "mark_cleared"}
)

PRIORITY_RANK: dict[str, int] = {
    "NONE": 0,
    "P3_REVIEW": 1,
    "P2_OBSTACLE": 2,
    "P1_FLAMMABLE": 3,
}

# §5.7 State-change-only 14-column CSV schema
CSV_HEADER: tuple[str, ...] = (
    "timestamp",
    "spot_id",
    "match_method",
    "match_count",
    "state",
    "object_id",
    "category",
    "confidence",
    "occupancy_pct",
    "rounds_present",
    "hazard_score",
    "sound_alert",
    "redump_count",
    "snapshot",
)

# Normalized safety-polygon corners for perspective corridor floor (0..1)
DEFAULT_POLYGON: tuple[tuple[float, float], ...] = (
    (0.18, 0.42),
    (0.82, 0.42),
    (0.88, 0.92),
    (0.12, 0.92),
)
DEFAULT_ZONE: tuple[float, float, float, float] = (0.12, 0.42, 0.88, 0.92)

SPOT_ID_ALIASES: dict[str, str] = {
    "F3-A": "A",
    "F3-B": "B",
    "F3-C": "C",
    "f3-a": "A",
    "f3-b": "B",
    "f3-c": "C",
    "a": "A",
    "b": "B",
    "c": "C",
}

# Patrol spots: at least 1, at most 5 (ids A..E). Location coefficient choices
# match the photo page: exit / stairwell x3.0, corridor x2.0, corridor end x1.0.
MIN_PRESETS = 1
MAX_PRESETS = 5
PRESET_IDS: tuple[str, ...] = ("A", "B", "C", "D", "E")
ALLOWED_LOCATION_COEFFS = frozenset({3.0, 2.0, 1.0})

DEFAULT_PRESETS: tuple[dict[str, Any], ...] = (
    {
        "id": "A",
        "name": "Stairwell / 楼梯口",
        "floor": "3F",
        "yaw": 1500,
        "pitch": 2100,
        "zone": list(DEFAULT_ZONE),
        "polygon": [list(pt) for pt in DEFAULT_POLYGON],
        "location_coeff": 3.0,
        "aruco_id": 0,
        "sort_order": 0,
    },
    {
        "id": "B",
        "name": "Fire Exit / 出口门前",
        "floor": "3F",
        "yaw": 2048,
        "pitch": 2048,
        "zone": list(DEFAULT_ZONE),
        "polygon": [list(pt) for pt in DEFAULT_POLYGON],
        "location_coeff": 3.0,
        "aruco_id": 1,
        "sort_order": 1,
    },
    {
        "id": "C",
        "name": "Corridor End / 走廊尽头",
        "floor": "3F",
        "yaw": 2600,
        "pitch": 2080,
        "zone": list(DEFAULT_ZONE),
        "polygon": [list(pt) for pt in DEFAULT_POLYGON],
        "location_coeff": 1.0,
        "aruco_id": 2,
        "sort_order": 2,
    },
)

SIMULATED_WEEKLY_SEED: tuple[dict[str, Any], ...] = (
    {
        "spot_id": "A",
        "spot_name": "Stairwell / 楼梯口",
        "floor": "3F",
        "total_blocks": 14,
        "ebike_blocks": 9,
        "avg_duration_min": 38.5,
        "daily_counts": [2, 2, 1, 3, 2, 2, 2],
        "is_simulated": True,
    },
    {
        "spot_id": "B",
        "spot_name": "Fire Exit / 出口门前",
        "floor": "3F",
        "total_blocks": 11,
        "ebike_blocks": 7,
        "avg_duration_min": 31.0,
        "daily_counts": [1, 2, 2, 1, 2, 2, 1],
        "is_simulated": True,
    },
    {
        "spot_id": "C",
        "spot_name": "Corridor End / 走廊尽头",
        "floor": "3F",
        "total_blocks": 6,
        "ebike_blocks": 3,
        "avg_duration_min": 18.0,
        "daily_counts": [1, 1, 0, 1, 1, 1, 1],
        "is_simulated": True,
    },
)


def _utc_now_iso() -> str:
    """Return an ISO-8601 UTC timestamp with second precision."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _utc_now_compact() -> str:
    """Return a filesystem-safe UTC timestamp for alert snapshot filenames."""
    return datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f")[:18]


def _safe_token(value: str) -> str:
    """Sanitize an identifier (such as spot_id) for safe filesystem paths."""
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", value.strip())
    cleaned = cleaned.strip("._-")
    return cleaned or "spot"


def _clamp_zone(zone: Sequence[float]) -> list[float]:
    """Validate and normalize a [x1, y1, x2, y2] ROI box into [0.0, 1.0]."""
    if len(zone) != 4:
        raise ValueError("zone must contain exactly 4 coordinates [x1, y1, x2, y2]")
    x1, y1, x2, y2 = (max(0.0, min(1.0, float(v))) for v in zone)
    if x2 <= x1 or y2 <= y1:
        raise ValueError("zone must satisfy x1 < x2 and y1 < y2")
    if (x2 - x1) < 0.05 or (y2 - y1) < 0.05:
        raise ValueError("zone width and height must each be >= 0.05")
    return [round(x1, 4), round(y1, 4), round(x2, 4), round(y2, 4)]


def _clamp_polygon(polygon: Sequence[Sequence[float]]) -> list[list[float]]:
    """Validate and normalize a polygon `[[x, y], ...]` (>= 3 vertices) into [0.0, 1.0]."""
    if len(polygon) < 3:
        raise ValueError("polygon must contain at least 3 vertices")
    out: list[list[float]] = []
    for pt in polygon:
        if len(pt) < 2:
            raise ValueError("each polygon vertex must have [x, y]")
        x = round(max(0.0, min(1.0, float(pt[0]))), 4)
        y = round(max(0.0, min(1.0, float(pt[1]))), 4)
        out.append([x, y])
    xs = [p[0] for p in out]
    ys = [p[1] for p in out]
    if (max(xs) - min(xs)) < 0.05 or (max(ys) - min(ys)) < 0.05:
        raise ValueError("polygon bounding box width and height must each be >= 0.05")
    return out


def _zone_to_polygon(zone: Sequence[float]) -> list[list[float]]:
    x1, y1, x2, y2 = _clamp_zone(zone)
    return [[x1, y1], [x2, y1], [x2, y2], [x1, y2]]


def _polygon_to_zone(polygon: Sequence[Sequence[float]]) -> list[float]:
    clean = _clamp_polygon(polygon)
    xs = [p[0] for p in clean]
    ys = [p[1] for p in clean]
    return [min(xs), min(ys), max(xs), max(ys)]


# ---------------------------------------------------------------------------
# Domain Dataclasses (Section 2.5 + OpenSpec V3)
# ---------------------------------------------------------------------------


@dataclass
class PresetSpot:
    """A corridor inspection spot with V3 hazard metadata, polygon, and optional gimbal pose."""

    id: str
    name: str
    floor: str
    yaw: int
    pitch: int
    zone: list[float] = field(default_factory=lambda: list(DEFAULT_ZONE))
    has_reference: bool = False
    last_state: str = "NO_REF"
    last_checked: str | None = None
    occupancy_ratio: float = 0.0
    # V3 Flammable Patrol spot metadata
    location_coeff: float = 2.0
    aruco_id: int = 0
    redump_count: int = 0
    repeat_dumping: bool = False
    polygon: list[list[float]] = field(
        default_factory=lambda: [list(pt) for pt in DEFAULT_POLYGON]
    )

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "floor": self.floor,
            "yaw": int(max(0, min(4095, self.yaw))),
            "pitch": int(max(0, min(4095, self.pitch))),
            "zone": [round(max(0.0, min(1.0, float(v))), 4) for v in self.zone[:4]],
            "has_reference": bool(self.has_reference),
            "last_state": self.last_state,
            "last_checked": self.last_checked,
            "occupancy_ratio": round(max(0.0, min(1.0, float(self.occupancy_ratio))), 4),
            "location_coeff": round(max(0.0, float(self.location_coeff)), 2),
            "aruco_id": max(0, int(self.aruco_id)),
            "redump_count": max(0, int(self.redump_count)),
            "repeat_dumping": bool(self.repeat_dumping),
            "polygon": [
                [
                    round(max(0.0, min(1.0, float(pt[0]))), 4),
                    round(max(0.0, min(1.0, float(pt[1]))), 4),
                ]
                for pt in (self.polygon or _zone_to_polygon(self.zone))
            ],
        }


@dataclass
class CleanupItem:
    """A single ranked item in the §5.6 Unified Building Cleanup Priority Table."""

    id: str
    rank: int
    hazard_score: float
    spot_id: str
    spot_name: str
    category: str  # "flammable" | "non_flammable" | "unknown"
    label: str
    confidence: float
    occupancy_pct: float
    flammable_coeff: float
    location_coeff: float
    rounds_present: int
    round_coeff: float
    first_seen: str
    flags: list[str] = field(default_factory=list)
    sound_alert: bool = False
    review_status: str = "pending"
    snapshot_url: str | None = None
    is_simulated: bool = False
    # Last frame with a person at this spot before the item appeared ("possible placer").
    person_snapshot_url: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "rank": max(1, int(self.rank)),
            "hazard_score": round(max(0.0, float(self.hazard_score)), 2),
            "spot_id": self.spot_id,
            "spot_name": self.spot_name,
            "category": self.category,
            "label": self.label,
            "confidence": round(max(0.0, min(1.0, float(self.confidence))), 4),
            "occupancy_pct": round(max(0.0, min(100.0, float(self.occupancy_pct))), 2),
            "flammable_coeff": round(max(0.0, float(self.flammable_coeff)), 2),
            "location_coeff": round(max(0.0, float(self.location_coeff)), 2),
            "rounds_present": max(1, int(self.rounds_present)),
            "round_coeff": round(max(1.0, min(2.0, float(self.round_coeff))), 2),
            "first_seen": self.first_seen,
            "flags": list(self.flags),
            "sound_alert": bool(self.sound_alert),
            "review_status": self.review_status,
            "snapshot_url": self.snapshot_url,
            "person_snapshot_url": self.person_snapshot_url,
            "is_simulated": bool(self.is_simulated),
        }


@dataclass
class IncidentRecord:
    """A deduplicated corridor obstruction or camera-health alert record."""

    id: str
    timestamp: str
    spot_id: str
    spot_name: str
    state: str
    priority: str
    label: str
    occupancy_ratio: float
    streak: int
    snapshot_url: str | None = None
    review_status: str = "pending"
    is_simulated: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "timestamp": self.timestamp,
            "spot_id": self.spot_id,
            "spot_name": self.spot_name,
            "state": self.state,
            "priority": self.priority,
            "label": self.label,
            "occupancy_ratio": round(max(0.0, min(1.0, float(self.occupancy_ratio))), 4),
            "streak": max(0, int(self.streak)),
            "snapshot_url": self.snapshot_url,
            "review_status": self.review_status,
            "is_simulated": bool(self.is_simulated),
        }


@dataclass
class WeeklyHotspot:
    """Aggregated 7-day obstruction metrics per corridor spot."""

    spot_id: str
    spot_name: str
    floor: str
    total_blocks: int
    ebike_blocks: int
    avg_duration_min: float
    daily_counts: list[int] = field(default_factory=lambda: [0, 0, 0, 0, 0, 0, 0])
    is_simulated: bool = False

    def to_dict(self) -> dict[str, Any]:
        counts = [max(0, int(c)) for c in (self.daily_counts or [])]
        if len(counts) < 7:
            counts.extend([0] * (7 - len(counts)))
        counts = counts[:7]
        return {
            "spot_id": self.spot_id,
            "spot_name": self.spot_name,
            "floor": self.floor,
            "total_blocks": max(0, int(self.total_blocks)),
            "ebike_blocks": max(0, int(self.ebike_blocks)),
            "avg_duration_min": round(max(0.0, float(self.avg_duration_min)), 1),
            "daily_counts": counts,
            "is_simulated": bool(self.is_simulated),
        }


@dataclass
class _SpotLogTracker:
    """In-memory per-spot deduplication state to avoid flooding logs/incidents."""

    last_state: str = "NO_REF"
    last_priority: str = "NONE"
    last_label: str = ""
    consecutive_alert_checks: int = 0
    checks_since_last_csv: int = 0
    active_incident_id: str | None = None
    # monotonic time of the last alert check: a BLOCKED -> CLEAR -> BLOCKED flicker
    # (low-confidence detections, patrol revisits) within INCIDENT_REOPEN_SEC
    # continues the same incident instead of logging a new one every few seconds.
    last_alert_mono: float = 0.0
    active_priority: str = "NONE"


# ---------------------------------------------------------------------------
# StorageManager
# ---------------------------------------------------------------------------


class StorageManager:
    """Thread-safe persistence manager for references, cleanup queue, CSV logs, and stats."""

    def __init__(
        self,
        data_dir: str | Path = "data",
        simulated: bool = False,
        sustained_relog_checks: int = 30,
        sustained_new_incident_checks: int = 180,
    ) -> None:
        self.data_dir = Path(data_dir).expanduser().resolve()
        self.refs_dir = self.data_dir / "refs"
        self.alerts_dir = self.data_dir / "alerts"
        self.negatives_dir = self.data_dir / "negatives"
        self.logs_dir = self.data_dir / "logs"

        self.db_path = self.logs_dir / "sentinel.db"
        self.csv_path = self.logs_dir / "events.csv"

        self._simulated = bool(simulated)
        self._sustained_relog_checks = max(2, int(sustained_relog_checks))
        self._sustained_new_incident_checks = max(
            self._sustained_relog_checks, int(sustained_new_incident_checks)
        )

        self._lock = threading.RLock()
        self._spot_trackers: dict[str, _SpotLogTracker] = {}
        self._v3_csv_fingerprints: dict[str, tuple[Any, ...]] = {}

        self._ensure_directories()
        self._conn = self._open_db()
        self._init_schema()
        self._seed_default_presets()
        self._sync_reference_flags()
        if self._simulated:
            self._seed_simulated_weekly_stats_if_empty()
        self._ensure_csv_header()

    # ------------------------------------------------------------------
    # Initialization & Schema Migration Helpers
    # ------------------------------------------------------------------

    def _ensure_directories(self) -> None:
        for directory in (
            self.data_dir,
            self.refs_dir,
            self.alerts_dir,
            self.negatives_dir,
            self.logs_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)

    def _open_db(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        return conn

    def _init_schema(self) -> None:
        default_poly_json = json.dumps([list(pt) for pt in DEFAULT_POLYGON])
        with self._lock:
            self._conn.executescript(
                f"""
                CREATE TABLE IF NOT EXISTS presets (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    floor TEXT NOT NULL,
                    yaw INTEGER NOT NULL,
                    pitch INTEGER NOT NULL,
                    zone_json TEXT NOT NULL,
                    has_reference INTEGER NOT NULL DEFAULT 0,
                    last_state TEXT NOT NULL DEFAULT 'NO_REF',
                    last_checked TEXT,
                    occupancy_ratio REAL NOT NULL DEFAULT 0.0,
                    sort_order INTEGER NOT NULL DEFAULT 0,
                    location_coeff REAL NOT NULL DEFAULT 2.0,
                    aruco_id INTEGER NOT NULL DEFAULT 0,
                    redump_count INTEGER NOT NULL DEFAULT 0,
                    repeat_dumping INTEGER NOT NULL DEFAULT 0,
                    polygon_json TEXT NOT NULL DEFAULT '{default_poly_json}'
                );

                CREATE TABLE IF NOT EXISTS cleanup_items (
                    id TEXT PRIMARY KEY,
                    spot_id TEXT NOT NULL,
                    spot_name TEXT NOT NULL,
                    category TEXT NOT NULL,
                    label TEXT NOT NULL,
                    confidence REAL NOT NULL DEFAULT 0.0,
                    occupancy_pct REAL NOT NULL DEFAULT 0.0,
                    flammable_coeff REAL NOT NULL DEFAULT 1.0,
                    location_coeff REAL NOT NULL DEFAULT 2.0,
                    rounds_present INTEGER NOT NULL DEFAULT 1,
                    round_coeff REAL NOT NULL DEFAULT 1.0,
                    hazard_score REAL NOT NULL DEFAULT 0.0,
                    first_seen TEXT NOT NULL,
                    flags_json TEXT NOT NULL DEFAULT '[]',
                    sound_alert INTEGER NOT NULL DEFAULT 0,
                    review_status TEXT NOT NULL DEFAULT 'pending',
                    snapshot_filename TEXT,
                    snapshot_url TEXT,
                    is_simulated INTEGER NOT NULL DEFAULT 0,
                    active INTEGER NOT NULL DEFAULT 1,
                    updated_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_cleanup_active_score
                    ON cleanup_items (active, hazard_score DESC);

                CREATE TABLE IF NOT EXISTS incidents (
                    id TEXT PRIMARY KEY,
                    timestamp TEXT NOT NULL,
                    spot_id TEXT NOT NULL,
                    spot_name TEXT NOT NULL,
                    state TEXT NOT NULL,
                    priority TEXT NOT NULL,
                    label TEXT NOT NULL,
                    occupancy_ratio REAL NOT NULL DEFAULT 0.0,
                    streak INTEGER NOT NULL DEFAULT 0,
                    snapshot_filename TEXT,
                    snapshot_url TEXT,
                    review_status TEXT NOT NULL DEFAULT 'pending',
                    is_simulated INTEGER NOT NULL DEFAULT 0,
                    reviewed_at TEXT
                );

                CREATE INDEX IF NOT EXISTS idx_incidents_timestamp
                    ON incidents (timestamp DESC);

                CREATE INDEX IF NOT EXISTS idx_incidents_spot_review
                    ON incidents (spot_id, review_status);

                CREATE TABLE IF NOT EXISTS negative_bank (
                    id TEXT PRIMARY KEY,
                    incident_id TEXT,
                    spot_id TEXT NOT NULL,
                    file_path TEXT NOT NULL,
                    label TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS weekly_stats (
                    spot_id TEXT PRIMARY KEY,
                    spot_name TEXT NOT NULL,
                    floor TEXT NOT NULL,
                    total_blocks INTEGER NOT NULL DEFAULT 0,
                    ebike_blocks INTEGER NOT NULL DEFAULT 0,
                    avg_duration_min REAL NOT NULL DEFAULT 0.0,
                    daily_counts_json TEXT NOT NULL,
                    is_simulated INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL
                );
                """
            )
            # Idempotent V2 -> V3 column migration on existing DBs
            cols = {
                str(r["name"])
                for r in self._conn.execute("PRAGMA table_info(presets)").fetchall()
            }
            default_zone_json = json.dumps(list(DEFAULT_ZONE))
            migrations = (
                ("floor", "TEXT NOT NULL DEFAULT '3F'"),
                ("zone_json", f"TEXT NOT NULL DEFAULT '{default_zone_json}'"),
                ("last_checked", "TEXT"),
                ("occupancy_ratio", "REAL NOT NULL DEFAULT 0.0"),
                ("sort_order", "INTEGER NOT NULL DEFAULT 0"),
                ("location_coeff", "REAL NOT NULL DEFAULT 2.0"),
                ("aruco_id", "INTEGER NOT NULL DEFAULT 0"),
                ("redump_count", "INTEGER NOT NULL DEFAULT 0"),
                ("repeat_dumping", "INTEGER NOT NULL DEFAULT 0"),
                ("polygon_json", f"TEXT NOT NULL DEFAULT '{default_poly_json}'"),
            )
            migrated_v3 = False
            for col_name, col_def in migrations:
                if col_name not in cols:
                    self._conn.execute(
                        f"ALTER TABLE presets ADD COLUMN {col_name} {col_def}"
                    )
                    if col_name in ("location_coeff", "aruco_id"):
                        migrated_v3 = True
            if migrated_v3:
                # Assign distinct ArUco IDs and location coefficients for migrated V2 rows
                legacy_defaults = (
                    ("F3-A", 3.0, 0),
                    ("F3-B", 3.0, 1),
                    ("F3-C", 1.0, 2),
                    ("A", 3.0, 0),
                    ("B", 3.0, 1),
                    ("C", 1.0, 2),
                )
                for spot_id, loc_coeff, aruco_id in legacy_defaults:
                    self._conn.execute(
                        "UPDATE presets SET location_coeff = ?, aruco_id = ? WHERE id = ?",
                        (loc_coeff, aruco_id, spot_id),
                    )
            self._conn.commit()

    def _seed_default_presets(self) -> None:
        with self._lock:
            count = self._conn.execute("SELECT COUNT(*) FROM presets").fetchone()[0]
            if count > 0:
                return
            for item in DEFAULT_PRESETS:
                self._conn.execute(
                    """
                    INSERT OR IGNORE INTO presets
                        (id, name, floor, yaw, pitch, zone_json, has_reference,
                         last_state, last_checked, occupancy_ratio, sort_order,
                         location_coeff, aruco_id, redump_count, repeat_dumping, polygon_json)
                    VALUES (?, ?, ?, ?, ?, ?, 0, 'NO_REF', NULL, 0.0, ?, ?, ?, 0, 0, ?)
                    """,
                    (
                        item["id"],
                        item["name"],
                        item["floor"],
                        int(item["yaw"]),
                        int(item["pitch"]),
                        json.dumps(item["zone"]),
                        int(item["sort_order"]),
                        float(item["location_coeff"]),
                        int(item["aruco_id"]),
                        json.dumps(item["polygon"]),
                    ),
                )
            self._conn.commit()

    def _seed_simulated_weekly_stats_if_empty(self) -> None:
        with self._lock:
            count = self._conn.execute("SELECT COUNT(*) FROM weekly_stats").fetchone()[0]
            if count > 0:
                return
            now_iso = _utc_now_iso()
            for row in SIMULATED_WEEKLY_SEED:
                self._conn.execute(
                    """
                    INSERT OR IGNORE INTO weekly_stats
                        (spot_id, spot_name, floor, total_blocks, ebike_blocks,
                         avg_duration_min, daily_counts_json, is_simulated, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
                    """,
                    (
                        row["spot_id"],
                        row["spot_name"],
                        row["floor"],
                        int(row["total_blocks"]),
                        int(row["ebike_blocks"]),
                        float(row["avg_duration_min"]),
                        json.dumps(row["daily_counts"]),
                        now_iso,
                    ),
                )
            self._conn.commit()

    def _ensure_csv_header(self) -> None:
        with self._lock:
            needs_write = not self.csv_path.exists() or self.csv_path.stat().st_size == 0
            if not needs_write:
                try:
                    with self.csv_path.open("r", newline="", encoding="utf-8") as fh:
                        first_row = next(csv.reader(fh), [])
                    if tuple(first_row) != CSV_HEADER:
                        backup = self.logs_dir / f"events_legacy_{_utc_now_compact()}.csv"
                        try:
                            shutil.move(str(self.csv_path), str(backup))
                        except OSError:
                            pass
                        needs_write = True
                except OSError:
                    needs_write = True

            if needs_write:
                with self.csv_path.open("w", newline="", encoding="utf-8") as fh:
                    writer = csv.writer(fh)
                    writer.writerow(CSV_HEADER)

    def _sync_reference_flags(self) -> None:
        """Align DB `has_reference` column with actual files present in `data/refs/`."""
        with self._lock:
            rows = self._conn.execute("SELECT id FROM presets").fetchall()
            for row in rows:
                spot_id = str(row["id"])
                exists = 1 if self._find_reference_file(spot_id) is not None else 0
                self._conn.execute(
                    "UPDATE presets SET has_reference = ? WHERE id = ?",
                    (exists, spot_id),
                )
            self._conn.commit()

    def set_simulated(self, simulated: bool) -> None:
        """Update simulated mode flag and seed demo weekly stats if DB is empty."""
        with self._lock:
            self._simulated = bool(simulated)
            if self._simulated:
                self._seed_simulated_weekly_stats_if_empty()

    def close(self) -> None:
        """Close the SQLite connection cleanly."""
        with self._lock:
            try:
                self._conn.close()
            except Exception:  # pragma: no cover
                pass

    # ------------------------------------------------------------------
    # Presets CRUD & Alias Resolution
    # ------------------------------------------------------------------

    def resolve_spot_id(self, spot_id: str) -> str:
        """Resolve spot IDs with backwards-compatible legacy alias support (F3-A -> A)."""
        raw = str(spot_id).strip()
        with self._lock:
            exact = self._conn.execute(
                "SELECT id FROM presets WHERE id = ?", (raw,)
            ).fetchone()
            if exact is not None:
                return str(exact["id"])
            mapped = SPOT_ID_ALIASES.get(raw)
            if mapped is not None:
                aliased = self._conn.execute(
                    "SELECT id FROM presets WHERE id = ?", (mapped,)
                ).fetchone()
                if aliased is not None:
                    return str(aliased["id"])
        return raw

    @staticmethod
    def _row_to_preset(row: sqlite3.Row) -> PresetSpot:
        try:
            zone = [float(v) for v in json.loads(row["zone_json"])]
            if len(zone) != 4:
                zone = list(DEFAULT_ZONE)
        except Exception:
            zone = list(DEFAULT_ZONE)

        keys = set(row.keys())
        polygon: list[list[float]]
        if "polygon_json" in keys and row["polygon_json"]:
            try:
                raw_poly = json.loads(row["polygon_json"])
                polygon = _clamp_polygon(raw_poly)
            except Exception:
                polygon = _zone_to_polygon(zone)
        else:
            polygon = _zone_to_polygon(zone)

        loc_coeff = float(row["location_coeff"]) if "location_coeff" in keys else 2.0
        aruco_id = int(row["aruco_id"]) if "aruco_id" in keys else 0
        redump_count = int(row["redump_count"]) if "redump_count" in keys else 0
        repeat_dumping = bool(row["repeat_dumping"]) if "repeat_dumping" in keys else False

        return PresetSpot(
            id=str(row["id"]),
            name=str(row["name"]),
            floor=str(row["floor"]),
            yaw=int(row["yaw"]),
            pitch=int(row["pitch"]),
            zone=zone,
            has_reference=bool(row["has_reference"]),
            last_state=str(row["last_state"]),
            last_checked=row["last_checked"],
            occupancy_ratio=float(row["occupancy_ratio"]),
            location_coeff=loc_coeff,
            aruco_id=aruco_id,
            redump_count=redump_count,
            repeat_dumping=repeat_dumping,
            polygon=polygon,
        )

    def list_presets(self) -> list[PresetSpot]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM presets ORDER BY sort_order ASC, id ASC"
            ).fetchall()
            return [self._row_to_preset(r) for r in rows]

    def add_preset(self, name: str, location_coeff: float, yaw: int, pitch: int) -> PresetSpot:
        """Add a patrol spot at the given gimbal pose (ids A..E, at most MAX_PRESETS)."""
        clean_name = str(name or "").strip()[:40]
        coeff = float(location_coeff)
        if coeff not in ALLOWED_LOCATION_COEFFS:
            raise ValueError(f"location_coeff must be one of {sorted(ALLOWED_LOCATION_COEFFS)}")
        with self._lock:
            rows = self._conn.execute("SELECT id, sort_order, aruco_id FROM presets").fetchall()
            if len(rows) >= MAX_PRESETS:
                raise ValueError(f"At most {MAX_PRESETS} spots.")
            used = {str(r["id"]) for r in rows}
            new_id = next(sid for sid in PRESET_IDS if sid not in used)
            used_aruco = {int(r["aruco_id"]) for r in rows}
            aruco = next(i for i in range(MAX_PRESETS) if i not in used_aruco)
            order = max((int(r["sort_order"]) for r in rows), default=-1) + 1
            self._conn.execute(
                """
                INSERT INTO presets
                    (id, name, floor, yaw, pitch, zone_json, has_reference,
                     last_state, last_checked, occupancy_ratio, sort_order,
                     location_coeff, aruco_id, redump_count, repeat_dumping, polygon_json)
                VALUES (?, ?, ?, ?, ?, ?, 0, 'NO_REF', NULL, 0.0, ?, ?, ?, 0, 0, ?)
                """,
                (
                    new_id,
                    clean_name or f"Spot {new_id} / 点位 {new_id}",
                    "3F",
                    max(0, min(4095, int(yaw))),
                    max(0, min(4095, int(pitch))),
                    json.dumps(list(DEFAULT_ZONE)),
                    order,
                    coeff,
                    aruco,
                    json.dumps([list(pt) for pt in DEFAULT_POLYGON]),
                ),
            )
            self._conn.commit()
        created = self.get_preset(new_id)
        assert created is not None
        return created

    def delete_preset(self, spot_id: str) -> str:
        """Remove a patrol spot (at least MIN_PRESETS stay).

        Its open cleanup items go with it (the spot is no longer patrolled); the
        incident log and weekly history are kept. The reference photo is moved to
        ``refs/deleted/`` rather than erased.
        """
        with self._lock:
            resolved = self.resolve_spot_id(spot_id)
            count = int(self._conn.execute("SELECT COUNT(*) FROM presets").fetchone()[0])
            exists = self._conn.execute("SELECT 1 FROM presets WHERE id = ?", (resolved,)).fetchone()
            if exists is None:
                raise KeyError(spot_id)
            if count <= MIN_PRESETS:
                raise ValueError(f"At least {MIN_PRESETS} spot must remain.")
            self._conn.execute("DELETE FROM presets WHERE id = ?", (resolved,))
            self._conn.execute("DELETE FROM cleanup_items WHERE spot_id = ?", (resolved,))
            self._conn.commit()
            ref = self._find_reference_file(resolved)
            if ref is not None:
                archive = self.refs_dir / "deleted"
                archive.mkdir(parents=True, exist_ok=True)
                stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
                try:
                    ref.rename(archive / f"{ref.stem}_{stamp}{ref.suffix}")
                except OSError:
                    pass
            return resolved

    def get_preset(self, spot_id: str) -> PresetSpot | None:
        with self._lock:
            resolved = self.resolve_spot_id(spot_id)
            row = self._conn.execute(
                "SELECT * FROM presets WHERE id = ?", (resolved,)
            ).fetchone()
            return self._row_to_preset(row) if row is not None else None

    def update_preset_pose(
        self, spot_id: str, yaw: int, pitch: int
    ) -> PresetSpot | None:
        clamped_yaw = max(0, min(4095, int(yaw)))
        clamped_pitch = max(0, min(4095, int(pitch)))
        with self._lock:
            resolved = self.resolve_spot_id(spot_id)
            cur = self._conn.execute(
                "UPDATE presets SET yaw = ?, pitch = ? WHERE id = ?",
                (clamped_yaw, clamped_pitch, resolved),
            )
            self._conn.commit()
            if cur.rowcount == 0:
                return None
            return self.get_preset(resolved)

    def update_preset_zone(
        self, spot_id: str, zone: Sequence[float]
    ) -> PresetSpot | None:
        clean_zone = _clamp_zone(zone)
        poly = _zone_to_polygon(clean_zone)
        with self._lock:
            resolved = self.resolve_spot_id(spot_id)
            cur = self._conn.execute(
                "UPDATE presets SET zone_json = ?, polygon_json = ? WHERE id = ?",
                (json.dumps(clean_zone), json.dumps(poly), resolved),
            )
            self._conn.commit()
            if cur.rowcount == 0:
                return None
            return self.get_preset(resolved)

    def update_preset_polygon(
        self, spot_id: str, polygon: Sequence[Sequence[float]]
    ) -> PresetSpot | None:
        clean_poly = _clamp_polygon(polygon)
        clean_zone = _polygon_to_zone(clean_poly)
        with self._lock:
            resolved = self.resolve_spot_id(spot_id)
            cur = self._conn.execute(
                "UPDATE presets SET zone_json = ?, polygon_json = ? WHERE id = ?",
                (json.dumps(clean_zone), json.dumps(clean_poly), resolved),
            )
            self._conn.commit()
            if cur.rowcount == 0:
                return None
            return self.get_preset(resolved)

    def update_preset_redump(
        self, spot_id: str, redump_count: int, repeat_dumping: bool
    ) -> PresetSpot | None:
        clean_count = max(0, int(redump_count))
        with self._lock:
            resolved = self.resolve_spot_id(spot_id)
            cur = self._conn.execute(
                "UPDATE presets SET redump_count = ?, repeat_dumping = ? WHERE id = ?",
                (clean_count, 1 if repeat_dumping else 0, resolved),
            )
            self._conn.commit()
            if cur.rowcount == 0:
                return None
            return self.get_preset(resolved)

    def update_preset_status(
        self,
        spot_id: str,
        last_state: str,
        occupancy_ratio: float,
        checked_at: str | None = None,
        has_reference: bool | None = None,
    ) -> None:
        ts = checked_at or _utc_now_iso()
        occ = max(0.0, min(1.0, float(occupancy_ratio)))
        with self._lock:
            resolved = self.resolve_spot_id(spot_id)
            if has_reference is None:
                self._conn.execute(
                    """
                    UPDATE presets
                       SET last_state = ?, last_checked = ?, occupancy_ratio = ?
                     WHERE id = ?
                    """,
                    (last_state, ts, occ, resolved),
                )
            else:
                self._conn.execute(
                    """
                    UPDATE presets
                       SET last_state = ?, last_checked = ?, occupancy_ratio = ?,
                           has_reference = ?
                     WHERE id = ?
                    """,
                    (last_state, ts, occ, 1 if has_reference else 0, resolved),
                )
            self._conn.commit()

    # ------------------------------------------------------------------
    # Baseline Reference Images (`data/refs/`)
    # ------------------------------------------------------------------

    def _find_reference_file(self, spot_id: str) -> Path | None:
        token = _safe_token(spot_id)
        for ext in (".png", ".jpg", ".jpeg"):
            candidate = self.refs_dir / f"{token}{ext}"
            if candidate.is_file():
                return candidate
        return None

    def mark_reference_simulated(self, spot_id: str) -> None:
        """Tag a reference that was rendered by the simulator (never valid for a real camera)."""
        with self._lock:
            token = _safe_token(self.resolve_spot_id(spot_id))
            try:
                (self.refs_dir / f"{token}.sim").write_text("simulated baseline", encoding="utf-8")
            except OSError:
                pass

    def drop_simulated_references(self) -> list[str]:
        """Delete every simulator-rendered reference; returns the affected spot ids."""
        dropped: list[str] = []
        with self._lock:
            for marker in sorted(self.refs_dir.glob("*.sim")):
                token = marker.stem
                for ext in (".png", ".jpg", ".jpeg", ".npy"):
                    f = self.refs_dir / f"{token}{ext}"
                    if f.is_file():
                        try:
                            f.unlink()
                        except OSError:
                            pass
                try:
                    marker.unlink()
                except OSError:
                    pass
                self._conn.execute("UPDATE presets SET has_reference = 0 WHERE id = ?", (token,))
                dropped.append(token)
            if dropped:
                self._conn.commit()
        return dropped

    def has_reference(self, spot_id: str) -> bool:
        with self._lock:
            resolved = self.resolve_spot_id(spot_id)
            return self._find_reference_file(resolved) is not None

    def save_reference(self, spot_id: str, frame_bgr: np.ndarray) -> Path:
        """Persist a lossless PNG baseline reference image for `spot_id`."""
        if frame_bgr is None or not isinstance(frame_bgr, np.ndarray) or frame_bgr.size == 0:
            raise ValueError("Cannot save empty reference frame")

        with self._lock:
            resolved = self.resolve_spot_id(spot_id)
            token = _safe_token(resolved)
            target = self.refs_dir / f"{token}.png"
            self.refs_dir.mkdir(parents=True, exist_ok=True)
            if cv2 is not None:
                ok = cv2.imwrite(str(target), frame_bgr)
                if not ok:
                    raise RuntimeError(f"OpenCV failed to write reference image: {target}")
            else:  # pragma: no cover - fallback when cv2 absent
                np.save(str(self.refs_dir / f"{token}.npy"), frame_bgr)
                target.write_bytes(b"NPY_FALLBACK")

            for stale_ext in (".jpg", ".jpeg"):
                stale = self.refs_dir / f"{token}{stale_ext}"
                if stale.is_file():
                    try:
                        stale.unlink()
                    except OSError:
                        pass

            sim_marker = self.refs_dir / f"{token}.sim"
            if sim_marker.is_file():
                try:
                    sim_marker.unlink()
                except OSError:
                    pass
            self._conn.execute(
                "UPDATE presets SET has_reference = 1 WHERE id = ?",
                (resolved,),
            )
            self._conn.commit()
            self.reset_spot_log_state(resolved)
            return target

    def backup_reference(self, spot_id: str) -> Path | None:
        """Copy the current reference to ``<spot>.prev.png`` so a bad capture can be undone."""
        with self._lock:
            resolved = self.resolve_spot_id(spot_id)
            current = self._find_reference_file(resolved)
            if current is None:
                return None
            backup = self.refs_dir / f"{_safe_token(resolved)}.prev{current.suffix}"
            try:
                shutil.copy2(current, backup)
            except OSError:
                return None
            return backup

    def load_reference(self, spot_id: str) -> np.ndarray | None:
        """Load the saved baseline BGR reference frame for `spot_id`, if any."""
        with self._lock:
            resolved = self.resolve_spot_id(spot_id)
            path = self._find_reference_file(resolved)
            if path is None:
                return None
            if cv2 is not None:
                img = cv2.imread(str(path), cv2.IMREAD_COLOR)
                return img if img is not None else None
            npy_path = self.refs_dir / f"{_safe_token(resolved)}.npy"
            if npy_path.is_file():
                return np.load(str(npy_path))
            return None

    # ------------------------------------------------------------------
    # Alert Snapshots & §5.7 State-Change-Only 14-Column CSV Logging
    # ------------------------------------------------------------------

    def get_alert_file_path(self, filename: str) -> Path | None:
        """Resolve an alert JPEG safely inside `data/alerts/` (blocks traversal)."""
        if not filename or "/" in filename or "\\" in filename or ".." in filename:
            return None
        candidate = (self.alerts_dir / filename).resolve()
        try:
            candidate.relative_to(self.alerts_dir.resolve())
        except ValueError:
            return None
        return candidate if candidate.is_file() else None

    def save_alert_snapshot(
        self, spot_id: str, frame_bgr: np.ndarray | None
    ) -> tuple[str | None, str | None]:
        """Save alert JPEG as `data/alerts/alert_<ts>_<spot>.jpg`."""
        if frame_bgr is None or not isinstance(frame_bgr, np.ndarray) or frame_bgr.size == 0:
            return None, None
        if cv2 is None:  # pragma: no cover
            return None, None

        self.alerts_dir.mkdir(parents=True, exist_ok=True)
        ts_part = _utc_now_compact()
        spot_part = _safe_token(spot_id)
        filename = f"alert_{ts_part}_{spot_part}.jpg"
        dest = self.alerts_dir / filename

        if dest.exists():
            filename = f"alert_{ts_part}_{spot_part}_{uuid.uuid4().hex[:4]}.jpg"
            dest = self.alerts_dir / filename

        ok = cv2.imwrite(str(dest), frame_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
        if not ok:
            logger.warning("Failed to write alert snapshot JPEG: %s", dest)
            return None, None
        return filename, f"/api/alerts/{filename}"

    def _save_alert_snapshot(
        self, spot_id: str, frame_bgr: np.ndarray | None
    ) -> tuple[str | None, str | None]:
        return self.save_alert_snapshot(spot_id, frame_bgr)

    def _append_v3_csv_row(
        self,
        *,
        timestamp: str,
        spot_id: str,
        match_method: str,
        match_count: int,
        state: str,
        object_id: str,
        category: str,
        confidence: float,
        occupancy_pct: float,
        rounds_present: int,
        hazard_score: float,
        sound_alert: bool,
        redump_count: int,
        snapshot: str,
    ) -> None:
        self._ensure_csv_header()
        with self.csv_path.open("a", newline="", encoding="utf-8") as fh:
            writer = csv.writer(fh)
            writer.writerow(
                [
                    timestamp,
                    spot_id,
                    match_method,
                    max(0, int(match_count)),
                    state,
                    object_id,
                    category,
                    f"{max(0.0, min(1.0, float(confidence))):.4f}",
                    f"{max(0.0, min(100.0, float(occupancy_pct))):.2f}",
                    max(0, int(rounds_present)),
                    f"{max(0.0, float(hazard_score)):.2f}",
                    "1" if sound_alert else "0",
                    max(0, int(redump_count)),
                    snapshot,
                ]
            )

    def record_v3_event(
        self,
        *,
        spot_id: str,
        match_method: str,
        match_count: int,
        state: str,
        object_id: str = "",
        category: str = "",
        confidence: float = 0.0,
        occupancy_pct: float = 0.0,
        rounds_present: int = 0,
        hazard_score: float = 0.0,
        sound_alert: bool = False,
        redump_count: int = 0,
        snapshot: str = "",
        force: bool = False,
    ) -> bool:
        """Write a §5.7 14-column CSV row ONLY on state/round/alert/redump transitions.

        Never floods redundant unchanged steady-state `CLEAR` or `NO_REF` frames.
        """
        fingerprint = (
            state,
            object_id,
            category,
            int(rounds_present),
            bool(sound_alert),
            int(redump_count),
        )
        with self._lock:
            prev = self._v3_csv_fingerprints.get(spot_id)
            if not force:
                if prev is None and state in ("CLEAR", "NO_REF"):
                    self._v3_csv_fingerprints[spot_id] = fingerprint
                    return False
                if prev == fingerprint:
                    return False

            self._v3_csv_fingerprints[spot_id] = fingerprint
            self._append_v3_csv_row(
                timestamp=_utc_now_iso(),
                spot_id=spot_id,
                match_method=match_method,
                match_count=match_count,
                state=state,
                object_id=object_id,
                category=category,
                confidence=confidence,
                occupancy_pct=occupancy_pct,
                rounds_present=rounds_present,
                hazard_score=hazard_score,
                sound_alert=sound_alert,
                redump_count=redump_count,
                snapshot=snapshot,
            )
            return True

    def reset_spot_log_state(self, spot_id: str) -> None:
        """Reset per-spot deduplication tracker (e.g. after review or ref capture)."""
        with self._lock:
            resolved = self.resolve_spot_id(spot_id)
            self._spot_trackers.pop(resolved, None)
            self._v3_csv_fingerprints.pop(resolved, None)

    # ------------------------------------------------------------------
    # V3 Cleanup Queue Persistence & Negative Bank Archival
    # ------------------------------------------------------------------

    def upsert_cleanup_item(self, item: CleanupItem, active: bool = True) -> None:
        """Persist or update a tracked V3 cleanup item in SQLite."""
        snap_filename = (
            item.snapshot_url.rsplit("/", 1)[-1] if item.snapshot_url else None
        )
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO cleanup_items
                    (id, spot_id, spot_name, category, label, confidence,
                     occupancy_pct, flammable_coeff, location_coeff,
                     rounds_present, round_coeff, hazard_score, first_seen,
                     flags_json, sound_alert, review_status, snapshot_filename,
                     snapshot_url, is_simulated, active, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    spot_name = excluded.spot_name,
                    category = excluded.category,
                    label = excluded.label,
                    confidence = excluded.confidence,
                    occupancy_pct = excluded.occupancy_pct,
                    flammable_coeff = excluded.flammable_coeff,
                    location_coeff = excluded.location_coeff,
                    rounds_present = excluded.rounds_present,
                    round_coeff = excluded.round_coeff,
                    hazard_score = excluded.hazard_score,
                    flags_json = excluded.flags_json,
                    sound_alert = excluded.sound_alert,
                    review_status = excluded.review_status,
                    snapshot_filename = COALESCE(excluded.snapshot_filename, cleanup_items.snapshot_filename),
                    snapshot_url = COALESCE(excluded.snapshot_url, cleanup_items.snapshot_url),
                    active = excluded.active,
                    updated_at = excluded.updated_at
                """,
                (
                    item.id,
                    item.spot_id,
                    item.spot_name,
                    item.category,
                    item.label,
                    float(item.confidence),
                    float(item.occupancy_pct),
                    float(item.flammable_coeff),
                    float(item.location_coeff),
                    int(item.rounds_present),
                    float(item.round_coeff),
                    float(item.hazard_score),
                    item.first_seen,
                    json.dumps(list(item.flags)),
                    1 if item.sound_alert else 0,
                    item.review_status,
                    snap_filename,
                    item.snapshot_url,
                    1 if item.is_simulated else 0,
                    1 if active else 0,
                    _utc_now_iso(),
                ),
            )
            self._conn.commit()

    def set_cleanup_item_review(
        self, item_id: str, action: str, *, active: bool
    ) -> None:
        if action not in VALID_CLEANUP_ACTIONS:
            raise ValueError(
                f"Invalid cleanup action '{action}'. Expected one of {sorted(VALID_CLEANUP_ACTIONS)}"
            )
        with self._lock:
            self._conn.execute(
                """
                UPDATE cleanup_items
                   SET review_status = ?, active = ?, updated_at = ?
                 WHERE id = ?
                """,
                (action, 1 if active else 0, _utc_now_iso(), item_id),
            )
            self._conn.commit()

    def archive_negative_sample(
        self,
        *,
        item_id: str,
        spot_id: str,
        label: str,
        snapshot_url: str | None = None,
        frame_bgr: np.ndarray | None = None,
    ) -> int:
        """Archive a false-positive snapshot into `data/negatives/<spot_id>/`."""
        now_iso = _utc_now_iso()
        with self._lock:
            resolved = self.resolve_spot_id(spot_id)
            spot_neg_dir = self.negatives_dir / _safe_token(resolved)
            spot_neg_dir.mkdir(parents=True, exist_ok=True)
            archived_path = ""

            if snapshot_url:
                snap_name = snapshot_url.rsplit("/", 1)[-1]
                src = self.get_alert_file_path(snap_name)
                if src is not None and src.is_file():
                    dest = spot_neg_dir / src.name
                    try:
                        shutil.copy2(str(src), str(dest))
                        archived_path = str(dest)
                    except OSError as exc:
                        logger.warning("Failed to copy snapshot to negative bank: %s", exc)

            if not archived_path and frame_bgr is not None and cv2 is not None:
                dest = spot_neg_dir / f"neg_{_utc_now_compact()}_{_safe_token(resolved)}.jpg"
                try:
                    if cv2.imwrite(str(dest), frame_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 88]):
                        archived_path = str(dest)
                except Exception:
                    pass

            if not archived_path:
                archived_path = str(spot_neg_dir / f"{_safe_token(item_id)}.meta.json")
                try:
                    Path(archived_path).write_text(
                        json.dumps(
                            {
                                "item_id": item_id,
                                "spot_id": resolved,
                                "label": label,
                                "archived_at": now_iso,
                            },
                            indent=2,
                        ),
                        encoding="utf-8",
                    )
                except OSError:
                    pass

            self._conn.execute(
                """
                INSERT INTO negative_bank
                    (id, incident_id, spot_id, file_path, label, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    f"neg_{uuid.uuid4().hex[:10]}",
                    item_id,
                    resolved,
                    archived_path,
                    label,
                    now_iso,
                ),
            )
            self._conn.commit()
            return self.get_negative_bank_count()

    # ------------------------------------------------------------------
    # Legacy-Compatible Deduplicated Incident Logging
    # ------------------------------------------------------------------

    def record_inspection(
        self,
        *,
        spot_id: str,
        spot_name: str,
        state: str,
        priority: str,
        label: str,
        occupancy_ratio: float,
        streak: int,
        frame_bgr: np.ndarray | None = None,
        is_simulated: bool | None = None,
        write_csv: bool = False,
    ) -> IncidentRecord | None:
        """Update preset telemetry and perform deduplicated incident logging.

        Returns a newly created ``IncidentRecord`` on meaningful alert transitions
        or priority escalations; returns ``None`` on redundant steady-state frames.
        """
        now_iso = _utc_now_iso()
        sim_flag = self._simulated if is_simulated is None else bool(is_simulated)
        occ = max(0.0, min(1.0, float(occupancy_ratio)))
        clean_streak = max(0, int(streak))

        with self._lock:
            resolved = self.resolve_spot_id(spot_id)
            self._conn.execute(
                """
                UPDATE presets
                   SET last_state = ?, last_checked = ?, occupancy_ratio = ?
                 WHERE id = ?
                """,
                (state, now_iso, occ, resolved),
            )

            tracker = self._spot_trackers.setdefault(resolved, _SpotLogTracker())
            prev_state = tracker.last_state
            prev_priority = tracker.last_priority
            prev_in_alert = prev_state in ALERT_STATES
            now_in_alert = state in ALERT_STATES

            created_incident: IncidentRecord | None = None

            if now_in_alert:
                mono = time.monotonic()
                recently_alerting = (
                    tracker.active_incident_id is not None
                    and (mono - tracker.last_alert_mono) < INCIDENT_REOPEN_SEC
                )
                tracker.last_alert_mono = mono
                # Within the cooldown only a higher priority than the open incident's
                # opens a new one (UNREADABLE <-> BLOCKED flips stay one incident).
                is_transition = state != prev_state and not (
                    recently_alerting
                    and PRIORITY_RANK.get(priority, 0) <= PRIORITY_RANK.get(tracker.active_priority, 0)
                )
                # P2 -> P1 flips (top item's class wobbling) are not an escalation
                # unless they exceed what the open incident already recorded.
                baseline_priority = tracker.active_priority if recently_alerting else prev_priority
                is_escalation = (
                    state == prev_state
                    and PRIORITY_RANK.get(priority, 0) > PRIORITY_RANK.get(prev_priority, 0)
                    and PRIORITY_RANK.get(priority, 0) > PRIORITY_RANK.get(baseline_priority, 0)
                )

                if is_transition or is_escalation:
                    tracker.consecutive_alert_checks = 1
                    tracker.checks_since_last_csv = 0
                    created_incident = self._create_incident_locked(
                        timestamp=now_iso,
                        spot_id=resolved,
                        spot_name=spot_name,
                        state=state,
                        priority=priority,
                        label=label,
                        occupancy_ratio=occ,
                        streak=clean_streak,
                        frame_bgr=frame_bgr,
                        is_simulated=sim_flag,
                    )
                    tracker.active_incident_id, tracker.active_priority = created_incident.id, priority
                    if write_csv:
                        snap_name = (
                            created_incident.snapshot_url.rsplit("/", 1)[-1]
                            if created_incident.snapshot_url
                            else ""
                        )
                        self._append_v3_csv_row(
                            timestamp=now_iso,
                            spot_id=resolved,
                            match_method="manual",
                            match_count=0,
                            state=state,
                            object_id=created_incident.id,
                            category=label,
                            confidence=0.0,
                            occupancy_pct=occ * 100.0,
                            rounds_present=max(1, clean_streak),
                            hazard_score=0.0,
                            sound_alert=False,
                            redump_count=0,
                            snapshot=snap_name,
                        )
                else:
                    tracker.consecutive_alert_checks += 1
                    tracker.checks_since_last_csv += 1

                    if tracker.active_incident_id:
                        self._conn.execute(
                            """
                            UPDATE incidents
                               SET streak = MAX(streak, ?),
                                   occupancy_ratio = MAX(occupancy_ratio, ?)
                             WHERE id = ? AND review_status = 'pending'
                            """,
                            (clean_streak, occ, tracker.active_incident_id),
                        )

                    if tracker.consecutive_alert_checks % self._sustained_new_incident_checks == 0:
                        created_incident = self._create_incident_locked(
                            timestamp=now_iso,
                            spot_id=resolved,
                            spot_name=spot_name,
                            state=state,
                            priority=priority,
                            label=f"{label} (sustained)",
                            occupancy_ratio=occ,
                            streak=clean_streak,
                            frame_bgr=frame_bgr,
                            is_simulated=sim_flag,
                        )
                        tracker.active_incident_id, tracker.active_priority = created_incident.id, priority
                        tracker.checks_since_last_csv = 0
            else:
                if prev_in_alert and state == "CLEAR" and write_csv:
                    self._append_v3_csv_row(
                        timestamp=now_iso,
                        spot_id=resolved,
                        match_method="manual",
                        match_count=0,
                        state="CLEAR",
                        object_id="",
                        category="",
                        confidence=0.0,
                        occupancy_pct=occ * 100.0,
                        rounds_present=0,
                        hazard_score=0.0,
                        sound_alert=False,
                        redump_count=0,
                        snapshot="",
                    )
                if state != "CHECKING":
                    tracker.consecutive_alert_checks = 0
                    tracker.checks_since_last_csv = 0
                    # Keep active_incident_id: an alert again within INCIDENT_REOPEN_SEC
                    # continues it (last_alert_mono expires it after that).

            tracker.last_state = state
            tracker.last_priority = priority
            tracker.last_label = label

            self._conn.commit()
            return created_incident

    def _create_incident_locked(
        self,
        *,
        timestamp: str,
        spot_id: str,
        spot_name: str,
        state: str,
        priority: str,
        label: str,
        occupancy_ratio: float,
        streak: int,
        frame_bgr: np.ndarray | None,
        is_simulated: bool,
    ) -> IncidentRecord:
        incident_id = f"inc_{uuid.uuid4().hex[:10]}"
        snap_filename, snap_url = self.save_alert_snapshot(spot_id, frame_bgr)

        self._conn.execute(
            """
            INSERT INTO incidents
                (id, timestamp, spot_id, spot_name, state, priority, label,
                 occupancy_ratio, streak, snapshot_filename, snapshot_url,
                 review_status, is_simulated, reviewed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)
            """,
            (
                incident_id,
                timestamp,
                spot_id,
                spot_name,
                state,
                priority,
                label,
                occupancy_ratio,
                streak,
                snap_filename,
                snap_url,
                1 if is_simulated else 0,
            ),
        )

        if state == "BLOCKED":
            self._increment_weekly_stats_locked(
                spot_id=spot_id,
                spot_name=spot_name,
                is_high_risk=(priority == "P1_FLAMMABLE"),
                is_simulated=is_simulated,
                timestamp=timestamp,
            )

        return IncidentRecord(
            id=incident_id,
            timestamp=timestamp,
            spot_id=spot_id,
            spot_name=spot_name,
            state=state,
            priority=priority,
            label=label,
            occupancy_ratio=occupancy_ratio,
            streak=streak,
            snapshot_url=snap_url,
            review_status="pending",
            is_simulated=is_simulated,
        )

    def _increment_weekly_stats_locked(
        self,
        *,
        spot_id: str,
        spot_name: str,
        is_high_risk: bool,
        is_simulated: bool,
        timestamp: str,
    ) -> None:
        weekday_idx = datetime.now(timezone.utc).weekday()  # 0=Mon .. 6=Sun
        preset_row = self._conn.execute(
            "SELECT floor, name FROM presets WHERE id = ?", (spot_id,)
        ).fetchone()
        floor = str(preset_row["floor"]) if preset_row is not None else "3F"
        resolved_name = str(preset_row["name"]) if preset_row is not None else spot_name

        existing = self._conn.execute(
            "SELECT * FROM weekly_stats WHERE spot_id = ?", (spot_id,)
        ).fetchone()

        if existing is None:
            daily = [0, 0, 0, 0, 0, 0, 0]
            daily[weekday_idx] = 1
            self._conn.execute(
                """
                INSERT INTO weekly_stats
                    (spot_id, spot_name, floor, total_blocks, ebike_blocks,
                     avg_duration_min, daily_counts_json, is_simulated, updated_at)
                VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)
                """,
                (
                    spot_id,
                    resolved_name,
                    floor,
                    1 if is_high_risk else 0,
                    5.0,
                    json.dumps(daily),
                    1 if is_simulated else 0,
                    timestamp,
                ),
            )
            return

        was_sim = bool(existing["is_simulated"])
        if was_sim and not is_simulated:
            daily = [0, 0, 0, 0, 0, 0, 0]
            daily[weekday_idx] = 1
            total_blocks = 1
            high_risk_blocks = 1 if is_high_risk else 0
            avg_duration = 5.0
            row_sim = 0
        else:
            try:
                daily = [int(v) for v in json.loads(existing["daily_counts_json"])]
            except Exception:
                daily = [0, 0, 0, 0, 0, 0, 0]
            if len(daily) < 7:
                daily.extend([0] * (7 - len(daily)))
            daily[weekday_idx] += 1
            total_blocks = int(existing["total_blocks"]) + 1
            high_risk_blocks = int(existing["ebike_blocks"]) + (1 if is_high_risk else 0)
            avg_duration = float(existing["avg_duration_min"]) or 5.0
            row_sim = 1 if (was_sim or is_simulated) else 0

        self._conn.execute(
            """
            UPDATE weekly_stats
               SET spot_name = ?, floor = ?, total_blocks = ?, ebike_blocks = ?,
                   avg_duration_min = ?, daily_counts_json = ?, is_simulated = ?,
                   updated_at = ?
             WHERE spot_id = ?
            """,
            (
                resolved_name,
                floor,
                total_blocks,
                high_risk_blocks,
                avg_duration,
                json.dumps(daily[:7]),
                row_sim,
                timestamp,
                spot_id,
            ),
        )

    # ------------------------------------------------------------------
    # Incident Queries & Operator Review
    # ------------------------------------------------------------------

    @staticmethod
    def _row_to_incident(row: sqlite3.Row) -> IncidentRecord:
        return IncidentRecord(
            id=str(row["id"]),
            timestamp=str(row["timestamp"]),
            spot_id=str(row["spot_id"]),
            spot_name=str(row["spot_name"]),
            state=str(row["state"]),
            priority=("P1_FLAMMABLE" if str(row["priority"]) == "P1_EBIKE" else str(row["priority"])),
            label=str(row["label"]),
            occupancy_ratio=float(row["occupancy_ratio"]),
            streak=int(row["streak"]),
            snapshot_url=row["snapshot_url"],
            review_status=str(row["review_status"]),
            is_simulated=bool(row["is_simulated"]),
        )

    def list_incidents(self, limit: int = 50) -> list[IncidentRecord]:
        safe_limit = max(1, min(500, int(limit)))
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT * FROM incidents
                 ORDER BY timestamp DESC, rowid DESC
                 LIMIT ?
                """,
                (safe_limit,),
            ).fetchall()
            return [self._row_to_incident(r) for r in rows]

    def get_incident(self, incident_id: str) -> IncidentRecord | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM incidents WHERE id = ?", (incident_id,)
            ).fetchone()
            return self._row_to_incident(row) if row is not None else None

    def review_incident(
        self, incident_id: str, action: str
    ) -> IncidentRecord | None:
        """Apply a human-in-the-loop review action to a legacy incident record."""
        if action not in VALID_REVIEW_ACTIONS:
            raise ValueError(
                f"Invalid review action '{action}'. Expected one of {sorted(VALID_REVIEW_ACTIONS)}"
            )

        now_iso = _utc_now_iso()
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM incidents WHERE id = ?", (incident_id,)
            ).fetchone()
            if row is None:
                return None

            prev_status = str(row["review_status"])
            spot_id = str(row["spot_id"])
            label = str(row["label"])
            snap_url = row["snapshot_url"]

            self._conn.execute(
                """
                UPDATE incidents
                   SET review_status = ?, reviewed_at = ?
                 WHERE id = ?
                """,
                (action, now_iso, incident_id),
            )
            self._conn.commit()

            if action == "false_positive" and prev_status != "false_positive":
                self.archive_negative_sample(
                    item_id=incident_id,
                    spot_id=spot_id,
                    label=label,
                    snapshot_url=str(snap_url) if snap_url else None,
                )

            self.reset_spot_log_state(spot_id)
            updated = self._conn.execute(
                "SELECT * FROM incidents WHERE id = ?", (incident_id,)
            ).fetchone()
            return self._row_to_incident(updated) if updated is not None else None

    def get_negative_bank_count(self) -> int:
        with self._lock:
            row = self._conn.execute("SELECT COUNT(*) FROM negative_bank").fetchone()
            return int(row[0]) if row is not None else 0

    # ------------------------------------------------------------------
    # Weekly Hotspot Analytics
    # ------------------------------------------------------------------

    def get_weekly_hotspots(self) -> list[WeeklyHotspot]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT w.*
                  FROM weekly_stats w
             LEFT JOIN presets p ON p.id = w.spot_id
              ORDER BY w.total_blocks DESC, COALESCE(p.sort_order, 999) ASC, w.spot_id ASC
                """
            ).fetchall()

            if rows:
                results: list[WeeklyHotspot] = []
                for row in rows:
                    if bool(row["is_simulated"]) and not self._simulated:
                        # Demo seed rows (written by an earlier simulation run) never
                        # show on real hardware: report the spot as having no data.
                        results.append(
                            WeeklyHotspot(
                                spot_id=str(row["spot_id"]), spot_name=str(row["spot_name"]),
                                floor=str(row["floor"]), total_blocks=0, ebike_blocks=0,
                                avg_duration_min=0.0, daily_counts=[0] * 7, is_simulated=False,
                            )
                        )
                        continue
                    try:
                        counts = [int(v) for v in json.loads(row["daily_counts_json"])]
                    except Exception:
                        counts = [0, 0, 0, 0, 0, 0, 0]
                    if len(counts) < 7:
                        counts.extend([0] * (7 - len(counts)))
                    results.append(
                        WeeklyHotspot(
                            spot_id=str(row["spot_id"]),
                            spot_name=str(row["spot_name"]),
                            floor=str(row["floor"]),
                            total_blocks=int(row["total_blocks"]),
                            ebike_blocks=int(row["ebike_blocks"]),
                            avg_duration_min=float(row["avg_duration_min"]),
                            daily_counts=counts[:7],
                            is_simulated=bool(row["is_simulated"]),
                        )
                    )
                return results

            presets = self.list_presets()
            return [
                WeeklyHotspot(
                    spot_id=p.id,
                    spot_name=p.name,
                    floor=p.floor,
                    total_blocks=0,
                    ebike_blocks=0,
                    avg_duration_min=0.0,
                    daily_counts=[0, 0, 0, 0, 0, 0, 0],
                    is_simulated=False,
                )
                for p in presets
            ]


__all__ = [
    "ALERT_STATES",
    "CSV_HEADER",
    "CleanupItem",
    "DEFAULT_POLYGON",
    "DEFAULT_PRESETS",
    "DEFAULT_ZONE",
    "IncidentRecord",
    "PresetSpot",
    "SPOT_ID_ALIASES",
    "StorageManager",
    "VALID_CLEANUP_ACTIONS",
    "VALID_REVIEW_ACTIONS",
    "WeeklyHotspot",
]
