# OpenSpec Proposal: Flammable Corridor Patrol V3 (`monster maker` 组 · 楼道易燃物巡检)

## 1. Why & Non-Negotiable Team Decisions (Section 2 Lock)
Align Corridor Sentinel cleanly to the `monster maker` team's final HKU GEA master plan (`scratch/team_master_plan.md`) before the **16:30 tech freeze** and **21:30 slide freeze**:
- **Single Project**: 楼道易燃物巡检 (NEVER single out one item like e-bikes; items appear only as class/labeling examples).
- **Strict 2 Classes (fixed order)**: `0` = `易燃物` (`flammable`, coeff `2.0`), `1` = `不易燃物` (`non_flammable`, coeff `0.2`); uncovered baseline diff >5% of safety polygon = `认不出` (`unknown`, coeff `1.0`, `needs_human=true`). Size is NEVER a class label — always computed as `(bbox ∩ polygon area) / polygon area`.
- **Core Formula (§5.3)**:
  `hazard_score = round(flammable_coeff * occupancy_pct * location_coeff * round_coeff / 10.0, 2)`
  - `location_coeff`: `A` (楼梯口 / Stairwell) = `3`, `B` (出口门前 / Fire Exit) = `3`, `C` (走廊尽头 / Corridor End) = `1` (general corridor = `2`).
  - `round_coeff`: round `1 -> 1.0`, round `2 -> 1.5`, round `>=3 -> 2.0` (cap `2.0`).
  - Example check: Cardboard box 13% at A Round 1 = `2 * 13 * 3 * 1.0 / 10 = 7.8`; Round 3 = `15.6`. Same-size metal chair at A Round 1 = `0.2 * 13 * 3 * 1.0 / 10 = 0.78` (~0.8); Round 3 = `1.56` (~1.6).
- **Core Innovation — History-Driven Self-Adjustment**:
  - Cross-round tracking (`IoU >= 0.5` on same spot) increments `rounds_present`.
  - Audible local alert (`sound_alert_active = true`) ONLY when `rounds_present >= 2 and hazard_score > 6.0`.
  - **Repeat Dumping (`反复堆放`)**: spot clears (`occupied -> clear`) and gets dumped again (`clear_redump_count >= repeat_threshold`, default `2` for demo / `3` for 7-day deploy) -> flags spot `repeat_dumping = true`, moves it to the **front of the next round** with **2 visits per round** & doubled dwell, and displays `next_spot_id` (`下一站：某某点位`).
- **Spot Recognition (§5.2 & §5.8)**:
  - Stability wait (~1s small inter-frame diff) -> match against A/B/C references via **ArUco (`DICT_4X4_50`, IDs 0/1/2)** or **ORB (`>= 30` ratio-filtered matches & `>= 1.5×` runner-up + RANSAC homography)** -> warp reference safety polygon onto live frame.
  - Explicit 6 frame states: `CLEAR` (`畅通`), `DETECTED` (`有东西`), `UNKNOWN_OBJ` (`认不出`), `UNREADABLE` (`看不清`), `UNKNOWN_SPOT` (`不认识这个地方`), `MISALIGNED` (`对不准`), plus spot flag `repeat_dumping` (`反复堆放`).
- **Preserved Infrastructure**: Keep Apple HIG bilingual (`中文 | EN`) UI, Raspberry Pi 5 / Orange Pi 5 Plus HDMI auto-open full preview (`--open` / `--kiosk`), and official STS3215 gimbal control neatly housed as an optional add-on ("云台拓展") while hand-moved camera stand works out of the box!

---

## 2. Unified V3 Python & TypeScript Contract (Additive + Backwards-Safe)

### 2.1 Backend Modules
1. **`backend/vision/spot_matcher.py`** (Owner: `cv-vision`):
   - `SpotMatchResult` dataclass: `ok: bool`, `spot_id: str | None`, `method: str` (`"aruco" | "orb" | "manual" | "none"`), `match_count: int`, `runner_up_count: int`, `homography: np.ndarray | None`, `warped_polygon: list[tuple[float, float]] | None`, `state: str` (`"MATCHED" | "UNKNOWN_SPOT" | "MISALIGNED"`)
   - `FrameStabilityGate`: `update(gray) -> bool` (tracks low inter-frame MAD for `stable_sec=0.8..1.0`)
   - `SpotMatcher`: `match(frame_bgr, references: dict[str, SpotRef], mode: str = "auto") -> SpotMatchResult`
     - `SpotRef` dataclass: `spot_id: str`, `ref_bgr: np.ndarray`, `polygon: list[tuple[float, float]]` (normalized 0..1), `aruco_id: int`
     - `mode="auto"`: tries ArUco `DICT_4X4_50` (IDs 0/1/2) first (fast & rock-solid on ground plane!), falls back to ORB (`>=30` matches, `>=1.5×` runner-up, RANSAC homography sanity check).
