# Tasks — Flammable Corridor Patrol V3 (`monster maker` 组)

## Disjoint Parallel Execution Lanes (Zero File Overlap)
- [x] Lane 1 (`pitch-writer`): `pitch/SLIDES_DRAFT_12PAGES.md`, `pitch/SCRIPT_4M45_AND_QA.md` (Guide 7 12-slide draft + 4m45s ZH/EN script + 18 Q&A cards) — completed in #130 (further honesty audit in `workflow-hardening-v3-1`)
- [x] Lane 2 (`hw-servo`): `pitch/OFFICIAL_FACT_CHECK.md` (official HK/Mainland casualty stat verification) + `scripts/generate_aruco_sheet.py` + printable `assets/markers/` (ArUco 0/1/2 + A4 sheet) — completed in #126
- [x] Lane 3 (`cv-vision`): `backend/vision/spot_matcher.py`, `backend/vision/hazard_scoring.py`, `backend/vision/yolo_detector.py`, `backend/vision/baseline_diff.py`, `backend/vision/__init__.py`, `tests/test_vision.py` — completed in #128 (`20/20` vision tests)
- [x] Lane 4 (`hw-camera`): `backend/hardware/camera_capture.py` (A/B/C spots with ArUco 0/1/2 landmarks + Guide 6 props) — completed in #131
- [x] Lane 5 (`patrol-core`): `backend/core/storage.py`, `backend/core/patrol_engine.py` (§5.2–5.7 full state machine, cleanup queue, repeat dumping, next-stop scheduler, state-change CSV) — completed in #132 (de-bloating refactor tracked in `workflow-hardening-v3-1`)
- [x] Lane 6 (`api-server`): `backend/config.py`, `backend/server/schemas.py`, `backend/server/app.py`, `backend/main.py`, `tests/test_server.py` — completed in #120 (`16/16` server tests)
- [x] Lane 7 (`ui-state`): `frontend/src/types/sentinel.ts`, `frontend/src/services/api.ts`, `frontend/src/services/demoSimulator.ts`, `frontend/src/hooks/useSentinel.ts` — completed in #122
- [x] Lane 8 (`ui-shell`): `frontend/src/App.tsx`, `frontend/src/components/TopBar.tsx`, `frontend/src/index.css`, `frontend/index.html` (Brand update + Web Audio chime + clean V3 props) — completed in #121
- [x] Lane 9 (`ui-viewport`): `frontend/src/components/VisionViewport.tsx`, `frontend/src/components/CorridorCanvas.tsx` (Spot recognition badge, Next-Stop chip, Guide 6 props & Hazard Score badges) — completed in #125
- [x] Lane 10 (`ui-gimbal`): `frontend/src/components/GimbalHud.tsx`, `frontend/src/components/CalibrationModal.tsx` (Spot Recognition ORB/ArUco + A/B/C repeat-dumping deck + collapsible STS3215 Gimbal Add-on) — completed in #123
- [x] Lane 11 (`ui-ops`): `frontend/src/components/OpsAnalytics.tsx`, `frontend/src/components/IncidentCard.tsx`, `frontend/src/components/WeeklyHotspotChart.tsx` (Unified Building Cleanup Priority Table + Formula Breakdown + Repeat-Dumping History + 4 §5.6 Actions) — completed in #124

## Ordered Gates (Phase 3 & Phase 4)
- [x] Gate 1: Full `unittest discover -s tests -v` (`58/58` OK in `19.13s` at #132; re-run required after `workflow-hardening-v3-1` edits)
- [x] Gate 2: `npx tsc -b --noEmit && npm run build` (`0` errors, Vite `6.4.6` in `4.42s` at #129; re-run required after `workflow-hardening-v3-1` edits)
- [ ] Gate 3: Cold-start `fresh-review-v3` independent `PASS`/`HOLD` audit (checking all Section 2 non-negotiable rules + `workflow-hardening-v3-1` deliverables!)
- [ ] Gate 4: Live server on `http://127.0.0.1:18000` + Browser QA verification + final `git init` commit + physical Raspberry Pi 5 + ESP32 + 2× STS3215 field verification (`T4 Pending`)
