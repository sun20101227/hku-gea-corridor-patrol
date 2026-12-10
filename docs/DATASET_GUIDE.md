# 数据集与训练指南（V3 易燃物巡查 2 类模型）

> 适用：`monster maker` 组，从拍照、标注、训练、评估到 Pi 5 部署的完整流程。
> 现状：仓库内尚无训练好的 `best.pt` 与真实照片；本文是 v1/v2 的操作规范。
> 评估口径见 `tools/eval_real_photos.py`；诚实分级（T1–T4）见 `CONTRIBUTING.md`。

---

## 1. 类别：只有 2 类，顺序固定

| ID | 推荐类名 | 中文 | 系数 |
|----|----------|------|------|
| 0 | `flammable` | 易燃物 | 2.0 |
| 1 | `non_flammable` | 不易燃物 | 0.2 |

- **不要加第 3 类**。“认不出”（`unknown`）不是训练类，而是后端基准图差分 >5% 且无框覆盖时自动产生的。
- 后端 `backend/vision/yolo_detector.py` 的 `_classify_label` 按**类名**识别，请只用以下写法之一：
  `flammable` / `non_flammable`，`易燃物` / `不易燃物`，`0易燃物` / `1不易燃物`。
  其它名字（如 `class0`、`box`、`fire_risk`、`safe`）会被**静默当成 unknown**，分数全错且没有报错。
- 类名顺序必须是 0=易燃、1=不易燃。在 Labeler 里先建 `flammable` 再建 `non_flammable`。

## 2. 标注规则

1. **每个实例都要框**：同一张图里所有目标物都要标，漏标会被模型学成“背景”。
2. **按材质判断**：纸箱、纸张、塑料袋、泡沫、布料、木制品 → 0；金属椅、金属推车、铁梯、玻璃/金属容器 → 1。
3. **混合物分开标**：金属推车上放纸箱 → 推车框 1，纸箱框 0，各自独立。
4. **永远不标楼宇固定设施**：消防栓箱、灭火器、电表箱、门、指示牌、信箱、管道、垃圾槽口等。它们是环境的一部分，由基准图吸收。
5. **人不标**（人由 `yolo11n.pt` 负责）。
6. **拿不准就整张丢弃**，不要猜。看不清材质、严重遮挡、只露一角的图都不要。
7. 框要贴紧物体可见部分，不要包含大片地面或墙。

## 3. 先锁定测试集，再训练

开始任何训练前先锁定并**单独标注**：

- **Group A**：20 张真实走廊照片（实际巡查点位），是主评估集。
- **Group B**：20 张场地道具照片（比赛/演示现场的物品）。

规则：
- 锁定后放在单独文件夹，**永不放入训练集**，也不要拿同一时间同一场景的相邻帧去训练。
- Group A/B 与训练集分开标注、分开导出（各自一个 `Labeled_data.zip`）。
- 记录锁定日期与文件清单（建议在文件夹内放 `MANIFEST.txt` 写文件名 + SHA256）。

## 4. Workshop Labeler 操作步骤

网址：<https://hkuenggal.github.io/yolo-dataset-labeler/>

1. 在电脑上**新建一个空文件夹**作为工作区，把照片放进去后在 Labeler 中打开。
2. 先在类别栏输入 `flammable`、`non_flammable`，**点 Save Classes**，再开始画框（否则类别 ID 会乱）。
3. 快捷键：
   - `B` 画框，`V` 选择/移动
   - `A` / `D` 上一张 / 下一张
   - `1`–`9` 切换类别（1=flammable，2=non_flammable）
   - `Ctrl+S` 保存当前图
4. 背景图（没有任何目标物）：点 **Save → “No Object”**，生成空标签，不要直接跳过。
5. 全部完成后点 **Download Labeled_data.zip**。
6. 训练走 Notion **Part 5B Step 1** 的 Colab notebook（见 §7A），或走本地路线（§7B）。

## 5. 拍摄要求

- **用实际部署的 USB 摄像头**，640×480，放在**云台实际高度**拍摄；不要用手机代替（视角、畸变、噪声不同）。
- 覆盖不同光照（白天/夜间/灯光不均）、不同距离、部分遮挡。
- **5–10% 背景图**：只有走廊和固定设施（消防栓箱、灭火器、电表箱等）没有目标物，用于压低误报。
- 现实的 v1 目标：**每类 150–200 个框**。
- 避免连拍重复：同一场景移动物体或换角度后再拍，几乎相同的帧只留一张（审计工具会查 dHash 近重复）。

## 6. 审计与泄漏检查

```bash
python tools/audit_dataset.py --input Labeled_data.zip --json audit.json
```

输出示例：`imgs=… c0=… c1=… empty=… low_res=… leaks=x/y`，检查：
- `c0`、`c1` 都接近目标数量，类别不要严重失衡；
- `empty` 约为 5–10%；
- `low_res` 应为 0（低于 640×480 的图要换掉）。

