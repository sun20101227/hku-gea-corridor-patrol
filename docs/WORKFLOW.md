# Corridor Sentinel — AI-Collaboration & Harsh-Critique Engineering Workflow

> Adapted from the battle-tested **Yachiyoclaw Multi-Agent Iteration Workflow** (Rounds 1–7) and tailored specifically to **HKU GEA Corridor Sentinel** (`Raspberry Pi 5 + ESP32 + 2× STS3215 + USB Camera + Ultralytics YOLO + FastAPI + React/TypeScript Apple HIG`).

This document defines the repeatable engineering lifecycle used by both **AI coding agents** (Claude Code, Codex, Cursor, Gemini CLI, Copilot, Antigravity) and **human HKU teammates** so every change ships with zero regressions, zero fake/dead code, and strict hardware safety.

---

## Core Operating Philosophy

1. **Read Before Writing ("Never Code Blind")**: Every session starts by reading [AGENTS.md](../AGENTS.md), the `## Codebase Patterns` section at the top of [docs/PROGRESS.md](./PROGRESS.md), and any relevant module contracts before touching a single line of code.
2. **Cold-Start Adversarial Verification**: Authors carry an invisible "confirmation filter" over their own code. Every major milestone undergoes **zero-context cold-start read-only critique** (Phase 1) and a **zero-context independent `PASS` / `HOLD` final review** (Phase 3).
3. **Disjoint Ownership Prevents Merge Chaos**: Parallel agents/teammates NEVER edit the same file simultaneously. Every lane owns an explicit, non-overlapping file list.
4. **Honest Evidence Over Optimistic Claims**: Every critique cites exact `file:line` proofs; every release cites measured test/build counts; unavailable physical hardware tiers (Raspberry Pi 5 + STS3215) are ALWAYS marked **`Pending On-Device Verification`**, never falsely marked passed.
5. **Purge Dead Code & Legacy Patches**: Never pile workarounds onto broken code. Remove unused CSS rules, dead shaders/branches, orphaned scripts, and stale mocks as part of the fix.

---

## The 5-Phase Execution Loop

```mermaid
flowchart LR
    P0["Phase 0: Research & Spec\n(AGENTS.md + PROGRESS.md + openspec/)"]
    P1["Phase 1: Cold-Start Critique\n(Code Freeze · 4 Read-Only Angles)"]
    P2["Phase 2: Disjoint Parallel Lanes\n(Implement + Purge Dead Code + Unit Tests)"]
    P3["Phase 3: Cold-Start Final Review\n(Independent PASS / HOLD Gate)"]
    P4["Phase 4: Ordered Gates 1-4\n(Backend -> Frontend -> Visual QA -> Pi 5)"]
    P5["Phase 5: Release & Handoff\n(docs/releases + PROGRESS.md + AGENTS.md)"]

    P0 --> P1 --> P2 --> P3
    P3 -- "HOLD (P0/P1 found)" --> P2
    P3 -- "FINAL VERDICT: PASS" --> P4
    P4 --> P5
```

---

### Phase 0 — Research, Benchmark & Spec Calibration

Before writing code for any non-trivial feature, visual redesign, or hardware protocol change:

1. **Load Project Memory**:
   - Read [AGENTS.md](../AGENTS.md) for non-negotiable invariants and the "Where to Edit What" map.
   - Read the top **`## Codebase Patterns`** section of [docs/PROGRESS.md](./PROGRESS.md) to avoid repeating solved pitfalls.
   - Check [docs/ROADMAP.md](./ROADMAP.md) and [docs/TESTING.md](./docs/TESTING.md) for current milestone targets and verification tiers.
2. **Check Official References & Skills First**:
   - Hardware / PID changes: verify against the official HKU GEA workshop kit constants (`SERVO_ID_YAW=1`, `SERVO_ID_PITCH=2`, `115200`, `ADDR_OFFSET=31`, `ADDR_MODE=33`, `ADDR_TORQUE=40`, `CALIBRATE_MIDDLE=128`, `ADDR_EEPROM_LOCK=55`, `reverse_x/y=True`).
   - UI / interaction changes: verify against Apple HIG Studio Light (`#F5F5F7`) & True Black OLED Dark (`#000000`) tokens and `frontend/src/i18n/index.tsx` zero-mixing bilingual rules.
3. **OpenSpec Proposal for Architectural Changes**:
   - For multi-module or schema-impacting changes (e.g., training/deploying custom e-bike `best.pt`, RTSP multi-channel scaling, new hardware sensors), copy [openspec/changes/_template/](../openspec/changes/_template/) into `openspec/changes/<slug>/` and agree on `proposal.md` + `tasks.md` **before** editing code.

---

### Phase 1 — Cold-Start Multi-Angle Read-Only Harsh Critique

Use this phase before major releases, pitch demos, or whenever subtle regressions are suspected.

