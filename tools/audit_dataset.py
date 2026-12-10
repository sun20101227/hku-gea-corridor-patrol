#!/usr/bin/env python3
"""Dataset quality audit & Roboflow 2-class remapper (0 易燃物 / 1 不易燃物)."""
from __future__ import annotations

import argparse, collections, hashlib, json, shutil, tempfile, zipfile
from pathlib import Path
from typing import Any

import cv2
import numpy as np

import sys

_REPO_ROOT = Path(__file__).resolve().parents[1]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))
from backend.vision.taxonomy import dataset_class_id, dataset_mapping_reason  # noqa: E402

IMG_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}


def _dhash(gray: np.ndarray) -> int:
    small = cv2.resize(gray, (9, 8), interpolation=cv2.INTER_AREA)
    bits = 0
    for b in (small[:, 1:] > small[:, :-1]).flatten(): bits = (bits << 1) | int(b)
    return bits

def _detect_split(path: Path, root: Path) -> str:
    for part in (p.lower() for p in path.relative_to(root).parts[:-1]):
        if part in ("train", "training"): return "train"
        if part in ("val", "valid", "validation"): return "val"
        if part == "test": return "test"
    return "all"

def _find_label(img_path: Path, root: Path) -> Path | None:
    parts = list(img_path.relative_to(root).parts)
    cands = [img_path.with_suffix(".txt")]
    for i, part in enumerate(parts[:-1]):
        if part.lower() == "images":
            alt = parts.copy(); alt[i] = "labels"
            cands.insert(0, root.joinpath(*alt).with_suffix(".txt"))
    return next((c for c in cands if c.is_file()), None)

def _safe_extract_zip(zip_path: Path, dst: Path) -> None:
    dst_res = dst.resolve()
    with zipfile.ZipFile(zip_path, "r") as zf:
        for info in zf.infolist():
            if not (dst_res / info.filename).resolve().is_relative_to(dst_res):
                raise ValueError(f"Unsafe zip member: {info.filename}")
        zf.extractall(dst_res)


def _map_class_name(raw: str) -> int | None:
    """Map a source class name to 0 / 1 / None via the shared explicit taxonomy (no substrings)."""
    return dataset_class_id(raw)


def mapping_table(src_yaml_or_dir: str | Path) -> list[tuple[int, str, int | None, str]]:
    """Preview ``(source_id, source_name, target_id, reason)`` for every source class."""
    yp = _find_yaml(Path(src_yaml_or_dir).expanduser().resolve())
    return [(cid, nm, dataset_class_id(nm), dataset_mapping_reason(nm)) for cid, nm in sorted(_parse_yaml_names(yp).items())]


def _find_yaml(src: Path) -> Path:
    yp = src if src.is_file() else next((p for p in (src / "data.yaml", src / "dataset.yaml") if p.is_file()), None)
    if yp is None: raise FileNotFoundError(f"No data.yaml found at {src}")
    return yp


def _parse_yaml_names(yaml_path: Path) -> dict[int, str]:
    names: dict[int, str] = {}
    in_names = False
    for line in yaml_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        s = line.strip()
        if not s or s.startswith("#"): continue
        if s.startswith("names:"):
            rhs = s[6:].strip()
            if rhs.startswith("[") and rhs.endswith("]"):
                return {i: x.strip().strip("'\"") for i, x in enumerate(rhs[1:-1].split(",")) if x.strip()}
            in_names = True
            continue
        if in_names:
            if not line[0].isspace() and not s.startswith("-"): break
            if s.startswith("-"): names[len(names)] = s[1:].strip().strip("'\"")
            elif ":" in s and s.split(":", 1)[0].strip().isdigit():
                k, v = s.split(":", 1)
                names[int(k.strip())] = v.strip().strip("'\"")
    return names


