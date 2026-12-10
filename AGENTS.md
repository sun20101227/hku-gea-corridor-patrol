# AGENTS.md — HKU GEA 楼道易燃物巡检 (`monster maker` 组 / Corridor Flammable Patrol)

> **Single Source of Truth for AI Coding Agents & Engineering Collaborators**
> (Claude Code, Codex, Cursor, Gemini CLI, GitHub Copilot, Antigravity)

---

## 1. Project Intent & HKU GEA Workshop Context

**楼道易燃物巡检 (Corridor Flammable Patrol)** is a local-first residential corridor fire-hazard inspection and cleanup prioritization system developed by the **`monster maker`** team directly on the official **HKU Global Engineering Alliance (GEA) AI Workshop** robotics kit (`hkuenggal/YOLO_Camera_Tracker`: **Raspberry Pi 5 + ESP32 Servo Driver + 2× Feetech/Waveshare STS3215 Serial Bus Servos + USB Camera + Ultralytics YOLO**).

### Core Architectural Thesis & Non-Negotiable Section 2 Decisions
1. **Strict 2-Class Taxonomy (Fixed Order, Never Single Out One Item)**:
   - `0` = `易燃物` (`flammable`, coeff `2.0`): cardboard boxes, plastic/trash bags, foam, textiles, wood furniture, plastic chairs, luggage, strollers, appliances, e-bikes (items appear ONLY as class examples — NEVER frame the project around a single item).
   - `1` = `不易燃物` (`non_flammable`, coeff `0.2`): bicycles, metal folding chairs, metal ladders, steel cabinets, metal carts, glass bottles, cans, ceramic pots.
   - **Never add a 3rd YOLO class** and **never encode size as a label** — size is always measured geometrically as `(bbox ∩ safety_polygon area) / safety_polygon area` (`occupancy_pct`).
2. **Baseline-First Open-Set Fallback & Explicit Abstention**:
   - Uncovered baseline foreground diff (`>5%` of the safety polygon not covered by YOLO detections) registers as **`认不出`** (`unknown`, coeff `1.0`, `needs_human = true`) so unseen clutter is reviewed by humans instead of silently missed.
   - Quality and alignment failures explicitly abstain as **`看不清`** (`UNREADABLE`), **`不认识这个地方`** (`UNKNOWN_SPOT`), or **`对不准`** (`MISALIGNED`).
3. **Unified Hazard Score & History-Driven Self-Adjustment (§5.3–§5.6)**:
   - `hazard_score = round(flammable_coeff * occupancy_pct * location_coeff * round_coeff / 10.0, 2)`
   - `location_coeff` (starter defaults tunable by property management): `A` Stairwell = `3.0`, `B` Fire Exit = `3.0`, general corridor = `2.0`, `C` Corridor End = `1.0`.
   - `round_coeff` (cross-round tracking at `IoU >= 0.5`): Round `1 -> 1.0`, Round `2 -> 1.5`, Round `>= 3 -> 2.0` (cap `2.0`).
   - **Audible/Local Alert**: triggers when `rounds_present >= 2 and hazard_score > 6.0`, OR when any object (any class) blocks `>= 15%` of an exit/stairwell spot's safety polygon (`>= 30%` at other spots) for `>= 2` counted rounds (`obstruction=true`, cleanup flag `exit_obstruction`). Rounds advance only when the gimbal left the spot and returned `>= round_min_interval_sec` (default 30 s) after the last count.
   - **Repeat Dumping (`反复堆放`)**: when a spot clears and gets dumped again `>= repeat_threshold` times (`2` for live demo, `3` within 7 days for deployment), flag `repeat_dumping = true`, place that spot first in the next round (`patrol_schedule`) with 2 visits and doubled dwell, and display `next_spot_id` (`下一站：<spot>`).
4. **Spot Recognition (Off-the-Shelf Tool, Not Claimed Innovation)**:
   - Wait for frame stability (`~0.8–1.0 s` low inter-frame diff), then match against `A`/`B`/`C` references using **ArUco (`DICT_4X4_50`, IDs `0/1/2`)** or **ORB (`>= 30` ratio-filtered matches & `>= 1.5×` runner-up + RANSAC homography)** to project the reference safety polygon onto the live frame.

