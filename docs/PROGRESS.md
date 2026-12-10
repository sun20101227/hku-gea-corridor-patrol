# Corridor Flammable Patrol — Engineering Progress & Codebase Patterns

> **Usage Rule (Yachiyoclaw Iteration Convention):**
> - **`## Codebase Patterns`** at the top is a living, consolidated reference of verified engineering invariants and hard-won gotchas. Update it whenever a round discovers a reusable pattern.
> - **`## Chronological Log`** below the divider is **append-only**. Never delete or silently rewrite historical entries; append a new dated milestone block with concrete verification numbers and honest hardware-tier status.

---

## Codebase Patterns

### Section 2 Team Lock & Evaluation Honesty (`monster maker` 组)
- **Strict 2-Class Taxonomy**: Model classes are locked to `0` (`易燃物` / `flammable`, coeff `2.0`) and `1` (`不易燃物` / `non_flammable`, coeff `0.2`), with uncovered baseline diff `>5%` mapped to `认不出` (`unknown`, coeff `1.0`, `needs_human=True`). Never add a 3rd trained class, never encode size as a class label (measure via polygon overlap %), and never single out one item (such as e-bikes) as the project headline.
- **Official HKU Hardware Scope**: Target strictly the official HKU GEA **Raspberry Pi 5 + ESP32 + 2× STS3215 + USB Camera** kit across backend, scripts, UI, and pitch deliverables; keep field benchmark utilities (`scripts/test_spot_recognition.py`, `scripts/run_30min_test.py`) lean and directly layered over `backend/vision/` and `backend/hardware/`.
- **Integration Simulation != Model Accuracy**: `MockYoloDetector` reads ground-truth boxes from `SyntheticCorridorCamera` to verify software pipeline integration (`T1`/`T2`). Real model accuracy MUST be measured on isolated real photos (Group A: 20 real indoor corridors; Group B: 20 venue props) via `tools/eval_real_photos.py` using exact integer counts (`20 张里认对 X 张`).
- **Keep Core Modules Focused**: Decompose `backend/core/patrol_engine.py` `_run_inspection_step()` into focused single-responsibility helpers and purge dead V1/V2 branches.
- **Public Dataset Hygiene**: Always audit third-party YOLO datasets with `tools/audit_dataset.py` before training — forensic audit of `fire dataset3 1418` uncovered 12.9% train/val leakage, 100% `<=256px` portrait thumbnails, and 31 mislabeled `mmexport*` negative images containing real clutter.

### Hardware, Serial Bus & Linux SBCs (`backend/hardware/`, `scripts/`, `backend/main.py`)
- **STS3215 EEPROM Safety Guard**: Both `POST /api/gimbal/calibrate` and `BaseGimbalDriver.calibrate_midpoint()` MUST reject midpoint calibration unless `confirm == "YES"` (exact uppercase). Before writing `ADDR_TORQUE (40) = CALIBRATE_MIDDLE (128)`, verify `ADDR_MODE (33) == 0` and stationary encoder readings, unlock `ADDR_EEPROM_LOCK (55) = 0`, write `128` at most once, settle, re-lock `ADDR_EEPROM_LOCK = 1` in `finally`, and verify `offset_error` rather than blindly retrying on uncertain serial acks.
- **Freewheel Interlock & Smart Manual Takeover**: `PatrolEngine.set_torque(False)` atomically pauses `_patrol_running`, resets PID, and gates `_maybe_advance_patrol()` and `_run_pid_tracking_step()` under `_motion_lock` so freewheeling servos never re-energize while an operator handles the gimbal. Manual `goto_preset`/`move_gimbal`/`jog_gimbal`/`center_gimbal` also pauses `_patrol_running`.
- **Pi 5 Bookworm Serial, Camera & HDMI Preview**: `discover_serial_ports("auto")` probes `/dev/serial/by-id/*`, `/dev/ttyUSB*`, `/dev/ttyACM*`, and USB `list_ports` while excluding Pi 5 system UARTs (`/dev/ttyAMA*`, `/dev/ttyS*`); `USBCameraStream` prefers `V4L2` + `MJPG` and auto-probes indices `0..3`; `backend/main.py` auto-opens Chromium app/kiosk mode once `GET /api/status` returns 200 when `DISPLAY` or `WAYLAND_DISPLAY` is set (`--no-open` disables for headless SSH).
- **Late-Binding `shutil.which` in CLI Helpers**: Never capture `shutil.which` as a default argument value (`which=shutil.which`), or `unittest.mock.patch("backend.main.shutil.which")` will be bypassed at runtime; default to `which=None` and resolve `shutil.which` inside the call.

