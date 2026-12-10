# Contributing to HKU GEA Corridor Sentinel

This guide applies equally to **human contributors** and **AI coding agents** (Claude Code, Codex, Cursor, Gemini CLI, GitHub Copilot, Antigravity). Read [`AGENTS.md`](./AGENTS.md) first for the module map and non-negotiable architectural invariants, and [`docs/WORKFLOW.md`](./docs/WORKFLOW.md) for the multi-agent development & cold-start review playbook.

---

## 1. Core Engineering & Collaboration Rules

1. **Research Before Coding**: Check existing contracts, HKU GEA workshop hardware references (`sts3215_driver.py`, `pid_controller.py`), and [`docs/PROGRESS.md`](./docs/PROGRESS.md) (`## Codebase Patterns`) before proposing a new abstraction.
2. **Propose Non-Trivial Changes via OpenSpec**: Any cross-cutting feature (e.g., custom YOLO weights pipeline, new hardware sensor, multi-channel RTSP scaling, schema changes) starts with a short `proposal.md` + `tasks.md` under `openspec/changes/<change-id>/` (see [`openspec/README.md`](./openspec/README.md)).
3. **Disjoint Ownership & Minimal Diffs**: Keep each PR or parallel agent lane scoped to mutually exclusive files. Never leave dead fallback code, unused endpoints, or speculative shims behind.
4. **Honest Baseline & Verification-Tier Reporting (Mandatory)**:
   - Never mark a verification tier as passed unless you actually executed it and observed a green exit code.
   - Distinguish explicitly between **T1 Unit Tests**, **T2 Host E2E (Simulation)**, **T3 Live Browser QA**, and **T4 Physical Raspberry Pi 5 + ESP32 + STS3215 Hardware**.
   - If physical Pi 5 hardware was not attached during your session, report **T4 = `NOT RUN (Hardware Unavailable)`** — never imply physical bus validation occurred from simulated runs.
5. **Cold-Start Independent Review for High-Risk Changes**: Any change touching STS3215 EEPROM/servo safety, the 6 CV invariants, API security, or major UI refactors must pass an independent fresh-context (`PASS` / `HOLD`) review before release (see [`docs/WORKFLOW.md`](./docs/WORKFLOW.md) and [`docs/CRITIQUE_TEMPLATE.md`](./docs/CRITIQUE_TEMPLATE.md)).

---

## 2. Non-Negotiable Safety, Privacy & Provenance Boundaries

- **Double-Layer STS3215 EEPROM Guard (`confirm == "YES"`)**: Never bypass or weaken the exact uppercase `"YES"` confirmation check in both `backend/server/app.py` (`POST /api/gimbal/calibrate`) and `backend/hardware/sts3215_driver.py` (`calibrate_midpoint`). Never auto-retry an uncertain EEPROM write without verifying position first.
- **Mechanical Soft Limits & Graceful Fallback**: All servo moves/jogs stay inside `RLock`, clamp to configured soft limits (`yaw_min..yaw_max`, `pitch_min..pitch_max`), and fall back cleanly to Simulation Mode when hardware is absent.
- **Local-First Privacy Boundary**: Never upload corridor video frames, baseline references (`data/refs/`), alert snapshots (`data/alerts/`), negative-bank samples (`data/negatives/`), or logs (`data/logs/`) to any external cloud endpoint. Keep `/api/alerts/{filename}` path-traversal checks intact.
- **Honest `is_simulated` Provenance**: Any synthetic alert, demo scenario, or seeded weekly hotspot record MUST preserve `is_simulated: true` end-to-end and display an explicit simulated provenance badge in the UI.
- **Normalized Coordinates & Zero-Mixing i18n**: Keep all API/WebSocket `bbox` and `zone` coordinates strictly normalized `0.0..1.0`. Route 100% of frontend copy through `useLocale()` (`t(zh, en)` / `spotLabel()`) with zero leftover Chinese characters in `en` mode.

---

## 3. Ordered Host Verification Gates

Run these gates in order before opening a PR or reporting a milestone complete (see [`docs/TESTING.md`](./docs/TESTING.md) for environment notes):

### Gate 1 — Frontend Strict TypeCheck
```bash
cd frontend
npx tsc -b --noEmit
```

### Gate 2 — Backend Unified Unit & E2E Test Suite
```bash
# On Raspberry Pi / Linux (.venv active) or Windows Python 3.11 env with backend deps:
python3 -m unittest discover -s tests -v
```
*(Must pass 100% of `test_hardware.py`, `test_server.py`, and `test_vision.py`, including real `PatrolEngine` E2E, `confirm == "YES"` guard, path-traversal checks, and all 6 CV invariants.)*

### Gate 3 — Frontend Production Bundle (`frontend/dist`)
```bash
cd frontend
npm run build
```
*(Verifies zero TypeScript/Vite errors and refreshes `frontend/dist/` auto-mounted at `/` by FastAPI.)*

### Gate 4 — Live Browser Visual QA (Required for UI Changes)
- Launch backend in sim mode (`python3 -m backend.main --port 8000 --sim`) and verify in a real browser (`1440×900`):
  - Zero console / runtime JS errors.
  - Both **Studio Light** and **OLED Dark** themes render cleanly with zero clipping/overlap.
  - Both **`中文`** and **`EN`** locales pass zero-mixing check.
  - Interactive flows work: Mode switch, Scenario injection (`1–8`), Interactive ROI Zone Editor, Calibration sheet (`YES` guard), Torque toggle, Incident review, and Keynote Stage Mode (`P`).

### Gate 5 — Physical Raspberry Pi 5 Hardware Gate (When Hardware Attached)
```bash
source .venv/bin/activate
python3 scripts/check_pi5_hardware.py
```
*(Verifies Pi 5 board model, ESP32 serial auto-discovery, STS3215 IDs `1` & `2` ping/mode/V/°C/load, V4L2/MJPG camera FPS, and YOLO model availability.)*

---

## 4. Recording Progress & Releases

- Append notable verified milestones and newly discovered gotchas to [`docs/PROGRESS.md`](./docs/PROGRESS.md) (never rewrite historical entries; consolidate durable engineering patterns into `## Codebase Patterns` at the top and into [`AGENTS.md`](./AGENTS.md) if they become invariants).
- Tag major milestones with a concise, metrics-backed changelog under `docs/releases/vX.Y.Z.md` reporting exact test counts, bundle sizes, and honest verification tier status (`T1..T4`).
