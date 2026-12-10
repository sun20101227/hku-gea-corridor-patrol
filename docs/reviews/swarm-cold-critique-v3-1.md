# 楼道易燃物巡检 (`v3.1`) — Cold-Start Multi-Angle Harsh Critique Report (`fresh-review-v3`)

> [!CAUTION]
> **CODE FREEZE & ZERO-CONTEXT AUDIT**: This report is produced by a **cold-start (`fork=None`), strictly read-only reviewer (`fresh-review-v3`)** auditing the workspace snapshot at `c:\Users\ronfu\Desktop\hku gea` with zero inherited author context. **Zero existing repository files were modified** during this audit (`docs/reviews/claude-gate3.md` untouched). All tests (`python -B -m unittest discover -s tests -v`: `72/72 OK` in `31.64s`, `npx tsc -b --noEmit`: `exit 0`) and bug reproductions were executed strictly read-only. Do not lift the freeze until the coordinator/user signs off on an execution scope (Option A / B / C).

- **Target Snapshot**: `v3.1` working tree (**uninitialized — no `.git` repository**)
- **Audit Date (UTC)**: `2026-12-10`
- **Hardware Under Test**: `Host Simulation & Static/Dynamic Code Audit Only (T1–T2)` · **Physical Raspberry Pi 5 + ESP32 + 2× STS3215 + Trained `best.pt` (`T4`): NOT RUN / PENDING ON-SITE**
- **Reviewer**: `fresh-review-v3` (Zero-Context Cold-Start Harsh Critic)
- **FINAL VERDICT**: **`HOLD`** (**5 P0 Blockers** — 3 empirically reproduced — and **8 P1 High-Impact Findings**)

---

## 1. Brutal 6-Dimension Scorecard (0–10, No Sugarcoating)

| # | Audit Dimension | Score (0–10) | One-Line Brutal Verdict |
|---|---|---:|---|
| **(a)** | **Real-World Readiness vs Simulator Illusion** | **3.5 / 10** | Honest disclaimers improved, yet `best.pt = 0`, real photos evaluated `= 0`, `T4 = Pending`, and zero-shift simulation hid a fatal **coordinate-frame double-shift false negative** (`10.90% -> 1.57%`) plus a dead `FrameStabilityGate`. |
| **(b)** | **Bloat & Maintainability** | **4.0 / 10** | **38,645 LOC** (11 files > 1,000 LOC: `camera_capture.py` 2,698, `GimbalHud.tsx` 2,613, `CorridorCanvas.tsx` 2,118, `patrol_engine.py` 1,917) with >50% spent on synthetic rendering/demo plumbing, concurrent `advance_round()` race, private-lock reach-in, and 15 unused Pydantic response schemas. |
| **(c)** | **Official Hardware Purity & Safety** | **7.0 / 10** | STS3215 register invariants (`31/33/40/55`), double `confirm == "YES"` EEPROM guard, soft limits, and Freewheel interlock are genuinely solid; docked for uncached ~100 pkt/s `get_pose()` serial bus contention, stray `Orange Pi` strings in 4 active files, stale `test_opi5_runner.cpython-311.pyc`, and `.venv` path mismatch (`setup_pi.sh` vs `README.md`). |
| **(d)** | **Pi 5 Field Scripts & Eval Tools Audit** | **3.5 / 10** | Host tests pass on Windows GUI OpenCV (`5.0.0.93`), hiding guaranteed **Frame-1 crashes** on Pi 5 (`requirements.txt` installs `opencv-python-headless`), broken `cv2.waitKey()` (no `imshow`), frame-rate round inflation breaking Stage 3 passerby test, and a **P0 data-corruption bug** in `audit_dataset.py` remapping `e-bike`/`plastic_bottle`/`gas_can` to `1 不易燃物`! |
| **(e)** | **Pitch & HKU Judge Kill-Shots** | **6.0 / 10** | Strong Section 2 discipline, zero code blocks, primary-source LFB GN84 / MEM Decree 5 audit, and candid limitation; undermined by 100% empty `[待填]` empirical tables (Slides 5/9/10), **direct code-vs-pitch contradictions** (`B→A→C→B` vs `B→B→A→C`, Q9 cropped `>1`-round snapshots vs full-frame Round-1 saves), unresolved HKFSD `8,050` citation TODO, and leaked Google Doc edit URL. |
| **(f)** | **Workflow & Git Hygiene** | **5.0 / 10** | `.gitignore` added and `72/72` Python tests + `tsc` green, but `git init` is still missing, `workflow-hardening-v3-1/tasks.md` leaves 4 completed lanes unchecked (`[ ]`), stale runtime clutter (`4.12 MB` WAL, old 9-col `events.csv`, legacy `F3-*.png`, deleted-test `.pyc`) remains on disk, and 15 governance docs / 38.6k LOC wrap zero trained weights. |
| — | **OVERALL SCORE** | **4.8 / 10** | **HOLD — Do NOT freeze or take on-site to Raspberry Pi 5 before clearing P0-1 through P0-5.** |

---

## 2. P0 Blockers (Must Fix Before Freeze / On-Site Pi 5 Execution)

> Every P0 finding below includes exact `file:line` references, observable (and where applicable empirically reproduced) failure modes, and minimal root-cause fixes.