def _image_fingerprints(root: Path) -> list[tuple[str, str, int]]:
    """``(relative_path, md5, dhash)`` for every readable image under ``root``."""
    out: list[tuple[str, str, int]] = []
    for ip in sorted(p for p in root.rglob("*") if p.is_file() and p.suffix.lower() in IMG_EXTS):
        raw = ip.read_bytes()
        arr = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_GRAYSCALE)
        if arr is None: continue
        out.append((ip.relative_to(root).as_posix(), hashlib.md5(raw).hexdigest(), _dhash(arr)))
    return out


def _with_root(path: Path, fn: Any) -> Any:
    with tempfile.TemporaryDirectory(prefix="sentinel_audit_h_") as tmp:
        root = Path(tmp) if path.is_file() and path.suffix.lower() == ".zip" else path
        if root != path: _safe_extract_zip(path, root)
        return fn(root)


def holdout_leaks(train_input: str | Path, holdout: str | Path, max_bits: int = 4) -> list[dict[str, Any]]:
    """Pairs of (training image, holdout image) that are identical (MD5) or near-duplicates (dHash)."""
    tr = _with_root(Path(train_input).expanduser().resolve(), _image_fingerprints)
    ho = _with_root(Path(holdout).expanduser().resolve(), _image_fingerprints)
    pairs: list[dict[str, Any]] = []
    for hp, hm, hd in ho:
        for tp, tm, td in tr:
            dist = (hd ^ td).bit_count()
            if hm == tm or dist <= max_bits:
                pairs.append({"train": tp, "holdout": hp, "kind": "exact" if hm == tm else f"dhash={dist}"})
    return pairs


