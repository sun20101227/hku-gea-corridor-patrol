# Tasks — Flammable Corridor Patrol V3 (`monster maker` 组)

## Disjoint Parallel Execution Lanes (Zero File Overlap)
- [x] Lane 1 (`pitch-writer`): `pitch/SLIDES_DRAFT_12PAGES.md`, `pitch/SCRIPT_4M45_AND_QA.md` (Guide 7 12-slide draft + 4m45s ZH/EN script + 21 Q&A cards) — completed in #130, hardened in #147 & #170
- [x] Lane 2 (`hw-servo`): `pitch/OFFICIAL_FACT_CHECK.md` (official HK/Mainland casualty stat verification) + `scripts/generate_aruco_sheet.py` + printable `assets/markers/` (ArUco 0/1/2 + A4 sheet) — completed in #126, hardware P1 completed in #172
- [x] Lane 3 (`cv-vision`): `backend/vision/spot_matcher.py`, `backend/vision/hazard_scoring.py`, `backend/vision/yolo_detector.py`, `backend/vision/baseline_diff.py`, `backend/vision/__init__.py`, `tests/test_vision.py` — completed in #128 (`20/20` vision tests)
- [x] Lane 4 (`hw-camera`): `backend/hardware/camera_capture.py` (A/B/C spots with ArUco 0/1/2 landmarks + Guide 6 props) — completed in #131
- [x] Lane 5 (`patrol-core`): `backend/core/storage.py`, `backend/core/patrol_engine.py` (§5.2–5.7 full state machine, cleanup queue, repeat dumping, next-stop scheduler, state-change CSV) — completed in #132, refactored & P0-3/P0-4 fixed in #152 & #175
- [x] Lane 6 (`api-server`): `backend/config.py`, `backend/server/schemas.py`, `backend/server/app.py`, `backend/main.py`, `tests/test_server.py` — completed in #120 (`16/16` server tests)
- [x] Lane 7 (`ui-state`): `frontend/src/types/sentinel.ts`, `frontend/src/services/api.ts`, `frontend/src/services/demoSimulator.ts`, `frontend/src/hooks/useSentinel.ts` — completed in #122, `2.0×` dwell parity fixed in #169
- [x] Lane 8 (`ui-shell`): `frontend/src/App.tsx`, `frontend/src/components/TopBar.tsx`, `frontend/src/index.css`, `frontend/index.html` (Brand update + Web Audio chime + clean V3 props) — completed in #121, honesty audit completed in #139 & #144
- [x] Lane 9 (`ui-viewport`): `frontend/src/components/VisionViewport.tsx`, `frontend/src/components/CorridorCanvas.tsx` (Spot recognition badge, Next-Stop chip, Guide 6 props & Hazard Score badges) — completed in #125
- [x] Lane 10 (`ui-gimbal`): `frontend/src/components/GimbalHud.tsx`, `frontend/src/components/CalibrationModal.tsx` (Spot Recognition ORB/ArUco + A/B/C repeat-dumping deck + STS3215 Gimbal Control) — completed in #123, official hardware copy synced in #150
- [x] Lane 11 (`ui-ops`): `frontend/src/components/OpsAnalytics.tsx`, `frontend/src/components/IncidentCard.tsx`, `frontend/src/components/WeeklyHotspotChart.tsx` (Unified Building Cleanup Priority Table + Formula Breakdown + Repeat-Dumping History + 4 §5.6 Actions) — completed in #124

## Ordered Gates (Phase 3 & Phase 4)
- [x] Gate 1: Full `unittest discover -s tests -v` (**81/81 OK** in `35.42s` across hardware, vision, server, field scripts, and tools — verified by `fresh-review-v3` in #178)
- [x] Gate 2: `npx tsc -b --noEmit && npm run build` (`0` errors, Vite `6.4.6` in `4.58s`, `frontend/dist` refreshed at #173)
- [x] Gate 3: Cold-start `fresh-review-v3` independent `PASS`/`HOLD` audit (`docs/reviews/swarm-cold-critique-v3-1.md` Round 1 `HOLD` -> Round 2 **`FINAL VERDICT: PASS`**, `8.2/10`, 0 P0s, #178)
- [x] Gate 4a: Public GitHub repo (`https://github.com/sun20101227/hku-gea-corridor-patrol`), Release `v3.1.0-pi5`, and first real Raspberry Pi 5 (`Raspberry Pi 5 Model B Rev 1.1`) bench test PASS on USB camera (`20.2 FPS`), ARM64 YOLO (`296.7ms` / `3.37 FPS` @ `416px`), Pi 5 self-test (`15/15` + `3/3`), and live HTTP UI (`200`) (#179)
- [ ] Gate 4b (Remaining On-Site T4): Physical 12V STS3215 servo bus response (`comm=-6` pending 12V motor power/cable) + live `YES` calibration + trained 2-class `best.pt` evaluation on Group A/B real photos + physical 15-shot/30-min field runs