### Computer Vision Pipeline (`backend/vision/`)
- **Joint Affine Warp & Consistent Polygon Coordinate Space**: `align_frames()` warps both `frame_bgr` and `gray` using the same ORB+RANSAC matrix; YOLO runs strictly on `warped_bgr` (reference space). When `enable_align=True` and `alignment_ok`, intersect detections and `diff_mask` with **`ref_polygon`** (never live-frame `warped_polygon`, which causes double-offset misses under camera shift), and project HUD boxes/ROI onto the live MJPEG frame via `H_ref_to_live`.
- **Real `FrameStabilityGate` Gating & Pan Guards**: Reject invalid affine transforms (`scale ∉ [0.88, 1.12]`, `rotation > 12°`, `shift > 15%`) as `MISALIGNED`; actively hold inspection (skipping matcher/diff/tracker/CSV/alerts) whenever `FrameStabilityGate.is_stable` is `False` or during `pose.moving` / `1.2 s` post-move settle windows.
- **Serial Bus Pose-Cache Throttling & Inspection Lock Order**: Throttle `STS3215GimbalDriver.get_pose()` reads (`POSE_CACHE_TTL_SEC = 0.05` / 20 Hz max, bypassed on `force=True` and invalidated on every write) so high-frequency capture/WS loops never saturate the ESP32 serial bus. Serialize `PatrolEngine` inspection and API mutations under strict lock order `_inspection_lock -> _motion_lock -> _lock`, and enforce a 5 s `mark_cleared` grace period so lingering objects do not immediately misfire `redump_count`.
- **Ordered Compound-Phrase Dataset Remapping & Unicode OpenCV I/O**: In `tools/audit_dataset.py`, evaluate compound phrases (`ebike`, `plastic_bottle`, `trash_can`, `gas_can`, `wood_cart`) BEFORE generic non-flammable tokens (`bike`, `bottle`, `can`, `cart`) to prevent silent class inversion. Always use `np.fromfile` + `cv2.imdecode` / `cv2.imencode` + `.tofile` in CLI tools so Windows Chinese paths never fail silently, and keep field scripts headless-first (`try/except cv2.error` for optional `--gui`) when `opencv-python-headless` is installed.
- **24 px Valid-Mask Erosion & Shadow-Resistant Diff**: Erode warped valid mask inward by `24 px` before differencing; fuse Retinex high-pass luminance, log-Sobel edge delta, and CIELAB `a/b` chromaticity with multiplicative shadow suppression.
- **Spot Matching & Exact §5.3 Hazard Scoring**: `SpotMatcher` supports `auto` (ArUco `DICT_4X4_50` IDs `0/1/2` first, fallback ORB `>=30` matches & `>=1.5×` runner-up + RANSAC homography) and explicitly returns `UNKNOWN_SPOT` / `MISALIGNED`. `CrossRoundTracker` uses exact Sutherland-Hodgman polygon overlap (`>=3%`), `IoU >= 0.5` round escalation (`1.0 / 1.5 / 2.0`), and `sound_alert = (rounds >= 2 and score > 6.0)`.
- **Helmet vs COCO Person Dedup Isolation**: Partition `NO HELMET` / `HELMET DETECTED` into a separate `_dedup_group()` inside `_deduplicate_detections()` so higher-confidence COCO `Person` boxes never suppress helmet labels on close-up overlap.
- **Clean Video Stream Overlay**: Default `render_overlay(..., show_banner=False)` so `/api/stream?overlay=hud` does not burn a duplicate OpenCV top bar behind the React status capsule.

