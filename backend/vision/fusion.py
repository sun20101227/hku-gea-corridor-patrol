"""Fuse the team's clutter-pile model with the open-vocabulary item model.

The two models see different things:

* the team's ``blockage`` model (trained on the team's own corridor photos,
  mAP50 0.76) finds whole *piles* of clutter reliably, but almost never knows
  their material (22 flammable training images vs 1386 clutter);
* the open-vocabulary model (YOLO-World) names single *items* and their
  material ("foam box" -> flammable), but misses piles as a whole.

Fusion: every pile becomes one scored box whose material comes from the items
found inside it (any flammable item makes the whole pile flammable: cardboard
on a metal shelf still burns, the conservative choice for a fire patrol). A pile with no recognised item
stays ``unknown`` (needs a human look). Items inside a pile are absorbed so a
pile is never counted twice; items outside every pile are kept as they are.
"""

from __future__ import annotations

from dataclasses import replace

from .baseline_diff import Detection

# An item belongs to a pile when this share of its own area lies inside the pile.
MEMBER_INSIDE = 0.5
PILE_PREFIX = "pile:"


def _area(b: tuple[float, float, float, float]) -> float:
    return max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])


def _inside_share(item: tuple[float, float, float, float], pile: tuple[float, float, float, float]) -> float:
    ix = max(0.0, min(item[2], pile[2]) - max(item[0], pile[0]))
    iy = max(0.0, min(item[3], pile[3]) - max(item[1], pile[1]))
    a = _area(item)
    return (ix * iy) / a if a > 0 else 0.0


def fuse_piles_and_items(items: list[Detection], piles: list[Detection]) -> list[Detection]:
    """Merge open-vocabulary ``items`` with the team model's ``piles`` (see module doc)."""
    people = [d for d in items if d.category == "person"] + [d for d in piles if d.category == "person"]
    things = [d for d in items if d.category != "person"]
    piles = [d for d in piles if d.category != "person"]
    if not piles:
        return items

    # Big piles first, so an item goes to the pile that contains it best.
    order = sorted(range(len(piles)), key=lambda i: -_area(piles[i].bbox))
    owner: dict[int, int] = {}
    for j, it in enumerate(things):
        best, best_share = -1, MEMBER_INSIDE
        for i in order:
            share = _inside_share(it.bbox, piles[i].bbox)
            if share >= best_share and (best < 0 or share > best_share):
                best, best_share = i, share
        if best >= 0:
            owner[j] = best

    fused: list[Detection] = []
    for i, pile in enumerate(piles):
        members = [things[j] for j, o in owner.items() if o == i]
        if members:
            cats = {m.category for m in members}
            if "flammable" in cats:
                category = "flammable"
            elif "non_flammable" in cats:
                category = "non_flammable"
            else:
                category = pile.category if pile.category in ("flammable", "non_flammable") else "unknown"
            names: list[str] = []
            # flammable items first in the description: they decide the class
            for m in sorted(members, key=lambda m: (m.category != "flammable", -m.confidence)):
                if m.item and m.item not in names:
                    names.append(m.item)
            item = PILE_PREFIX + ",".join(names[:4])
        else:
            category = pile.category if pile.category in ("flammable", "non_flammable") else "unknown"
            item = PILE_PREFIX
        fused.append(replace(pile, category=category, label=_label_for(category), item=item))

    fused.extend(things[j] for j in range(len(things)) if j not in owner)
    return fused + people


def _label_for(category: str) -> str:
    from .taxonomy import canonical_label

    return canonical_label(category)
