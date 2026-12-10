"""Single source of truth for class names (dataset remapping + live detector).

Every mapping here is an explicit dictionary entry. There is deliberately no
substring matching: "fire_hose_box" must never become flammable just because it
contains "box". Names that are not listed map to ``unknown`` (live detector) or
``None`` (dataset remap) so a human decides, and building / fire-safety fixtures
are listed explicitly so they are always dropped.
"""

from __future__ import annotations

FLAMMABLE = "flammable"
NON_FLAMMABLE = "non_flammable"

_CANONICAL_LABELS: dict[str, str] = {
    "flammable": "Flammable",
    "non_flammable": "Non-Flammable",
    "person": "Person",
    "ebike": "E-bike",
    "bicycle": "Bicycle",
    "unknown": "Unknown",
}


def normalize_label(raw: object) -> str:
    """Lower-case, trim, and unify separators so ``Non Flammable`` == ``non-flammable``."""
    text = str(raw if raw is not None else "").strip().lower()
    for sep in ("-", " ", "."):
        text = text.replace(sep, "_")
    while "__" in text:
        text = text.replace("__", "_")
    return text.strip("_")


def _entries(category: str, label: str, *names: str) -> dict[str, tuple[str, str]]:
    return {normalize_label(n): (category, label) for n in names}


# ---------------------------------------------------------------------------
# Live detector: model class name -> (category, display label)
# ---------------------------------------------------------------------------
DETECTOR_CLASS_MAP: dict[str, tuple[str, str]] = {
    # V3 two-class patrol model (the only classes a trained best.pt should have)
    **_entries(
        "flammable", "Flammable",
        "flammable", "combustible", "易燃物", "易燃", "可燃物", "0易燃物", "0 易燃物",
        # simulator / legacy prop names
        "cardboard", "cardboard_box", "cardboard_boxes", "carton",
    ),
    **_entries(
        "non_flammable", "Non-Flammable",
        "non_flammable", "nonflammable", "not_flammable", "non_combustible", "incombustible",
        "不易燃物", "不易燃", "不燃物", "不可燃", "1不易燃物", "1 不易燃物",
        "metal_chair",
    ),
    # Official HKU GEA workshop Part 3 helmet model
    **_entries(
        "person", "NO HELMET",
        "head", "no_helmet", "nohelmet", "without_helmet", "unhelmeted", "bare_head",
        "barehead", "未戴头盔", "无头盔",
    ),
    **_entries(
        "person", "HELMET DETECTED",
        "helmet", "helmet_detected", "with_helmet", "safety_helmet", "hardhat", "hard_hat",
        "头盔", "安全帽",
    ),
    # COCO / legacy corridor classes (people model, simulator)
    **_entries("person", "Person", "person", "pedestrian", "people", "行人"),
    **_entries(
        "ebike", "E-bike",
        "ebike", "e_bike", "electric_bike", "electric_bicycle", "electric_scooter",
        "scooter", "moped", "motorcycle", "motorbike", "电动车",
    ),
    **_entries("bicycle", "Bicycle", "bicycle", "bike", "自行车"),
    **_entries("unknown", "Unknown", "unknown", "unknown_item"),
    # corridor-fire-guard-v3 blockage.onnx ships a generic "clutter" class next to
    # flammable / non_flammable. It is NOT a third patrol class: it maps onto the
    # existing "unknown" (认不出, coeff 1.0, needs_human) category.
    **_entries("unknown", "Clutter (needs check)", "clutter", "杂物"),
}


# Open-vocabulary exports (tools/export_open_vocab.py) name each class
# "<category>|<prompt>", e.g. "flammable|cardboard box". Only these exact
# category prefixes are accepted; the prompt becomes the display label.
_PROMPT_CATEGORIES = frozenset({FLAMMABLE, NON_FLAMMABLE, "person"})


def _split_prompt_class(raw_label: object) -> tuple[str, str] | None:
    text = str(raw_label if raw_label is not None else "")
    if "|" not in text:
        return None
    category, prompt = (part.strip() for part in text.split("|", 1))
    if category not in _PROMPT_CATEGORIES or not prompt:
        return None
    return category, prompt


