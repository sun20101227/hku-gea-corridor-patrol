# Proposal: <Short Descriptive Title>

- **Change ID**: `<YYYY-MM-DD-short-slug>`
- **Status**: `Draft` | `Approved` | `In Progress` | `Verified` | `Archived`
- **Owner(s)**: `<human or agent role>`
- **Target Verification Tiers**: `T1 Unit` · `T2 Host E2E` · `T3 Browser QA` · `T4 Pi 5 Hardware (if applicable)`

---

## 1. Why (Problem & Motivation)

Explain in 2–4 sentences what user, hardware, safety, or operational problem this change solves and why now.

## 2. What Changes (Concrete Scope)

List exact modules, endpoints, schemas, scripts, or UI behaviors being added or changed:
- Backend (`backend/...`):
- Frontend (`frontend/src/...`):
- Scripts / Docs (`scripts/...`, `docs/...`):

## 3. Non-Goals (Explicitly Out of Scope)

State what this change deliberately does **not** attempt so scope stays tight and reviewable.

## 4. Invariant & Safety Impact Check (`AGENTS.md` Section 3)

Check every axis affected and state how invariants are preserved:
- [ ] **STS3215 Hardware Safety**: `confirm == "YES"` EEPROM guard, soft limits, `RLock`, graceful simulation fallback intact.
- [ ] **CV 6-Invariant Pipeline**: Joint BGR+gray affine warp before YOLO, explicit `MISALIGNED`, 24 px valid-mask erosion, shadow resistance, `overlap >= 0.15`, helmet + e-bike compatibility intact.
- [ ] **API / WebSocket / Security**: All `bbox` & `zone` strictly normalized `0.0..1.0`, `/api/alerts/{filename}` path-traversal guard & SPA `/api/*` isolation intact.
- [ ] **Privacy & Honest Provenance**: Local-only storage; `is_simulated` accurately propagated and badged.
- [ ] **Apple HIG & Bilingual `中文 | EN` Zero-Mixing**: All new UI strings routed through `useLocale()` (`t(zh, en)` / `spotLabel()`), Light & Dark themes verified.

## 5. Verification Plan

Specify exact commands and acceptance criteria for each applicable tier:
- **T1 / T2**: `python3 -m unittest discover -s tests -v` (+ list new regression tests to add)
- **T3**: `cd frontend && npx tsc -b --noEmit && npm run build` + live browser checks (`1440×900`, `zh` & `en`, Light & Dark)
- **T4** *(if hardware change)*: `python3 scripts/check_pi5_hardware.py` + on-device checks (or explicitly note `NOT RUN — Hardware Unavailable`)
