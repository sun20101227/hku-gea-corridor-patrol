# Tasks — Workflow Hardening, Pi 5 Field Benchmark Scripts & Honest Docs (`v3.1`)

> Check off items only after the corresponding command or review actually completes cleanly. Do NOT check Phase 3/4 gates prematurely.

## Disjoint Parallel Implementation Lanes (Phase 2)
- [ ] **Lane A (`hw-camera`)**: Create official Raspberry Pi 5 + ESP32/STS3215 + USB Camera field benchmark scripts `scripts/test_spot_recognition.py` and `scripts/run_30min_test.py` + `tests/test_field_scripts.py`, and pass `unittest tests.test_field_scripts`
- [ ] **Lane B (`cv-vision`)**: Create `tools/{audit_dataset.py,eval_real_photos.py,benchmark_baseline_diff.py}` + `tests/test_tools.py` and pass `unittest tests.test_tools`
- [ ] **Lane C1 (`patrol-core`)**: Decompose `backend/core/patrol_engine.py` `_run_inspection_step()` into 5 clear helpers, purge dead V1/V2 branches, and keep `test_hardware.py` + `test_server.py` 100% green
- [ ] **Lane C2 (`pitch-writer`)**: Audit & harden `pitch/SLIDES_DRAFT_12PAGES.md` and `pitch/SCRIPT_4M45_AND_QA.md` (official Pi 5 + ESP32 + 2× STS3215 hardware only, 0 forbidden terms, 0 promotional jargon, 0 code blocks, honest integration-vs-accuracy framing, expanded judge Q&A)
- [x] **Lane C3 (`api-server`)**: Create `.gitignore`, `openspec/changes/workflow-hardening-v3-1/{proposal.md,tasks.md}`, update `openspec/changes/flammable-patrol-v3/tasks.md`, rewrite `README.md` / `AGENTS.md` / `docs/{ROADMAP,TESTING,PROGRESS}.md` honestly (official Pi 5 kit only), and author `docs/releases/v3.0.0.md`
- [x] **Lane C4 (`ui-shell`)**: Audit & clean `frontend/src/{i18n/index.tsx,components/{TopBar,VisionViewport,OpsAnalytics,WeeklyHotspotChart}.tsx}` (official Pi 5 kit only, zero single-item headline drift, zero promotional terms, clear integration-sim provenance, `zh`/`en` zero-mixing) + pass `tsc -b --noEmit && npm run build` (#139, #144)

## Phase 3 — Cold-Start Independent Final Review (`PASS` / `HOLD` Gate)
- [ ] Fresh-context read-only reviewer inspects Lanes A, B, C1–C4 against `proposal.md` and issues `FINAL VERDICT: PASS` (0 P0/P1)

## Phase 4 — Ordered Host Gates & Repository Handoff
- [ ] **Gate 1 (Unified Python Suite)**: `python -m unittest discover -s tests -v` -> 100% pass across all 5 test modules (`test_hardware`, `test_vision`, `test_server`, `test_field_scripts`, `test_tools`)
- [ ] **Gate 2 (Frontend TS + Build)**: `cd frontend && npx tsc -b --noEmit && npm run build` -> exit 0
- [ ] **Gate 3 (Live Browser QA)**: Verify live full-stack server (`127.0.0.1:18000`) in `zh` and `en`, Light and Dark, 0 JS console errors
- [ ] **Gate 4 (Git Init & Clean Working Tree)**: Run `git init`, verify `.gitignore` excludes runtime caches/data/weights/node_modules, and create initial clean commit
- [ ] **T4 On-Site Field Verification (Pending Hardware & Trained `best.pt`)**: Run `scripts/check_pi5_hardware.py --serial auto`, `scripts/test_spot_recognition.py`, `scripts/run_30min_test.py`, and `tools/eval_real_photos.py` on physical Raspberry Pi 5 + ESP32 + 2× STS3215 + USB Camera hardware