### Execution Modes & Honest Verification Boundary
- **`live_hardware`**: Real Raspberry Pi 5 + ESP32 STS3215 serial bus + USB camera + Ultralytics YOLO.
- **`backend_sim`**: Integration simulation backed by `MockGimbalDriver`, `SyntheticCorridorCamera`, and `MockYoloDetector` (auto-activates when hardware is absent or via `--sim`).
- **`standalone_demo`**: Pure browser TypeScript simulator (`StandaloneSentinelSimulator`) when no backend is reachable, upgrading automatically when `/api/status` & `/ws/telemetry` come online.
- **Honest Boundary**: `MockYoloDetector` reads synthetic ground-truth boxes to test **pipeline integration only** — NEVER report simulation runs as real YOLO detection accuracy or physical Raspberry Pi 5 sign-off (`T4`).

---

## 2. Directory & Module Map + "Where to Edit What"

```text
c:\Users\ronfu\Desktop\hku gea\
├── AGENTS.md                           # This file — master architecture & invariant guide
├── CLAUDE.md                           # Concise Claude Code entrypoint (@AGENTS.md)
├── CONTRIBUTING.md                     # Contributor & AI-agent hygiene, safety boundaries & ordered host gates
├── README.md                           # Grounded V3.1 overview, 3 entrypoints, API reference & honest status
├── .gitignore                          # Excludes caches, venvs, node_modules, runtime data/logs & large weights
├── backend/
│   ├── __init__.py                     # Package version & Settings exports
│   ├── config.py                       # Settings dataclass, SENTINEL_* env vars, serial="auto", imgsz auto, V3 patrol defaults
│   ├── main.py                         # CLI launcher (`python3 -m backend.main`), Pi 5 HDMI auto-open (`--open`/`--kiosk`/`--no-open`)
│   ├── requirements.txt                # Compatible Python deps (+ ftservo-python-sdk Pi note)
│   ├── hardware/
│   │   ├── __init__.py                 # Servo/PID exports + lazy camera re-exports
│   │   ├── sts3215_driver.py           # Official scservo_sdk driver, Pi 5 port auto-probe, telemetry, soft limits, MockGimbalDriver
│   │   ├── pid_controller.py           # Anti-windup 2-axis PID tracker (port of official yolotracker.py)
│   │   └── camera_capture.py           # V4L2/MJPG zero-lag USBCameraStream + SyntheticCorridorCamera (A/B/C ArUco + Guide 6 scenes)
│   ├── vision/
│   │   ├── __init__.py                 # Public CV, SpotMatcher, HazardScoring & overlay exports
│   │   ├── spot_matcher.py             # FrameStabilityGate + ArUco (0/1/2) & ORB+RANSAC SpotMatcher
│   │   ├── hazard_scoring.py           # §5.3 Hazard Score formula, polygon overlap, CrossRoundTracker
│   │   ├── baseline_diff.py            # Quality gate, ORB+RANSAC affine align, Retinex+Sobel+Lab diff
│   │   └── yolo_detector.py            # UltralyticsYoloDetector (strict 2-class flammable + legacy/helmet compat), MockYoloDetector, render_overlay
│   ├── core/
│   │   ├── __init__.py                 # Storage & PatrolEngine exports
│   │   ├── storage.py                  # SQLite WAL, A/B/C spots, cleanup_items, §5.7 14-col state-change CSV, alerts, negative bank
│   │   └── patrol_engine.py            # Decomposed V3 inspection loop, cleanup queue, repeat-dumping scheduler, Freewheel & Smart Takeover
│   └── server/
│       ├── __init__.py                 # Exports app & create_app
│       ├── schemas.py                  # Pydantic v2 REST & WebSocket schemas (V1/V2 + V3 CleanupItem/SpotMatchInfo)
│       └── app.py                      # FastAPI routes (incl. V3 advance-round, cleanup action, recognition config), MJPEG, WS, SPA mount
├── frontend/
│   ├── package.json                    # React 19, TypeScript 5.8+, Vite 6, Tailwind CSS v4, lucide-react
│   ├── vite.config.ts                  # Dev proxy /api & /ws -> http://localhost:8000
│   ├── index.html                      # App shell entry (neutral pre-hydration title)
│   └── src/
│       ├── main.tsx                    # Mounts <LocaleProvider><App /></LocaleProvider>
│       ├── index.css                   # Studio Light (#F5F5F7) & Dark (#000000) design tokens & frosted glass utilities
│       ├── i18n/index.tsx              # LocaleProvider, useLocale(), t(zh, en), spotLabel(rawName)
│       ├── types/sentinel.ts           # Canonical TS interfaces matching backend/server/schemas.py
│       ├── services/
│       │   ├── api.ts                  # Typed REST client & auto-reconnecting SentinelTelemetrySocket
│       │   └── demoSimulator.ts        # Browser StandaloneSentinelSimulator (Guide 6 spots A/B/C, scoring, repeat-dumping)
│       ├── hooks/useSentinel.ts        # Central controller hook (optimistic updates + live backend auto-switch)
│       ├── App.tsx                     # Bento layout, Web Audio alert chime, keyboard shortcuts, Stage Mode, toast feedback
│       └── components/
│           ├── TopBar.tsx              # Sticky toolbar, 中文|EN switch, chime mute, theme, Stage Mode, Calibration
│           ├── VisionViewport.tsx      # 4:3 live feed, status capsule, Next-Stop pill, Interactive ROI Editor, Guide 6 dock
│           ├── CorridorCanvas.tsx      # DPR-aware 60fps synthetic corridor fallback + HUD/Diff/Raw renderer
│           ├── GimbalHud.tsx           # Spot Recognition & A/B/C Patrol Deck + STS3215 Gimbal Compass & ESP32 Health Strip
│           ├── CalibrationModal.tsx    # Modal mirroring gimbal_calibration.py with strict YES guard
│           ├── OpsAnalytics.tsx        # Unified Cleanup Priority Table | Repeat History | Formula & Honesty tabs
│           ├── IncidentCard.tsx        # Ranked CleanupItemCard (4 §5.6 actions) + legacy IncidentCard
│           └── WeeklyHotspotChart.tsx  # Pure-SVG repeat-dumping & schedule visualization + provenance badge
├── scripts/
│   ├── check_pi5_hardware.py           # 5-second read-only Pi 5 + ESP32 + 2x STS3215 + USB Cam + YOLO self-test
│   ├── test_spot_recognition.py        # Guide 4 15-shot A/B/C + 3-shot unknown spot recognition benchmark (Pi 5 + optional --use-gimbal)
│   ├── run_30min_test.py               # Guided 5-stage 30-minute Pi 5 field benchmark exporting Slide 10 Markdown table
│   ├── generate_aruco_sheet.py         # Generates 300 DPI ArUco 0/1/2 plaques & printable A4 sheet
│   ├── setup_pi.sh                     # Raspberry Pi OS Bookworm PEP-668 .venv + optional desktop launcher setup
│   ├── run_sentinel.sh                 # Linux / Pi 5 launcher (HDMI auto-preview, --kiosk, --no-browser)
│   └── run_sentinel.ps1                # Windows quick launcher (-Sim, -Dev, -BuildUi, -OpenBrowser, -Kiosk)
├── tools/                              # Real-photo dataset audit & model evaluation CLI tools
│   ├── audit_dataset.py                # 2-class YOLO dataset audit (class leaks, low-res, MD5/dHash dupes, Roboflow remap)
│   ├── eval_real_photos.py             # Guide 4 real-photo v1 -> v2 evaluator (integer counts + failure cards)
│   └── benchmark_baseline_diff.py      # Real-photo BaselineDiffAnalyzer false-positive / recall / alignment benchmark
├── assets/markers/                     # Ready-to-print 300 DPI ArUco 0/1/2 plaques & A4 sheet (`print_sheet_a4.png`)
├── pitch/                              # Presentation deliverables (zero code blocks, zero fabricated stats)
│   ├── SLIDES_DRAFT_12PAGES.md         # Guide 7 12-slide bilingual draft & Generative AI disclosure table
│   ├── SCRIPT_4M45_AND_QA.md           # 4m45s ZH/EN dual-speaker script & 18 judge Q&A cards
│   └── OFFICIAL_FACT_CHECK.md          # Primary-source HK/Mainland & LFB GN84 fact-check ledger
├── docs/
│   ├── WORKFLOW.md                     # 5-phase swarm loop, cold-start harsh critique & PASS/HOLD review gate
│   ├── CRITIQUE_TEMPLATE.md            # Cold-start harsh critique template (0–10 rubric, P0/P1/P2)
│   ├── ROADMAP.md                      # Mermaid architecture, provenance table, T1–T4 Matrix & M0..M4
│   ├── TESTING.md                      # Exact test & real-photo eval commands, DI mocks & honest tier rules
│   ├── PROGRESS.md                     # Top ## Codebase Patterns + append-only chronological log
│   └── releases/
│       ├── v2.0.0.md                   # V2 milestone release notes
│       └── v3.0.0.md                   # V3 Flammable Patrol milestone release notes (honest T4 & best.pt status)
├── openspec/
│   ├── README.md                       # Lightweight OpenSpec change proposal workflow
│   └── changes/
│       ├── _template/                  # proposal.md + tasks.md template
│       ├── flammable-patrol-v3/        # V3 2-class Flammable Patrol proposal & task ledger
│       └── workflow-hardening-v3-1/    # V3.1 Pi 5 field scripts, real eval tools, refactor & honesty hardening
└── tests/
    ├── test_hardware.py                # STS3215 protocol, soft limits, port scan, telemetry & PID unit tests
    ├── test_vision.py                  # 6 CV bug-fix regressions, SpotMatcher, HazardScoring, 2-class & helmet compat
    ├── test_server.py                  # FastAPI TestClient, V3 endpoints, Freewheel interlock, auto-open & real E2E tests
    ├── test_field_scripts.py           # Pi 5 15-shot spot test & 30-min field benchmark unit/headless tests
    └── test_tools.py                   # Dataset audit, real-photo v1->v2 evaluator & baseline-diff benchmark tests
```