**训练集 vs Group A 泄漏检查技巧**：建一个临时文件夹，

```
leak_check/
  train/   ← 训练集全部图片（及 labels）
  val/     ← Group A 的 20 张
```

```bash
python tools/audit_dataset.py --input leak_check
```

期望 **`leaks=0/0`**（精确 MD5 / dHash≤4 近重复都为 0）。不为 0 就从训练集中删除对应图片。

## 7. 训练

### 7A. Colab 路线（Notion Part 5B Step 1）检查清单

- [ ] 模型 `yolo11n.pt`
- [ ] `imgsz=640`（训练用 640；Pi 上推理是 416）
- [ ] `epochs=100`，`patience=30`
- [ ] 训练/验证划分**按拍摄批次（session）**分，不要随机按图片分（否则相邻帧泄漏，验证分数虚高）
- [ ] 类别 0=flammable、1=non_flammable
- [ ] 下载 `runs/detect/train/weights/best.pt`

### 7B. 本地路线（Windows + RTX 3060 Laptop 6GB）

一次性环境（已在本机建好于 `C:\yolo-work\.venv`；其它电脑照做）：

```powershell
C:\Users\<you>\AppData\Local\Programs\Python\Python311\python.exe -m venv C:\yolo-work\.venv
C:\yolo-work\.venv\Scripts\python.exe -m pip install --upgrade pip
C:\yolo-work\.venv\Scripts\python.exe -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cu126
C:\yolo-work\.venv\Scripts\python.exe -m pip install ultralytics
C:\yolo-work\.venv\Scripts\python.exe -c "import torch; print(torch.cuda.is_available(), torch.cuda.get_device_name(0))"
```

最后一行必须打印 `True ...`，否则是 CPU 版 torch。

数据目录与 `data.yaml` 模板（`C:\yolo-work\data\v1\data.yaml`）：

```yaml
path: C:/yolo-work/data/v1
train: images/train
val: images/val
names:
  0: flammable
  1: non_flammable
```

```
C:\yolo-work\data\v1\
  images\train\  labels\train\
  images\val\    labels\val\     ← 按拍摄批次划出的验证集（不是 Group A）
```

训练：

```powershell
C:\yolo-work\.venv\Scripts\activate
yolo detect train data=C:\yolo-work\data\v1\data.yaml model=C:\yolo-work\yolo11n.pt imgsz=640 epochs=100 patience=30 device=0 batch=16 workers=2 seed=0 project=C:\yolo-work\runs name=v1
```

- 6GB 显存若 OOM，改 `batch=8`。
- 产物：`C:\yolo-work\runs\v1\weights\best.pt`。

## 8. 评估（Group A，Pi 同分辨率）

```powershell
$env:PYTHONIOENCODING = "utf-8"
C:\yolo-work\.venv\Scripts\python.exe tools\eval_real_photos.py --model C:\yolo-work\runs\v1\weights\best.pt --images group_a_20\ --labels group_a_labels\ --imgsz 416 --out eval_out
```

- `--imgsz 416`：与 Pi 5 上的推理分辨率一致。
- **`--labels` 必须给**：没有真值标签就只能看“有没有框”，不能报告精度。
- 同时比较 v1/v2：加 `--model-v2 C:\yolo-work\runs\v2\weights\best.pt`。
- 这是 T2/T3 级证据（真实照片离线评估），不是 Pi 实机签收（T4）。

## 9. v2 迭代规则

- **只改数据，不改配方**：同样的 `yolo11n.pt`、`imgsz`、`epochs`、`patience`、`seed`，这样 v1→v2 的差异才可归因。
- 可以针对 v1 的错误补拍新场景，但**不要重拍 Group A 的场景/物品摆放**。
- 报告中必须**如实披露**：v2 的补拍方向参考了 Group A 上的错误，因此 v2 在 Group A 上的提升有一定乐观偏差；如条件允许，再用 Group B 做旁证。

## 10. Pi 5 部署检查清单

- [ ] 把 `best.pt` **和** `yolo11n.pt` 一起复制到仓库根目录或 `models/`（后端只在这两处查找，不会自动下载）。
- [ ] 启动：`python3 -m backend.main --port 8000 --serial auto --cam 0 --model best.pt`
- [ ] 日志必须出现 `UltralyticsYoloDetector initialized`。
- [ ] 若出现 `Falling back to MockYoloDetector`，说明模型**没有加载**，当前检测结果是模拟的，不能作为任何真实结果。
- [ ] 不要用 NCNN 导出目录（`best_ncnn_model/`），只用 `.pt`。
- [ ] 记录 `best.pt` 的 SHA256（`sha256sum best.pt`），写入测试记录，确保评估与部署是同一个文件。