# Chinese names of the open-vocabulary prompts, for the item detail lists
# (the image itself only says flammable / non-flammable).
ITEM_ZH: dict[str, str] = {
    "cardboard box": "纸箱", "paper bag": "纸袋", "stack of paper": "一摞纸", "newspaper": "报纸",
    "plastic bag": "塑料袋", "garbage bag": "垃圾袋", "plastic bottle": "塑料瓶", "plastic box": "塑料盒",
    "plastic bucket": "塑料桶", "red plastic bucket": "红色塑料桶", "plastic basin": "塑料盆",
    "plastic crate": "塑料筐", "plastic storage box": "塑料收纳箱", "foam box": "泡沫箱",
    "woven sack": "编织袋", "toy": "玩具", "broom": "扫帚", "pile of cardboard boxes": "一堆纸箱",
    "backpack": "背包", "handbag": "手提包", "suitcase": "行李箱", "clothes": "衣物", "blanket": "毯子",
    "pillow": "枕头", "mattress": "床垫", "sofa": "沙发", "wooden chair": "木椅", "wooden table": "木桌",
    "wooden cabinet": "木柜", "wooden board": "木板", "foam board": "泡沫板", "shoes": "鞋",
    "stroller": "婴儿车", "electric scooter": "电动车", "gas cylinder": "煤气罐",
    "metal chair": "金属椅", "metal cabinet": "金属柜", "metal shelf": "金属架", "metal bucket": "金属桶",
    "metal trash can": "金属垃圾桶", "bicycle": "自行车", "ladder": "梯子", "glass bottle": "玻璃瓶",
    "vegetables": "蔬菜", "potted plant": "盆栽", "person": "行人",
}


def item_name(raw_label: object) -> str:
    """The specific object behind a prompt class ('flammable|paper bag' -> 'paper bag'), else ''."""
    prompt_class = _split_prompt_class(raw_label)
    return prompt_class[1] if prompt_class is not None else ""


def item_zh(item: str) -> str:
    if item.startswith("pile:"):
        names = [n for n in item[5:].split(",") if n]
        if not names:
            return "杂物堆（认不出材质）"
        return "杂物堆：" + "、".join(ITEM_ZH.get(n, n) for n in names)
    return ITEM_ZH.get(item, item)


def item_en(item: str) -> str:
    if item.startswith("pile:"):
        names = [n for n in item[5:].split(",") if n]
        return "pile: " + ", ".join(names) if names else "pile (material unknown)"
    return item


def classify_label(raw_label: object) -> tuple[str, str]:
    """Map a model / simulator class name to ``(category, display_label)``.

    Unlisted names return ``("unknown", <original name>)``.
    """
    prompt_class = _split_prompt_class(raw_label)
    if prompt_class is not None:
        # Only the patrol class is shown (Flammable / Non-Flammable), never the
        # prompt ("backpack", "pillow" ...): the project reports two classes.
        category = prompt_class[0]
        return category, canonical_label(category)
    hit = DETECTOR_CLASS_MAP.get(normalize_label(raw_label))
    if hit is not None:
        return hit
    original = str(raw_label if raw_label is not None else "").strip()
    return ("unknown", original or "Unknown")


def unmapped_model_classes(names: object) -> list[str]:
    """Return model class names that would silently become ``unknown``.

    ``names`` is an Ultralytics ``model.names`` dict/list. A numeric two-class
    export (``{0: "0", 1: "1"}``) is accepted as 0=flammable, 1=non_flammable.
    """
    if isinstance(names, dict):
        values = [str(v) for v in names.values()]
    elif isinstance(names, (list, tuple)):
        values = [str(v) for v in names]
    else:
        return []
    if len(values) == 2 and {v.strip() for v in values} == {"0", "1"}:
        return []
    # Explicitly listed names (including ones deliberately mapped to "unknown",
    # e.g. "clutter") are fine; only names the table has never heard of are not.
    return [
        v for v in values
        if normalize_label(v) not in DETECTOR_CLASS_MAP and _split_prompt_class(v) is None
    ]


def missing_patrol_classes(names: object) -> list[str]:
    """Patrol categories (``flammable`` / ``non_flammable``) the main model cannot output.

    A model that loads fine but only knows e.g. ``head`` / ``helmet`` (the workshop
    helmet model) would never detect clutter, so it must not count as "the model".
    """
    if isinstance(names, dict):
        values = [str(v) for v in names.values()]
    elif isinstance(names, (list, tuple)):
        values = [str(v) for v in names]
    else:
        return [FLAMMABLE, NON_FLAMMABLE]
    if len(values) == 2 and {v.strip() for v in values} == {"0", "1"}:
        return []
    cats = {classify_label(v)[0] for v in values}
    return [c for c in (FLAMMABLE, NON_FLAMMABLE) if c not in cats]