2. **`backend/vision/hazard_scoring.py`** (Owner: `cv-vision`):
   - `FLAMMABLE_COEFF = {"flammable": 2.0, "non_flammable": 0.2, "unknown": 1.0}`
   - `LOCATION_COEFF_DEFAULTS = {"A": 3.0, "B": 3.0, "C": 1.0}`
   - `compute_round_coeff(rounds: int) -> float` (`1 -> 1.0`, `2 -> 1.5`, `>=3 -> 2.0`)
   - `compute_hazard_score(category: str, occupancy_pct: float, location_coeff: float, rounds: int) -> float`
   - `compute_polygon_overlap_pct(bbox_norm: tuple[float,float,float,float], polygon_norm: list[tuple[float,float]]) -> float` (returns `0.0..100.0`)
   - `TrackedHazard` dataclass: `object_id: str`, `spot_id: str`, `spot_name: str`, `category: str` (`"flammable" | "non_flammable" | "unknown"`), `label: str`, `confidence: float`, `bbox: tuple[float,float,float,float]`, `occupancy_pct: float`, `flammable_coeff: float`, `location_coeff: float`, `rounds_present: int`, `round_coeff: float`, `hazard_score: float`, `first_seen: str`, `needs_human: bool`, `sound_alert: bool`
   - `CrossRoundTracker`: `update_spot(spot_id, spot_name, location_coeff, detections, diff_mask, polygon_norm, now_iso, iou_thresh=0.5, min_occ_pct=3.0, unknown_diff_pct=5.0) -> list[TrackedHazard]`
3. **`backend/vision/yolo_detector.py`** (Owner: `cv-vision`):
   - Support strict 2-class flammable model (`0: flammable / 易燃物`, `1: non_flammable / 不易燃物`) seamlessly alongside legacy `ebike`/`bicycle`/`helmet` models!
   - `MockYoloDetector`: emits clean `flammable` (`0`) for `cardboard_boxes`/`mixed_compare`, `non_flammable` (`1`) for `metal_chair`/`mixed_compare`, empty detections for `unknown_item` (so baseline diff catches it as `认不出`!), and empty for `clear`/`occluded`/`unknown_spot`.