### API, Storage, Security & Bilingual Frontend (`backend/server/`, `frontend/src/`)
- **Strict `0.0..1.0` Normalization & Security**: Every `bbox`, `zone`, and `polygon` over REST/WS is normalized in `0.0..1.0`. `/api/alerts/{filename}` enforces strict basename/extension/`is_relative_to` traversal checks; SPA fallback never intercepts `/api/*` or `/ws/*` 404s.
- **Zero-Mixing Bilingual Rule (Including CSV Previews)**: Route 100% of user-facing strings — including on-screen CSV previews and host platform chips — through `useLocale()` (`t(zh, en)` and `spotLabel(rawName)`), with zero leftover Chinese characters in `'en'` mode.
- **4:3 Full-Bleed Camera Alignment**: Match the live viewport container to native `aspect-[4/3]` (`640×480` camera stream) and compute exact covered-media projection for draggable ROI corner handles so zero letterbox bars or coordinate skew appear.

### Local Toolchains & Verification Discipline
- **Windows Test Python**: Full backend/runner/tools suite runs via `C:\Users\ronfu\AppData\Local\hermes\hermes-agent\venv\Scripts\python.exe -m unittest discover -s tests -v`.
- **Honest Tier Reporting**: Passing mocked SDK/camera/detector tests (`T1`/`T2`) proves software logic ONLY — never mark `T4` (trained `best.pt` on real corridor photos + physical Raspberry Pi 5 + ESP32 + 2× STS3215 hardware) as passed until executed on-site.

---

## Chronological Log (Append-Only)

### 2026-12-10 — V1.0.0 Initial Full-Stack Build (10 Disjoint Parallel Lanes)
- **Scope**: Built complete 3-tier Corridor Sentinel architecture (`live_hardware`, `backend_sim`, `standalone_demo`) aligned with HKU GEA `hkuenggal/YOLO_Camera_Tracker` (`gimbal_calibration.py` + `yolotracker.py`), plus Studio Light / Dark frontend (`React 19 + TypeScript + Vite 6 + Tailwind v4`).
- **Delivered Modules**:
  - `backend/hardware/`: `sts3215_driver.py`, `pid_controller.py`, `camera_capture.py`, `__init__.py`
  - `backend/vision/`: `baseline_diff.py` (all 6 audited CV bug fixes), `yolo_detector.py`, `__init__.py`
  - `backend/core/`: `storage.py` (SQLite WAL + deduplicated `events.csv`), `patrol_engine.py`, `__init__.py`
  - `backend/server/` & root: `config.py`, `main.py`, `schemas.py`, `app.py`, `requirements.txt`, `README.md`
  - `frontend/src/`: `App.tsx`, `TopBar.tsx`, `VisionViewport.tsx`, `CorridorCanvas.tsx`, `GimbalHud.tsx`, `CalibrationModal.tsx`, `OpsAnalytics.tsx`, `IncidentCard.tsx`, `WeeklyHotspotChart.tsx`, `useSentinel.ts`, `demoSimulator.ts`, `api.ts`, `sentinel.ts`
  - `scripts/`: `setup_pi.sh`, `run_sentinel.sh`, `run_sentinel.ps1`
  - `tests/`: `test_hardware.py`, `test_vision.py`, `test_server.py`
- **Verified Metrics**:
  - Unified backend suite (`unittest discover -s tests -v`, Python 3.11.9): **41/41 OK** (`0 failures, 0 errors`, `12.32s`) — `test_hardware.py` **18/18**, `test_vision.py` **12/12**, `test_server.py` **11/11** (including real `PatrolEngine` E2E, MJPEG stream, WebSocket `/ws/telemetry`, SPA mount).
  - Synthetic 3D corridor matrix: **24/24** (`F3-A`/`F3-B`/`F3-C` × 8 synthetic scenarios — integration test only, not model accuracy).
  - Frontend: `npm install` (86 packages, exit `0`), strict `tsc` exit `0`, production Vite bundle built to `frontend/dist/`.
