"""Overall danger level (危险等级) derived from the §5.3 hazard scores.

One rule set for the photo-analysis page, each patrol spot and the whole
building. It only re-uses the project's existing thresholds - the 6.0 alert
score and the audible alert / exit-obstruction rules - so the level never
disagrees with the alarm:

======  ==============  ==============================================  ===========
level   grade           condition (worst open item)                     action
======  ==============  ==============================================  ===========
4       Ⅰ 重大 critical  audible alert fired (>= 2 rounds and > 6.0, or   立即清理
                        a confirmed exit obstruction)
3       Ⅱ 较大 high      score > 6.0, or an exit obstruction seen once   当天清理
2       Ⅲ 一般 medium    score > 2.0                                     本周清理
1       Ⅳ 低 low         any scored item (score <= 2.0)                  留意观察
0       安全 clear       nothing found
======  ==============  ==============================================  ===========

Items the admin marked as wrong (``mark_wrong``) or as a permanent facility
(``new_facility``) do not count.
"""
from __future__ import annotations

from typing import Any, Iterable

HIGH_SCORE = 6.0  # same threshold as the audible alert (CLAUDE.md rule 1)
MEDIUM_SCORE = 2.0

LEVELS: dict[int, dict[str, str]] = {
    0: {"key": "clear", "grade": "-", "zh": "安全", "en": "Clear", "action_zh": "无需处理", "action_en": "No action"},
    1: {"key": "low", "grade": "IV", "zh": "Ⅳ 低", "en": "IV Low", "action_zh": "留意观察", "action_en": "Keep an eye on it"},
    2: {"key": "medium", "grade": "III", "zh": "Ⅲ 一般", "en": "III Moderate", "action_zh": "本周内清理", "action_en": "Clear this week"},
    3: {"key": "high", "grade": "II", "zh": "Ⅱ 较大", "en": "II High", "action_zh": "当天清理", "action_en": "Clear today"},
    4: {"key": "critical", "grade": "I", "zh": "Ⅰ 重大", "en": "I Critical", "action_zh": "立即清理", "action_en": "Clear immediately"},
}

_IGNORED_REVIEWS = {"mark_wrong", "new_facility"}


def item_level(hazard_score: float, *, sound_alert: bool = False, obstruction: bool = False) -> int:
    """Danger level 0..4 of a single scored item."""
    if sound_alert:
        return 4
    score = float(hazard_score or 0.0)
    if obstruction or score > HIGH_SCORE:
        return 3
    if score > MEDIUM_SCORE:
        return 2
    return 1


def _describe(level: int, reason_zh: str, reason_en: str) -> dict[str, Any]:
    info = LEVELS[level]
    return {"level": level, **info, "reason_zh": reason_zh, "reason_en": reason_en}


def summarize_items(items: Iterable[dict[str, Any]]) -> dict[str, Any]:
    """Danger level of a set of cleanup items (``CleanupItem.to_dict()`` rows).

    Returns ``{level, key, grade, zh, en, action_zh, action_en, reason_zh,
    reason_en, spots: {spot_id: level}}``.
    """
    worst, worst_item = 0, None
    spots: dict[str, int] = {}
    for it in items:
        if str(it.get("review_status", "pending")) in _IGNORED_REVIEWS:
            continue
        lvl = item_level(
            float(it.get("hazard_score", 0.0)),
            sound_alert=bool(it.get("sound_alert")),
            obstruction="exit_obstruction" in (it.get("flags") or []),
        )
        sid = str(it.get("spot_id", ""))
        spots[sid] = max(spots.get(sid, 0), lvl)
        if lvl > worst or (lvl == worst and worst_item is not None
                           and float(it.get("hazard_score", 0)) > float(worst_item.get("hazard_score", 0))):
            worst, worst_item = lvl, it
    if worst_item is None:
        out = _describe(0, "未发现杂物", "No items found")
    else:
        sid = worst_item.get("spot_id", "?")
        score = float(worst_item.get("hazard_score", 0.0))
        if worst == 4:
            zh, en = f"{sid} 点已触发响铃（连续在场或堵塞出口）", f"Alarm at {sid} (repeated or exit blocked)"
        elif worst == 3 and "exit_obstruction" in (worst_item.get("flags") or []):
            zh, en = f"{sid} 点有物品挡住出口", f"An item blocks the exit at {sid}"
        else:
            zh, en = f"{sid} 点最高隐患分 {score:.1f}", f"Highest hazard score {score:.1f} at {sid}"
        out = _describe(worst, zh, en)
    out["spots"] = spots
    return out


def photo_level(max_score: float, obstruction: bool) -> dict[str, Any]:
    """Level of a single uploaded photo (one observation: never 'critical')."""
    if max_score <= 0.0 and not obstruction:
        return _describe(0, "未发现杂物", "No items found")
    lvl = item_level(max_score, obstruction=obstruction)
    if obstruction:
        return _describe(lvl, "有物品挡住通道", "An item blocks the passage")
    return _describe(lvl, f"最高隐患分 {max_score:.1f}", f"Highest hazard score {max_score:.1f}")
