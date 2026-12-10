# CLAUDE.md

See `@AGENTS.md` for the complete architecture map, module ownership lookup table, API contracts, and Raspberry Pi 5 hardware guide.

## Top 5 Non-Negotiable Rules

1. **Strict 2-Class Flammable Patrol & §5.3 Scoring (`monster maker` 组)**: Lock trained YOLO classes strictly to `0 易燃物` (`flammable`, coeff `2.0`) and `1 不易燃物` (`non_flammable`, coeff `0.2`), plus uncovered baseline diff `>5%` as `认不出` (`unknown`, coeff `1.0`, `needs_human=true`). Never add a 3rd class, never single out one item as the project headline, measure size strictly via polygon overlap %, preserve exact `hazard_score = flammable_coeff * occupancy_pct * location_coeff * round_coeff / 10.0` (`round_coeff`: `1.0 / 1.5 / 2.0`), audible alert when `rounds >= 2 and score > 6.0` **or** on an exit obstruction (any class covering `>= 15%` of an exit/stairwell spot's polygon — `location_coeff >= 3.0` — or `>= 30%` elsewhere, for `>= 2` counted rounds; the score only ranks cleanup order), rounds advance only on a real revisit `>= round_min_interval_sec` apart (never within one visit), and history-driven repeat-dumping scheduling that never visits a spot twice in a row (e.g. `B→A→B→C`). Control endpoints require the `admin` login; a real camera with no loadable model must never be shown as `live_hardware`.
2. **Official HKU GEA Hardware Only & STS3215 Safety (`backend/hardware/sts3215_driver.py`, `backend/core/patrol_engine.py`, `backend/server/app.py`)**: Target ONLY the official **Raspberry Pi 5 + ESP32 Servo Driver + 2× STS3215 Serial Bus Servos + USB Camera** kit. Preserve the exact register map (`ADDR_OFFSET=31`, `ADDR_MODE=33`, `ADDR_TORQUE=40 -> 128`, `ADDR_EEPROM_LOCK=55`, `ID 1/2`, `115200`, `0..4095`, center `2048`), soft limits, Freewheel torque interlock, Smart Manual Takeover, double-layer exact `confirm == "YES"` EEPROM guard, and graceful simulation fallback.
3. **CV Pipeline Integrity & Honest Verification Boundary (`backend/vision/`)**: Warp BOTH BGR and gray frames with the same ORB+RANSAC matrix and run YOLO strictly on `warped_bgr`; erode `valid_mask` by `24 px`; explicitly abstain as `MISALIGNED`, `UNKNOWN_SPOT`, or `UNREADABLE`; enforce polygon/foreground overlap gating (never 1-pixel `.any()`); keep `NO HELMET`/`HELMET DETECTED` partitioned from generic COCO `Person` during deduplication; NEVER report `MockYoloDetector` integration tests as real YOLO accuracy or physical Raspberry Pi 5 sign-off (`T4`).
4. **Normalized API Contract, Security & Zero-Mixing Bilingual UI (`backend/server/`, `frontend/src/i18n/index.tsx`)**: All `bbox`, `zone`, and `polygon` coordinates across REST and `/ws/telemetry` MUST remain normalized `0.0..1.0`. Preserve `/api/alerts/{filename}` path-traversal checks, SPA `/api/*` 404 isolation, honest `is_simulated` provenance tagging, clean light (`#F5F5F7`) / dark (`#000000`) studio styling with `tabular-nums`, and 100% `useLocale()` (`t(zh, en)` & `spotLabel()`) coverage with zero leftover Chinese characters in `en` mode.
5. **Single-Command Raspberry Pi 5 Deployment**: Keep `backend/server/app.py` auto-mounting `frontend/dist` at `/`, HDMI desktop auto-preview (`--open`/`--kiosk`/`--no-open`), `--serial auto`, and ARM/x86 `--imgsz` auto (`416` on ARM/Pi 5, `640` on x86) intact.

## Essential Verification Commands

```bash
# Unified Python test suite (hardware + vision + server + Pi 5 field scripts + real-photo tools)
python3 -m unittest discover -s tests -v

# Frontend strict TypeScript check + production bundle
cd frontend && npx tsc -b --noEmit && npm run build

# Run backend in integration simulation mode (auto-serves frontend/dist at http://localhost:8000)
python3 -m backend.main --port 8000 --sim

# Raspberry Pi 5 on-device hardware & field benchmarks
python3 scripts/check_pi5_hardware.py --serial auto
python3 scripts/test_spot_recognition.py --cam 0 --mode orb
python3 scripts/run_30min_test.py --cam 0 --model best.pt

# Real-photo dataset audit & model evaluation tools
python3 tools/audit_dataset.py --input Labeled_data.zip
python3 tools/eval_real_photos.py --model v1.pt --model-v2 v2.pt --images group_a_20/ --labels group_a_labels/ --out eval_out
python3 tools/benchmark_baseline_diff.py --ref ref.jpg --clear-dir clear/ --lighting-dir light/ --clutter-dir clutter/
```

## Governance & Workflow Map

- **Rules & Ordered Gates**: [`CONTRIBUTING.md`](./CONTRIBUTING.md) (safety boundaries, honest `T1–T4` tier reporting, Gates 1–5)
- **Multi-Agent Playbook & Review Gate**: [`docs/WORKFLOW.md`](./docs/WORKFLOW.md) & [`docs/CRITIQUE_TEMPLATE.md`](./docs/CRITIQUE_TEMPLATE.md) (cold-start harsh critique + independent `PASS`/`HOLD` final review; external cold-start Gate 3 reviewer output lives at `docs/reviews/claude-gate3.md` and is never overwritten by the swarm)
- **Roadmap, Testing & Patterns**: [`docs/ROADMAP.md`](./docs/ROADMAP.md), [`docs/TESTING.md`](./docs/TESTING.md), [`docs/PROGRESS.md`](./docs/PROGRESS.md) (read `## Codebase Patterns` first!), and [`docs/releases/v3.0.0.md`](./docs/releases/v3.0.0.md)
- **Change Proposals**: [`openspec/README.md`](./openspec/README.md), `openspec/changes/flammable-patrol-v3/`, `openspec/changes/workflow-hardening-v3-1/`, and `openspec/changes/_template/`
