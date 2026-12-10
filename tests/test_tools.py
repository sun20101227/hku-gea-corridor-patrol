"""Unit & integration tests for tools/ (audit_dataset, eval_real_photos, benchmark_baseline_diff)."""

from __future__ import annotations

import io
import json
import re
import shutil
import sys
import tempfile
import unittest
from unittest import mock
import zipfile
from pathlib import Path

import cv2
import numpy as np

from tools.audit_dataset import _map_class_name, audit_dataset, main as audit_main, remap_roboflow_dataset
from tools.benchmark_baseline_diff import benchmark_baseline_diff, main as bench_main
from tools.eval_real_photos import _imwrite_unicode, categorize_image, evaluate_real_photos, main as eval_main


def _make_scene(seed: int, w: int = 640, h: int = 480, brightness: int = 165) -> np.ndarray:
    rng = np.random.default_rng(seed)
    img = np.full((h, w, 3), (brightness, brightness, brightness), dtype=np.uint8)
    for x in range(24, w, 48):
        cv2.line(img, (x, 0), (x, h), (max(0, brightness - 35), max(0, brightness - 35), max(0, brightness - 35)), 1)
    for y in range(24, h, 42):
        cv2.line(img, (0, y), (w, y), (max(0, brightness - 30), max(0, brightness - 30), max(0, brightness - 30)), 1)
    for _ in range(14):
        x = int(rng.integers(20, max(25, w - 60)))
        y = int(rng.integers(20, max(25, h - 60)))
        cv2.rectangle(img, (x, y), (x + 32, y + 28), (60, 80, 120), 2)
    return img


