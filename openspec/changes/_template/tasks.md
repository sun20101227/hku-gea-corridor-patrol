# Tasks: <Short Descriptive Title>

> Keep lanes disjoint (no two parallel contributors/agents editing the same file). Check off tasks only after their verification command succeeds.

## Lane A — Backend / Hardware / Vision
- [ ] `<File path>`: `<Concrete change>`
- [ ] `<Test file path>`: Add regression tests covering happy path + failure/safety edge cases

## Lane B — Frontend / Bilingual Apple HIG UI
- [ ] `<File path>`: `<Concrete change using useLocale() t(zh, en) & spotLabel()>`
- [ ] Verify both `zh` and `en` locales (zero leftover Chinese in `en` mode) and Light/Dark themes

## Lane C — Docs / Scripts / Provenance
- [ ] Update `README.md`, `AGENTS.md`, or `scripts/*` if CLI flags, env vars, endpoints, or invariants changed

## Ordered Verification Gates (`CONTRIBUTING.md`)
- [ ] **Gate 1 (Frontend TS)**: `cd frontend && npx tsc -b --noEmit` -> exit 0
- [ ] **Gate 2 (Backend Unit + E2E)**: `python3 -m unittest discover -s tests -v` -> 100% pass (record exact `X/X OK`)
- [ ] **Gate 3 (Frontend Build)**: `cd frontend && npm run build` -> exit 0
- [ ] **Gate 4 (Browser Visual QA)**: Verified at `1440×900` (Light + Dark, `中文` + `EN`, 0 console errors)
- [ ] **Gate 5 (Cold-Start Review)**: Independent fresh-context reviewer verdict = `PASS` (0 P0/P1 findings)
- [ ] **Gate 6 (Pi 5 Hardware — T4)**: `python3 scripts/check_pi5_hardware.py` -> PASS *(or explicitly mark `NOT RUN — Hardware Unavailable`)*

## Handoff
- [ ] Append verified metrics & newly discovered patterns to `docs/PROGRESS.md`
- [ ] Update `docs/releases/vX.Y.Z.md` if cutting a milestone release
