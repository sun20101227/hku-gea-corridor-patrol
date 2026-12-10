# Proposal: Workflow Hardening, Pi 5 Field Benchmark Scripts & Honest Documentation (`v3.1`)

- **Change ID**: `workflow-hardening-v3-1`
- **Status**: `In Progress`
- **Owner(s)**: Disjoint parallel lanes (`hw-camera`, `cv-vision`, `patrol-core`, `pitch-writer`, `api-server`, `ui-shell`) + cold-start Phase 3 reviewer
- **Hardware Scope**: Strictly official HKU GEA AI Workshop kit (**Raspberry Pi 5 + ESP32 Servo Driver + 2× Feetech/Waveshare STS3215 Serial Bus Servos + USB Camera**)
- **Target Verification Tiers**: `T1 Unit` · `T2 Host E2E` · `T3 Browser QA` · `T4 Physical Raspberry Pi 5 + ESP32 + STS3215 Hardware (Pending On-Site)`

---

## 1. Why (6 Harsh Critique Findings Addressed)

An external cold-start critique of the V3 repository surfaced six concrete engineering and honesty gaps to close before technical freeze (`16:30`) and slide freeze (`21:30`):

1. **Missing Dedicated Pi 5 Field Benchmark Scripts**: The repo had a 5-second hardware self-test (`scripts/check_pi5_hardware.py`), but lacked dedicated scripts for Guide 4's 15-shot spot recognition test (`A/B/C` × 5 + 3 unknown spots) and the 5-stage 30-minute field benchmark on Raspberry Pi 5 + ESP32/STS3215 + USB camera.
2. **Missing Real-Photo Dataset Audit & Evaluation Tools**: Host tests only exercised `MockYoloDetector` against synthetic frames (`SyntheticCorridorCamera`), which verifies pipeline integration — **not** model accuracy. The team needs standalone CLI tools to audit 2-class YOLO datasets (catching illegal classes, low-res thumbnails, and train/val duplicates), evaluate real `v1 -> v2` models on Group A (20 real indoor corridor photos) and Group B (20 venue props) using integer counts, and benchmark `BaselineDiffAnalyzer` on real corridor photos.
3. **Monolithic `backend/core/patrol_engine.py`**: `_run_inspection_step()` grew to ~500 lines with accumulated V1/V2/V3 branches and dead code, hurting readability and reviewability.
4. **Documentation & UI Drift + Overstated Language**: `README.md`, `AGENTS.md`, `docs/`, and parts of the frontend/pitch still carried legacy V2 single-item framing or promotional UI jargon, and risked letting readers confuse synthetic integration checks with real detection accuracy.
5. **Unchecked OpenSpec Tasks & Missing `.gitignore`**: `openspec/changes/flammable-patrol-v3/tasks.md` had unchecked tasks despite landed code, and the workspace lacked `.gitignore` prior to `git init`.
6. **Pitch Honesty & Section 2 Compliance Risk**: Slides and Q&A must strictly avoid forbidden references, single-item headline framing, code blocks, promotional phrasing, and fabricated metrics, while aligning 100% to official Raspberry Pi 5 + ESP32 + 2× STS3215 + USB Camera hardware.

---

## 2. What Changes (Disjoint Lanes)

