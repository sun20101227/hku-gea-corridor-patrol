# Corridor Sentinel — Cold-Start Multi-Angle Harsh Critique Report (`Round N`)

> [!CAUTION]
> **CODE FREEZE & ZERO-CONTEXT AUDIT**: This report is produced by **cold-start (`fork=None`), strictly read-only reviewers** auditing commit/snapshot `<commit-or-version>` with zero inherited author context. **Zero repository files were modified** during this audit. Do not lift the freeze until the coordinator/user signs off on an execution scope (Option A / B / C).

- **Target Snapshot**: `<branch / commit SHA / version>`
- **Audit Date (UTC)**: `YYYY-MM-DD`
- **Hardware Under Test**: `Host Simulation Only (Gates 1–3)` | `Raspberry Pi 5 + ESP32 + 2× STS3215 (Gate 4)`
- **Reviewers**: `critic-apple-ux`, `critic-pi5-hardware`, `critic-cv-pipeline`, `critic-api-ops-security`

---

## 1. Honest 4-Axis Scorecard (0–10, No Sugarcoating)

| Audit Axis | Reviewer | Sub-Scores (0–10) | One-Line Verdict |
|---|---|---|---|
| **Apple HIG Design / Bilingual `中文\|EN` / UX** | `critic-apple-ux` | Visual `_._` · Bilingual `_._` · Ergonomics `_._` | `<brutal, concrete summary>` |
| **Pi 5 / ESP32 / STS3215 Safety & Protocol** | `critic-pi5-hardware` | Safety `_._` · Pi 5 Compat `_._` · Resilience `_._` | `<brutal, concrete summary>` |
| **CV 6-Invariant Pipeline & Edge Performance** | `critic-cv-pipeline` | Accuracy `_._` · Fail-Safe `_._` · Pi 5 Latency `_._` | `<brutal, concrete summary>` |
| **API / WS / Storage / Security & Provenance** | `critic-api-ops-security` | Contract `_._` · Security `_._` · Integrity `_._` | `<brutal, concrete summary>` |

---

## 2. P0 Blockers (Must Fix Before Demo / Release)

> Every P0 finding MUST include exact `file:line` references, observable failure mode, and concrete root-cause fix (no vague criticism).