def audit_dataset(input_path: str | Path, holdouts: list[str | Path] | None = None) -> dict[str, Any]:
    """Audit YOLO dir or zip strictly against 0 易燃物 / 1 不易燃物 rules.

    ``holdouts``: locked test sets (e.g. Group A / Group B images); any training
    image identical or near-identical to a holdout image is reported as leakage.
    """
    src = Path(input_path).expanduser().resolve()
    if not src.exists(): raise FileNotFoundError(f"Dataset not found: {src}")
    with tempfile.TemporaryDirectory(prefix="sentinel_audit_") as tmp:
        root = Path(tmp) if src.is_file() and src.suffix.lower() == ".zip" else src
        if root != src: _safe_extract_zip(src, root)
        imgs = sorted(p for p in root.rglob("*") if p.is_file() and p.suffix.lower() in IMG_EXTS)
        cls_cnt: collections.Counter[int] = collections.Counter()
        split_cnt: collections.Counter[str] = collections.Counter()
        illegal: set[int] = set()
        malformed = empty = low_res = portrait = unreadable = 0
        md5_splits: dict[str, set[str]] = collections.defaultdict(set)
        split_md5: collections.Counter[tuple[str, str]] = collections.Counter()
        hashes: list[tuple[str, int]] = []
        for ip in imgs:
            sp = _detect_split(ip, root)
            split_cnt[sp] += 1
            raw = ip.read_bytes()
            dg = hashlib.md5(raw).hexdigest()
            md5_splits[dg].add(sp)
            split_md5[(sp, dg)] += 1
            arr = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
            if arr is None:
                unreadable += 1
                continue
            h, w = arr.shape[:2]
            low_res += int(min(w, h) < 320)
            portrait += int(h > w)
            hashes.append((sp, _dhash(cv2.cvtColor(arr, cv2.COLOR_BGR2GRAY))))
            lp = _find_label(ip, root)
            n_boxes = 0
            for ln in (lp.read_text(encoding="utf-8", errors="ignore").splitlines() if lp else []):
                parts = ln.strip().split()
                if not parts: continue
                try:
                    cid = int(float(parts[0]))
                    xc, yc, bw, bh = (float(v) for v in parts[1:5])
                    assert len(parts) >= 5
                except (ValueError, AssertionError):
                    malformed += 1
                    continue
                if cid not in (0, 1): illegal.add(cid)
                if not (0.0 <= xc <= 1.0 and 0.0 <= yc <= 1.0 and 0.0 < bw <= 1.0 and 0.0 < bh <= 1.0): malformed += 1
                cls_cnt[cid] += 1
                n_boxes += 1
            empty += int(n_boxes == 0)
        exact_cross = sum(1 for s in md5_splits.values() if len(s) > 1)
        exact_within = sum(c - 1 for c in split_md5.values() if c > 1)
        near_cross = sum(1 for i, (si, hi) in enumerate(hashes) for sj, hj in hashes[i + 1 :] if si != sj and (hi ^ hj).bit_count() <= 4)

    tot, c0, c1 = len(imgs), cls_cnt.get(0, 0), cls_cnt.get(1, 0)
    imb = round(max(c0, c1) / min(c0, c1), 2) if min(c0, c1) > 0 else (None if max(c0, c1) > 0 else 1.0)
    emp_r, port_r = round(empty / max(1, tot), 4), round(portrait / max(1, tot), 4)
    warns: list[str] = []
    if illegal: warns.append(f"Illegal class IDs (only 0/1 allowed): {sorted(illegal)}")
    if malformed: warns.append(f"Malformed/OOB label lines: {malformed}")
    if low_res: warns.append(f"Low-resolution images (min side < 320px): {low_res}/{tot}")
    if tot and port_r > 0.60: warns.append(f"Portrait-heavy thumbnails ({portrait}/{tot} > 60%)")
    if exact_cross or near_cross: warns.append(f"Train/val leakage: {exact_cross} exact MD5, {near_cross} dHash<=4 pairs")
    if tot and empty == 0: warns.append("Zero empty-corridor negatives (Ultralytics guidance 0-10%)")
    elif emp_r > 0.20: warns.append(f"High empty-image ratio ({empty}/{tot} > 20%)")
    if imb is None or imb > 2.5: warns.append(f"Class imbalance between 0 ({c0}) and 1 ({c1})")
    ho_pairs: list[dict[str, Any]] = []
    for ho in holdouts or []:
        found = holdout_leaks(src, ho)
        for pr in found: pr["holdout_set"] = str(ho)
        ho_pairs.extend(found)
    if ho_pairs: warns.append(f"HOLDOUT LEAKAGE: {len(ho_pairs)} training/test image pairs identical or near-identical")
    return {
        "holdout_sets": [str(h) for h in holdouts or []], "holdout_leaks": len(ho_pairs),
        "holdout_leak_pairs": ho_pairs[:50],
        "input": str(src), "total_images": tot, "unreadable_images": unreadable, "splits": dict(split_cnt),
        "class_0_boxes": c0, "class_1_boxes": c1, "imbalance_ratio": imb, "empty_images": empty,
        "empty_ratio": emp_r, "low_res_images": low_res, "portrait_images": portrait, "portrait_ratio": port_r,
        "illegal_classes": sorted(illegal), "malformed_label_count": malformed,
        "exact_cross_split_leaks": exact_cross, "exact_within_dups": exact_within,
        "near_cross_split_leaks": near_cross, "warnings": warns, "passed": not warns,
    }