- **Tier Status**: T1 Unit **PASS** | T2 Host E2E **PASS** | T3 Browser QA **Pending** | T4 Physical Pi 5 Hardware **Pending**.

### 2026-12-10 — V1.0.1 Live Browser Visual QA Polish (`1440×900`)
- **Findings**: Live desktop browser QA at `1440×900` passed with **0 JS console errors** and all end-to-end interactions working; identified 4 minor visual layout rough edges.
- **Surgical Fixes Applied**:
  1. `CorridorCanvas.tsx` & `VisionViewport.tsx`: Moved `Safety Zone · F3-X` pill to top-right inside ROI (Diff legend top-left) so YOLO top-left labels never collide; tightened all 8 scenario pills onto a single non-wrapping horizontal row.
  2. `GimbalHud.tsx` & `CalibrationModal.tsx`: Spread `F3-A`/`F3-B`/`F3-C` compass labels radially (`52.5 px`) along true yaw rays with automatic stagger; added `whitespace-nowrap` to `Calibrate Midpoint`; compacted modal vertical rhythm so Steps 1–3 + `YES` guard fit completely in `1440×900` with zero internal scrolling.
  3. `WeeklyHotspotChart.tsx` & `IncidentCard.tsx`: Added `shrink-0 whitespace-nowrap` to spot ID pills and `Peak` badge so hyphenated IDs never wrap.
  4. `frontend/src/index.css`: Increased sticky `TopBar` glass opacity (`rgba(245,245,247,0.88)` light / `rgba(12,12,14,0.86)` dark) to eliminate control bleed-through while scrolling.
- **Tier Status**: T3 Live Browser QA (`1440×900`) **PASS** (0 JS errors).

### 2026-12-10 — V2.0.0 Pi 5 + ESP32 + STS3215 Hardening & Bilingual (`中文 | EN`) UI
- **Scope**: Hardened real Raspberry Pi 5 Bookworm hardware integration, added HKU Workshop Part 3 helmet-model compatibility, and upgraded the entire frontend to 100% pure bilingual (`zh` / `en`) with interactive ROI editing and live ESP32/STS3215 bus diagnostics.
- **Key Additions**:
  - `backend/hardware/sts3215_driver.py`: `~/gimbal` SDK fallback, `discover_serial_ports("auto")`, `ping(1/2)` `detected_ids`, throttled `ReadVolt`/`ReadTemper`/`ReadLoad` (`~1.5 s`), `/proc/device-tree/model` `host_platform`, configurable soft mechanical limits (`yaw_min..yaw_max`, `pitch_min..pitch_max`), and realistic simulated telemetry in `MockGimbalDriver`.
  - `backend/hardware/camera_capture.py` & `scripts/`: Linux `V4L2` + `MJPG` preference with `0..3` index auto-probe; new 5-second on-device hardware self-test `scripts/check_pi5_hardware.py`; updated `scripts/setup_pi.sh` & `scripts/run_sentinel.sh` for Pi 5 Bookworm PEP-668 `.venv` and `--serial auto`.
  - `backend/vision/` & `backend/core/patrol_engine.py`: Official workshop Part 3 `best.pt` helmet classes (`NO HELMET` / `HELMET DETECTED`) with largest-violator tracking and all-helmet hold-still behavior; ARM `416` / x86 `640` `yolo_imgsz`; bounded 8-entry ORB descriptor cache; `PatrolEngine.set_torque()`.
  - `backend/server/` & `backend/config.py`: `serial_port="auto"`, `--imgsz` / `SENTINEL_IMGSZ`, `POST /api/gimbal/torque`, and 9 V2 extended `GimbalTelemetry` fields.
  - `frontend/src/`: `i18n/index.tsx` (`LocaleProvider`, `useLocale`, `t`, `spotLabel`), 100% localized UI across all components, Interactive 4-corner Safety Zone (`ROI`) Editor, ESP32/STS3215 Health Strip + Torque ON/Freewheel switch, Stage Mode, toast notifications, and keyboard shortcuts (`R`, `Space`, `1–8`, `L`, `P`, `Esc`).
  - AI handoff docs: Created `AGENTS.md`, `CLAUDE.md`, and updated `README.md`.