### "Where to Edit What" Lookup Table

| If you need to change... | Edit these exact files |
|---|---|
| Pi 5 15-shot spot recognition test, 30-min benchmark, or 5s hardware self-test | `scripts/test_spot_recognition.py`, `scripts/run_30min_test.py`, `scripts/check_pi5_hardware.py` + `tests/test_field_scripts.py` |
| Dataset 2-class audit/remap, real-photo `v1->v2` evaluation, or real baseline-diff benchmark | `tools/audit_dataset.py`, `tools/eval_real_photos.py`, `tools/benchmark_baseline_diff.py` + `tests/test_tools.py` |
| Printable ArUco 0/1/2 markers or A4 calibration sheet | `scripts/generate_aruco_sheet.py` -> `assets/markers/*` |
| Spot recognition (`ArUco` / `ORB+RANSAC`) or frame stability gate | `backend/vision/spot_matcher.py` + `tests/test_vision.py` |
| §5.3 Hazard Score formula, polygon overlap, or cross-round IoU tracking | `backend/vision/hazard_scoring.py` + `tests/test_vision.py` |
| Alignment thresholds, Retinex/Sobel/Lab diffing, or quality gate | `backend/vision/baseline_diff.py` + `tests/test_vision.py` |
| YOLO 2-class (`flammable`/`non_flammable`) + legacy/helmet mapping, `imgsz`, or OpenCV overlays | `backend/vision/yolo_detector.py` + `tests/test_vision.py` |
| Serial port discovery, STS3215 register/telemetry reads, soft limits, or EEPROM calibration | `backend/hardware/sts3215_driver.py` + `tests/test_hardware.py` |
| PID gains, deadzone, anti-windup, or axis reversal math | `backend/hardware/pid_controller.py` + `tests/test_hardware.py` |
| USB camera V4L2/MJPG capture or synthetic `A/B/C` corridor scenes | `backend/hardware/camera_capture.py` |
| SQLite tables, `A/B/C` spot seeding, §5.7 14-col CSV, or negative bank archiving | `backend/core/storage.py` |
| Multi-spot orchestration, cleanup queue, repeat-dumping scheduler, Freewheel interlock, or Smart Takeover | `backend/core/patrol_engine.py` |
| Env vars (`SENTINEL_*`), CLI flags, HDMI auto-open, REST routes, MJPEG, WS, or SPA mount | `backend/config.py`, `backend/main.py`, `backend/server/schemas.py`, `backend/server/app.py` + `tests/test_server.py` |
| Shared TS contracts, REST/WS client, optimistic updates, or browser simulator | `frontend/src/types/sentinel.ts`, `frontend/src/services/api.ts`, `frontend/src/services/demoSimulator.ts`, `frontend/src/hooks/useSentinel.ts` |
| Bilingual translation helper (`t`, `spotLabel`) or locale persistence | `frontend/src/i18n/index.tsx` |
| UI layout, Web Audio chime, viewport, spot/gimbal deck, or cleanup priority sidebar | `frontend/src/App.tsx`, `frontend/src/components/*.tsx`, `frontend/src/index.css` |
| Presentation deck draft, spoken script, Q&A cards, or official fact check | `pitch/SLIDES_DRAFT_12PAGES.md`, `pitch/SCRIPT_4M45_AND_QA.md`, `pitch/OFFICIAL_FACT_CHECK.md` |