#### Rules of Engagement
- **Hard Code Freeze**: Zero file edits, zero builds, zero test runs that mutate the working tree during critique.
- **Zero Inherited Context (`fork=None`)**: Spawn fresh cold-start read-only reviewers (or open a fresh agent session with zero conversation history). Never ask the author who just wrote the code to run the harsh critique.
- **Brutal Honesty**: Score 0–10 without sugarcoating. Explicitly hunt for zero-call dead code, placeholder mocks pretending to be real hardware features, silent exception swallowing, unlocalized strings, and broken contracts.

#### Corridor Sentinel's 4 Standard Critique Angles

| Critique Role | Scope & Audit Focus | Key Files |
|---|---|---|
| **`critic-apple-ux`** | Apple HIG Studio Light & OLED Dark visual craft, bilingual `中文 \| EN` zero-mixing (0 stray CJK in `en` mode, natural Chinese in `zh` mode), Stage Mode (`P`), ROI visual editor ergonomics, label/badge overlap, dead/fake UI controls | `frontend/src/index.css`, `frontend/src/i18n/index.tsx`, `frontend/src/App.tsx`, `frontend/src/components/*.tsx` |
| **`critic-pi5-hardware`** | Official HKU GEA STS3215 register protocol, double `confirm == "YES"` EEPROM guard, mechanical soft limits, `RLock` safety, `port="auto"` Pi 5 discovery (`/dev/serial/by-id/*`, `ttyUSB*`, `ttyACM*`), `ReadVolt`/`ReadTemper`/`ReadLoad` throttling, Torque ON/Freewheel, V4L2+MJPG USB camera fallback, `scripts/check_pi5_hardware.py` | `backend/hardware/*.py`, `scripts/check_pi5_hardware.py`, `scripts/setup_pi.sh`, `scripts/run_sentinel.sh` |
| **`critic-cv-pipeline`** | All 6 audited CV invariants (joint BGR+gray affine warp before YOLO, explicit `MISALIGNED`, 24 px valid-mask erosion, Retinex+Sobel+Lab shadow immunity, `overlap >= 0.15`, dual corridor + HKU workshop `NO HELMET`/`HELMET DETECTED` tracking), ARM `imgsz=416` CPU budget, 2-frame hysteresis + 1-frame transient `UNREADABLE` tolerance | `backend/vision/*.py`, `backend/core/patrol_engine.py`, `tests/test_vision.py` |
| **`critic-api-ops-security`** | Strict 1:1 REST/WS/TS schema parity, `0.0..1.0` coordinate normalization, `/api/alerts/{filename}` path-traversal protection, SPA `/api/*` & `/ws/*` 404 isolation, SQLite WAL + deduplicated CSV + negative-bank archival, honest `is_simulated` provenance end-to-end | `backend/config.py`, `backend/core/storage.py`, `backend/server/*.py`, `frontend/src/types/sentinel.ts`, `frontend/src/services/*.ts` |

#### Output & Decision Gate
- Consolidate all 4 angles into a single report following [docs/CRITIQUE_TEMPLATE.md](./CRITIQUE_TEMPLATE.md) (score table, P0 blockers, P1 high-impact items, P2 minor notes, Hardware-vs-Sim Reality Matrix, What Is Solid, and **Option A / B / C** fix scope).
- Present Options A / B / C for human/coordinator sign-off before lifting the code freeze.

---

### Phase 2 — Disjoint File-Ownership Parallel Implementation Lanes

Once the fix scope (e.g., Option A: all P0s + high-value P1s) is approved:

1. **Assign Mutually Exclusive File Lists**:
   - Split work along Corridor Sentinel's clean architectural boundaries so zero two lanes touch the same file:
     - Hardware Servo Lane (`backend/hardware/sts3215_driver.py`, `pid_controller.py`, `tests/test_hardware.py`)
     - Camera & Pi Scripts Lane (`backend/hardware/camera_capture.py`, `scripts/*`)
     - CV Pipeline Lane (`backend/vision/*`, `tests/test_vision.py`)
     - Patrol & Storage Lane (`backend/core/*`)
     - API & Config Lane (`backend/config.py`, `backend/main.py`, `backend/server/*`, `tests/test_server.py`)
     - Frontend Lanes (`i18n/types/services/hooks`, `App/TopBar/index.css`, `VisionViewport/CorridorCanvas`, `GimbalHud/CalibrationModal`, `OpsAnalytics/IncidentCard/WeeklyHotspotChart`)
2. **Per-Lane Definition of Done**:
   - Deep-read every target file and cross-layer contract before editing.
   - Implement the root-cause fix (not a surface band-aid) and purge dead/legacy patch code.
   - Add or update targeted regression tests proving the bug is fixed.
   - Run the smallest relevant local check (unit test or `tsc --noEmit`) and confirm green before reporting `[done]` with exact results.

---

### Phase 3 — Cold-Start Independent Final Review (`PASS` / `HOLD` Gate)