- **Verified Metrics**:
  - Unified backend suite (`unittest discover -s tests -v`, Python 3.11.9): **49/49 OK** (`0 failures, 0 errors`, `9.75s`):
    - `tests/test_hardware.py`: **22/22 OK** (also **22/22 passed** in `pytest -v`, `6.35s`)
    - `tests/test_vision.py`: **15/15 OK**
    - `tests/test_server.py`: **12/12 OK** (incl. `/api/gimbal/torque`, extended telemetry, real `PatrolEngine` E2E)
  - Frontend strict check & production bundle:
    - `npx tsc -b --noEmit` → **exit 0** (0 errors, 0 warnings)
    - `npm run build` (`vite v6.4.6`) → **exit 0**, **1641 modules transformed in 4.27s**
    - `frontend/dist/index.html`: `2.60 kB` (`1.24 kB` gzip)
    - `frontend/dist/assets/index-CEDlWSPo.css`: `69.43 kB` (`12.01 kB` gzip)
    - `frontend/dist/assets/index-haIIo9HG.js`: `480.94 kB` (`136.41 kB` gzip)
- **Tier Status**:
  - T1 Unit Tests: **PASS (49/49)**
  - T2 Host E2E & Production Build: **PASS (12/12 E2E + 0-error Vite build)**
  - T3 Live Browser QA: **V1 PASS (0 JS errors) · V2 Bilingual/ROI Re-Sweep Pending**
  - T4 Physical Raspberry Pi 5 + ESP32 + 2× STS3215 + USB Camera: **PENDING ON-DEVICE VERIFICATION**

### 2026-12-10 — Governance Adoption, Phase 3 Cold-Start Audit (`HOLD -> PASS`) & V2.1 UX + Pi 5 Auto-Preview
- **Phase 3 Audit (`fresh-review-v2`)**: Initial read-only audit issued `HOLD` on 3 P1 findings (Freewheel torque interlock in `PatrolEngine`, COCO `Person` vs helmet label dedup in `yolo_detector.py`, raw CJK spot names in EN CSV preview). All 3 P1s plus live screenshot fixes (`render_overlay` `show_banner=False`, `pose.moving` + `1.2s` pan settle guard, EN scenario pill sizing, `check_pi5_hardware.py` multi-port scan) were resolved with regression tests; re-audit issued **`FINAL VERDICT: PASS`** (`51/51` backend tests, `363/363` clean `t()` calls, `0` TS errors).
- **V2.1 UX & Pi 5 Auto-Preview**: Added `--open`/`--no-open`/`--kiosk` (`SENTINEL_AUTO_OPEN`/`SENTINEL_KIOSK`) with Linux desktop Chromium app/kiosk auto-launch (`backend/main.py` + `scripts/run_sentinel.sh` + desktop launcher in `setup_pi.sh`), Smart Manual Takeover (`patrol_engine.py` + `demoSimulator.ts`), optimistic UI updates (`useSentinel.ts`), native `aspect-[4/3]` full-bleed viewport + inline preset dock, and compact 3-action cards.
- **Verified Metrics**: `53/53` backend tests OK (`18.39s`), `tsc -b` exit `0`, Vite `6.4.6` build exit `0` (`9.13s`).

