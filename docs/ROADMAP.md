# 楼道易燃物巡检 (`monster maker` 组) — Architecture & Delivery Roadmap

**Corridor Flammable Patrol (楼道易燃物巡检)** is a local-first residential corridor fire-hazard inspection and cleanup prioritization system built directly on the official **HKU Global Engineering Alliance (GEA) AI Workshop** hardware kit (**Raspberry Pi 5 + ESP32 Servo Driver + 2× Feetech/Waveshare STS3215 Serial Bus Servos + USB Camera + Ultralytics YOLO**).

### Core Design Pillars (Section 2 Locked)
1. **Strict 2-Class Model (`0 易燃物` / `1 不易燃物`)**: No 3rd trained class and no single-item headline framing. Object size is computed geometrically as `(bbox ∩ safety_polygon area) / safety_polygon area`.
2. **Baseline Differencing + Explicit Fail-Safe Abstention**: Uncovered foreground changes (`>5%` of polygon) register as `认不出` (`unknown`, coeff `1.0`, `needs_human=True`). Low brightness/sharpness, unmatched corridors, or failed homography alignment explicitly abstain as `看不清` (`UNREADABLE`), `不认识这个地方` (`UNKNOWN_SPOT`), or `对不准` (`MISALIGNED`).
3. **Unified Hazard Score & History-Driven Self-Adjustment**:
   - `hazard_score = round(flammable_coeff * occupancy_pct * location_coeff * round_coeff / 10.0, 2)`
   - Cross-round IoU tracking (`>= 0.5`) escalates `round_coeff` (`1.0 -> 1.5 -> 2.0`), triggers local alerts only when `rounds_present >= 2 and hazard_score > 6.0`, and promotes repeat-dumping spots (`>= 2` demo / `>= 3` 7-day deploy) to the front of `patrol_schedule` with 2 visits per round.

---

## System Architecture

```mermaid
flowchart TD
    CAM["USB Camera V4L2+MJPG / SyntheticCorridorCamera"] --> STAB["FrameStabilityGate (~0.8-1.0s) & Quality Gate"]
    STAB -- "Dark / Blurry / Occluded" --> UNR["UNREADABLE (看不清)"]
    STAB -- "Stable & Clear" --> MATCH["SpotMatcher: ArUco 0/1/2 or ORB >=30 + RANSAC Homography"]
    MATCH -- "No Match" --> UNKSPOT["UNKNOWN_SPOT (不认识这个地方)"]
    MATCH -- "Bad Geometry" --> MIS["MISALIGNED (对不准)"]
    MATCH -- "Matched A/B/C + Warped Polygon" --> DIFF["BaselineDiffAnalyzer: Retinex + Sobel + CIELAB (24px Eroded Mask)"]
    MATCH -- "Aligned warped_bgr" --> YOLO["Ultralytics YOLO (0 Flammable / 1 Non-Flammable) or MockYoloDetector"]
    DIFF --> SCORE["CrossRoundTracker + Hazard Score Formula (IoU >= 0.5)"]
    YOLO --> SCORE
    SCORE --> QUEUE["Unified Cleanup Priority Queue + Repeat-Dumping Next-Stop Scheduler"]
    QUEUE --> STORE["StorageManager: SQLite WAL, 14-Col State-Change CSV, Alerts, NegBank"]
    QUEUE --> API["FastAPI Edge Server: REST, MJPEG /api/stream, WS /ws/telemetry"]
    API --> UI["Bilingual zh/en React Web Console (Pi 5 HDMI Auto-Open / Kiosk)"]
    QUEUE --> GIMBAL["STS3215GimbalDriver + PID + Freewheel Interlock via ESP32 Bus"]
    SCRIPTS["scripts/ (check_pi5_hardware, test_spot_recognition, run_30min_test)"] -. "On-Site Pi 5 Bench & Field Tests" .-> MATCH
    TOOLS["tools/ (audit_dataset, eval_real_photos, benchmark_baseline_diff)"] -. "Offline Real-Photo QA" .-> YOLO
```

### Key Architectural Safety & Honesty Boundaries
- **Double-Layer EEPROM Guard**: Midpoint calibration (`ADDR_TORQUE = 40 -> 128`, `ADDR_EEPROM_LOCK = 55`) is rejected by both FastAPI (`POST /api/gimbal/calibrate`) and `STS3215GimbalDriver.calibrate_midpoint()` unless `confirm == "YES"` verbatim.
- **Freewheel & Smart Manual Takeover**: Releasing torque (`set_torque(False)`) pauses auto-patrol and blocks autonomous patrol/PID servo moves until torque is re-enabled; manual aim/goto pauses auto-patrol cleanly.
- **Strict Normalized Coordinates**: Every `bbox`, `zone`, and `polygon` crossing REST/WebSocket boundaries is normalized in `0.0..1.0`.
- **Local-First Privacy**: All video frames, reference photos, alert snapshots, negative-bank crops, and logs remain strictly on-device with zero cloud upload and zero facial recognition.
- **Honest Provenance & Integration-vs-Accuracy Rule**: Synthetic simulation (`MockYoloDetector`) verifies software integration only — never model accuracy. All simulated rows carry `is_simulated: true` end-to-end.

