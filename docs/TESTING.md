# 楼道易燃物巡检 — Testing & Verification Guide

This document defines the exact automated test commands, real-photo evaluation tools, dependency-injection (DI) mock patterns, and mandatory verification gates for **`monster maker` 组 — Corridor Flammable Patrol** on the official **HKU GEA Raspberry Pi 5 + ESP32 + 2× STS3215 + USB Camera** kit.

---

## 1. Honest Integration-vs-Accuracy & Hardware-Tier Rule

> **NON-NEGOTIABLE**:
> 1. Never report synthetic simulation tests (`MockYoloDetector` + `SyntheticCorridorCamera`) as real YOLO model accuracy. They are **software integration tests (`T1`/`T2`)** verifying state transitions, scoring math, and API contracts.
> 2. Never report host tests (`T1`–`T3`) as physical Raspberry Pi 5 hardware verification (`T4`).

When reporting verification status in PRs, release notes (`docs/releases/`), `docs/PROGRESS.md`, or pitch slides:
1. **State the exact tier executed**:
   - `T1 (Unit & Static)`: Host Python unit tests (`tests/`) + TypeScript strict check (`tsc -b --noEmit`) + shell/PowerShell syntax checks.
   - `T2 (Host Integration E2E & Bundle)`: FastAPI `TestClient` + simulated `PatrolEngine` E2E + Vite production bundle (`frontend/dist`).
   - `T3 (Live Browser QA)`: Real browser visual/interactive verification (`1440×900`, Light/Dark, `zh`/`en`, 0 console errors).
   - `T4 (Physical Raspberry Pi 5 Hardware & Real Model Evaluation)`: Executed on real corridor photos with trained 2-class `best.pt` (`tools/eval_real_photos.py`, `tools/benchmark_baseline_diff.py`) AND on physical Raspberry Pi 5 + ESP32 + 2× STS3215 + USB Camera (`scripts/check_pi5_hardware.py`, `scripts/test_spot_recognition.py`, `scripts/run_30min_test.py`).
2. **If trained `best.pt` or physical Raspberry Pi 5 hardware was not used during the run**, explicitly record `T4: PENDING ON-SITE EXECUTION`.
3. **Follow Section 6 integer-count reporting on small real-photo sets**: report `"v1：20 张里认对 X 张；v2：20 张里认对 Y 张"` rather than misleading decimal percentages.

---

## 2. Exact Host Verification Commands (`T1` & `T2`)

### Unified Python Test Suite (`tests/`)

On Raspberry Pi 5 / Linux (with `.venv` active):
```bash
# Run all 5 test suites
python3 -m unittest discover -s tests -v

# Targeted per-module runs
python3 -m unittest -v tests/test_hardware.py       # STS3215 protocol, Pi 5 port scan, telemetry, soft limits, PID
python3 -m unittest -v tests/test_vision.py         # 6 CV invariants, SpotMatcher, Hazard Scoring, 2-class & helmet compat
python3 -m unittest -v tests/test_server.py         # FastAPI REST/WS/MJPEG, V3 endpoints, Freewheel interlock, auto-open, real E2E
python3 -m unittest -v tests/test_field_scripts.py  # Pi 5 15-shot spot test & 30-min field benchmark scripts
python3 -m unittest -v tests/test_tools.py          # Dataset 2-class audit, real-photo v1->v2 eval, baseline-diff benchmark
```

On Windows PowerShell (using an interpreter with `fastapi`, `pydantic`, `httpx`, `uvicorn`, `cv2`, `numpy`):
```powershell
# Primary Windows dev workstation venv:
C:\Users\ronfu\AppData\Local\hermes\hermes-agent\venv\Scripts\python.exe -m unittest discover -s tests -v
```

### Frontend Strict TypeCheck & Production Build (`T1` & `T2`)

```bash
cd frontend
npm install
npx tsc -b --noEmit   # Must exit 0 with 0 errors
npm run build         # Refreshes frontend/dist/ auto-mounted by FastAPI at `/`
```

### Deployment Script Syntax & Line-Ending Checks (`T1`)

Shell scripts (`scripts/setup_pi.sh`, `scripts/run_sentinel.sh`) MUST retain strict Unix `LF` (`\n`) endings:
```bash
bash -n scripts/setup_pi.sh
bash -n scripts/run_sentinel.sh
```

