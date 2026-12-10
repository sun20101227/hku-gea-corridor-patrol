"""Frame-to-frame smoothing for the live detection overlay.

Raw per-frame detections flicker: a box drops out for one frame, its edges
jitter, and an object near a class boundary alternates between categories.
``BoxSmoother`` matches boxes across frames by IoU and

* moves each box with an exponential moving average,
* picks the category by a decaying confidence vote (no frame-to-frame flips),
* shows a box only after it was seen in ``min_hits`` frames, and keeps it for
  ``max_misses`` frames after it disappears.

Display only: scoring still uses the raw, spot-gated inspection detections.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace

from backend.vision.baseline_diff import Detection


def _iou(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    if inter <= 0.0:
        return 0.0
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    union = area_a + area_b - inter
    return inter / union if union > 0 else 0.0


@dataclass
class _Track:
    det: Detection
    bbox: tuple[float, float, float, float]
    conf: float
    votes: dict[str, float] = field(default_factory=dict)
    labels: dict[str, str] = field(default_factory=dict)
    hits: int = 1
    misses: int = 0

    def vote(self, det: Detection, decay: float) -> None:
        for key in list(self.votes):
            self.votes[key] *= decay
        self.votes[det.category] = self.votes.get(det.category, 0.0) + float(det.confidence)
        self.labels[det.category] = det.label

    @property
    def category(self) -> str:
        return max(self.votes.items(), key=lambda kv: kv[1])[0]


class BoxSmoother:
    def __init__(
        self,
        *,
        match_iou: float = 0.3,
        alpha: float = 0.5,
        vote_decay: float = 0.85,
        min_hits: int = 2,
        max_misses: int = 4,
    ) -> None:
        self.match_iou = match_iou
        self.alpha = alpha
        self.vote_decay = vote_decay
        self.min_hits = min_hits
        self.max_misses = max_misses
        self._tracks: list[_Track] = []

    def reset(self) -> None:
        self._tracks = []

    def update(self, detections: list[Detection]) -> list[Detection]:
        pairs = sorted(
            (
                (_iou(t.bbox, d.bbox), ti, di)
                for ti, t in enumerate(self._tracks)
                for di, d in enumerate(detections)
            ),
            reverse=True,
        )
        used_t: set[int] = set()
        used_d: set[int] = set()
        for iou, ti, di in pairs:
            if iou < self.match_iou:
                break
            if ti in used_t or di in used_d:
                continue
            used_t.add(ti)
            used_d.add(di)
            track, det = self._tracks[ti], detections[di]
            a = self.alpha
            track.bbox = tuple(a * n + (1.0 - a) * o for n, o in zip(det.bbox, track.bbox))  # type: ignore[assignment]
            track.conf = a * float(det.confidence) + (1.0 - a) * track.conf
            track.vote(det, self.vote_decay)
            track.det = det
            track.hits += 1
            track.misses = 0

        survivors: list[_Track] = []
        for ti, track in enumerate(self._tracks):
            if ti not in used_t:
                track.misses += 1
            if track.misses <= self.max_misses:
                survivors.append(track)
        for di, det in enumerate(detections):
            if di not in used_d:
                track = _Track(det=det, bbox=tuple(det.bbox), conf=float(det.confidence))  # type: ignore[arg-type]
                track.vote(det, self.vote_decay)
                survivors.append(track)
        self._tracks = survivors

        out: list[Detection] = []
        for track in self._tracks:
            if track.hits < self.min_hits:
                continue
            cat = track.category
            out.append(
                replace(
                    track.det,
                    bbox=tuple(round(v, 4) for v in track.bbox),  # type: ignore[arg-type]
                    confidence=round(track.conf, 4),
                    category=cat,
                    label=track.labels.get(cat, track.det.label),
                    # the latest item name only if it agrees with the voted category
                    item=track.det.item if track.det.category == cat else "",
                )
            )
        return out