### A. Hardware Safety & Pi 5 Compatibility
1. **`<Short P0 Title>`**
   - **Location**: [`<file>`](file:///c:/Users/ronfu/Desktop/hku%20gea/<path>#L1-L10)
   - **Root Cause**: `<exact code-level defect>`
   - **Real-World Impact**: `<what breaks on Pi 5 / STS3215 / USB camera>`
   - **Concrete Fix**: `<minimal root-cause remediation + regression test to add>`

### B. Computer Vision & Patrol State Machine
2. **`<Short P0 Title>`**
   - **Location**: [`<file>`](file:///c:/Users/ronfu/Desktop/hku%20gea/<path>#L1-L10)
   - **Root Cause**: `<exact invariant violation or false-alarm/miss vector>`
   - **Real-World Impact**: `<false CLEAR / false BLOCKED / missed P1_EBIKE / crash>`
   - **Concrete Fix**: `<exact fix + regression test>`

### C. Frontend Apple HIG, Bilingual Zero-Mixing & Interaction
3. **`<Short P0 Title>`**
   - **Location**: [`<file>`](file:///c:/Users/ronfu/Desktop/hku%20gea/<path>#L1-L10)
   - **Root Cause**: `<hardcoded CJK in EN mode / clipped controls / dead handler / console error>`
   - **Real-World Impact**: `<visible UX breakage on 1440×900 or Stage Mode>`
   - **Concrete Fix**: `<exact fix + visual check>`

### D. API Contract, Storage & Security
4. **`<Short P0 Title>`**
   - **Location**: [`<file>`](file:///c:/Users/ronfu/Desktop/hku%20gea/<path>#L1-L10)
   - **Root Cause**: `<schema mismatch / unnormalized pixel bbox / traversal hole / fake live provenance>`
   - **Real-World Impact**: `<broken endpoint / security vulnerability / academic integrity risk>`
   - **Concrete Fix**: `<exact fix + server test>`

---

## 3. P1 High-Impact Issues (Strongly Recommended for This Wave)

| Axis | P1 Issue Summary | Evidence (`file:line`) | Recommended Fix |
|---|---|---|---|
| **Apple HIG / i18n** | `<concise defect>` | `<path:line>` | `<fix>` |
| **Pi 5 Hardware** | `<concise defect>` | `<path:line>` | `<fix>` |
| **CV Pipeline** | `<concise defect>` | `<path:line>` | `<fix>` |
| **API / Ops / Security** | `<concise defect>` | `<path:line>` | `<fix>` |

---

## 4. P2 Minor Observations (Non-Blocking Backlog)

- `[Axis]` `<path:line>` — `<small cleanup, ergonomics tweak, or dead-code removal>`

---

## 5. Hardware-vs-Simulation Reality Matrix (Academic & Engineering Honesty)

> Explicitly distinguish what is **verified end-to-end on real hardware** vs **verified only in simulation / mocked tests** vs **dead or placeholder code**.

| Subsystem | Current Code Reality | Verified Tier (`T1–T4`) | Remaining Gap / Honest Caveat |
|---|---|---|---|
| **ESP32 + 2× STS3215 Serial Bus (`scservo_sdk`)** | `<e.g. Protocol & YES guard implemented + mocked>` | `T1–T2 Mocked / T4 Pending` | `<e.g. Needs physical Pi 5 ping/ReadVolt/EEPROM run>` |
| **USB Camera (`V4L2 + MJPG` / `SyntheticCorridorCamera`)** | `<status>` | `<tier>` | `<caveat>` |
| **YOLO Detector (`best.pt` e-bike / HKU helmet `NO HELMET`)** | `<status>` | `<tier>` | `<caveat>` |
| **Baseline-Diff 6-Invariant Engine** | `<status>` | `<tier>` | `<caveat>` |
| **FastAPI REST / MJPEG / WS + SQLite WAL + CSV** | `<status>` | `<tier>` | `<caveat>` |
| **React Apple HIG Bilingual UI (`中文 \| EN`)** | `<status>` | `<tier>` | `<caveat>` |

---

## 6. What Is Verified Solid (Keep Intact)

- `<Bullet 1: concrete strengths backed by test/code evidence>`
- `<Bullet 2: safety guards or invariants already rock-solid>`
- `<Bullet 3: UX or performance achievements not to regress>`

---

## 7. Approval Options (Decision Gate Before Unfreezing)

- **Option A (Recommended — Zero-P0 Hardening + Regression Tests)**: Fix every P0 blocker above and highest-leverage P1 items across disjoint parallel lanes, require cold-start `fresh-review-rN` **`FINAL VERDICT: PASS`**, then pass Gates 1–3 (and Gate 4 if on Pi 5).
- **Option B (Option A + Deep Polish & Dead-Code Purge)**: Execute Option A plus all P1 visual/ergonomic/performance polish items and full dead-code cleanup across `backend/` and `frontend/`.
- **Option C (Ship Current Snapshot / Defer to Backlog)**: Keep current codebase untouched, log findings into `docs/PROGRESS.md` & `openspec/`, and only patch critical build/test failures.

---

## Appendix — Phase 3 Cold-Start Final Review Template (`fresh-review-rN`)

When running the Phase 3 independent final review after Phase 2 fixes land, post this exact compact block:

```markdown
### Independent Cold-Start Final Review (`fresh-review-rN`)
- **FINAL VERDICT**: `PASS` | `HOLD`
- **Axes Audited**: Pi 5 Hardware Safety · CV 6-Invariants · Bilingual Apple HIG · API/Security/Provenance
- **P0 Blockers (must be 0 for PASS)**:
  - None (or `<file:line> — <issue>`)
- **P1 Issues (must be 0 for PASS)**:
  - None (or `<file:line> — <issue>`)
- **P2 Non-Blocking Notes**:
  - `<optional minor notes>`
- **Verified Solid**:
  - `<concise list of confirmed checks>`
```