PowerShell 5.1 AST syntax check on Windows:
```powershell
$errors = $null; $tokens = $null
[void][System.Management.Automation.Language.Parser]::ParseFile("scripts\run_sentinel.ps1", [ref]$tokens, [ref]$errors)
if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }
```

---

## 3. Real-Photo Evaluation & Physical Raspberry Pi 5 Commands (`T4`)

### A. Dataset Quality Audit & Roboflow 2-Class Remapping (`tools/audit_dataset.py`)
```bash
# Audit Workshop Labeler zip or YOLO directory for illegal classes (>=2), low-res thumbnails, and train/val MD5+dHash leaks
python3 tools/audit_dataset.py --input Labeled_data.zip --json audit_report.json

# Safely remap Roboflow labels into strict 0 (flammable) / 1 (non_flammable), dropping unlisted classes
python3 tools/audit_dataset.py --input raw_roboflow/ --remap-roboflow raw_roboflow/data.yaml --out clean_2class/
```

### B. Real-Photo `v1 -> v2` Model Evaluation (`tools/eval_real_photos.py`)
```bash
# Evaluate trained v1.pt and v2.pt on isolated Group A (20 real indoor corridor photos) or Group B (20 venue props)
python3 tools/eval_real_photos.py --model v1.pt --model-v2 v2.pt --images group_a_20/ --labels group_a_labels/ --conf 0.4 --iou 0.5 --out eval_out
```
Outputs integer counts (`20 张里认对 X 张`), per-image error taxonomy (`class_swap_0_to_1`, `class_swap_1_to_0`, `missed_small`, `missed_dark`, `false_positive`), top-3 failure cards in `eval_out/failure_cards/`, and `eval_out/report.md`.

### C. Real-Photo Baseline Differencing Benchmark (`tools/benchmark_baseline_diff.py`)
```bash
python3 tools/benchmark_baseline_diff.py --ref empty_ref.jpg --clear-dir clear_imgs/ --lighting-dir light_imgs/ --clutter-dir clutter_imgs/
```
Measures real false-positive rate on empty/lighting-shift frames, true-positive rate on cluttered frames, and alignment-failure (`MISALIGNED`) rate.

### D. Raspberry Pi 5 + ESP32 + 2× STS3215 Bench & Field Scripts (`scripts/`)
```bash
source ~/gimbal/.venv/bin/activate   # or: source .venv/bin/activate

# 1. 5-second strictly read-only hardware bench self-test (zero servo movement or EEPROM writes)
python3 scripts/check_pi5_hardware.py --serial auto --cam 0 --model best.pt
python3 scripts/check_pi5_hardware.py --serial auto --json > pi5_hardware_report.json

# 2. Guide 4 15-shot A/B/C + 3-shot unknown spot recognition test (optional --use-gimbal, or --self-test on assets/markers/)
python3 scripts/test_spot_recognition.py --cam 0 --mode orb

# 3. Guided 5-stage 30-minute field benchmark exporting Slide 10 Markdown table (add --smoke-test for headless check)
python3 scripts/run_30min_test.py --cam 0 --model best.pt
```

---

## 4. Test Suite Coverage Map