4. **`backend/hardware/camera_capture.py`** (Owner: `hw-camera`):
   - Support Guide 6 corridor spots (`A` Stairwell with blue/white landmark + ArUco #0, `B` Fire Exit with green/white landmark + ArUco #1, `C` Corridor End with amber/white landmark + ArUco #2) AND scenarios:
     `"clear"`, `"metal_chair"`, `"cardboard_boxes"`, `"mixed_compare"`, `"unknown_item"`, `"occluded"`, `"dim_light"`, `"unknown_spot"` (plus backwards-compat mapping for old names `"box" -> "cardboard_boxes"`, `"ebike" -> "cardboard_boxes"`, `"bicycle" -> "metal_chair"`, `"hard_shadow" -> "clear"`, `"person" -> "clear"`).
5. **`backend/core/storage.py` & `backend/core/patrol_engine.py`** (Owner: `patrol-core`):
   - Default spots:
     - `A` (`楼梯口 / Stairwell`, floor `3F`, location_coeff `3.0`, aruco_id `0`, yaw `1500`, pitch `2100`, polygon `[[0.18,0.42],[0.82,0.42],[0.88,0.92],[0.12,0.92]]`)
     - `B` (`出口门前 / Fire Exit`, floor `3F`, location_coeff `3.0`, aruco_id `1`, yaw `2048`, pitch `2048`, polygon `[[0.18,0.42],[0.82,0.42],[0.88,0.92],[0.12,0.92]]`)
     - `C` (`走廊尽头 / Corridor End`, floor `3F`, location_coeff `1.0`, aruco_id `2`, yaw `2600`, pitch `2080`, polygon `[[0.18,0.42],[0.82,0.42],[0.88,0.92],[0.12,0.92]]`)
   - Maintains unified `cleanup_queue` (sorted descending by `hazard_score`), `patrol_round` (int), `next_spot_id` (`"A" | "B" | "C"`), `patrol_schedule` (list of spot IDs for current round, with `repeat_dumping` spots first & appearing twice!), `repeat_threshold` (`2` demo / `3` deploy), `recognition_mode` (`"auto" | "orb" | "aruco"`), `spot_match` (`SpotMatchInfo`), `sound_alert_active` (`any(item.rounds_present >= 2 and item.hazard_score > 6.0)`).
   - New PatrolEngine methods:
     - `advance_round() -> dict` (forces a new inspection round on active spot — lets presenters cleanly demonstrate Round 1 -> Round 2 sound alert -> Round 3 doubled score & clear/redump repeat-dumping on stage!)
     - `review_cleanup_item(item_id: str, action: str) -> dict` (`"confirm_correct" | "mark_wrong" | "new_facility" | "mark_cleared"`)
     - `set_recognition_mode(mode: str) -> dict` (`"auto" | "orb" | "aruco"`)
     - `set_repeat_threshold(threshold: int) -> dict` (`2` demo or `3` deploy)
   - §5.7 State-change-only CSV header: `timestamp,spot_id,match_method,match_count,state,object_id,category,confidence,occupancy_pct,rounds_present,hazard_score,sound_alert,redump_count,snapshot`

### 2.2 New REST Endpoints & Extended `SentinelState` Fields (`backend/server/` ↔ `frontend/src/`)
Add these endpoints (keep all existing endpoints working!):
- `POST /api/patrol/advance-round` → advances round on current spot (updates IoU tracking, scores, sound alert, repeat-dumping schedule)
- `POST /api/cleanup/{item_id}/action` body `{ "action": "confirm_correct" | "mark_wrong" | "new_facility" | "mark_cleared" }`
- `POST /api/config/recognition` body `{ "mode": "auto" | "orb" | "aruco", "repeat_threshold"?: number }`

Add these V3 fields to `SentinelState` (while keeping existing fields populated for full backwards safety):
```ts
export type FlammableCategory = 'flammable' | 'non_flammable' | 'unknown';
export type RecognitionMode = 'auto' | 'orb' | 'aruco';
export type CleanupAction = 'confirm_correct' | 'mark_wrong' | 'new_facility' | 'mark_cleared';
export type PatrolStateV3 = 'CLEAR' | 'DETECTED' | 'UNKNOWN_OBJ' | 'UNREADABLE' | 'UNKNOWN_SPOT' | 'MISALIGNED' | 'NO_REF';

export interface SpotMatchInfo {
  method: 'aruco' | 'orb' | 'manual' | 'none';
  match_count: number;
  runner_up_count: number;
  recognized_spot_id: string | null;
  stable: boolean;
}

export interface CleanupItem {
  id: string;
  rank: number;
  hazard_score: number;
  spot_id: string;
  spot_name: string;
  category: FlammableCategory;
  label: string;
  confidence: number;
  occupancy_pct: number;
  flammable_coeff: number;
  location_coeff: number;
  rounds_present: number;
  round_coeff: number;
  first_seen: string;
  flags: string[]; // e.g. ['repeat_dumping', 'needs_human', 'simulated']
  sound_alert: boolean;
  review_status: 'pending' | CleanupAction;
  snapshot_url: string | null;
  is_simulated: boolean;
}
```
And on `PresetSpot` add optional fields: `location_coeff?: number`, `aruco_id?: number`, `redump_count?: number`, `repeat_dumping?: boolean`, `polygon?: [number, number][]`.
And on `SentinelState` add: `v3_state?: PatrolStateV3`, `patrol_round?: number`, `next_spot_id?: string`, `patrol_schedule?: string[]`, `repeat_threshold?: number`, `recognition_mode?: RecognitionMode`, `spot_match?: SpotMatchInfo`, `sound_alert_active?: boolean`, `cleanup_queue?: CleanupItem[]`.
And on `SimScenario` include: `'clear' | 'metal_chair' | 'cardboard_boxes' | 'mixed_compare' | 'unknown_item' | 'occluded' | 'dim_light' | 'unknown_spot' | 'box' | 'ebike' | 'bicycle' | 'person' | 'hard_shadow'`.