---

## HKU GEA & Open-Source Provenance

| Upstream / Component | Role in Repository | Integration Boundary | License / Attribution & Constraints |
| --- | --- | --- | --- |
| **HKU GEA `hkuenggal/YOLO_Camera_Tracker`** (`gimbal_calibration.py`, `yolotracker.py`) | Official workshop hardware kit reference: STS3215 register map (`31/33/40/55`), safe single-write EEPROM midpoint calibration, anti-windup PID tracker, Part 3 helmet model compatibility | Refactored into `backend/hardware/` & `backend/core/patrol_engine.py` | Educational workshop attribution to HKU Faculty of Engineering / GEA; preserve hardware safety guards |
| **`ftservo-python-sdk` (`scservo_sdk`)** & **`pyserial`** | Serial bus protocol for ESP32 + 2× Feetech/Waveshare STS3215 servos (`115200` baud, ID 1 Yaw / ID 2 Pitch) | Hardware driver dependency (`~/gimbal` fallback path + `MockGimbalDriver` host fallback) | Vendor SDK / BSD-3-Clause (`pyserial`); never required for host simulation tests |
| **OpenCV (`opencv-python-headless`)** & **NumPy** | V4L2+MJPG capture, ArUco `DICT_4X4_50`, ORB+RANSAC homography/affine warp, Retinex/Sobel/CIELAB diff, synthetic scenes, HUD/Diff overlays | Core CV dependency (`backend/`, `scripts/`, `tools/`) | Apache-2.0 (`opencv-python`) / BSD-3-Clause (`numpy`) |
| **Ultralytics YOLO (`ultralytics`)** | Real 2-class (`0 易燃物 / 1 不易燃物`) and workshop helmet inference (`imgsz=416` ARM / `640` x86) | AI runtime behind `BaseYoloDetector`, `scripts/`, and `tools/` | AGPL-3.0 (or commercial license); custom `best.pt` weights trained separately on CC BY 4.0 / MIT + self-captured photos |
| **FastAPI**, **Uvicorn**, **Pydantic v2** | Edge HTTP REST API, MJPEG video stream, WebSocket telemetry push, static SPA mount | `backend/server/` | MIT (`fastapi`, `pydantic`) / BSD-3-Clause (`uvicorn`) |
| **React 19**, **TypeScript**, **Vite 6**, **Tailwind CSS v4**, **lucide-react** | Bilingual (`zh`/`en`) light/dark web console & browser fallback simulator | `frontend/` (compiled to `frontend/dist/` and mounted at `/`) | MIT (`react`, `vite`, `tailwindcss`) / Apache-2.0 (`typescript`) / ISC (`lucide-react`) |

---

## 4-Tier Verification Matrix (Honest Status)

> **Honest Tier Reporting Rule**: Passing `T1`–`T3` on a development host verifies software contracts, mathematical formulas, security guards, and UI behavior using synthetic/mocked inputs — it **never** counts as real YOLO model accuracy or physical Raspberry Pi 5 verification. `best.pt` accuracy and `T4` remain **PENDING ON-SITE** until executed on real corridor photos and physical hardware.

| Tier | Scope | Verification Gate | Current Status | Notes |
| --- | --- | --- | --- | --- |
| **T1 — Unit & Static** | Hardware protocol/PID mocks, CV invariants, `SpotMatcher`, §5.3 Hazard Score, `CrossRoundTracker`, FastAPI schemas/security, Pi 5 field scripts, `tools`, strict `tsc -b`, script syntax | `unittest discover -s tests -v` + `npx tsc -b --noEmit` + `bash -n` / PS1 AST | **PASS (re-run pending after v3.1 lanes merge)** | V3.0 baseline passed `58/58` backend tests (`22` hardware, `20` vision, `16` server) + `0` TS errors; v3.1 adds `test_field_scripts.py` and `test_tools.py` |
| **T2 — Host Integration E2E & Bundle** | Full `PatrolEngine` + `SyntheticCorridorCamera` + `MockYoloDetector` + FastAPI TestClient (`/api/stream`, `/ws/telemetry`, SPA mount) + Vite production bundle | `tests/test_server.py` real E2E + `npm run build` (`frontend/dist`) | **PASS (Integration Only — Not Model Accuracy)** | Verifies end-to-end software dataflow and Guide 6 state transitions; `MockYoloDetector` does not measure YOLO precision/recall |
| **T3 — Live Browser QA** | Interactive visual & functional QA (`1440×900`, Light & Dark, `zh`/`en` zero-mixing, ROI editor, Calibration `YES` guard, cleanup queue & chime) | Live browser inspection + console error audit | **PASS (V2/V2.1) · V3.1 Re-Check Queued** | Final V3.1 live sweep scheduled in Phase 4 after all hardening lanes merge |
| **T4 — Physical Raspberry Pi 5 Hardware & Real `best.pt` Accuracy** | Trained 2-class `best.pt` evaluated on Group A (20 real corridor photos) & Group B (20 venue props), Pi 5 + ESP32 + 2× STS3215 self-test, live `YES` calibration, 15-shot spot test & 30-min structured test | `tools/eval_real_photos.py` + `scripts/check_pi5_hardware.py` + `scripts/test_spot_recognition.py` + `scripts/run_30min_test.py` | **PENDING ON-SITE EXECUTION** | Requires trained 2-class `best.pt` weights and physical HKU GEA Raspberry Pi 5 kit connected and powered |

