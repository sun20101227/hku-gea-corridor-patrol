# OpenSpec — Lightweight Change Specifications

`openspec/` holds lightweight, version-controlled change proposals for non-trivial Corridor Sentinel updates (new hardware support, custom YOLO training/deployment pipelines, schema changes, multi-camera RTSP scaling, or major UI workflows).

Using a brief spec **before** editing code prevents drift across the hardware, CV, API, and React layers and lets any human collaborator or AI agent pick up work mid-flight with zero ambiguity.

---

## Directory Layout

```text
openspec/
├── README.md                    # This guide
└── changes/
    ├── _template/
    │   ├── proposal.md          # Why, scope, non-goals, invariant impact, verification plan
    │   └── tasks.md             # Ordered disjoint implementation & gate checklist
    └── <YYYY-MM-DD-short-slug>/ # One folder per active or archived change
        ├── proposal.md
        └── tasks.md
```

---

## When to Create an OpenSpec Change

- **Create one** for:
  - New REST/WebSocket endpoints or `SentinelState` schema changes
  - Hardware driver protocol changes (STS3215 registers, soft limits, new SBCs/cameras)
  - CV pipeline algorithm or threshold changes affecting the 6 invariants
  - New YOLO model classes (e.g., custom corridor `best.pt`) or multi-channel RTSP scaling
  - Multi-component UI workflows
- **Skip it** for:
  - Isolated typo fixes, single-file CSS spacing tweaks, or documentation-only edits.

---

## Workflow

1. Copy `openspec/changes/_template/` to `openspec/changes/<YYYY-MM-DD-change-slug>/`.
2. Fill out `proposal.md` (keep it concise — 1 page max) and break execution into disjoint file-ownership lanes in `tasks.md`.
3. Execute according to [`docs/WORKFLOW.md`](../docs/WORKFLOW.md) (disjoint lanes → cold-start `PASS`/`HOLD` review → ordered host gates in [`CONTRIBUTING.md`](../CONTRIBUTING.md)).
4. Once all gates pass, mark tasks complete in `tasks.md`, append verified metrics to [`docs/PROGRESS.md`](../docs/PROGRESS.md), and update [`AGENTS.md`](../AGENTS.md) if any invariant or module path changed.