class TestDatasetAuditTool(unittest.TestCase):
    def test_valid_two_class_zip_passes_cleanly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            zpath = root / "Labeled_data.zip"
            with zipfile.ZipFile(zpath, "w") as zf:
                for idx in range(10):
                    split = "train" if idx < 8 else "val"
                    img = _make_scene(100 + idx, 640, 480)
                    ok, buf = cv2.imencode(".jpg", img)
                    self.assertTrue(ok)
                    zf.writestr(f"images/{split}/img_{idx:02d}.jpg", buf.tobytes())
                    if idx == 9:
                        lbl = ""  # 10% empty corridor negative
                    elif idx % 2 == 0:
                        lbl = "0 0.50 0.65 0.24 0.30\n"
                    else:
                        lbl = "1 0.45 0.62 0.22 0.28\n"
                    zf.writestr(f"labels/{split}/img_{idx:02d}.txt", lbl)

            rep = audit_dataset(zpath)
            self.assertTrue(rep["passed"], msg=f"unexpected warnings: {rep['warnings']}")
            self.assertEqual(rep["total_images"], 10)
            self.assertEqual(rep["class_0_boxes"], 5)
            self.assertEqual(rep["class_1_boxes"], 4)
            self.assertEqual(rep["empty_images"], 1)
            self.assertEqual(rep["illegal_classes"], [])
            self.assertEqual(rep["exact_cross_split_leaks"], 0)
            self.assertEqual(rep["near_cross_split_leaks"], 0)

    def test_illegal_class_low_res_portrait_and_leakage_detected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for sp in ("train", "val"):
                (root / "images" / sp).mkdir(parents=True)
                (root / "labels" / sp).mkdir(parents=True)

            # Low-res portrait thumbnails (144x256) + exact duplicate train<->val leak + near-dup leak
            dup_img = _make_scene(7, w=144, h=256)
            near_dup = np.clip(dup_img.astype(np.int16) + 2, 0, 255).astype(np.uint8)
            cv2.imwrite(str(root / "images/train/a.jpg"), dup_img)
            cv2.imwrite(str(root / "images/val/a_leak.jpg"), dup_img)
            cv2.imwrite(str(root / "images/val/a_near.jpg"), near_dup)
            cv2.imwrite(str(root / "images/train/b.jpg"), _make_scene(8, w=144, h=256))

            # Illegal class 2 + out-of-bounds bbox
            (root / "labels/train/a.txt").write_text("2 0.5 0.5 0.3 0.3\n0 1.4 0.5 0.2 0.2\n", encoding="utf-8")
            (root / "labels/train/b.txt").write_text("0 0.5 0.5 0.2 0.2\n", encoding="utf-8")
            (root / "labels/val/a_leak.txt").write_text("0 0.5 0.5 0.2 0.2\n", encoding="utf-8")
            (root / "labels/val/a_near.txt").write_text("", encoding="utf-8")

            rep = audit_dataset(root)
            self.assertFalse(rep["passed"])
            self.assertEqual(rep["illegal_classes"], [2])
            self.assertGreaterEqual(rep["malformed_label_count"], 1)
            self.assertEqual(rep["low_res_images"], 4)
            self.assertEqual(rep["portrait_images"], 4)
            self.assertGreaterEqual(rep["exact_cross_split_leaks"], 1)
            self.assertGreaterEqual(rep["near_cross_split_leaks"], 1)

            json_out = root / "audit.json"
            rc = audit_main(["--input", str(root), "--json", str(json_out)])
            self.assertEqual(rc, 1)
            self.assertTrue(json_out.is_file())
            self.assertEqual(json.loads(json_out.read_text(encoding="utf-8"))["illegal_classes"], [2])

    def test_remap_roboflow_strictly_maps_to_0_and_1_and_drops_unlisted(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "rf_src"
            out = root / "rf_out"
            (src / "train/images").mkdir(parents=True)
            (src / "train/labels").mkdir(parents=True)
            (src / "data.yaml").write_text(
                "names: ['Box', 'Cart', 'Door', 'Ladder', 'Person']\n", encoding="utf-8"
            )
            cv2.imwrite(str(src / "train/images/s1.jpg"), _make_scene(11, 640, 480))
            (src / "train/labels/s1.txt").write_text(
                "0 0.5 0.6 0.2 0.2\n1 0.3 0.6 0.2 0.2\n2 0.8 0.5 0.1 0.4\n3 0.7 0.6 0.1 0.3\n4 0.2 0.5 0.1 0.3\n",
                encoding="utf-8",
            )

            counts = remap_roboflow_dataset(src, out)
            self.assertEqual(counts, {"images": 1, "kept_0": 1, "kept_1": 2, "dropped_boxes": 2})
            remapped = (out / "labels/train/rf_src__s1.txt").read_text(encoding="utf-8").splitlines()
            self.assertEqual([ln.split()[0] for ln in remapped], ["0", "1", "1"])
            self.assertTrue((out / "images/train/rf_src__s1.jpg").is_file())
            yaml_text = (out / "data.yaml").read_text(encoding="utf-8")
            self.assertIn("0: flammable", yaml_text)
            self.assertIn("1: non_flammable", yaml_text)

            # CLI without --confirm-mapping only prints the table and writes nothing
            out2 = root / "rf_out2"
            self.assertEqual(audit_main(["--remap-roboflow", str(src), "--out", str(out2)]), 2)
            self.assertFalse(out2.exists())

    def test_real_corridor_labels_follow_explicit_taxonomy(self) -> None:
        # Gate 3 P0-7: fixtures are never clutter; no substring false hits.
        for raw in ("fire_hose_box", "hydrant_box", "electrical_box", "mailbox", "gas_meter",
                    "fire_extinguisher", "door", "exit_sign", "person", "wallpaper", "chair",
                    "candle", "unknown_thing"):
            self.assertIsNone(_map_class_name(raw), msg=raw)
        for raw in ("steel_box", "metal_box", "metal_cabinet", "toolbox", "metal_shoe_rack",
                    "bicycle", "glass_bottle", "flower_pot"):
            self.assertEqual(_map_class_name(raw), 1, msg=raw)
        for raw in ("cardboard_box", "paper", "plastic_bag", "sofa", "stroller", "luggage",
                    "mattress", "wooden_cabinet", "fridge", "washing_machine", "ebike"):
            self.assertEqual(_map_class_name(raw), 0, msg=raw)

    def test_holdout_leakage_between_training_set_and_group_a(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            train, group_a = root / "train_set", root / "group_a"
            train.mkdir(); group_a.mkdir()
            for i in range(3):
                cv2.imwrite(str(train / f"t{i}.jpg"), _make_scene(100 + i, 640, 480))
            for i in range(2):
                cv2.imwrite(str(group_a / f"a{i}.jpg"), _make_scene(200 + i, 640, 480))
            clean = audit_dataset(train, holdouts=[group_a])
            self.assertEqual(clean["holdout_leaks"], 0)
            # Copy one Group A photo into the training set -> must be caught and fail the CLI
            shutil.copy2(group_a / "a1.jpg", train / "copied.jpg")
            leaky = audit_dataset(train, holdouts=[group_a])
            self.assertGreaterEqual(leaky["holdout_leaks"], 1)
            self.assertTrue(any(p["train"] == "copied.jpg" and p["kind"] == "exact" for p in leaky["holdout_leak_pairs"]))
            self.assertEqual(audit_main(["--input", str(train), "--holdout", str(group_a)]), 1)

    def test_p0_1_compound_flammable_vs_non_flammable_mapping(self) -> None:
        # P0-1 regression: flammable compounds containing bike/can/bottle/cart MUST map to 0!
        for raw in (
            "ebike", "e-bike", "e_bike", "electric_bicycle", "electric_bike",
            "motorbike", "scooter", "gas_can", "fuel_can", "trash_can",
            "garbage_can", "plastic_bottle", "wood_cart", "cardboard_box", "0易燃物",
        ):
            self.assertEqual(_map_class_name(raw), 0, msg=f"expected class 0 for {raw!r}")

        # Genuine non-flammable items MUST map to 1!
        for raw in (
            "bicycle", "bike", "metal_cart", "Cart", "aluminum_can", "metal_can",
            "glass_bottle", "metal_chair", "Ladder", "wheelchair", "1不易燃物", "non-flammable",
        ):
            self.assertEqual(_map_class_name(raw), 1, msg=f"expected class 1 for {raw!r}")

        # Unlisted / ambiguous classes MUST be dropped (None), no substring false hits!
        for raw in ("Door", "Person", "Chair", "candle"):
            self.assertIsNone(_map_class_name(raw), msg=f"expected None for {raw!r}")


class TestEvalRealPhotosTool(unittest.TestCase):
    def test_v1_vs_v2_integer_counts_error_categories_and_failure_cards(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            imgs = root / "images"
            lbls = root / "labels"
            out = root / "eval_out"
            imgs.mkdir()
            lbls.mkdir()

            # 7 lossless PNG images testing all 7 categories
            specs = [
                ("01_ok.png", 160, "0 0.50 0.60 0.30 0.30\n"),
                ("02_swap01.png", 160, "0 0.50 0.60 0.30 0.30\n"),
                ("03_swap10.png", 160, "1 0.50 0.60 0.30 0.30\n"),
                ("04_small.png", 160, "0 0.50 0.60 0.10 0.10\n"),   # area 0.01 < 0.04
                ("05_dark.png", 30, "0 0.50 0.60 0.30 0.30\n"),     # brightness < 60
                ("06_miss.png", 160, "1 0.50 0.60 0.30 0.30\n"),
                ("07_empty.png", 160, ""),
            ]
            # Encode a unique pixel marker at (0,0) so mock predictor knows which image it got
            for idx, (fname, bri, lbl) in enumerate(specs):
                im = _make_scene(200 + idx, 320, 240, brightness=bri)
                im[0, 0, 0] = idx
                cv2.imwrite(str(imgs / fname), im)
                (lbls / f"{Path(fname).stem}.txt").write_text(lbl, encoding="utf-8")

            box_big = (0.35, 0.45, 0.65, 0.75)
            box_small = (0.45, 0.55, 0.55, 0.65)

            def pred_v1(frame: np.ndarray) -> list[dict]:
                idx = int(frame[0, 0, 0])
                if idx == 0:
                    return [{"cls": 0, "conf": 0.90, "bbox": box_big}]
                if idx == 1:
                    return [{"cls": 1, "conf": 0.75, "bbox": box_big}]  # swap 0->1
                if idx == 2:
                    return [{"cls": 0, "conf": 0.72, "bbox": box_big}]  # swap 1->0
                if idx in (3, 4, 5):
                    return []  # missed_small, missed_dark, missed_other
                return [{"cls": 0, "conf": 0.65, "bbox": box_big}]      # false_positive on empty

            def pred_v2(frame: np.ndarray) -> list[dict]:
                idx = int(frame[0, 0, 0])
                if idx in (0, 1, 4):
                    return [{"cls": 0, "conf": 0.91, "bbox": box_big}]
                if idx in (2, 5):
                    return [{"cls": 1, "conf": 0.89, "bbox": box_big}]
                if idx == 3:
                    return [{"cls": 0, "conf": 0.82, "bbox": box_small}]
                return []  # empty corridor fixed too -> 7/7 correct!

            res = evaluate_real_photos(imgs, pred_v1, lbls, predictor_v2=pred_v2, out_dir=out)
            self.assertEqual(res["total"], 7)
            self.assertEqual(res["v1_correct"], 1)
            self.assertEqual(res["v2_correct"], 7)
            self.assertEqual(res["headline"], "v1：7 张里认对 1 张；v2：7 张里认对 7 张")
            for k in ("correct", "class_swap_0_to_1", "class_swap_1_to_0", "missed_small", "missed_dark", "missed_other", "false_positive"):
                self.assertEqual(res["v1_counts"][k], 1, msg=f"v1 category {k}")
            self.assertEqual(len(res["failure_cards"]), 3)
            for fc in res["failure_cards"]:
                self.assertTrue(Path(fc).is_file())

            report_md = Path(res["report_path"]).read_text(encoding="utf-8")
            self.assertIn("v1：7 张里认对 1 张；v2：7 张里认对 7 张", report_md)
            # Section 6 rule: NO decimal percentages like 85.0%
            self.assertIsNone(re.search(r"\d+\.\d+%", report_md))

    def test_missing_model_exits_cleanly_without_faking_accuracy(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            imgs = Path(tmp) / "imgs"
            imgs.mkdir()
            cv2.imwrite(str(imgs / "a.jpg"), _make_scene(1))
            rc = eval_main(["--model", str(Path(tmp) / "does_not_exist.pt"), "--images", str(imgs)])
            self.assertEqual(rc, 2)

    def test_unicode_chinese_paths_unlabeled_mode_and_imgsz_forwarding(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "测试_中文路径"
            imgs = root / "A组_20张"
            out = root / "输出_报告"
            imgs.mkdir(parents=True)
            img_file = imgs / "楼道_纸箱01.png"
            self.assertTrue(_imwrite_unicode(img_file, _make_scene(77, 320, 240)))

            box = (0.30, 0.40, 0.65, 0.80)
            # Without --labels, detections MUST NOT be counted as false_positive!
            res = evaluate_real_photos(
                imgs,
                predictor_v1=lambda _f: [{"cls": 0, "conf": 0.88, "bbox": box}],
                labels_dir=None,
                out_dir=out,
            )
            self.assertFalse(res["has_gt"])
            self.assertIsNone(res["v1_correct"])
            self.assertEqual(res["v1_counts"]["false_positive"], 0)
            self.assertEqual(res["unlabeled_predictions"]["v1_boxes"], 1)
            self.assertTrue((out / "cmp_楼道_纸箱01.jpg").is_file())
            report_text = Path(res["report_path"]).read_text(encoding="utf-8")
            self.assertIn("--labels", report_text)

            # Verify --imgsz is forwarded from CLI main() into _load_yolo_predictor
            captured: list[tuple[Path, float, int]] = []

            def _fake_loader(model_path: Path, conf: float, imgsz: int = 416):
                captured.append((model_path, conf, imgsz))
                return lambda _f: [{"cls": 0, "conf": 0.90, "bbox": box}]

            with mock.patch("tools.eval_real_photos._load_yolo_predictor", side_effect=_fake_loader):
                rc = eval_main([
                    "--model", str(root / "v1.pt"),
                    "--images", str(imgs),
                    "--imgsz", "320",
                    "--out", str(out / "cli_out"),
                ])
            self.assertEqual(rc, 0)
            self.assertEqual(len(captured), 1)
            self.assertEqual(captured[0][2], 320)

    def test_same_class_iou_matched_before_cross_class_swap(self) -> None:
        gt = [
            {"cls": 0, "bbox": (0.20, 0.40, 0.50, 0.80)},
            {"cls": 1, "bbox": (0.25, 0.40, 0.55, 0.80)},
        ]
        preds = [
            {"cls": 1, "conf": 0.95, "bbox": (0.25, 0.40, 0.55, 0.80)},
            {"cls": 0, "conf": 0.85, "bbox": (0.20, 0.40, 0.50, 0.80)},
        ]
        self.assertEqual(categorize_image(gt, preds, brightness=150.0, iou_thresh=0.5), "correct")


class TestBenchmarkBaselineDiffTool(unittest.TestCase):
    def test_benchmark_clear_lighting_clutter_and_misaligned(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ref = _make_scene(55, 640, 480, brightness=170)
            cv2.rectangle(ref, (30, 30), (150, 120), (235, 238, 240), cv2.FILLED)
            cv2.putText(ref, "EXIT A", (40, 82), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (30, 130, 40), 2)
            cv2.rectangle(ref, (470, 30), (605, 120), (235, 238, 240), cv2.FILLED)
            cv2.putText(ref, "SPOT A", (482, 82), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (40, 40, 160), 2)
            ref_path = root / "ref.jpg"
            cv2.imwrite(str(ref_path), ref)

            clear_dir = root / "clear"
            light_dir = root / "lighting"
            clutter_dir = root / "clutter"
            for d in (clear_dir, light_dir, clutter_dir):
                d.mkdir()

            # Clear: identical + slight 8px camera jitter
            cv2.imwrite(str(clear_dir / "c1.jpg"), ref)
            m_jit = cv2.getRotationMatrix2D((320, 240), 1.5, 1.0)
            m_jit[0, 2] += 8
            cv2.imwrite(str(clear_dir / "c2.jpg"), cv2.warpAffine(ref, m_jit, (640, 480)))

            # Lighting: 65% global dim + sharp diagonal shadow
            cv2.imwrite(str(light_dir / "l1.jpg"), np.clip(ref.astype(np.float32) * 0.65, 0, 255).astype(np.uint8))
            yy, xx = np.mgrid[0:480, 0:640]
            sh = ref.astype(np.float32)
            sh[(xx * 0.75 + yy * 0.65) > 420] *= 0.55
            cv2.imwrite(str(light_dir / "l2.jpg"), np.clip(sh, 0, 255).astype(np.uint8))

            # Clutter: brown cardboard box inside ROI + severe 28-deg rotated misaligned frame
            box_img = ref.copy()
            cv2.rectangle(box_img, (240, 260), (410, 410), (75, 118, 172), cv2.FILLED)
            cv2.imwrite(str(clutter_dir / "k1.jpg"), box_img)
            m_bad = cv2.getRotationMatrix2D((320, 240), 28.0, 1.0)
            cv2.imwrite(str(clutter_dir / "k2_misaligned.jpg"), cv2.warpAffine(ref, m_bad, (640, 480)))

            res = benchmark_baseline_diff(ref_path, clear_dir, light_dir, clutter_dir)
            self.assertEqual(res["clear_fp_rate"], 0.0)
            self.assertEqual(res["lighting_fp_rate"], 0.0)
            self.assertEqual(res["groups"]["clutter"]["BLOCKED"], 1)
            self.assertEqual(res["groups"]["clutter"]["MISALIGNED"], 1)
            self.assertIn("空楼道(Clear)", res["markdown"])

            md_out = root / "bench.md"
            rc = bench_main(["--ref", str(ref_path), "--clear-dir", str(clear_dir), "--out", str(md_out)])
            self.assertEqual(rc, 0)
            self.assertTrue(md_out.is_file())

    def test_cli_mains_survive_cp1252_console_streams(self) -> None:
        """bench_main / eval_main print Chinese paths; a cp1252 console must not raise UnicodeEncodeError."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "真实楼道_编码测试"
            clear_dir = root / "空楼道"
            clear_dir.mkdir(parents=True)
            ref_path = root / "参考图.jpg"
            self.assertTrue(_imwrite_unicode(ref_path, _make_scene(7)))
            self.assertTrue(_imwrite_unicode(clear_dir / "畅通.jpg", _make_scene(7)))
            out_raw, err_raw = io.BytesIO(), io.BytesIO()
            out = io.TextIOWrapper(out_raw, encoding="cp1252", errors="strict", write_through=True)
            err = io.TextIOWrapper(err_raw, encoding="cp1252", errors="strict", write_through=True)
            with mock.patch.object(sys, "stdout", out), mock.patch.object(sys, "stderr", err):
                rc_bench = bench_main(["--ref", str(ref_path), "--clear-dir", str(clear_dir)])
                rc_eval = eval_main(["--model", str(root / "不存在.pt"), "--images", str(clear_dir)])
            self.assertEqual(rc_bench, 0)
            self.assertEqual(rc_eval, 2)
            self.assertIn("不存在.pt", err_raw.getvalue().decode("utf-8"))

    def test_benchmark_unicode_chinese_paths(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "真实楼道基准_测试"
            clear_dir = root / "空楼道_晴天"
            clear_dir.mkdir(parents=True)
            ref = _make_scene(99, 640, 480, brightness=170)
            ref_path = root / "参考图_A点.jpg"
            self.assertTrue(_imwrite_unicode(ref_path, ref))
            self.assertTrue(_imwrite_unicode(clear_dir / "畅通_01.jpg", ref))

            res = benchmark_baseline_diff(ref_path, clear_dir=clear_dir)
            self.assertEqual(res["total_frames"], 1)
            self.assertEqual(res["clear_fp_rate"], 0.0)


if __name__ == "__main__":
    unittest.main()