### 2026-12-10 — V3.0.0 Flammable Corridor Patrol Alignment (`monster maker` 组)
- **Scope**: Aligned full stack, printable markers, and pitch materials to `openspec/changes/flammable-patrol-v3/proposal.md` (`0 易燃物 / 1 不易燃物`, §5.3 Hazard Score, `SpotMatcher` ArUco 0/1/2 + ORB/RANSAC, `CrossRoundTracker`, unified cleanup queue, repeat-dumping next-stop scheduler, §5.7 14-column state-change CSV, `pitch/OFFICIAL_FACT_CHECK.md`, `pitch/SLIDES_DRAFT_12PAGES.md`, `pitch/SCRIPT_4M45_AND_QA.md`, and 300 DPI `assets/markers/print_sheet_a4.png`).
- **Verified Metrics (Host Integration Only — Not Model Accuracy)**:
  - Unified backend suite (`unittest discover -s tests -v`): **58/58 OK** (`19.13s` — `22` hardware, `20` vision, `16` server).
  - Frontend: `npx tsc -b --noEmit` exit `0`; Vite `6.4.6` production build exit `0` (`4.42s`, `dist/index.html` `2.74 kB`, CSS `75.75 kB`, main JS `504.01 kB`).
- **Tier Status**: T1 Unit **PASS** | T2 Host Integration E2E **PASS (Not Model Accuracy)** | T3 Live Browser QA **Queued** | T4 Trained `best.pt` Real-Photo Eval & Physical Raspberry Pi 5 Hardware **PENDING ON-SITE EXECUTION**.

### 2026-12-10 — V3.1 Workflow Hardening, Pi 5 Field Benchmark Scripts & Honesty Pass (`openspec/changes/workflow-hardening-v3-1`)
- **Trigger**: External cold-start critique flagged monolithic `patrol_engine.py` (2,777 lines), missing dedicated Pi 5 15-shot & 30-min field benchmark scripts, absence of real-photo dataset audit/evaluation CLI tools, residual V2 single-item/promotional wording in docs/UI/pitch, unchecked OpenSpec tasks, and missing `.gitignore`. Scope was locked strictly to the official HKU GEA **Raspberry Pi 5 + ESP32 + 2× STS3215 + USB Camera** kit.
- **Actions (Disjoint Lanes A, B, C1–C4)**:
  - Lane A (`scripts/`): Official Raspberry Pi 5 + ESP32/STS3215 field benchmark scripts (`scripts/test_spot_recognition.py`, `scripts/run_30min_test.py`) + `tests/test_field_scripts.py`.
  - Lane B (`tools/`): Real dataset 2-class audit/remap (`audit_dataset.py`), real-photo `v1->v2` integer evaluator (`eval_real_photos.py`), real baseline-diff benchmark (`benchmark_baseline_diff.py`) + `tests/test_tools.py`.
  - Lane C1 (`patrol-core`): Decompose `patrol_engine.py` `_run_inspection_step()` into 5 focused helpers and remove V1/V2 dead code.
  - Lane C2 (`pitch-writer`) & Lane C4 (`ui-shell`): Remove all promotional jargon, non-official hardware mentions, and residual V2 single-item framing; enforce explicit integration-sim vs real-accuracy boundaries.
  - Lane C3 (`api-server`): Created `.gitignore`, `openspec/changes/workflow-hardening-v3-1/{proposal.md,tasks.md}`, updated `openspec/changes/flammable-patrol-v3/tasks.md`, rewrote `README.md`, `AGENTS.md`, `docs/{ROADMAP,TESTING,PROGRESS}.md` strictly for official Raspberry Pi 5 hardware in grounded engineering prose, and authored `docs/releases/v3.0.0.md`.
- **Status**: Lanes executing in parallel; awaiting Phase 3 cold-start `PASS` audit, Phase 4 unified Gates 1–4 (`unittest` + `tsc`/`vite build` + live QA + `git init`), and on-site `T4` execution.