# ---------------------------------------------------------------------------
# Dataset remapping: source dataset class name -> 0 / 1 / None (drop)
# Keep consistent with docs/DATASET_GUIDE.md and Slide 8 class examples.
# ---------------------------------------------------------------------------
_FLAMMABLE_DATASET_NAMES = (
    "flammable", "combustible", "易燃物", "易燃", "0", "0易燃物",
    "cardboard", "cardboard_box", "carton", "box", "paper", "waste_paper", "paper_bag",
    "plastic", "plastic_bag", "plastic_bottle", "plastic_chair", "trash", "trash_bag",
    "garbage", "garbage_bag", "trash_can", "garbage_can", "foam", "styrofoam",
    "cloth", "clothes", "textile", "fabric", "sofa", "couch", "mattress", "carpet",
    "wood", "wooden_box", "wooden_cabinet", "wooden_chair", "wooden_table", "wood_plank",
    "plank", "pallet", "wood_cart", "wooden_cart", "luggage", "suitcase", "stroller",
    "appliance", "fridge", "refrigerator", "washing_machine", "microwave",
    "gas_can", "fuel_can", "gas_cylinder", "gas_tank", "lpg",
    "ebike", "e_bike", "electric_bike", "electric_bicycle", "electric_scooter",
    "scooter", "moped", "motorcycle", "motorbike", "battery",
)
_NON_FLAMMABLE_DATASET_NAMES = (
    "non_flammable", "nonflammable", "not_flammable", "non_combustible", "incombustible",
    "不易燃物", "不易燃", "1", "1不易燃物",
    "bicycle", "bike", "metal", "steel", "iron", "metal_chair", "metal_folding_chair",
    "metal_cart", "cart", "trolley", "metal_cabinet", "steel_cabinet", "metal_box",
    "steel_box", "metal_shelf", "metal_shoe_rack", "ladder", "metal_ladder", "iron_ladder",
    "wheelchair", "glass", "glass_bottle", "metal_can", "aluminum_can", "tin_can",
    "ceramic", "ceramic_pot", "flower_pot", "metal_drum", "metal_bucket", "metal_tool",
    "toolbox",
)
# Building / fire-safety fixtures and people are never labelled as clutter.
_FIXTURE_DATASET_NAMES = (
    "fire_hose_box", "fire_hydrant", "hydrant", "hydrant_box", "fire_extinguisher",
    "extinguisher", "electrical_box", "meter_box", "gas_meter", "fuse_box", "mailbox",
    "door", "exit_sign", "sign", "handrail", "person", "people", "pedestrian",
)

DATASET_CLASS_MAP: dict[str, int] = {
    **{normalize_label(n): 0 for n in _FLAMMABLE_DATASET_NAMES},
    **{normalize_label(n): 1 for n in _NON_FLAMMABLE_DATASET_NAMES},
}
FIXTURE_NAMES: frozenset[str] = frozenset(normalize_label(n) for n in _FIXTURE_DATASET_NAMES)

_overlap = set(DATASET_CLASS_MAP) & FIXTURE_NAMES
assert not _overlap, f"taxonomy conflict: {_overlap}"


def dataset_class_id(raw_name: object) -> int | None:
    """Map a source dataset class name to 0 / 1, or ``None`` (fixture or unlisted -> drop)."""
    key = normalize_label(raw_name)
    if key in FIXTURE_NAMES:
        return None
    return DATASET_CLASS_MAP.get(key)


def dataset_mapping_reason(raw_name: object) -> str:
    """Human-readable decision for the remap preview table."""
    key = normalize_label(raw_name)
    if key in FIXTURE_NAMES:
        return "DROP (fixture/person, never labelled)"
    cid = DATASET_CLASS_MAP.get(key)
    if cid == 0:
        return "0 flammable"
    if cid == 1:
        return "1 non_flammable"
    return "DROP (not in taxonomy - decide manually)"


def canonical_label(category: str) -> str:
    return _CANONICAL_LABELS.get(category, category)