### P0-1 · Data Corruption: `tools/audit_dataset.py` Silently Remaps Flammable Items (`e-bike`, `plastic_bottle`, `gas_can`, `trash_can`) to Class `1` (`不易燃物`)
- **Location**: [`tools/audit_dataset.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/tools/audit_dataset.py#L13-L24) & [`tools/audit_dataset.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/tools/audit_dataset.py#L63-L67)
- **Root Cause**: `_map_class_name()` tests substring inclusion against `NON_FLAMMABLE_KEYS` (which contains generic substrings `"bike"`, `"bottle"`, `"can"`, `"cart"`) **before** checking `FLAMMABLE_KEYS` (`"ebike"`, `"e_bike"`, `"plastic"`, `"trash"`, `"garbage"`, `"gas"`). Because `"bike" in "e_bike"`, `"can" in "gas_can"`, and `"bottle" in "plastic_bottle"` are all `True`, line 65 short-circuits and returns `1` (`不易燃物`) before line 66 ever runs.
- **Empirically Reproduced Output**:
  - `ebike -> 1`, `e-bike -> 1`, `e_bike -> 1`, `electric_bike -> 1`, `motorbike -> 1`, `plastic_bottle -> 1`, `trash_can -> 1`, `garbage_can -> 1`, `gas_can -> 1`, `wood_cart -> 1` (all wrongly labeled Non-Flammable!).
- **Real-World Impact**: Running `--remap-roboflow` on public corridor/waste datasets during today's workshop will silently invert Class `0` vs Class `1` labels and poison the 2-class `best.pt` model.
- **Concrete Fix**:
  1. Check explicit negation tokens first (`non_flammable`, `nonflammable`, `not_flammable`, `不易燃`, `不燃`), then check `FLAMMABLE_KEYS` (including compound terms like `e_bike`, `ebike`, `motorbike`, `plastic_bottle`, `trash_can`, `gas_can`, `wood_cart`), and use token-level matching (split on `_`) instead of raw substring checks for short tokens (`bike`, `can`, `bottle`, `cart`).
  2. Add a regression test in `tests/test_tools.py` asserting `_map_class_name()` maps `e-bike`, `ebike`, `motorbike`, `plastic_bottle`, `trash_can`, `gas_can` -> `0`, and `bicycle`, `glass_bottle`, `metal_can`, `metal_cart` -> `1`.

### P0-2 · Guaranteed Frame-1 Crash on Pi 5 + Dead Key Controls + Stage-3 False-Alarm Loop in Field Benchmark Scripts
- **Location**:
  - [`backend/requirements.txt`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/requirements.txt#L15) (`opencv-python-headless>=4.10.0`)
  - [`scripts/test_spot_recognition.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/scripts/test_spot_recognition.py#L124-L136) & [`L150-L153`](file:///c:/Users/ronfu/Desktop/hku%20gea/scripts/test_spot_recognition.py#L150-L153)
  - [`scripts/run_30min_test.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/scripts/run_30min_test.py#L70) & [`L124-L158`](file:///c:/Users/ronfu/Desktop/hku%20gea/scripts/run_30min_test.py#L124-L158)
- **Root Cause**:
  1. **Headless OpenCV Crash**: `scripts/setup_pi.sh` installs `backend/requirements.txt`, which installs **`opencv-python-headless`**. Both `test_spot_recognition.py:126-127, 135` (`cv2.imshow`, `cv2.waitKey`, `cv2.destroyAllWindows`) and `run_30min_test.py:146, 156` (`cv2.waitKey`, `cv2.destroyAllWindows`) call OpenCV HighGUI unconditionally — crashing immediately on Frame 1 on a freshly provisioned Pi 5 (tests passed on Windows only because Windows has GUI `opencv-python 5.0.0.93`).
  2. **Dead Controls & Lost Report in `run_30min_test.py`**: Even with GUI OpenCV, `run_30min_test.py:146` calls `cv2.waitKey(100)` with **no `cv2.imshow()` window**, so `waitKey` always returns `-1` (verified live) — making `"按 s 跳下一阶段 / q 退出"` (`line 138`) completely dead. Pressing `q` (if it ever worked) returns early at line 148 **without writing the partial Slide 10 report**.
  3. **Frame-Rate Round Inflation & Broken Stage-3 Passerby Test**: `run_30min_test.py:139-145` calls `evaluate_sample()` -> `tracker.update_spot()` on every ~100 ms frame. Because `CrossRoundTracker.update_spot()` (`hazard_scoring.py:373`) increments `rounds_present` on every call, any object hits `rounds_present >= 2` in **0.2 seconds** (instead of 2 patrol rounds!). Worse, `run_30min_test.py:124` sets `people_model_path=None`, so in Stage 3 (`10-15 min passerby`), a pedestrian is not masked as `person`, registers as uncovered diff `unknown`, reaches `rounds_present = 2` within 0.2s, triggers `sound_alert = True` (score > 6.0 at Spot A), and triggers spurious Stage-3 false alarms!
  4. **Empty Refs Trap in `test_spot_recognition.py:151`**: `if len(refs) < 3 and args.mode != "aruco"` lets `--mode aruco` run with `refs = {}`, guaranteeing **`0/15`** because `SpotMatcher.match()` (`spot_matcher.py:612`) immediately returns `UNKNOWN_SPOT` when `references` is empty.
- **Concrete Fix**:
  1. Remove mandatory `cv2.imshow`/`cv2.waitKey`/`cv2.destroyAllWindows` from both scripts: use terminal prompts (`input()` in `test_spot_recognition.py` for SPACE/Enter capture; non-blocking `select`/`termios` + `Ctrl-C` handling + periodic terminal status prints in `run_30min_test.py`, with `--gui` strictly opt-in and guarded against `cv2.error`).
  2. In `run_30min_test.py`: write the Markdown report in `finally` even on early exit; advance `CrossRoundTracker` rounds at a realistic round interval (or preserve in-visit rounds like `PatrolEngine` and expose explicit `--round-interval`), allow `--people-model yolo11n.pt` (optional) so passersby are masked during Stage 3, and pass `imgsz` (`416` on ARM).
  3. In `test_spot_recognition.py`: require all 3 refs (or synthesize stub ArUco `SpotRef` entries with `DEFAULT_POLYGON` when `--mode aruco` is run without saved reference photos), and verify headless execution under a mocked `cv2.imshow`/`cv2.waitKey` raising `cv2.error`.

### P0-3 · Computer Vision False Negative: Coordinate-Frame Double-Shift Between `warped_polygon` (Live Space) and `warped_bgr` Detections/Diff (Reference Space)
- **Location**:
  - [`backend/core/patrol_engine.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/core/patrol_engine.py#L849-L851) & [`L884-L908`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/core/patrol_engine.py#L884-L908)
  - [`scripts/run_30min_test.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/scripts/run_30min_test.py#L64-L70)
  - Cross-ref: [`backend/vision/spot_matcher.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/vision/spot_matcher.py#L374-L390) (`H: ref -> live`) vs [`backend/vision/baseline_diff.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/vision/baseline_diff.py#L297-L335) (`warped_bgr: live -> ref`)
- **Root Cause**: `SpotMatcher.match()` projects `ref.polygon` forward into **live-frame coordinates** (`warped_polygon`). Immediately afterward, `BaselineDiffAnalyzer.analyze(..., enable_align=True)` warps `frame` **backward into reference-frame coordinates** (`warped_bgr`) before running baseline diff and YOLO. `patrol_engine.py:907` (and `run_30min_test.py:70`) then intersects **reference-space** `dets` and `eff_diff` against **live-space** `warped_polygon` — applying camera translation in the opposite direction!
- **Empirically Reproduced Output**:
  - Live frame shifted `+70 px` (~11% width, well inside the 15% alignment limit) -> `SpotMatcher` matched ORB (`456 pts`, `ok=True`), shifting `warped_polygon` right to `x=[0.289, 0.929]`.
  - A flammable box at the left edge of the corridor safety zone (`ref-space bbox (0.14, 0.50, 0.28, 0.80)`):
    - Overlap vs **`ref.polygon` (correct ref space)**: **`10.90%`** (`hazard_score = 6.54`, DETECTED)
    - Overlap vs **`warped_polygon` (buggy live space)**: **`1.57%`** (< `3.0%` `min_occ_pct` -> **SILENTLY DROPPED AS `CLEAR`!**)
- **Real-World Impact**: Hidden completely in zero-shift simulation, but on any hand-placed stand or slightly shifted gimbal (`5–14%` shift), real flammable clutter near the edge of the safety zone gets under-scored or silently dropped as `CLEAR`!
- **Concrete Fix**: When `enable_align=True` (so `raw.detections` and `raw.diff_mask` are already in `ref_bgr` coordinate space), pass **`[(float(x), float(y)) for x, y in matched.polygon]`** into `tracker.update_spot()`. Use `match_res.warped_polygon` ONLY when `enable_align=False` (unwarped live space) or when drawing overlays on the live frame. Add a shifted-camera (`+70 px`) end-to-end regression test in `tests/test_vision.py` and `tests/test_server.py`.

### P0-4 · Broken CV Invariant: `FrameStabilityGate` Is Computed for Telemetry Display Only and Never Gates Spot Matching / Inspection
- **Location**: [`backend/core/patrol_engine.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/core/patrol_engine.py#L785-L787) & [`L801-L851`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/core/patrol_engine.py#L801-L851)
- **Root Cause**: `_acquire_frame_and_settle_guard()` computes `frame_stable = bool(self.stability_gate.is_stable) or bool(force_new_round)`, and `_resolve_spot_and_quality_gate()` only stores it into `spot_match["stable"]` without ever returning early when `not frame_stable`.
- **Real-World Impact**: While carrying/adjusting the camera or right after a bump, blurry/moving transitional frames still execute `SpotMatcher`, `BaselineDiffAnalyzer`, YOLO, `CrossRoundTracker`, SQLite alerts, and CSV writes — emitting spurious `UNKNOWN_SPOT` / `MISALIGNED` alerts and violating `AGENTS.md` §1.4 & Slide 3/5 ("画面静止约 1 秒后匹配参考图").
- **Concrete Fix**: In `_resolve_spot_and_quality_gate()` (or Stage 1), when `not frame_stable and not force_new_round`, update only `self._spot_match["stable"] = False` and return `None` without mutating `CrossRoundTracker` or logging alerts/snapshots. Add a regression test verifying unstable frames are skipped.

### P0-5 · Pitch Integrity & Code-vs-Slide Contradictions (Schedule Mismatch, Q9 Privacy Claim vs Code, Unresolved HKFSD Citation)
- **Location**:
  - [`pitch/SLIDES_DRAFT_12PAGES.md`](file:///c:/Users/ronfu/Desktop/hku%20gea/pitch/SLIDES_DRAFT_12PAGES.md#L62), [`L255`](file:///c:/Users/ronfu/Desktop/hku%20gea/pitch/SLIDES_DRAFT_12PAGES.md#L255), [`L272`](file:///c:/Users/ronfu/Desktop/hku%20gea/pitch/SLIDES_DRAFT_12PAGES.md#L272), [`L441`](file:///c:/Users/ronfu/Desktop/hku%20gea/pitch/SLIDES_DRAFT_12PAGES.md#L441), [`L453`](file:///c:/Users/ronfu/Desktop/hku%20gea/pitch/SLIDES_DRAFT_12PAGES.md#L453)
  - [`pitch/SCRIPT_4M45_AND_QA.md`](file:///c:/Users/ronfu/Desktop/hku%20gea/pitch/SCRIPT_4M45_AND_QA.md#L271)
  - [`pitch/OFFICIAL_FACT_CHECK.md`](file:///c:/Users/ronfu/Desktop/hku%20gea/pitch/OFFICIAL_FACT_CHECK.md#L38-L39)
  - vs [`backend/core/patrol_engine.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/core/patrol_engine.py#L493), [`L982-L986`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/core/patrol_engine.py#L982-L986), [`L1079-L1093`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/core/patrol_engine.py#L1079-L1093) & [`frontend/src/services/demoSimulator.ts`](file:///c:/Users/ronfu/Desktop/hku%20gea/frontend/src/services/demoSimulator.ts#L1006), [`L1739-L1744`](file:///c:/Users/ronfu/Desktop/hku%20gea/frontend/src/services/demoSimulator.ts#L1739-L1744)
- **Root Cause**:
  1. **Schedule Contradiction**: Slide 7 promises `"A→B→C 自动调为 B→A→C→B"`, whereas BOTH `patrol_engine.py:493` and `demoSimulator.ts:1739-1744` build **`["B", "B", "A", "C"]`** (staring at `B` twice consecutively with zero revisit interleaving, and displaying `"下一站：B"` while already at Spot `B`!). Meanwhile `demoSimulator.ts:1006` multiplies dwell by `1.5×` instead of `2.0×`.
  2. **Q9 Privacy Claim Contradicts Code**: `SCRIPT_4M45_AND_QA.md:271` claims *"只针对‘静止超过一轮以上’的违章堆物留存裁剪快照"* (cropped snapshots only for `> 1 round`), whereas `patrol_engine.py:982-986` saves **full-frame `640×480`** snapshots on **Round 1**, and `L1079-L1093` also saves full-frame snapshots on `UNREADABLE` / `MISALIGNED` / `UNKNOWN_SPOT`.
  3. **Unverified HKFSD Scope & Leaked Internal URL**: `OFFICIAL_FACT_CHECK.md:38-39` flags that `8,050 / 3,673 / 16,640` did not appear in public summaries (which show `17,775` all-category FHANs) and must cite an exact primary sub-table URL. Slide 12 (`line 441`) still has an unfinished TODO (`定稿时请附上...`) with homepage-only URLs, and line 453 leaks a private Google Docs `/edit` URL directly onto a judge slide.
- **Concrete Fix**:
  1. Fix `_rebuild_patrol_schedule_locked()` (`patrol_engine.py:493`) and `recomputeScheduleAndNextSpot()` (`demoSimulator.ts:1738-1755`) to interleave the second visit as **`[repeat_spots..., normal_spots..., repeat_spots...]`** (yielding exact **`B → A → C → B`** matching Slide 7, and never showing `"下一站：B"` while already standing on `B`), and align `demoSimulator.ts:1006` dwell multiplier to `2.0`.
  2. Either align `patrol_engine.py` snapshot policy to Q9 (save cropped bbox/zone snapshots only when `rounds_present >= 2`, or blur passersby) OR update Q9 honestly to match the exact local snapshot behavior.
  3. Replace Slide 2's unverified `8,050/3,673/16,640` with the verified HKFSD 2024 Year-End Review figures already documented in `OFFICIAL_FACT_CHECK.md:33` (`17,775` total FHANs; `8,661` FHANs in the ~1,000 old-building campaign where over half involved smoke-stop doors / blocked escape routes) unless the exact primary source URL for `8,050` is attached, and remove the Google Docs `/edit` URL from Slide 12 (`line 453`).

---

## 3. P1 High-Impact Issues (Strongly Recommended Before Freeze)

| Dimension | P1 Issue Summary | Evidence (`file:line`) | Recommended Fix |
|---|---|---|---|
| **Patrol Core Concurrency** | `advance_round()` invokes `_run_inspection_step(force_new_round=True)` on the FastAPI worker thread with **no inspection mutex**, racing against `_analysis_loop`; `_preserve_in_visit_rounds()` reaches into private `self.tracker._active` under `self.tracker._lock` while holding `self._lock`; `_cleanup_snapshots` is mutated unlocked & unbounded; clicking `mark_cleared` while box is still in frame triggers a false `redump_count += 1` 1 second later! | [`patrol_engine.py:945-946`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/core/patrol_engine.py#L945-L946), [`L956-L961`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/core/patrol_engine.py#L956-L961), [`L986`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/core/patrol_engine.py#L986), [`L1262`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/core/patrol_engine.py#L1262), [`L1309-L1315`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/core/patrol_engine.py#L1309-L1315) | Add a dedicated `self._inspection_lock` around `_run_inspection_step()`; add a public `CrossRoundTracker.update_spot(..., increment_rounds: bool = True)` parameter instead of mutating `tracker._active`; guard & evict `_cleanup_snapshots`; require an actual observed `CLEAR` frame before arming `_spot_cleared_after_occupied` on `mark_cleared`. |
| **Hardware Purity & Stale Bytecode** | Stray `Orange Pi` / `Orange Pi 5 Plus` strings remain in 4 active files, plus deleted `test_opi5_runner.cpython-311.pyc` (`22 KB`) still sits in `tests/__pycache__/`. | [`sts3215_driver.py:17,178`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/hardware/sts3215_driver.py#L17), [`setup_pi.sh:3,6,38`](file:///c:/Users/ronfu/Desktop/hku%20gea/scripts/setup_pi.sh#L3-L6), [`run_sentinel.sh:3,51`](file:///c:/Users/ronfu/Desktop/hku%20gea/scripts/run_sentinel.sh#L3), [`flammable-patrol-v3/proposal.md:19`](file:///c:/Users/ronfu/Desktop/hku%20gea/openspec/changes/flammable-patrol-v3/proposal.md#L19), `tests/__pycache__/test_opi5_runner.cpython-311.pyc` | Remove all `Orange Pi` mentions from active drivers/scripts; update `run_sentinel.sh:51` (`2-class flammable/non-flammable`); delete stale `__pycache__/` bytecode and extend `TestFieldScriptsHygiene` to scan `backend/` and `scripts/`. |
| **Pi 5 Serial Bus Contention** | `STS3215GimbalDriver.get_pose()` executes 4 synchronous half-duplex serial transactions (`ReadPos×2 + ReadMoving×2`) with zero throttling while `PatrolEngine` calls it ~25+ times/sec across capture/analysis/WS threads; a single dropped packet sleeps up to `1.2s` under `self._lock`, stalling capture and `/api/status`. | [`sts3215_driver.py:929-950`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/hardware/sts3215_driver.py#L929-L950), [`patrol_engine.py:511,541,597,755,891,1154`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/core/patrol_engine.py#L511) | Cache the last read pose in `STS3215GimbalDriver.get_pose()` with a short TTL (`~50–80 ms`) when not moving (bypassed by `move_to`/`jog`/`calibrate_midpoint`) so real ESP32 serial bus stays crisp under 5 Hz WS + 18 Hz capture. |
| **Pi 5 Setup & Self-Test Drift** | `setup_pi.sh:30` defaults to `~/gimbal/.venv`, contradicting `README.md:48,61,84` (`source .venv/bin/activate`); `setup_pi.sh:206-208` forgets `chmod +x` on the 2 new field scripts; `check_pi5_hardware.py:561-568` doesn't recognize V3 `0 易燃物 / 1 不易燃物` model profile. | [`setup_pi.sh:30,206-208`](file:///c:/Users/ronfu/Desktop/hku%20gea/scripts/setup_pi.sh#L30), [`README.md:48,61,84`](file:///c:/Users/ronfu/Desktop/hku%20gea/README.md#L48-L84), [`check_pi5_hardware.py:561-568`](file:///c:/Users/ronfu/Desktop/hku%20gea/scripts/check_pi5_hardware.py#L561-L568) | Align `README.md` / `AGENTS.md` to `source ~/gimbal/.venv/bin/activate` (or pass `--local` consistently); `chmod +x` `test_spot_recognition.py` and `run_30min_test.py`; add `flammable_patrol_v3` profile detection to `check_pi5_hardware.py`. |
| **Real-Photo Eval Tools Brittleness** | `eval_real_photos.py` & `benchmark_baseline_diff.py` use `cv2.imread`/`cv2.imwrite` (which fail silently on Chinese paths on Windows); `eval_real_photos.py` omits `--imgsz` (defaults to `640` instead of Pi 5's `416`), silently scores every detection as `false_positive` if `--labels` is omitted, and matches GT without preferring same-class IoU first. | [`eval_real_photos.py:69,98-112,165,169,182`](file:///c:/Users/ronfu/Desktop/hku%20gea/tools/eval_real_photos.py#L69), [`benchmark_baseline_diff.py:43,64`](file:///c:/Users/ronfu/Desktop/hku%20gea/tools/benchmark_baseline_diff.py#L43) | Use Unicode-safe `cv2.imdecode`/`cv2.imencode` + `Path.read_bytes/write_bytes`; add `--imgsz` CLI flag (default `416`); require `--labels` or clearly switch to unlabeled visual-export mode; match same-class IoU before cross-class swap matching. |
| **Bloat & Legacy V2 Baggage** | 38,645 total LOC with 11 >1k-LOC files (`camera_capture.py` 2,698, `GimbalHud.tsx` 2,613, `CorridorCanvas.tsx` 2,118, `patrol_engine.py` 1,917, `demoSimulator.ts` 1,824, `VisionViewport.tsx` 1,806, `storage.py` 1,725); `app.py:445-448` still says `version="1.0.0"` & `"e-bike fire-hazard monitoring"`; `yolo_detector.py:585` prints `"P1 E-BIKE"` banner for cardboard boxes; `schemas.py:444-577` has 15 unused response schemas. | [`app.py:445-448`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/server/app.py#L445-L448), [`yolo_detector.py:585`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/vision/yolo_detector.py#L585), [`schemas.py:444-577`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/server/schemas.py#L444-L577) | Update `app.py` metadata & `yolo_detector.py:585` banner (`P1 FLAMMABLE`); prune unused response models & reflection synonym soup in post-workshop cleanup; do NOT grow these god files further before demo. |
| **Pitch Demo Continuity & Empty Proof** | Script Steps 1–4 demo on **Spot A**, then announce `"下一站：B"` (copied from Slide 7's Spot B example); Slides 5, 8, 9, 10 still have 100% unfilled `[待填]` empirical cells; `Zhou et al. (2021)` is orphaned on Slide 12 without citation on Slides 1–11. | [`SCRIPT_4M45_AND_QA.md:67-70,153-156`](file:///c:/Users/ronfu/Desktop/hku%20gea/pitch/SCRIPT_4M45_AND_QA.md#L67-L70), [`SLIDES_DRAFT_12PAGES.md:320-394,447`](file:///c:/Users/ronfu/Desktop/hku%20gea/pitch/SLIDES_DRAFT_12PAGES.md#L320-L394) | Make Steps 1–4 consistently target Spot A (or jump to Spot B before Step 4) so `"下一站"` matches the live screen; either cite Zhou et al. on Slide 6 or drop from Slide 12; prioritize real training + Pi 5 runs immediately to fill `[待填]` slots before `16:30`/`21:30`. |
| **Workflow & Git Hygiene** | `git init` not yet executed; `workflow-hardening-v3-1/tasks.md:6-9` leaves completed Lanes A, B, C1, C2 unchecked (`[ ]`); stale runtime clutter (`data/logs/sentinel.db-wal` 4.12 MB, V1 9-col `events.csv`, legacy `data/refs/F3-{A,B,C}.png`, dual 3.11+3.14 `__pycache__`) sits in workspace. | [`workflow-hardening-v3-1/tasks.md:6-9`](file:///c:/Users/ronfu/Desktop/hku%20gea/openspec/changes/workflow-hardening-v3-1/tasks.md#L6-L9), `data/logs/events.csv`, `data/logs/sentinel.db-wal` | After clearing P0/P1 and passing cold-start re-review, check off verified tasks cleanly, purge stale runtime artifacts in `data/` & `__pycache__/`, and run `git init` + clean commit verified against `.gitignore`. |

---

## 4. P2 Minor Observations (Non-Blocking Backlog)

- `[Offline Pi 5]` [`frontend/index.html`](file:///c:/Users/ronfu/Desktop/hku%20gea/frontend/index.html#L17-L22) — Loads Google Fonts over the internet (`fonts.googleapis.com`), which causes network timeout delays/console warnings on an offline Pi 5 kiosk; prefer local system sans/mono fonts only.
- `[UI Hygiene]` [`frontend/src/App.tsx`](file:///c:/Users/ronfu/Desktop/hku%20gea/frontend/src/App.tsx#L744) — `aria-label` still says `'Corridor Vision Keynote Stage'`; [`frontend/src/index.css`](file:///c:/Users/ronfu/Desktop/hku%20gea/frontend/src/index.css#L18) comments still mention `Apple HIG` / `Keynote`.
- `[Field Scripts]` [`scripts/run_30min_test.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/scripts/run_30min_test.py#L45) — `render_markdown_table()` hardcodes `# 30 分钟结构化测试结果（Raspberry Pi 5 实测 · Slide 10 可直接粘贴）` as H1 title even during `--smoke-test` (relying only on an italic note below; a rushed teammate could paste it into Slide 10!). Change H1 dynamically when `is_smoke=True`.
- `[Field Scripts]` [`scripts/test_spot_recognition.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/scripts/test_spot_recognition.py#L109-L113) — `--use-gimbal` moves to identical `poses["A"]` 5 times in a row without adding small ±yaw/±pitch offsets, testing 5 identical frames instead of 5 slightly offset viewpoints.
- `[Tools]` [`tools/audit_dataset.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/tools/audit_dataset.py#L141) — `exact_within = sum(c - 1 ...) - exact_cross` miscounts when one identical file appears once in each of 3 splits (`train`/`val`/`test`).
- `[Vision]` [`backend/vision/spot_matcher.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/backend/vision/spot_matcher.py#L477-L490) — ArUco fallback when the marker was absent in `ref_bgr` returns identity `np.eye(3)` without validating camera tilt/scale.
- `[Tests]` [`tests/test_field_scripts.py`](file:///c:/Users/ronfu/Desktop/hku%20gea/tests/test_field_scripts.py#L97) — Forbidden-string hygiene test only checks 2 files (`test_spot_recognition.py`, `run_30min_test.py`), missing the 4 stray `Orange Pi` occurrences in `sts3215_driver.py`, `setup_pi.sh`, `run_sentinel.sh`, and `proposal.md`.

---

## 5. Hardware-vs-Simulation Reality Matrix (Academic & Engineering Honesty)

| Subsystem | Current Code Reality | Verified Tier (`T1–T4`) | Remaining Gap / Brutal Caveat |
|---|---|---|---|
| **ESP32 + 2× STS3215 Serial Bus (`scservo_sdk`)** | Protocol, registers (`31/33/40/55`), double `YES` EEPROM guard, soft limits, Freewheel interlock implemented & mocked (`22/22` tests). | `T1–T2 Mocked PASS` · **`T4 PENDING`** | Zero physical Pi 5 / ESP32 / 12V servo runs; uncached `get_pose()` will hammer real 115200 half-duplex bus (~100 pkt/s). |
| **USB Camera (`V4L2+MJPG`) & Pi 5 Field Scripts** | `USBCameraStream` solid; `test_spot_recognition.py` & `run_30min_test.py` pass headless/mocked tests (`8/8`). | `T1–T2 Mocked PASS` · **`T4 BROKEN ON PI 5`** | **P0-2**: Both scripts call `cv2.imshow`/`cv2.waitKey` which crash on `opencv-python-headless` installed by `setup_pi.sh`, and `run_30min_test.py` inflates rounds at frame rate. |
| **2-Class YOLO (`0 易燃物 / 1 不易燃物`) & Dataset Tools** | `UltralyticsYoloDetector` class mapping + `tools/` CLI implemented (`6/6` unit tests). | `T1 Mocked PASS` · **`best.pt = 0 (NOT TRAINED)`** | **P0-1**: `audit_dataset.py` silently remaps `e-bike`/`plastic_bottle`/`gas_can` -> Class `1`! Zero real corridor photos evaluated; `v1/v2` weights do not exist yet. |
| **SpotMatcher + Baseline-Diff + §5.3 Hazard Scoring** | Formula math, Sutherland-Hodgman overlap, 24 px erosion, Retinex+Sobel+Lab diff, ArUco/ORB matching pass unit tests (`20/20`). | `T1–T2 Sim PASS` · **`REAL-WORLD BUGS`** | **P0-3 & P0-4**: Shifted live frames suffer a double-shift polygon mismatch (false `CLEAR`) and `FrameStabilityGate` never actually gates inspection. |
| **FastAPI REST / MJPEG / WS + SQLite WAL + CSV** | `16/16` server/E2E tests pass; path traversal, `0..1` normalization, SPA `/api/*` 404 isolation verified. | `T1–T2 Host PASS` · **`T3 V3.1 Queued`** | `advance_round()` races with `_analysis_loop`; `patrol_schedule` emits `B→B→A→C` contradicting Slide 7 (`B→A→C→B`). |
| **Bilingual React UI (`中文 \| EN`) & Pitch Deck** | `tsc -b --noEmit` exits `0`; zero confirmed EN-mode CJK leaks in active UI (`spotLabel()` & `t()` clean); clean honesty badges. | `T1 Static PASS` · **`Pitch 100% [Pending]`** | Every empirical number on Slides 5/9/10 is still `[待填]`; Q9 & Slide 7 contradict actual backend code; HKFSD `8,050` source URL unresolved. |

---

## 6. What Is Verified Solid (Keep Intact)

- **STS3215 EEPROM & Motion Safety Core**: Exact register map (`ADDR_OFFSET=31`, `ADDR_MODE=33`, `ADDR_TORQUE=40 -> 128`, `ADDR_EEPROM_LOCK=55`, ID `1/2`, `115200`, `0..4095`, midpoint `2048`), double-layer exact `confirm == "YES"` guard (`app.py:867` + `sts3215_driver.py:1051` + `CalibrationModal.tsx:167`), single-write uncertain-ack recovery (`sts3215_driver.py:862-925`), Freewheel torque interlock (`test_freewheel_torque_interlock_inhibits_patrol_and_pid`), and Smart Manual Takeover are rock-solid.
- **Core Math & Security Primitives**: §5.3 Hazard Score formula (`7.8 -> 11.7 -> 15.6` vs `0.78 -> 1.17 -> 1.56`), Sutherland-Hodgman polygon overlap, Retinex + log-Sobel + CIELAB diff with 24 px valid-mask erosion, helmet-vs-COCO-person dedup isolation, `/api/alerts/{filename}` path-traversal checks, and SPA `/api/*` 404 isolation all pass cleanly (`72/72` Python tests, `0` TS errors).
- **Bilingual Zero-Mixing & Honest Provenance Discipline**: Static CJK scan across `frontend/src/` confirmed **zero** active CJK leaks in `'en'` mode (all 23 scanner hits were comments, explicit `badgeZh` fields, `WEEKDAYS_ZH`, or `spotLabel()`-parsed `"EN / 中文"` strings). Both `TopBar.tsx` and `VisionViewport.tsx` prominently distinguish `Integration Sim (not model accuracy)` from `Live Hardware`, and `pitch/OFFICIAL_FACT_CHECK.md` prevented fabricating HK/Mainland corridor-clutter casualty numbers.
- **Shell Script Line Endings**: Verified `scripts/setup_pi.sh` (`0 CRLF / 258 LF`) and `scripts/run_sentinel.sh` (`0 CRLF / 247 LF`) retain strict Unix `LF`.

---

## 7. Approval Options (Decision Gate Before Unfreezing)

- **Option A (Recommended — Targeted P0 + Top-P1 Fix Wave, Then IMMEDIATELY Move to Training `best.pt` & Real Pi 5 `T4`)**:
  1. Fix all **5 P0 blockers** (`audit_dataset.py` class-swap bug, Pi 5 headless crash & round pacing in `scripts/{test_spot_recognition,run_30min_test}.py`, `patrol_engine.py` coordinate-frame mismatch + `FrameStabilityGate` gating, and `B→A→C→B` schedule + Q9/Slide 12 reconciliation).
  2. Fix the surgical **P1 blockers** (`_inspection_lock` + `mark_cleared` redump guard, `STS3215` pose cache, Unicode `cv2.imdecode` + `--imgsz` in `tools/`, stray `Orange Pi` purge + `.venv` doc sync, `tasks.md` sync, clean `git init`).
  3. Re-verify with cold-start `PASS` review, then **STOP polishing host code** and spend 100% of remaining time before `16:30` / `21:30` on real 2-class dataset audit, training `v1/v2` `best.pt`, real Group A 20-photo eval, and physical Raspberry Pi 5 + ESP32 + STS3215 testing!
- **Option B (Option A + Major De-Bloating Refactor)**: Execute Option A plus splitting `camera_capture.py`, `GimbalHud.tsx`, `CorridorCanvas.tsx`, and removing all V1/V2 legacy fields (`P1_EBIKE`, `incidents`, unused schemas). *(Not recommended under same-day workshop deadlines — high regression risk vs zero pitch score gain compared to real `best.pt` + Pi 5 data.)*
- **Option C (Hold / Ship As-Is)**: **Not safe** — P0-1 (`audit_dataset.py` class swap), P0-2 (Pi 5 script crashes on `opencv-python-headless`), and P0-3 (double-shifted polygon false negative) will directly break on-site execution today.

---

## Final Cold-Start Audit Stamp (`fresh-review-v3`)

- **FINAL VERDICT**: **`HOLD`**
- **Verified Suites (Read-Only)**: `python -B -m unittest discover -s tests -v` -> `72/72 OK` (`31.64s`); `npx tsc -b --noEmit` -> `exit 0`; `bash` LF endings -> `0 CRLF`; CJK leak scan -> `0` active leaks in `en` mode.
- **P0 Blockers (5 — must be 0 for PASS)**:
  1. `tools/audit_dataset.py:20-24, 63-67` — `_map_class_name()` silently remaps `e-bike`/`ebike`/`motorbike`/`plastic_bottle`/`trash_can`/`gas_can` to Class `1` (`不易燃物`).
  2. `scripts/run_30min_test.py:70, 124-156` & `scripts/test_spot_recognition.py:124-136, 151` vs `backend/requirements.txt:15` — Frame-1 crash on Pi 5 `opencv-python-headless`, dead `cv2.waitKey()` (no `imshow`), frame-rate round inflation + disabled person masking causing Stage-3 false alarms, and empty-refs `0/15` trap in `--mode aruco`.
  3. `backend/core/patrol_engine.py:849, 884, 907` & `scripts/run_30min_test.py:64-70` — Intersects reference-space `warped_bgr` detections/diff against live-space `warped_polygon` (reproduced: `10.90% -> 1.57%` silent false `CLEAR` under 11% shift).
  4. `backend/core/patrol_engine.py:785-787, 801-851` — `FrameStabilityGate` never gates inspection/matching (telemetry display only).
  5. `pitch/SLIDES_DRAFT_12PAGES.md:62, 255, 272, 441, 453` & `pitch/SCRIPT_4M45_AND_QA.md:271` vs `backend/core/patrol_engine.py:493, 982-986` & `demoSimulator.ts:1006, 1739-1744` — Schedule emits `B→B→A→C` (not Slide 7's `B→A→C→B`), Q9 falsely claims cropped `>1`-round snapshots while code writes full-frame Round-1 & `UNREADABLE` images, HKFSD `8,050` citation TODO unresolved, and Google Docs `/edit` URL leaked on Slide 12.
- **P1 High-Impact Findings (8 — address top runtime/hardware items before freeze)**: Concurrency race in `advance_round()` & false `mark_cleared` redump increment; 4 stray `Orange Pi` references + stale `test_opi5_runner.cpython-311.pyc`; uncached `STS3215GimbalDriver.get_pose()` serial contention; `setup_pi.sh` vs `README.md` `.venv` path mismatch + missing V3 profile in `check_pi5_hardware.py`; Windows Chinese-path `cv2.imread` failure + missing `--imgsz` in `tools/eval_real_photos.py`; 38.6k LOC bloat & legacy `P1 E-BIKE` / `app.py` V1 metadata; Script Steps 1–4 Spot A -> `下一站：B` slip + 100% empty empirical slide tables; uninitialized `.git` & unchecked `tasks.md`.

---

## 8. Round 2 Re-Verification (`fresh-review-v3`, Read-Only after Option A Wave `#169–#176`)

> **Audit Scope**: Strictly read-only re-verification of all 5 Round-1 P0 blockers (`P0-1`..`P0-5`) and all Option A P1 fixes landed by `cv-vision` (`#174`), `hw-camera` (`#176`), `hw-servo` (`#172`), `patrol-core` (`#175`), `pitch-writer` (`#170`), `ui-state` (`#169`), and `ui-shell` (`#173`). Zero edits made to any code, test, script, config, pitch, or doc file outside this report; `docs/reviews/claude-gate3.md` untouched.

### 8.1 Updated Dimension Scores (Host-Verifiable Engineering Gate vs On-Site T4 Reality)

| Dimension | Round 1 | Round 2 | Delta | Key Verification Evidence |
|---|---:|---:|---:|---|
| (a) Real-World Readiness vs Simulator Illusion | 3.0 / 10 | **6.5 / 10** | +3.5 | Headless Pi 5 crash, shifted-frame false `CLEAR`, and silent dataset class-inversion eliminated. **Cap remains 6.5/10 honestly** until `best.pt` (`0 易燃物 / 1 不易燃物`), Group A 20 real photos, and physical Pi 5 `T4` hardware are actually executed on-site. |
| (b) Bloat & Maintainability | 5.0 / 10 | **7.0 / 10** | +2.0 | `patrol_engine.py` concurrency race fixed with strict `_inspection_lock -> _motion_lock -> _lock` order, `_cleanup_snapshots` bounded (`<= 256`), `mark_cleared` 5s grace verified; Option B structural de-bloating (`~38.6k` LOC) explicitly deferred per Option A scope. |
| (c) Official Hardware Purity & Safety | 6.5 / 10 | **9.5 / 10** | +3.0 | `0` stray `Orange Pi`/`香橙派`/`RK3588`/`二哈`/`opi5` hits across `backend/`, `scripts/`, `tools/`, `frontend/src/`, `pitch/`, and root docs; stale `test_opi5_runner.cpython-311.pyc` deleted; `STS3215GimbalDriver.get_pose()` 20 Hz pose cache + write invalidation verified; `confirm == "YES"`, soft limits, and registers `31/33/40/55` intact (`24/24` hardware tests OK). |
| (d) Pi 5 Field Scripts & Eval Tools Audit | 3.5 / 10 | **9.0 / 10** | +5.5 | `audit_dataset.py` `27/27` tricky class mappings OK + 3-split `exact_within` fixed; `eval_real_photos.py` & `benchmark_baseline_diff.py` Unicode-safe `np.fromfile`/`cv2.imdecode`, `--imgsz 416`, safe `--labels`-omitted mode, same-class IoU priority; `test_spot_recognition.py` (`176` LOC) & `run_30min_test.py` (`179` LOC) headless-first with `cv2.error`-guarded `--gui`, `--round-interval`, `--people-model`, `finally:` report export; `setup_pi.sh` / `run_sentinel.sh` `.venv` unified (`~/gimbal/.venv` SD-safe symlink, `0` CRLF); `check_pi5_hardware.py` V3 2-class model profile added. |
| (e) Pitch & HKU Judge Kill-Shots | 5.5 / 10 | **8.5 / 10** | +3.0 | Schedule & dwell reconciled 1:1 (`B→B→A→C`, `2.0×`) across `patrol_engine.py`, `demoSimulator.ts:1006`, Slide 7, and Script Step 4; Step 4 explicitly transitions to Spot B (`下一站：B`); Q9 privacy matches code honestly (`640×480` local snapshots on active alerts/faults); Slide 6 anchors `Zhou et al., IEEE Access 2021`; Slide 12 TODO & Google Docs `/edit` URL removed (`0` code fences, `0` backticks). Slide 8/9/10 tables remain honestly pending real on-site data. |
| (f) Workflow & Git Hygiene | 5.0 / 10 | **7.5 / 10** | +2.5 | `81/81` unified read-only tests OK; `frontend/dist/` freshly built (`tsc -b --noEmit` exit `0`); remaining Phase 4 items (`tasks.md` checkboxes, `PROGRESS.md` append, optional `git init`) cleanly gated behind this Phase 3 PASS review. |
| **Overall Host Pre-Pi5 Readiness** | **4.8 / 10** | **8.2 / 10** | **+3.4** | **All 5 P0 blockers & all targeted Option A P1 items empirically verified CLOSED.** |

---

### 8.2 P0 & Option A P1 Closure Matrix (Empirical Re-Verification)

| ID | Target Files (`file:line`) | Verification Method & Observed Result | Status |
|---|---|---|---|
| **P0-1** | `tools/audit_dataset.py:13-30, 64-71, 108, 116, 143` | Direct read + read-only Python harness on `27` compound labels (`ebike`, `e-bike`, `e_bike`, `electric_bicycle`, `motorbike`, `scooter`, `plastic_bottle`, `trash_can`, `garbage_can`, `gas_can`, `fuel_can`, `wood_cart` -> `0`; `bicycle`, `bike`, `metal_cart`, `aluminum_can`, `glass_bottle`, `metal_chair`, `metal_folding_chair`, `Ladder`, `steel_cabinet` -> `1`; `Door`, `Person`, `Chair`, `candle` -> `None`): **`27/27` PASS (`failures=[]`)**; 3-split `split_md5` counting verified. | **FIXED** |
| **P0-2** | `scripts/test_spot_recognition.py:26, 32-38, 109-146` (`176` LOC)<br>`scripts/run_30min_test.py:36, 48-52, 62, 68-70, 118-120, 136-162` (`179` LOC) | Direct read + `tests/test_field_scripts.py` (`11/11` OK): headless-first CLI default (`cv2.error` auto-fallback on `--gui`), `--mode aruco` empty-ref synthesis (`15/15` + `3/3`), `SHOT_OFFSETS` under `--use-gimbal`, `--round-interval` intra-round pacing (zero per-frame inflation, zero private `tracker._active` access), `--people-model yolo11n.pt` + `--imgsz 416`, guaranteed `finally:` report export, distinct `--smoke-test` H1 warning. | **FIXED** |
| **P0-3** | `backend/core/patrol_engine.py:908-911, 951-952, 1925-1950`<br>`scripts/run_30min_test.py:62` | Direct read + empirical `+70 px` (~11%) shifted-frame reproducer with ref-space left-edge box `(0.14, 0.50, 0.28, 0.80)`: **`v3_state=DETECTED`, `occupancy_pct=10.9%`, `hazard_score=6.54`** (was `1.57%` `CLEAR` in Round 1); `_render_frame` verified cleanly in both `hud` (`H_ref_to_live` projection) and `diff` (`warped_frame`) modes (`(480, 640, 3)`). | **FIXED** |
| **P0-4** | `backend/core/patrol_engine.py:555-558, 799-808` | Direct read + empirical spy check with `stability_gate.is_stable = False`: **`spot_matcher.match=0`, `analyzer.analyze=0`, `tracker.update_spot=0`, `spot_match["stable"]=False`**; `_capture_loop()` resets gate while `pose.moving`. | **FIXED** |
| **P0-5** | `pitch/SLIDES_DRAFT_12PAGES.md:211, 230, 255, 272, 277, 441, 453`<br>`pitch/SCRIPT_4M45_AND_QA.md:70, 155-156, 271-272`<br>`frontend/src/services/demoSimulator.ts:1006, 1739-1744` | Direct read + automated hygiene scan: schedule & dwell unified (`B→B→A→C`, `2.0×`), Step 4 transitions to Spot B (`下一站：B`), Q9 aligned to `640×480` local alert/fault snapshots, `Zhou et al., IEEE Access 2021` anchored on Slide 6, `fences=0`, `backticks=0`, `gdocs=0`, `todo=0`; `frontend/dist/` rebuilt & `npx tsc -b --noEmit` -> `exit 0`. | **FIXED** |
| **P1-1** | `backend/core/patrol_engine.py:720-760, 1016-1048, 1409-1443, 1750` | Direct read + empirical `mark_cleared` grace reproducer: dedicated `_inspection_lock`, all `tracker.*` calls outside `_lock`, bounded `_cleanup_snapshots` (`<= 256`), lingering box during 5s grace yields **`during_grace=0`**, genuine `CLEAR -> redump` yields **`after_clear_redump=1`**. | **FIXED** |
| **P1-2** | `backend/`, `scripts/`, `tools/`, `frontend/src/`, `pitch/`, root docs | Regex scan (`orange\s*pi|香橙派|rk3588|二哈|opi5`): **`stray_hw_hits=0`**, **`root_doc_hw_hits=0`**, **`stale_opi5_pyc=[]`**. | **FIXED** |
| **P1-3** | `backend/hardware/sts3215_driver.py:1-25, 178-190, 935-1055, 1138-1145` | Direct read + `tests/test_hardware.py` (`24/24` OK): `get_pose(force=False)` throttled via `POSE_CACHE_TTL_SEC = 0.05`, invalidated on `move_to()`, `set_torque()`, `calibrate_midpoint()`, `close()`, bypassed by `jog(force=True)`. | **FIXED** |
| **P1-4** | `scripts/setup_pi.sh:149-158, 258-259`, `scripts/run_sentinel.sh:51, 138-140`, `scripts/check_pi5_hardware.py:523-569` | Direct read + LF byte scan (`0` CRLF in both `.sh` scripts): `.venv` unified with `~/gimbal/.venv` symlink + `--no-cache-dir` + `.pth`/`PYTHONPATH`; `check_pi5_hardware.py` adds `classify_yolo_model_profile()` recognizing V3 2-class flammable models (`flammable_patrol_v3` & reversed warning). | **FIXED** |
| **P1-5** | `tools/eval_real_photos.py:25-34, 53-115, 144-219`, `tools/benchmark_baseline_diff.py:23-27, 50, 71` | Direct read + `tests/test_tools.py` (`10/10` OK): Unicode-safe `_imread_unicode`/`_imwrite_unicode` (tested with Chinese paths), `--imgsz` (default `416`) forwarded to `model.predict`, `--labels`-omitted mode emits `unlabeled_predictions` with `0` false positives, greedy same-class IoU priority before swap checks. | **FIXED** |

---

### 8.3 Read-Only Verification Command Outputs (Round 2)

- **Unified Python Test Suite**: `C:\Users\ronfu\AppData\Local\hermes\hermes-agent\venv\Scripts\python.exe -B -m unittest discover -s tests -v` -> **`Ran 81 tests in 35.419s — OK`** (`+9` new regression tests over Round 1's `72/72`).
- **Frontend Strict TypeCheck**: `npx tsc -b --noEmit` in `frontend/` -> **`exit 0`** (with `frontend/dist/` freshly built in `#173`).
- **Empirical Reproducers & Workspace Hygiene**:
  - `tools.audit_dataset._map_class_name`: `27/27` PASS (`0` failures).
  - `PatrolEngine` P0-4 unstable frame gate: `match=0 analyze=0 tracker=0 stable_flag=False`.
  - `PatrolEngine` P0-3 `+70 px` shifted frame: `v3_state=DETECTED method=aruco matches=300 occ=10.9 score=6.54 q_len=1`; `_render_frame` `hud=(480, 640, 3)`, `diff=(480, 640, 3)`.
  - `PatrolEngine` P1 `mark_cleared` grace: `during_grace=0`, `after_clear_redump=1`.
  - Stray non-official hardware strings across active code/scripts/tools/frontend/pitch/root docs: `0`; stale `*opi5*.pyc`: `[]`; shell `.sh` CRLF bytes: `0`; pitch code fences / backticks / `docs.google.com` / `定稿时请附上`: `0`.

---

### 8.4 Non-Blocking P2 Notes & Honest On-Site Boundaries

1. **Honest On-Site T4 & Model Boundary (Mandatory Before Demo, Not a Host Code Blocker)**: `best.pt` (trained 2-class `0 易燃物 / 1 不易燃物` model), isolated real-photo `Group A (20)` / `Group B (20)` evaluation (`tools/eval_real_photos.py`), and physical Raspberry Pi 5 + ESP32 + 2× STS3215 + USB Camera `T4` field benchmarks (`check_pi5_hardware.py`, `test_spot_recognition.py`, `run_30min_test.py`) remain **`Pending On-Site`**. Do not present `81/81` integration tests as model accuracy or physical hardware sign-off.
2. **Phase 4 Downstream Items**: Updating `openspec/changes/workflow-hardening-v3-1/tasks.md` checkboxes, appending `docs/PROGRESS.md`, and running clean `git init` belong to Phase 4 after this PASS review.
3. **Minor Non-Blocking P2 Polish (Optional Post-Workshop)**:
   - `frontend/src/services/demoSimulator.ts:1747-1754`: when a single spot is `repeat_dumping` in standalone browser auto-patrol mode, `recomputeScheduleAndNextSpot()` always sets `nextSpotId = firstRepeat.id` while already at `firstRepeat.id` (looping `B → B → B` instead of cursor-stepping `B → B → A → C` like backend `patrol_engine.py:533-543`).
   - `backend/core/patrol_engine.py:1012-1013`: `_update_redump_state` still assigns `self.tracker._active[spot_id]` directly (safe under `_inspection_lock` + `tracker._lock`, but a public `tracker.set_spot_hazards()` setter is cleaner).
   - `pitch/SLIDES_DRAFT_12PAGES.md:441`: pin the exact HKFSD annual report PDF page/table ID alongside `hkfsd.gov.hk` / `data.gov.hk` when pasting final empirical tables on Slide 8–10.
   - Structural Option B de-bloating (`~38.6k` LOC across UI/simulator/legacy V1 metadata) remains deferred by design under Option A.

---

## Final Round 2 Audit Stamp (`fresh-review-v3`)

- **FINAL VERDICT**: **`PASS`** *(Clears Phase 3 host-side code, scripts, tools, frontend build, and pitch gate; unblocks Phase 4 host gates and immediate transition to real 2-class `best.pt` training & Raspberry Pi 5 `T4` on-site testing.)*
- **Blocking P0 Count**: **`0`** *(down from `5`)*
- **Blocking Option A P1 Count**: **`0`** *(down from `5` runtime/hardware/tools/script/pitch P1s; remaining 3 items are deferred Option B bloat, Phase 4 `tasks.md`/`git init`, and honest on-site `T4`/`best.pt` execution)*
- **Verified Suites (Read-Only)**: `python -B -m unittest discover -s tests -v` -> **`81/81 OK` (`35.419s`)**; `npx tsc -b --noEmit` -> **`exit 0`**.