---

## 3. Non-Negotiable Invariants (DO NOT BREAK)

### A. Section 2 Team Lock (`monster maker` 组)
1. **Strict 2 Classes Only**: `0 易燃物` (`flammable`, coeff `2.0`) and `1 不易燃物` (`non_flammable`, coeff `0.2`), plus uncovered diff `认不出` (`unknown`, coeff `1.0`, `needs_human = true`). Never add a 3rd trained class; never single out one item (such as e-bikes) as the project theme.
2. **Exact §5.3 Formula & History Escalation**: `hazard_score = flammable_coeff * occupancy_pct * location_coeff * round_coeff / 10.0`; `round_coeff` is `1.0` / `1.5` / `2.0` (cap `2.0`); local audible alert fires when `rounds_present >= 2 and hazard_score > 6.0` or on an exit obstruction (see above); repeat dumping visits the spot twice per cycle, interleaved (`B→A→B→C`), never twice in a row. Class names come only from the explicit dictionary in `backend/vision/taxonomy.py` (no substring matching).
3. **Official Hardware Scope & Honesty**: Target ONLY the official HKU GEA **Raspberry Pi 5 + ESP32 + 2× STS3215 + USB Camera** kit. Never present simulation tests as real model accuracy. Never include code blocks, promotional jargon, or excluded tragedies in `pitch/`.

