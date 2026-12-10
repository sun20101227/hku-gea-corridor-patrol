# Tasks — Workflow Hardening, Pi 5 Field Benchmark Scripts & Honest Docs (`v3.1`)

> Check off items only after the corresponding command or review actually completes cleanly.

## Disjoint Parallel Implementation Lanes (Phase 2)
- [x] **Lane A (`hw-camera`)**: Created official Raspberry Pi 5 + ESP32/STS3215 + USB Camera field benchmark scripts (`scripts/test_spot_recognition.py` 176 LOC, `scripts/run_30min_test.py` 179 LOC), unified Pi 5 SD-safe `.venv -> ~/gimbal/.venv` reuse in `scripts/setup_pi.sh` & `scripts/run_sentinel.sh`, deleted stale bytecode, and passed `tests/test_field_scripts.py` (**11/11 OK**, #155, #176)
- [x] **Lane B (`cv-vision`)**: Created `tools/{audit_dataset.py,eval_real_photos.py,benchmark_baseline_diff.py}` (including P0-1 compound flammable/non-flammable class remap fix, Unicode Chinese path I/O, `--imgsz 416`, and unlabeled safe mode) and passed `tests/test_tools.py` (**10/10 OK**, #148, #174)
- [x] **Lane C1 (`patrol-core`)**: Decomposed `backend/core/patrol_engine.py` (`2,777 -> 1,917` lines; `_run_inspection_step` `508 -> 27` lines across 5 helpers), fixed P0-3 reference-vs-live coordinate alignment, P0-4 real `FrameStabilityGate` blocking, and P1 `_inspection_lock` + 5s `mark_cleared` grace (#152, #175)
- [x] **Lane C2 (`pitch-writer`)**: Audited & hardened `pitch/SLIDES_DRAFT_12PAGES.md` and `pitch/SCRIPT_4M45_AND_QA.md` (official Pi 5 + ESP32 + 2× STS3215 kit only, `B->B->A->C` & `2.0×` dwell parity, honest Q9 snapshot wording, Slide 6 Zhou et al. anchor, Slide 12 cleanup, 0 code blocks / 0 forbidden hits, #147, #170)
- [x] **Lane C3 (`api-server`)**: Created `.gitignore`, `openspec/changes/workflow-hardening-v3-1/{proposal.md,tasks.md}`, synced `flammable-patrol-v3/tasks.md`, `CLAUDE.md`, `README.md`, `AGENTS.md`, `docs/{ROADMAP,TESTING,PROGRESS}.md`, and `docs/releases/v3.0.0.md` strictly to official Pi 5 hardware & honest reporting (#151, #156, #179)
- [x] **Lane C4 (`ui-shell`, `ui-state`, `ui-gimbal`)**: Removed non-official hardware & promotional wording, clarified integration-sim provenance badges, aligned `demoSimulator.ts` repeat-dumping dwell to `2.0×`, and rebuilt `frontend/dist/` cleanly (#139, #144, #149, #150, #169, #173)
- [x] **Hardware P1 (`hw-servo`)**: Scrubbed stray docstrings, added 20 Hz `get_pose()` bus-cache throttle in `sts3215_driver.py`, added V3 2-class YOLO profile recognition in `scripts/check_pi5_hardware.py`, and passed `tests/test_hardware.py` (**24/24 OK**, #172)

## Phase 3 — Cold-Start Independent Final Review (`PASS` / `HOLD` Gate)
- [x] Fresh-context read-only reviewer (`fresh-review-v3`) audited all lanes across 2 rounds (`docs/reviews/swarm-cold-critique-v3-1.md`): Round 1 issued `HOLD` (5 P0s, 8 P1s), all fixed and re-verified in Round 2 -> **`FINAL VERDICT: PASS`** (`8.2/10`, **0 P0**, **81/81** tests OK, #178)

## Phase 4 — Ordered Host Gates, Git Release & First Pi 5 Bench Check
- [x] **Gate 1 (Unified Python Suite)**: `python -B -m unittest discover -s tests -v` -> **81/81 OK** in `35.42s` (`24` hardware, `20` vision, `16` server, `11` field scripts, `10` tools; #178)
- [x] **Gate 2 (Frontend TS + Build)**: `cd frontend && npx tsc -b --noEmit && npm run build` -> exit `0` (`dist/index.html` `2.74 kB`, CSS `75.47 kB`, main JS `505.70 kB`, #173)
- [x] **Gate 3 (Git Init & Public Release)**: Initialized repository with `.gitignore`, published `https://github.com/sun20101227/hku-gea-corridor-patrol` and Release `v3.1.0-pi5` (#179)
- [x] **Gate 4a — First Physical Raspberry Pi 5 Bench Run (`group2@HKUAI`, `Raspberry Pi 5 Model B Rev 1.1`, `aarch64`, Python `3.13.5`)**:
  - `.venv -> ~/gimbal/.venv` symlink reuse verified (`3.7 GB` free on `/`)
  - USB Camera `/dev/video0` (`Generic SIGMA-W420`): **PASS** (`V4L2+MJPG`, `640×480 @ 20.2 FPS`, `brightness=120.7`, `sharpness=123.2`)
  - Live Pi 5 ARM64 YOLO `~/gimbal/best.pt` (`[hku_workshop_helmet]`, `imgsz=416`): **PASS** (`avg=296.7ms`, `min=274.7ms`, `max=417.6ms`, `3.37 FPS`)
  - Pi 5 headless spot recognition self-test (`scripts/test_spot_recognition.py --self-test --mode auto`): **PASS** (`15/15` known + `3/3` unknown rejection)
  - Live FastAPI console (`backend.main` on Pi 5 port `8000`): **PASS** (`UI_HTTP=200`)
  - ESP32 Serial (`/dev/serial/by-id/usb-Silicon_Labs_CP2102...`, `115200`): port opened cleanly; Servo IDs `1` & `2` returned `comm=-6` (pending 12V motor power / servo bus cable)
- [ ] **T4 Remaining On-Site Execution (Pending Physical 12V Servo Power & Trained 2-Class `best.pt`)**:
  - Verify 12V STS3215 servo power & cable (`Detected: 1 2`, `ADDR_MODE=0`, live V/°C/load) and execute live `YES` midpoint calibration on Pi 5
  - Train 2-class `best.pt` (`0 易燃物 / 1 不易燃物`) and run `tools/eval_real_photos.py` on isolated Group A (20 real corridor photos) and Group B (20 venue props)
  - Execute live physical camera `scripts/test_spot_recognition.py` (`X/15`) and `scripts/run_30min_test.py` on Pi 5 and fill verified integer results into `pitch/SLIDES_DRAFT_12PAGES.md`