def remap_roboflow_dataset(src_yaml_or_dir: str | Path, out_dir: str | Path, prefix: str | None = None) -> dict[str, int]:
    """Remap a Roboflow/YOLO dataset into 0 (flammable) / 1 (non_flammable), dropping others.

    Output files are prefixed with ``prefix`` (default: source folder name) so
    several sources can be merged into one directory without overwriting.
    """
    src = Path(src_yaml_or_dir).expanduser().resolve()
    yp = _find_yaml(src)
    root, out = yp.parent, Path(out_dir).expanduser().resolve()
    tag = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in (prefix or root.name)) or "src"
    id_map = {cid: _map_class_name(nm) for cid, nm in _parse_yaml_names(yp).items()}
    cnt = {"images": 0, "kept_0": 0, "kept_1": 0, "dropped_boxes": 0}
    for ip in sorted(p for p in root.rglob("*") if p.is_file() and p.suffix.lower() in IMG_EXTS):
        sp = "train" if _detect_split(ip, root) == "all" else _detect_split(ip, root)
        di, dl = out / "images" / sp / f"{tag}__{ip.name}", out / "labels" / sp / f"{tag}__{ip.stem}.txt"
        di.parent.mkdir(parents=True, exist_ok=True)
        dl.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ip, di)
        cnt["images"] += 1
        lp, kept = _find_label(ip, root), []
        for ln in (lp.read_text(encoding="utf-8", errors="ignore").splitlines() if lp else []):
            parts = ln.strip().split()
            if len(parts) < 5: continue
            m = id_map.get(int(float(parts[0])))
            if m is None: cnt["dropped_boxes"] += 1
            else:
                kept.append(" ".join([str(m), *parts[1:5]]))
                cnt["kept_0" if m == 0 else "kept_1"] += 1
        dl.write_text("\n".join(kept) + ("\n" if kept else ""), encoding="utf-8")
    (out / "classes.txt").write_text("flammable\nnon_flammable\n", encoding="utf-8")
    (out / "data.yaml").write_text(f"path: {out.as_posix()}\ntrain: images/train\nval: images/val\nnames:\n  0: flammable\n  1: non_flammable\n", encoding="utf-8")
    return cnt


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Audit or remap 2-class corridor dataset (0 易燃物 / 1 不易燃物)")
    ap.add_argument("--input", help="YOLO dir or .zip archive to audit")
    ap.add_argument("--remap-roboflow", help="Roboflow data.yaml or dir to remap into 0/1")
    ap.add_argument("--out", help="Output dir for --remap-roboflow")
    ap.add_argument("--json", dest="json_out", help="Optional JSON report path")
    ap.add_argument("--holdout", action="append", default=[], help="Locked test set dir/zip (Group A / B); repeatable. Any overlap with --input fails the audit.")
    ap.add_argument("--confirm-mapping", action="store_true", help="Actually write the remapped dataset (without it only the mapping table is printed)")
    ap.add_argument("--prefix", help="Filename prefix for remapped files (default: source folder name)")
    args = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        try: stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError): pass
    if args.remap_roboflow:
        if not args.out: ap.error("--remap-roboflow requires --out")
        print("Class mapping (source -> target):")
        for cid, nm, _tgt, why in mapping_table(args.remap_roboflow):
            print(f"  {cid:>3}  {nm:<30} -> {why}")
        if not args.confirm_mapping:
            print("Review the table above, then re-run with --confirm-mapping to write files. Spot-check 30 images afterwards.")
            return 2
        c = remap_roboflow_dataset(args.remap_roboflow, args.out, prefix=args.prefix)
        print(f"[remap] images={c['images']} class0={c['kept_0']} class1={c['kept_1']} dropped={c['dropped_boxes']} -> {args.out}")
        if not args.input: return 0
    if not args.input: ap.error("Provide --input or --remap-roboflow")
    rep = audit_dataset(args.input, holdouts=args.holdout)
    print(f"Audit {rep['input']}: imgs={rep['total_images']} c0={rep['class_0_boxes']} c1={rep['class_1_boxes']} empty={rep['empty_images']} low_res={rep['low_res_images']} leaks={rep['exact_cross_split_leaks']}/{rep['near_cross_split_leaks']}")
    if args.holdout:
        print(f"Holdout leakage vs {len(args.holdout)} test set(s): {rep['holdout_leaks']} pair(s)")
        for pr in rep["holdout_leak_pairs"][:20]: print(f"  LEAK {pr['train']}  <->  {pr['holdout']}  ({pr['kind']})")
    print("Warnings: " + ("; ".join(rep["warnings"]) if rep["warnings"] else "NONE (PASS)"))
    if args.json_out: Path(args.json_out).write_text(json.dumps(rep, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0 if not rep["illegal_classes"] and rep["malformed_label_count"] == 0 and rep["holdout_leaks"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