### B. Hardware Safety & Official HKU GEA STS3215 Protocol
1. **Exact Register Map & Bus Constants**: `SERVO_ID_YAW = 1`, `SERVO_ID_PITCH = 2`, `BAUDRATE = 115200`, ticks `0..4095`, midpoint `2048`, `ADDR_OFFSET = 31`, `ADDR_MODE = 33` (`0` = position), `ADDR_TORQUE = 40` (`128` = `CALIBRATE_MIDDLE`), `ADDR_EEPROM_LOCK = 55`, `reverse_x = True`, `reverse_y = True`.
2. **Double-Layer `confirm == "YES"` EEPROM Guard**: BOTH `backend/server/app.py` (`POST /api/gimbal/calibrate`) AND `STS3215GimbalDriver.calibrate_midpoint()` MUST reject calibration unless `confirm == "YES"` (exact uppercase). Never auto-repeat an uncertain EEPROM write without verifying position first.
3. **Freewheel Interlock, Soft Limits & Smart Manual Takeover**: All servo I/O stays inside `RLock`, clamps to soft limits (`yaw_min..yaw_max`, `pitch_min..pitch_max`), `set_torque(False)` pauses patrol and inhibits autonomous patrol/PID servo moves until `set_torque(True)`, and manual move/jog/goto pauses auto-patrol cleanly.
4. **Raspberry Pi 5 Bookworm Resilience**: `port="auto"` probes `/dev/serial/by-id/*`, `/dev/ttyUSB*`, `/dev/ttyACM*`, and USB `list_ports`; `scservo_sdk` checks `~/gimbal` fallback; USB camera prefers `cv2.CAP_V4L2` + `MJPG` and probes `0..3` on Linux; missing hardware ALWAYS falls back gracefully.