---

## Phased Milestones (`M0`–`M4`)

### M0 — Architecture Contract, Hardware Protocol & 6 CV Fixes *(Completed)*
- Ported official HKU GEA `scservo_sdk` STS3215 register map, single-write EEPROM midpoint guard (`confirm == "YES"`), and anti-windup PID controller.
- Fixed all 6 audited legacy CV bugs (joint BGR+gray affine warp before YOLO, explicit `MISALIGNED`, `24 px` mask erosion, Retinex+Sobel+Lab diff with shadow suppression, overlap-ratio gating, proportional area threshold).

### M1 — V1/V2 Full-Stack Web Console & Pi 5 Hardening *(Completed on Host T1–T3; T4 Pending)*
- Built FastAPI REST/MJPEG/WebSocket server, single-command `frontend/dist` mount, Pi 5 HDMI auto-open preview (`--open`/`--kiosk`/`--no-open`), and bilingual (`中文 | EN`) light/dark React UI.
- Hardened Pi 5 serial discovery (`--serial auto`), V4L2+MJPG camera fallback, live STS3215 V/°C/load telemetry, Freewheel torque interlock, Smart Manual Takeover, and `scripts/check_pi5_hardware.py`.
- Passed cold-start independent Phase 3 audit (`FINAL VERDICT: PASS`, 0 P0/P1).

### M2 — V3 Flammable Corridor Patrol Alignment (`monster maker` 组) *(Completed on Host; Refactor & Audit in V3.1)*
- Implemented strict 2-class `0 易燃物 / 1 不易燃物` pipeline, `SpotMatcher` (`ArUco 0/1/2` + `ORB+RANSAC`), exact §5.3 Hazard Score formula, `CrossRoundTracker`, unified cleanup priority queue, repeat-dumping next-stop scheduler, §5.7 14-column state-change CSV, printable 300 DPI ArUco A4 sheet (`assets/markers/print_sheet_a4.png`), primary-source official fact check (`pitch/OFFICIAL_FACT_CHECK.md`), and 12-slide draft + 4m45s script/Q&A (`pitch/`).

### M3 — V3.1 Workflow Hardening, Pi 5 Field Scripts & Real-Photo Eval Tools *(In Progress)*
- Add official Raspberry Pi 5 field benchmark scripts (`scripts/test_spot_recognition.py`, `scripts/run_30min_test.py`) and real dataset/photo evaluation tools (`tools/`).
- Decompose `backend/core/patrol_engine.py` `_run_inspection_step()` into 5 focused helpers and remove dead V1/V2 branches.
- Purge promotional wording, non-official hardware references, and V2 single-item drift across docs, frontend, and pitch; add `.gitignore`; pass cold-start Phase 3 `PASS` review and Phase 4 host gates + `git init`.

### M4 — On-Site Training, Physical Raspberry Pi 5 Tests (`T4`) & Pitch Delivery *(Next — Before 16:30 / 21:30 Deadlines)*
- Audit curated 2-class dataset with `tools/audit_dataset.py`, train `v1` and `v2` (`YOLO11s`, `imgsz=416`), and record honest integer scores on Group A (20 real indoor corridor photos) and Group B (20 venue props) via `tools/eval_real_photos.py`.
- Execute `scripts/check_pi5_hardware.py --serial auto`, live `YES` STS3215 midpoint calibration, `scripts/test_spot_recognition.py` (`X/15`), and `scripts/run_30min_test.py` on physical Raspberry Pi 5 + ESP32 + 2× STS3215 + USB Camera hardware, fill real numbers into slides, record backup video, and submit PPTX + PDF.

---

## Explicit Non-Goals
- **No Non-Official Hardware Forks**: Keep all hardware runners and docs scoped cleanly to the official HKU GEA Raspberry Pi 5 + ESP32 + 2× STS3215 + USB Camera kit.
- **No Cloud Video Upload or Facial Recognition**: All images and logs stay local; pedestrians are never identified.
- **No 3rd Trained Class or Single-Item Framing**: Strictly `0 易燃物` / `1 不易燃物` + open-set diff `认不出`.
- **No Unconfirmed EEPROM Writes**: Never bypass the double-layer `confirm == "YES"` guard.
- **No Dishonest Demo Metrics**: Never report `MockYoloDetector` integration checks as model accuracy or physical hardware sign-off.