- **Lane A (`hw-camera` — `scripts/`, `tests/test_field_scripts.py`)**: Lean field-testing scripts strictly for the official Raspberry Pi 5 + ESP32/STS3215 + USB Camera kit (`scripts/test_spot_recognition.py` <= 180 lines with optional `--use-gimbal` and `--self-test`, `scripts/run_30min_test.py` <= 180 lines with `--smoke-test` exporting Slide 10 Markdown tables) + `tests/test_field_scripts.py`.
- **Lane B (`cv-vision` — `tools/`, `tests/test_tools.py`)**: Real dataset & photo evaluation toolkit (`tools/audit_dataset.py`, `tools/eval_real_photos.py`, `tools/benchmark_baseline_diff.py`) + `tests/test_tools.py`.
- **Lane C1 (`patrol-core` — `backend/core/patrol_engine.py`)**: Decompose `_run_inspection_step()` into 5 single-responsibility helpers and remove dead V1/V2 branches while preserving 100% behavioral, API, and hardware safety parity.
- **Lane C2 (`pitch-writer` — `pitch/SLIDES_DRAFT_12PAGES.md`, `pitch/SCRIPT_4M45_AND_QA.md`)**: Honesty, zero-jargon, zero-code-block, official Raspberry Pi 5 + ESP32 + STS3215 hardware alignment, and Section 2 compliance audit + expanded judge Q&A defenses.
- **Lane C3 (`api-server` — `.gitignore`, `openspec/`, `README.md`, `AGENTS.md`, `docs/`)**: Create `.gitignore`, OpenSpec `workflow-hardening-v3-1`, update `flammable-patrol-v3/tasks.md`, rewrite `README.md` / `AGENTS.md` / `docs/{ROADMAP,TESTING,PROGRESS}.md` cleanly in grounded prose aligned to V3.1 + official Raspberry Pi 5 hardware, and author honest `docs/releases/v3.0.0.md`.
- **Lane C4 (`ui-shell` — `frontend/src/{i18n,components}`)**: Remove residual V2 single-item framing, non-official hardware references, and promotional terms; label simulation clearly as integration simulation (not model accuracy); verify `zh`/`en` zero-mixing and `tsc` + `vite build`.

---

## 3. Non-Goals

- Do **not** target or ship runners for non-official boards outside the HKU GEA Raspberry Pi 5 + ESP32 + 2× STS3215 + USB Camera kit.
- Do **not** fabricate or simulate real `v1 -> v2` model accuracy numbers or 30-minute physical hardware logs; keep explicit `[Pending]` / `[待填]` slots until trained `best.pt` weights and physical Pi 5 tests run on-site.
- Do **not** weaken any STS3215 hardware safety guard, CV alignment/overlap invariant, API path-traversal guard, or normalized `0..1` coordinate contract.
- Do **not** initialize git or commit before Phase 3 independent `PASS` review and Phase 4 host gates complete.

---

## 4. Invariant & Honest Verification Boundaries (`AGENTS.md` Section 3)

- [x] **Section 2 Team Lock**: Strict 2 classes (`0 易燃物` / `1 不易燃物`), no 3rd class, no single-item headline framing, size via polygon overlap ratio, exact §5.3 Hazard Score formula, history-driven round escalation + repeat-dumping next-stop scheduling.
- [x] **Official Hardware Safety**: Double-layer `confirm == "YES"` EEPROM guard, `RLock` soft mechanical limits, Freewheel torque interlock, Smart Manual Takeover, and graceful simulation fallback remain untouched.
- [x] **CV & API Security**: Joint BGR+gray warp before YOLO, explicit `MISALIGNED`/`UNKNOWN_SPOT`/`UNREADABLE`, 24 px mask erosion, normalized `0..1` coordinates, `/api/alerts/{filename}` traversal protection, and SPA `/api/*` 404 isolation remain untouched.
- [x] **Honest Verification Boundary**: All `tests/` runs with `MockYoloDetector` / `SyntheticCorridorCamera` are explicitly classified as **software integration tests (T1/T2)** — NEVER real model accuracy or physical Raspberry Pi 5 sign-off (`T4 Pending`).

---

## 5. Verification Plan

- **Gate 1 (Unified Python Suite)**: `python -m unittest discover -s tests -v` -> 100% pass across `test_hardware.py`, `test_vision.py`, `test_server.py`, `test_field_scripts.py`, and `test_tools.py`.
- **Gate 2 (Frontend Strict TS + Bundle)**: `cd frontend && npx tsc -b --noEmit && npm run build` -> exit 0.
- **Gate 3 (Cold-Start Independent Review)**: Fresh-context read-only reviewer verdict = `PASS` (0 P0/P1 findings across code, docs, UI, and pitch).
- **Gate 4 (Live Browser QA + Repository Init)**: Live check on `http://127.0.0.1:18000`, clean `git init` with `.gitignore` verified, and honest `T4 = PENDING ON-SITE` status recorded.