| Suite | Scope | Key Verified Behaviors |
| --- | --- | --- |
| `tests/test_hardware.py` | Hardware & PID (`22` tests) | STS3215 registers (`31/33/40/55`, ID `1/2`, `115200`, `0..4095`, `2048`), mocked `scservo_sdk` retry/reconnect & single-write EEPROM recovery, strict `confirm_token == "YES"` guard, Pi 5 `/proc/device-tree/model` & `discover_serial_ports("auto")`, throttled V/°C/load polling, soft limits, `GimbalPIDController` anti-windup/deadzone/reverse. |
| `tests/test_vision.py` | CV & V3 Scoring (`20` tests) | All 6 audited CV bug fixes (joint BGR+gray warp before YOLO, explicit `MISALIGNED`, `24 px` valid-mask erosion, quality gate, Retinex+Sobel+Lab shadow-resistant diff, overlap gating); `SpotMatcher` (`aruco`/`orb`/`auto` + `UNKNOWN_SPOT`/`MISALIGNED`); §5.3 exact math (`7.8 -> 11.7 -> 15.6` vs `0.78 -> 1.17 -> 1.56`), polygon overlap, `CrossRoundTracker`; strict 2-class flammable + helmet dedup isolation; ARM `416` / x86 `640` `yolo_imgsz`; `render_overlay` (`show_banner=False` default). |
| `tests/test_server.py` | API, CLI & E2E (`16` tests) | `Settings` & CLI (`--serial auto`, `--imgsz`, `--open`/`--no-open`/`--kiosk`, `--recognition-mode`, `--repeat-threshold`); Pi 5 auto-open browser launcher mocks; Pydantic v2 `SentinelState` + V3 `CleanupItem`/`SpotMatchInfo`; all REST endpoints incl. `/api/patrol/advance-round`, `/api/cleanup/{id}/action`, `/api/config/recognition`, `/api/gimbal/torque`; double-layer `confirm == "YES"` guard; Freewheel torque interlock regression; `/api/alerts/{filename}` traversal protection; MJPEG/WS; SPA `/api/*` 404 isolation; real `PatrolEngine` E2E. |
| `tests/test_field_scripts.py` | Pi 5 Field Benchmark Scripts | `scripts/test_spot_recognition.py` (Guide 4 15-shot + 3-shot unknown evaluation, ORB vs ArUco recommendation, headless `--self-test` on `assets/markers/`), `scripts/run_30min_test.py` (5-stage false-alarm logger, Slide 10 Markdown table export, headless `--smoke-test`). |
| `tests/test_tools.py` | Dataset & Real-Photo Tools | `audit_dataset.py` (2-class pass, illegal class 2 failure, low-res portrait warning, MD5/dHash leak detection, Roboflow remap), `eval_real_photos.py` (integer-count report, error taxonomy, v1 vs v2 delta, failure card output, missing `.pt` clean exit), `benchmark_baseline_diff.py` (temp OpenCV folder benchmark). |

---

## 5. Dependency Injection & Mock Testing Patterns

- **In-Memory `scservo_sdk` Double (`tests/test_hardware.py`)**: Patch `PortHandler` and `sms_sts` with `_FakePortHandler` / `_FakeSmsSts` — never run fault-injection or EEPROM write tests against live motors.
- **`_SpyDetector` & `SyntheticCorridorCamera` (`tests/test_vision.py`)**: Inject a spy `BaseYoloDetector` to verify YOLO receives `warped_bgr`, and run integration checks across `A/B/C` + Guide 6 scenarios (`clear`, `metal_chair`, `cardboard_boxes`, `mixed_compare`, `unknown_item`, `occluded`, `dim_light`, `unknown_spot`).
- **FastAPI DI Stub vs Real `PatrolEngine` (`tests/test_server.py`)**: Use `FakePatrolEngine` for fast isolated route/validation/security tests, and `create_app(Settings(force_sim=True, data_dir=tmp))` for full lifespan E2E tests (including Freewheel torque interlock).
- **Injectable Predictor (`tests/test_tools.py`)**: Pass a deterministic `predictor` callable to `eval_real_photos.py` in unit tests so evaluation math and failure-card generation are tested cleanly without fabricating real `.pt` model accuracy.

---

## 6. Mandatory Ordered Verification Gates

1. **Gate 1 — Unified Python Suite**: `python -m unittest discover -s tests -v` -> 0 failures, 0 errors across all 5 suites.
2. **Gate 2 — Frontend Strict TypeCheck & Build**: `cd frontend && npx tsc -b --noEmit && npm run build` -> exit 0, `frontend/dist/` updated.
3. **Gate 3 — Script & Bilingual Hygiene**: Unix LF + `bash -n` on `scripts/*.sh`, PowerShell AST check on `scripts/run_sentinel.ps1`, zero leaked Chinese characters in `'en'` UI/CSV views.
4. **Gate 4 — Cold-Start Independent Review (`PASS` / `HOLD`)**: Fresh-context read-only reviewer confirms 0 P0/P1 findings across code, docs, UI, and pitch.
5. **Gate 5 — Live Browser QA**: Verify `http://127.0.0.1:18000` at `1440×900` (Light & Dark, `zh` & `en`, 0 console errors).
6. **Gate 6 — On-Site Real-Photo & Physical Pi 5 Hardware Gate (`T4`)**: Execute `tools/eval_real_photos.py`, `scripts/check_pi5_hardware.py --serial auto`, `scripts/test_spot_recognition.py`, and `scripts/run_30min_test.py`. Until executed on-site, explicitly mark `T4` as **Pending On-Site Execution**.