### 2026-12-10 — V3.1.0-pi5 Cold-Start Review (`HOLD -> PASS`), GitHub Release & First Physical Raspberry Pi 5 Bench Test
- **Phase 3 Cold-Start Audit (`fresh-review-v3`, `docs/reviews/swarm-cold-critique-v3-1.md`)**:
  - Round 1 issued **`HOLD`** (`4.8/10`, 5 P0 blockers + 8 P1s): compound flammable/non-flammable remap inversion in `tools/audit_dataset.py`, `opencv-python-headless` GUI crash & per-frame round escalation in Pi 5 field scripts, reference-vs-live polygon double-offset miss in `patrol_engine.py`, un-gated `FrameStabilityGate`, and pitch-vs-code discrepancies (`B->B->A->C`, `2.0×` dwell, Q9 snapshot honesty, Slide 12 cleanup).
  - All 5 P0s and Option A P1s were resolved across 6 disjoint lanes (`#169`–`#176`): `patrol_engine.py` refactored (`2,777 -> 1,917` lines, `_run_inspection_step` `508 -> 27` lines, `+70 px` shift reproducer restored `10.9%` occupancy / `6.54` score), `FrameStabilityGate` actively blocks unstable frames, `_inspection_lock` + 5 s `mark_cleared` grace added, `STS3215GimbalDriver.get_pose()` throttled at `20 Hz`, `setup_pi.sh` reuses `~/gimbal/.venv` via `.venv` symlink to save ~2.5 GB SD space, headless-first `scripts/test_spot_recognition.py` (`176` LOC) & `scripts/run_30min_test.py` (`179` LOC), Unicode-safe `tools/` with `--imgsz 416`, and 100% pitch/simulator parity.
  - Round 2 re-verification issued **`FINAL VERDICT: PASS`** (`8.2/10`, **0 P0**, **0** non-official hardware hits across active code/docs/pitch).
- **Verified Host Gates (`T1` & `T2` — Integration Tests Only, Not Real Model Accuracy)**:
  - Unified Python suite (`python -B -m unittest discover -s tests -v`): **81/81 OK** in `35.42s` (`24` hardware, `20` vision, `16` server, `11` field scripts, `10` tools).
  - Frontend: `npx tsc -b --noEmit` exit `0`; Vite `6.4.6` production build exit `0` (`4.58s`, `dist/index.html` `2.74 kB`, CSS `75.47 kB`, main JS `505.70 kB`).
- **Repository & Public Release**:
  - Ran `git init` with `.gitignore`, published **`https://github.com/sun20101227/hku-gea-corridor-patrol`**, and tagged Release **`v3.1.0-pi5`**.
- **First Physical Raspberry Pi 5 On-Device Hardware Bench Test (`T4 — Partial PASS`)**:
  - **Host**: `group2@HKUAI` — `Raspberry Pi 5 Model B Rev 1.1` (`aarch64`, Python `3.13.5`, `.venv -> ~/gimbal/.venv` reused cleanly, `3.7 GB` free on `/`).
  - **USB Camera (`/dev/video0`, `Generic SIGMA-W420`)**: **PASS** — `V4L2+MJPG`, `640×480 @ 20.2 FPS` (`brightness=120.7`, `sharpness=123.2`).
  - **Live ARM64 YOLO Inference (`~/gimbal/best.pt`, `[hku_workshop_helmet]`, `imgsz=416`)**: **PASS** — `avg=296.7 ms` (`min=274.7 ms`, `max=417.6 ms`, `3.37 FPS`) on live Pi 5 camera feed.
  - **Headless Spot Recognition Self-Test on Pi 5 (`scripts/test_spot_recognition.py --self-test --mode auto`)**: **PASS** — `15/15` known + `3/3` unknown rejection.
  - **Live Console Server (`backend.main` port `8000`)**: **PASS** — `UI_HTTP=200`.
  - **ESP32 Serial Bus (`/dev/serial/by-id/usb-Silicon_Labs_CP2102...`, `115200`)**: Serial port opened cleanly (baud confirmed against `~/gimbal/yolotracker.py:98`); Servo IDs `1` & `2` returned `comm=-6` (**Pending** physical 12 V motor power / servo bus cable check).
- **Remaining Pending On-Site Items**:
  - Physical 12 V STS3215 servo bus power/cable check (`Detected: 1 2`) + live `YES` midpoint calibration + live gimbal patrol.
  - Trained 2-class `best.pt` (`0 易燃物 / 1 不易燃物`) evaluated via `tools/eval_real_photos.py` on isolated Group A (20 real corridor photos) and Group B (20 venue props), plus physical camera 15-shot & 30-min field runs.