### C. Computer Vision Pipeline Invariants
1. **Joint Affine Warp Before YOLO**: `BaselineDiffAnalyzer.align_frames()` warps BOTH `frame_bgr` and `gray` with the same ORB+RANSAC matrix; YOLO runs strictly on **`warped_bgr`** — NEVER raw `frame_bgr`.
2. **Explicit Abstention**: Invalid alignment (`scale ∉ [0.88, 1.12]`, `rotation > 12°`, `shift > 15%`) returns `(None, None, None, 0.0)` -> `MISALIGNED`; low brightness/sharpness returns `UNREADABLE`; unmatched corridor returns `UNKNOWN_SPOT`. Never silently subtract unaligned frames.
3. **24 px Valid-Mask Erosion & Shadow-Resistant Diff**: Erode warped valid mask inward by `24 px` before differencing; fuse Retinex high-pass luminance, log-Sobel edge delta, and CIELAB `a/b` chromaticity with multiplicative shadow suppression.
4. **Overlap Gating & Helmet Dedup Isolation**: Require polygon/foreground overlap gating (never 1-pixel `.any()`), mask transient `person` conservatively without erasing stationary hazards, and keep `NO HELMET`/`HELMET DETECTED` partitioned from generic COCO `Person` during deduplication.

### D. API, WebSocket, Security & Provenance Contract
1. **Strict `0.0..1.0` Coordinate Normalization**: Every `bbox`, `zone`, and `polygon` crossing REST or `/ws/telemetry` is ALWAYS normalized in `0.0..1.0`.
2. **Security & Isolation**: `/api/alerts/{filename}` MUST enforce strict basename/extension/`is_relative_to` path-traversal protection; SPA fallback MUST never swallow `/api/*` or `/ws/*` 404s.
3. **Local-First Privacy & Honest Provenance**: All images/logs stay local; every simulated record carries `is_simulated: true` end-to-end and clearly labels integration simulation in the UI.

### E. Frontend Design & Zero-Mixing Bilingual i18n
1. **Clean Studio Light & Dark UI**: Default light canvas (`#F5F5F7`) with true dark (`#000000`) toggle, clean sans/mono `tabular-nums` typography, and zero noisy cyberpunk/tactical clutter.
2. **Strict Bilingual `中文 | EN` Zero-Mixing**: Route 100% of user-facing strings (including CSV previews!) through `useLocale()` (`t(zh, en)` and `spotLabel(rawName)`). Zero leftover Chinese characters in `en` mode.

---

## 4. Exact Build, Test, Run & Field Verification Commands

### Unified Python Test Suite
```bash
# Run full unified Python test suite (hardware + vision + server + field scripts + tools)
python3 -m unittest discover -s tests -v
```
*(On this Windows dev machine, `C:\Users\ronfu\AppData\Local\hermes\hermes-agent\venv\Scripts\python.exe` has all backend/CV/FastAPI packages installed.)*

### Frontend Strict TypeCheck & Production Build
```bash
cd frontend
npm install
npx tsc -b --noEmit
npm run build      # Generates frontend/dist/ auto-mounted by FastAPI at `/`
```

