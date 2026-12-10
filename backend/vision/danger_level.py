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

from datetime import datetime, timedelta, timezone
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


# --- Persistence: transient item vs long-term dumping (by dwell time) --------
TRANSIENT_MAX_MIN = 10.0  # < 10 min and seen in a single round: someone just put it down
LONG_TERM_MIN = 120.0  # > 2 h (or >= 3 rounds): long-term dumping / likely rubbish

PERSISTENCE = {
    "transient": {"zh": "短暂物品（观察中）", "en": "Transient (watching)"},
    "lingering": {"zh": "滞留", "en": "Lingering"},
    "long_term": {"zh": "长期堆放（疑似垃圾）", "en": "Long-term dumping"},
}

# --- Handling deadline per level (minutes); overdue items go up one level ----
DEADLINE_MIN = {4: 15, 3: 240, 2: 7 * 24 * 60}


def _parse_ts(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def persistence(first_seen: str | None, rounds: int, now: datetime | None = None) -> dict[str, Any]:
    """Classify how long an item has stayed: transient / lingering / long_term."""
    now = now or datetime.now(timezone.utc)
    start = _parse_ts(first_seen)
    dwell = max(0.0, (now - start).total_seconds() / 60.0) if start else 0.0
    rounds = max(1, int(rounds or 1))
    if dwell >= LONG_TERM_MIN or rounds >= 3:
        key = "long_term"
    elif dwell >= TRANSIENT_MAX_MIN or rounds >= 2:
        key = "lingering"
    else:
        key = "transient"
    return {"key": key, **PERSISTENCE[key], "dwell_min": round(dwell, 1)}


def annotate_item(item: dict[str, Any], now: datetime | None = None) -> dict[str, Any]:
    """Add persistence, danger level, handling deadline and overdue flag to a cleanup item."""
    now = now or datetime.now(timezone.utc)
    obstruction = "exit_obstruction" in (item.get("flags") or [])
    pers = persistence(item.get("first_seen"), int(item.get("rounds_present", 1)), now)
    lvl = item_level(float(item.get("hazard_score", 0.0)), sound_alert=bool(item.get("sound_alert")),
                     obstruction=obstruction)
    start = _parse_ts(item.get("first_seen"))
    # Only a known, short dwell time counts as transient (no timestamp: no guess).
    if start is not None and pers["key"] == "transient" and not obstruction and not item.get("sound_alert"):
        lvl = min(lvl, 2)  # someone just put it down: watch before escalating
    deadline_iso, overdue = None, False
    if start is not None and lvl in DEADLINE_MIN:
        deadline = start + timedelta(minutes=DEADLINE_MIN[lvl])
        deadline_iso = deadline.isoformat().replace("+00:00", "Z")
        overdue = now > deadline and str(item.get("review_status", "pending")) == "pending"
        if overdue:
            lvl = min(4, lvl + 1)
    out = dict(item)
    out["persistence"] = pers
    out["danger_level"] = lvl
    out["deadline"] = deadline_iso
    out["overdue"] = overdue
    return out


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
        if "danger_level" not in it:
            it = annotate_item(it)
        lvl = int(it["danger_level"])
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
        if worst_item.get("overdue"):
            zh, en = f"{sid} 点杂物超过处置时限仍未清理", f"Item at {sid} is past its cleanup deadline"
        elif worst == 4:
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