Never jump straight from parallel edits to a demo or release tag.

1. Spawn a **brand-new cold-start read-only reviewer** (`fresh-review-rN`, `fork=None`) that did **not** author code in Phase 2.
2. Audit all modified files across the 4 axes (Hardware Safety, CV Invariants, Bilingual Apple HIG Integrity, API/Security/Provenance).
3. Reviewer MUST return one of two explicit verdicts:
   - **`FINAL VERDICT: PASS`** — Zero P0 and zero P1 issues remain (P2 non-blocking observations may be listed for backlog). Proceed to Phase 4.
   - **`FINAL VERDICT: HOLD`** — Lists every P0/P1 blocker with exact `file:line`. Each blocker bounces back to its owning Phase 2 lane for root-cause fix + regression test, then `fresh-review-rN` re-verifies every item until **`FINAL VERDICT: PASS`** is issued.

---

### Phase 4 — Ordered Verification Gates (`Gate 1 → Gate 4`)

Run the full ordered verification matrix after `FINAL VERDICT: PASS`. Never skip a gate silently; record exact numbers. See [docs/TESTING.md](./TESTING.md) for environment details.

| Gate | Command / Check | Pass Criteria |
|---|---|---|
| **Gate 1 — Backend Unit & E2E** | `python -m unittest discover -s tests -v` | 100% pass across `test_hardware.py`, `test_vision.py`, `test_server.py` (0 failures, 0 errors), incl. real `PatrolEngine` E2E, MJPEG stream, WS `/ws/telemetry`, `confirm == "YES"` guard, `/api/gimbal/torque`, path-traversal guard |
| **Gate 2 — Frontend TypeCheck & Build** | `cd frontend && npx tsc -b --noEmit && npm run build` | Exit 0 on strict TS check & Vite bundle; 0 circular-chunk / build errors; fresh `frontend/dist/index.html` generated for FastAPI auto-mount |
| **Gate 3 — Live Browser Visual & Bilingual QA** | Launch `python -m backend.main --port 8000 --sim` and inspect `http://localhost:8000` | 0 JS console/page errors; verify `中文` & `EN` zero-mixing, Studio Light & OLED Dark readability, Keynote Stage Mode (`P`), Calibration modal `YES` guard, Interactive ROI Editor, Torque switch, and zero overlapping pills/labels |
| **Gate 4 — Physical Raspberry Pi 5 Hardware Matrix** | On Pi 5: `./scripts/setup_pi.sh` → `python3 scripts/check_pi5_hardware.py` → live midpoint calibration (`YES`) → 30-min structured patrol | Servo IDs `1` & `2` ping OK, `ADDR_MODE=0`, 12V rail healthy, V4L2+MJPG live FPS stable, `NO HELMET`/e-bike latency logged. **If no physical Pi 5 is attached, record explicitly as `Pending On-Device Verification` — NEVER mark Gate 4 passed!** |

---

### Phase 5 — Proactive Reporting, Release Notes & Pattern Consolidation

1. **Proactive Milestone Reporting**: Report status concisely at every phase boundary (Critique Ready → Parallel Lanes Progress → Final Review `PASS`/`HOLD` → Gates 1–4 Results → Release Complete).
2. **Metrics-Backed Release Notes**: Record each milestone in `docs/releases/vX.Y.Z.md` with measured test counts, bundle sizes, key fixes, and an explicit hardware-verification status line.
3. **Append-Only Progress & Pattern Consolidation**:
   - Append a dated iteration block to [docs/PROGRESS.md](./PROGRESS.md) (never erase prior history) summarizing what shipped, files changed, verified gate metrics, and learnings.
   - Promote genuinely reusable cross-session discoveries (e.g., new gotchas, hardware quirks, schema sync rules) into **`## Codebase Patterns`** at the top of [docs/PROGRESS.md](./docs/PROGRESS.md) and, when architectural, into [AGENTS.md](../AGENTS.md).
4. **Clean Working Tree**: Verify no scratch scripts, stray logs, temporary databases, or credentials enter git history.

---

## Quick Checklist for External AI Agents Picking Up a Task

- [ ] Read [AGENTS.md](../AGENTS.md) and `## Codebase Patterns` in [docs/PROGRESS.md](./docs/PROGRESS.md)
- [ ] Confirm file ownership / non-overlapping scope (and check [openspec/](../openspec/) if architectural)
- [ ] Preserve all non-negotiable hardware (`confirm == "YES"`, soft limits), CV (6 invariants), API (`0..1` normalized coords, `is_simulated`), and i18n (`t(zh, en)`, `spotLabel()`) rules
- [ ] Add/update regression tests and run Gates 1–2 (plus Gate 3 for UI changes, Gate 4 when on Pi 5)
- [ ] Append verified results & learnings to [docs/PROGRESS.md](./docs/PROGRESS.md)