### Real Dataset Audit & Real-Photo Evaluation (`tools/`)
```bash
python3 tools/audit_dataset.py --input Labeled_data.zip
python3 tools/eval_real_photos.py --model v1.pt --model-v2 v2.pt --images group_a_20/ --labels group_a_labels/ --out eval_out
python3 tools/benchmark_baseline_diff.py --ref ref.jpg --clear-dir clear/ --lighting-dir light/ --clutter-dir clutter/
```

### Raspberry Pi 5 + ESP32 + 2× STS3215 Field Execution & Benchmarks
```bash
# 1. One-time Bookworm PEP-668 .venv setup
chmod +x scripts/setup_pi.sh scripts/run_sentinel.sh
./scripts/setup_pi.sh

# 2. On-device hardware, 15-shot spot recognition, and 30-min field benchmarks
source .venv/bin/activate
python3 scripts/check_pi5_hardware.py --serial auto
python3 scripts/test_spot_recognition.py --cam 0 --mode orb
python3 scripts/run_30min_test.py --cam 0 --model best.pt

# 3. Single-command production console (auto-opens Chromium preview on Pi 5 HDMI desktop)
./scripts/run_sentinel.sh            # or --kiosk / --no-browser
```

### Windows Dev Integration Simulation
```powershell
.\scripts\run_sentinel.ps1 -Sim -OpenBrowser
```

---

## 5. Governance & Workflow Map

| Document | Purpose & When to Read / Update |
|---|---|
| [`CONTRIBUTING.md`](./CONTRIBUTING.md) | Safety/privacy boundaries, honest `T1–T4` tier reporting, and ordered host gates (`Gate 1..5`). |
| [`docs/WORKFLOW.md`](./docs/WORKFLOW.md) | 5-phase multi-agent workflow: Research → Cold-Start Harsh Critique → Disjoint Lanes → Independent `PASS`/`HOLD` Review → Ordered Gates & Handoff. |
| [`docs/CRITIQUE_TEMPLATE.md`](./docs/CRITIQUE_TEMPLATE.md) | Cold-start read-only critique report template (`file:line` P0/P1/P2 findings, Reality Matrix, Option A/B/C scope gate). |
| [`docs/ROADMAP.md`](./docs/ROADMAP.md) | Mermaid architecture, provenance ledger, honest `T1–T4` Verification Matrix, and phased milestones (`M0..M4`). |
| [`docs/TESTING.md`](./docs/TESTING.md) | Exact test & real-photo eval commands, DI mock conventions, and integration-vs-accuracy reporting rules. |
| [`docs/PROGRESS.md`](./docs/PROGRESS.md) | Read top `## Codebase Patterns` before editing; append concise, metrics-backed entries after verified milestones. |
| [`docs/releases/v3.0.0.md`](./docs/releases/v3.0.0.md) | V3.0.0 milestone release notes (honest `T1–T4` and `best.pt` status). |
| [`openspec/README.md`](./openspec/README.md) | Lightweight OpenSpec change workflow (`flammable-patrol-v3`, `workflow-hardening-v3-1`, `_template`). |

---

## 6. Open On-Site Handoff Tasks

- [ ] **Train & Audit 2-Class `best.pt` (`0 易燃物 / 1 不易燃物`)**: Run `tools/audit_dataset.py` on curated CC BY 4.0 / MIT + self-captured data, train `v1` and `v2` (`YOLO11s`, `imgsz=416`), and evaluate on isolated Group A (20 real indoor corridor photos) + Group B (20 venue props) using `tools/eval_real_photos.py`.
- [ ] **Raspberry Pi 5 Physical Hardware & Field Benchmarks (`T4`)**: Run `scripts/check_pi5_hardware.py --serial auto`, perform live STS3215 EEPROM midpoint calibration (`YES`), print `assets/markers/print_sheet_a4.png`, capture `A/B/C` references, run `scripts/test_spot_recognition.py` (`X/15`) and `scripts/run_30min_test.py`, and fill real integer counts into `pitch/SLIDES_DRAFT_12PAGES.md`.
- [ ] **Record 45-Second Backup Video & Finalize Deck**: Record clean walkthrough backup before `21:30` slide freeze and export PPTX + PDF before `22:30`.
