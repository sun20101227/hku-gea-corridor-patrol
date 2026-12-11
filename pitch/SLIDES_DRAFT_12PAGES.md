# 楼道易燃物巡检 · 12 页答辩幻灯片完整文字稿与版式蓝图
# Corridor Flammable Clutter Patrol — 12-Slide Pitch Deck Draft & Visual Blueprint

- **团队 / Team**：monster maker 组
- **课程 / Event**：HKU GEA AI Workshop（2026-12-10）
- **时长约束 / Timing**：5 分钟汇报（目标控制在 4 分 45 秒，含现场/录屏演示）+ 3 分钟评委问答
- **交付要求 / Submission**：21:30 幻灯片定稿；22:30 前（死线 23:59）同时提交 **PPTX + PDF** 至 kjwong@hku.hk
- **设计基调 / Visual Style**：高对比浅色画布（#F5F5F7 灰白底 + 深炭灰主字 + 少量红/橙/绿风险语义色），每页一个视觉重心，正文每条不超过 22 字（英文不超过 18 词），留白充足，绝不贴代码段。

---

## 评分标准对齐速查（HKU GEA Part 5 Rubric）

| 评分维度（权重） | 对应页码 | 本组得分锚点 |
|---|---|---|
| **Problem Definition & Impact (20%)** | Slide 1, 2 | 法规条文 + 香港消防处 2024/2026 执法数据 + 伦敦消防局 GN84 真实案例 + UN SDG 11.1 & 11.5 |
| **Innovation & Originality (25%)** | Slide 3, 4, 6, 7 | 主打“按历史自己调整”动态排班 + 火灾隐患分排序 + 出口堵塞即报 + 基准差分与明确拒识 + 四行对比表 |
| **AI Application & Data Understanding (20%)** | Slide 8, 9 | 严格两类（0 易燃物 / 1 不易燃物）+ 几何测占道 + 主动淘汰有泄露/错标的公开数据 + 同 20 张真图 v1→v2 迭代 |
| **Technical Feasibility (25%)** | Slide 5, 10, 11 | ORB/ArUco 诚实定位为现成工具 + 30 分钟结构化实测 + 真实错例剖析 + 单一核心局限 + 1 周真楼测试与三步推广 |
| **Presentation & Q&A (10%)** | 全 12 页 + Slide 12 | 4 分 45 秒节奏留白 + 透明参考文献/开源协议/生成式 AI 披露表 + 21 张高频问答卡 |

---

## 21:30 定稿前实测数据回填清单（Fill-In Checklist）

> **诚实评测红线**：所有离线仿真或脚本单元测试仅属于 **“流程集成自测（不代表识别准确率）”**，严禁写入 Slide 9 / Slide 10 当作模型识别率。以下空位必须全部回填真实照片与真实摄像头实测的**整数结果**（不写 85.0% 这类小数百分比），未测项如实标注“待测”，绝不估算或编造：

1. **Slide 5 & 10**：认地点实测命中数 [待填实测：15 次认对 X 次] 与最终采用方式 [待填：ORB 或 ArUco]
2. **Slide 8 & 12**：最终训练采用的合规数据集名称、链接与各库实际抽取张数/框数
3. **Slide 9**：[待填：A组20张实测] 同一套 20 张真实室内楼道照的 v1 → v2 整数对比（如 20 张里认对 X 张 → Y 张），以及 B 组 20 张会场道具照流程测试记录
4. **Slide 10**：[待填：30分钟实测] 6 项真机实测数据、树莓派 5（Raspberry Pi 5）CPU 推理延迟（ms / FPS），以及 2–3 个真实错例截图与原因（真实树莓派 5 实测与自训 2 类 best.pt 结果待现场回填）
5. **Slide 12**：生成式 AI 披露表中组内实际使用的具体工具名称

---

## Slide 1 · 封面 / Cover

### 中文版面文字（直接上页）
- **主标题**：Burn List（楼道易燃物巡检）
- **副标题**：按火灾隐患排序、按历史自己调整的高层楼道巡检助手
- **底部信息**：monster maker 组 ｜ HKU GEA AI Workshop ｜ 2026 年 12 月 10 日

### English Slide Text (Ready to Drop In)
- **Title**: Corridor Flammable Clutter Patrol
- **Subtitle**: Fuel-Weighted Fire Hazard Prioritization & History-Driven Inspection for High-Rise Corridors
- **Footer**: Team monster maker | HKU GEA AI Workshop | 10 December 2026

### 版式与视觉建议 / Visual Layout Notes
- **左 45%**：左对齐大号无衬线标题 + 一行副标题 + 极简团队标签，上方和底部留出至少 25% 呼吸空白。
- **右 55%**：一张高清晰度主界面实拍图或系统截屏（展示绿色“必须畅通区域”多边形、高危隐患分标签与右侧清理顺序表），带 12px 圆角与柔和阴影。
- **注意**：封面不出现具体某一种物品名称，也不堆砌技术缩写。

---

## Slide 2 · 问题与证据 / Problem & Evidence

### 中文版面文字（直接上页）
- **页眉标题**：楼道杂物清不完，物业不知道先清哪一堆
- **受影响人群**：高层住宅住户（唯一逃生通道变窄、起火后浓烟封路）与一线物业管理员（人手有限、只能凭经验或等投诉）
- **明确法规与香港执法现状**：
  - 内地《高层民用建筑消防安全管理规定》（应急管理部令第 5 号）**第 28 条**：严禁在疏散通道、安全出口堆放物品。
  - 香港消防处：2024 年发出 **8,050 张**消除火警危险通知书（较 2023 年 **3,673 张**大幅上升），全年接获 **16,640 宗**火警危险紧急投诉。
  - **2026 年 1 月 13 日**港府新闻公报：消防处援引《消防（消除火警危险）規例》（**第 95F 章**）就阻塞逃生途径提出检控，并即场发出 32 张通知书。
- **真实火灾后果（英国官方指引）**：
  - 伦敦消防局 **GN84**：2022 年录得 **281 宗**公共区域火警；一宗走廊婴儿车起火案例中，消防员需护送 **21 名**住户脱险，**2 人**吸入浓烟送院。
- **对应联合国可持续发展目标**：**SDG 11.1**（安全可负担住房）＆ **SDG 11.5**（大幅减少灾害对脆弱群体的伤亡与损失）

### English Slide Text (Ready to Drop In)
- **Headline**: High-Rise Clutter Keeps Returning — Staff Lack a Way to Clear the Worst Risks First
- **Who Needs Help**: High-rise residents facing narrow single escape routes, and property staff stretched too thin to inspect every landing daily.
- **Regulation & Enforcement Reality**:
  - Mainland MEM Decree No. 5, **Article 28**: Strictly prohibits storing items in evacuation corridors and fire exits.
  - Hong Kong Fire Services Department: **8,050** Fire Hazard Abatement Notices in 2024 (up from **3,673** in 2023) and **16,640** emergency hazard complaints in 2024.
  - **13 Jan 2026** HKSAR Press Release: Prosecution initiated under **Cap. 95F** for obstructed escape routes alongside 32 abatement notices.
- **Documented Fire Impact (Official UK Record)**:
  - London Fire Brigade **GN84**: **281** communal-area fires in 2022; one hallway buggy fire forced firefighters to escort **21** residents to safety, with **2** hospitalized for smoke inhalation.
- **UN SDG Alignment**: **SDG 11.1** (Safe, adequate housing) & **SDG 11.5** (Reduce disaster casualties and impact on vulnerable residents).

### 版式与视觉建议 / Visual Layout Notes
- **顶部 3 张大数字卡片（等宽三列）**：
  1. **8,050 张**（较 2023 年 3,673 张倍增｜香港消防处 2024 通知书）
  2. **16,640 宗**（香港 2024 火警危险紧急投诉｜2026-01-13 第 95F 章持续检控）
  3. **281 宗 / 21 人护送 / 2 人送院**（伦敦消防局 GN84 公共区域火警与婴儿车案例）
- **底部双栏**：左栏放“应急管理部第 28 条 + 一线物业痛点（全清人手不够，盲清先清错轻重）”；右栏放 SDG 11.1 & 11.5 官方彩色小图标与一句落地关联。
- **合规提醒**：本页严禁杜撰任何伤亡统计，也不引用任何未经官方归因的敏感个案。

---

## Slide 3 · 方案总览 / Our Solution

### 中文版面文字（直接上页）
- **页眉标题**：一句话方案：看清易燃轻重、排好清理顺序、按历史自动调巡检
- **核心一句话**：用 HKU 工作坊官方套件（树莓派 5 + ESP32 + 2× STS3215 双轴云台 + USB 摄像头），把“看见杂物就报警”升级为“识别易燃程度 → 算火灾隐患分 → 全楼统一排序 → 按反复堆放历史自动加密巡查”的闭环工具。
- **四步巡检闭环**：
  1. **认地点・稳画面**：画面静止约 1 秒后匹配 A/B/C 参考图，自动对齐“必须畅通区域”。
  2. **查变化・分易燃**：基准图差分兜底未知杂物，2 类检测区分 **0 易燃物** 与 **1 不易燃物**；看不清或认不出直接明说。
  3. **算隐患・排总表**：综合易燃性、占通道比例、逃生位置与滞留轮数打出隐患分，输出全楼统一清理顺序表。
  4. **记历史・调路线**：跨轮追踪同一物品，连续滞留超标才发声提醒；“清了又堆”的点位自动排到下一轮最前并加倍盯防。

### English Slide Text (Ready to Drop In)
- **Headline**: One-Sentence Solution: Score Fire Risk, Rank the Whole Building, Adapt Patrols from History
- **Core Summary**: Built directly on the official HKU GEA workshop kit (Raspberry Pi 5 + ESP32 Servo Driver + 2× STS3215 Pan-Tilt Servos + USB Camera), we turn blind clutter alerts into a closed loop that scores fuel hazard, builds one building-wide cleanup queue, and shifts patrol priority onto repeat-dumping spots.
- **4-Step Closed Loop**:
  1. **Match Spot & Stabilize**: After ~1 second of stillness, lock onto Spot A/B/C reference frames and project the must-stay-clear floor zone.
  2. **Diff & Classify Fuel**: Baseline differencing catches arbitrary clutter while 2-class YOLO separates **0 Flammable** vs **1 Non-Flammable**; uncertain views abstain explicitly.
  3. **Score & Rank Building-Wide**: Combine fuel weight, corridor occupancy %, exit proximity, and rounds left behind into one unified cleanup priority table.
  4. **Learn History & Re-Route**: Track objects across rounds, chime only on persistent high risk, and promote repeat-dumping spots to the front of the next round with double checks.

### 版式与视觉建议 / Visual Layout Notes
- **顶部**：浅灰圆角横幅放“一句话方案”。
- **中部核心视觉**：横向 4 步圆角流程图（① 认地点 → ② 查变化与分易燃 → ③ 算隐患排总表 → ④ 记历史自调巡检），底部用一条醒目的蓝色回环箭头从 ④ 连回 ①，标明 **“下一站动态重排”**。
- **底部小注**：硬件形态标注“HKU GEA 官方套件：树莓派 5（本地推理不上云）+ ESP32 舵机驱动板 + 2× STS3215 双轴云台舵机 + USB 摄像头”。

---

## Slide 4 · 核心设计决策 / Core Design Decision

### 中文版面文字（直接上页）
- **页眉标题**：为什么不只做检测模型？核心创新在“按历史自己调整”
- **第一创新点 · 按历史自己调整**：
  - 同一物品跨轮用位置重叠（IoU ≥ 0.5）自动计数：刚放下先观察，**连续 2 轮且隐患分 > 6** 才当场发声提醒。
  - 点位“清了又堆”达到门槛后，自动打标 **反复堆放**，下一轮排最前、一轮看两次、停留加倍。
- **两大工程支撑**：
  - **基准差分 + 明确拒识**：先比空楼道参考图过滤固定消防设施与阴影；遇到未知物、暗光、遮挡或对不准，明说拒识，绝不假装“畅通”。
  - **按燃料与位置排轻重**：把有限清障人力优先派往“易燃 + 挡逃生口 + 长期不移”的最高危点位。

#### 四行对比表：纯检测模型 vs 本方案

| 真实楼道场景 | 纯单帧检测模型 | 本方案（基准差分 + 隐患排序 + 历史自调） |
|---|---|---|
| **1. 墙角灭火器箱 / 消防栓等固定设施** | 容易误框成杂物，天天误报 | 空楼道基准图差分自动过滤，新增合法设施可一键更新基准 |
| **2. 未训练过的杂物或镜头异常** | 漏检后静默报“畅通”，或硬猜错误类别 | 明确转入 **认不出（需人看）** / **看不清** / **对不准** / **不认识这个地方** |
| **3. 同尺寸纸箱 vs 金属椅** | 一律同等报警，物业不知先清哪个 | **堵了就报，易燃的先清**：任何物体堵出口都提醒；同尺寸时纸箱 7.8→15.6 分排在金属椅 0.8→1.6 分前面，输出统一清理顺序表 |
| **4. 同一出口反复被堆放** | 每轮机械重复报警，没有记忆 | 跨轮计次 + 清了又堆标 **反复堆放**，下一轮自动排首位、一轮查两次 |

### English Slide Text (Ready to Drop In)
- **Headline**: Beyond Detection-Only — Our Core Innovation Is History-Driven Self-Adjustment
- **Primary Design Decision — Adapt from History**:
  - Track the same object across rounds (IoU ≥ 0.5): brief drop-offs stay logged quietly; local audio alerts trigger only when left **≥ 2 consecutive rounds with score > 6**.
  - When a spot is cleared and dumped again past the threshold, it earns a **Repeat Dumping** tag — moving first in the next round with double checks and doubled dwell.
- **Two Supporting Safeguards**:
  - **Baseline Differencing + Fail-Safe Abstention**: Subtract clean reference views to ignore fixed fire cabinets and shadows; explicitly abstain on unknown items, occlusion, darkness, or misalignment.
  - **Fuel- & Location-Weighted Prioritization**: Put limited staff on flammable, exit-blocking, long-standing hazards first.

#### 4-Row Comparison: Detection-Only Model vs Our System

| Real Corridor Scenario | Detection-Only Model | Our System (Baseline Diff + Scoring + History Adaptation) |
|---|---|---|
| **1. Fixed fire hydrant / extinguisher box** | Frequently false-positives as clutter | Filtered out by clean reference baseline; new fixtures update in 1 click |
| **2. Unseen item or bad camera view** | Silently outputs "Clear" or guesses wildly | Explicit abstention: **Unknown (Needs Human)** / **Unreadable** / **Misaligned** / **Unknown Spot** |
| **3. Same-size cardboard vs metal chair** | Equal flat alert; no cleanup order | **10× score gap** (7.8→15.6 vs 0.8→1.6) feeding one building-wide priority queue |
| **4. Chronic repeat dumping at an exit** | Repeats the same stateless alert every cycle | Counts persistence across rounds; flags **Repeat Dumping**, moves first & checks twice |

### 版式与视觉建议 / Visual Layout Notes
- **上方 1/3**：蓝色高亮卡片突出 **核心创新：按历史自己调整**（用简明流程箭头展示“留置 ≥ 2 轮且 > 6 分 → 当场提醒”与“清了又堆 → 反复堆放 → 下一轮首位 ×2 巡检”）。
- **下方 2/3**：占满页面宽度的干净四行对比表，左列场景、中列浅灰弱化（纯检测）、右列浅蓝/浅绿高亮（本方案），一目了然直击 25% 创新评分项。

---

## Slide 5 · 认地点模块 / Spot Recognition

### 中文版面文字（直接上页）
- **页眉标题**：自动认清与校验 A/B/C 点位：防云台偏位、稳定对齐畅通区域
- **工作流程**：
  1. 预先保存 **A（楼梯口）**、**B（出口门前）**、**C（走廊尽头）** 3 个云台预设位与空楼道参考照，并划定各自“必须畅通区域”多边形。
  2. 双轴云台转至目标点位并静止约 1 秒后，系统用视觉自动核验点位并将畅通区精确投影到当前画面（防止云台被碰歪或机械回差导致误判）。
- **双模式与可靠退路**：
  - 首选 **ORB 特征匹配**（需满足 ≥ 30 个优质匹配点，且不少于第二名点位的 1.5 倍，再过单应性几何校验）。
  - 现场实测 15 次若命中不足 14 次（例如白墙反光、特征稀疏），改用退路 **ArUco 标记（DICT_4X4_50，编号 0 / 1 / 2）**。
  - 无法匹配时明报 **不认识这个地方** 或 **对不准**，绝不强行硬算。
- **实测结果**：[待填实测：15次认对 X 次 ｜ 采用方式：ORB 或 ArUco]
- **诚实声明**：**认地点（ORB / ArUco）是成熟的现成工具，不是本组声称的核心创新**；它只负责为云台巡航后的隐患排序和历史自适应提供可靠坐标校验。

### English Slide Text (Ready to Drop In)
- **Headline**: Automated Spot Verification (A / B / C) — Guarding Pan-Tilt Patrols Against Drift & Bumps
- **How It Works**:
  1. Save yaw/pitch presets and one clean reference photo each for **Spot A (Stairwell)**, **Spot B (Fire Exit)**, and **Spot C (Corridor End)** with each spot's must-stay-clear polygon.
  2. Once the 2-axis STS3215 gimbal pans to a preset and settles for ~1 second, visual matching confirms the spot and warps the reference safety zone onto the live view.
- **Primary Matcher & Fallback**:
  - Primary: **ORB feature matching** (≥ 30 filtered matches, ≥ 1.5× runner-up score, plus RANSAC homography check).
  - Fallback: **ArUco markers (DICT_4X4_50, IDs 0 / 1 / 2)** activated if live ORB accuracy drops below 14/15 on plain reflective walls.
  - Explicit failure states: reports **Unknown Spot** or **Misaligned** instead of running blind subtraction.
- **Measured Accuracy**: [Fill real test result: X / 15 correct | Active mode: ORB or ArUco]
- **Honest Scope Note**: **Spot recognition (ORB / ArUco) is an off-the-shelf tool, NOT our claimed innovation** — it simply verifies camera alignment so pan-tilt patrols stay reliable even if the mount is bumped.

### 版式与视觉建议 / Visual Layout Notes
- **左半区**：三张并排缩略参考照（A 楼梯口、B 出口门前、C 走廊尽头），每张叠画半透明绿色畅通多边形与对应 ArUco 0/1/2 小图标。
- **右半区**：上方放清晰实测大数字框（[待填实测：15次认对 X 次]），下方放灰底诚实边框提示卡（“现成工程工具，非核心创新”），让评委感受到克制与专业。

---

## Slide 6 · 火灾隐患分公式 / Hazard Score Formula

### 中文版面文字（直接上页）
- **页眉标题**：把“能不能烧、挡了多少、在哪、放了多久”算成一把统一标尺
- **核心公式**：
  > **隐患分 ＝ 易燃系数 × 占通道百分比 × 位置系数 × 放置轮数系数 ÷ 10**

#### 四个参数与设定依据

| 参数 | 取值规则 | 设计逻辑 |
|---|---|---|
| **易燃系数** | 易燃物 **2** ｜ 不易燃物 **0.2** ｜ 认不出 **1**（标“需人看”） | 参考欧洲家具防火检测机构 **CATAS** 与燃烧热值常识：纸板/木材约 15–19 MJ/kg、塑料泡沫 25–45 MJ/kg，金属为 0 MJ/kg（不燃但仍挡道），团队据此人工设定 2 : 0.2 的排序权重（不是测出来的常数） |
| **占通道百分比** | 检测框与必须畅通区域重叠面积 ÷ 畅通区域面积 × 100 | 几何直接量出来，不靠人工打“大/中/小”标签 |
| **位置系数** | A 楼梯口 / B 出口门前 **3** ｜ 普通走廊 **2** ｜ C 走廊尽头 **1** | 逃生咽喉点位权重最高，走廊尽头权重较低 |
| **放置轮数系数** | 第 1 轮 **1.0** ｜ 第 2 轮 **1.5** ｜ 第 3 轮起 **2.0**（封顶 2） | 久放不移的堆物风险加倍，路过暂放不抢占高优 |

- **同尺寸对照算例（均占 A 楼梯口 13% 通道）**：
  - **纸箱堆（易燃物 2）**：第 1 轮 **7.8 分** → 第 2 轮 **11.7 分**（发声提醒）→ 第 3 轮起 **15.6 分**
  - **同尺寸金属椅（不易燃物 0.2）**：第 1 轮 **0.8 分**（精确值 0.78）→ 第 2 轮 **1.2 分** → 第 3 轮起 **1.6 分**（精确值 1.56）
- **透明口径说明**：以上系数均为本组**初始建议值（starter values）**，物业可根据本楼栋风险管理制度自由微调。学术界已有视觉识别室内火荷载的先例（Zhou et al., IEEE Access 2021，AP50 59.2%，较人工勘察提速约 1200 倍）；本组将其落地为一线物业看得懂、调得动的透明评分。

### English Slide Text (Ready to Drop In)
- **Headline**: One Auditable Score Combining Fuel, Blockage Area, Exit Criticality, and Duration
- **Core Formula**:
  > **Hazard Score = Flammability Coeff × Corridor Occupancy (%) × Location Coeff × Rounds Coeff ÷ 10**

#### Four Factors & Grounding

| Factor | Values | Engineering Rationale |
|---|---|---|
| **Flammability** | Flammable **2** \| Non-Flammable **0.2** \| Unknown **1** (Needs Human) | Grounded in **CATAS** & fire-load calorific values: paper/wood ~15–19 MJ/kg and plastics ~25–45 MJ/kg vs metal 0 MJ/kg (non-combustible yet still an obstacle), giving a 10:1 initial gap |
| **Occupancy %** | (Detection box ∩ Clear-zone polygon) ÷ Clear-zone area × 100 | Measured directly by geometry — never guessed via size class labels |
| **Location** | Spot A Stairwell / Spot B Fire Exit **3** \| General Corridor **2** \| Spot C Dead End **1** | Chokepoints along primary egress carry 3× the weight of dead ends |
| **Duration (Rounds)** | Round 1: **1.0** \| Round 2: **1.5** \| Round 3+: **2.0** (cap 2) | Escalates persistent clutter while keeping brief drop-offs calm |

- **Same-Size Comparison (13% occupancy at Spot A Stairwell)**:
  - **Cardboard Boxes (Flammable 2)**: Round 1 **7.8** → Round 2 **11.7** (audio alert) → Round 3+ **15.6**
  - **Metal Chair (Non-Flammable 0.2)**: Round 1 **0.8** (0.78) → Round 2 **1.2** → Round 3+ **1.6** (1.56)
- **Calibration Note**: All weights are **team starter values**, fully configurable by property management for each building. Prior work confirms visual fire-load recognition is feasible at ~1200× manual survey speed (Zhou et al., IEEE Access 2021, AP50 59.2%); here we distill it into a transparent queue staff can audit and tune.

### 版式与视觉建议 / Visual Layout Notes
- **顶部居中大号公式带**：四个乘数分别用淡红（易燃）、淡蓝（占道%）、淡琥珀（位置）、淡紫（轮数）底色胶囊标出。
- **左下方**：精简四行参数表，突出 CATAS 燃烧热值依据与底部一行灰色斜体免责注（“团队初始值，物业可调”）。
- **右下方**：一张鲜明的“同尺寸 13% 双柱对比卡片”——红色长条 **纸箱 7.8 → 15.6 分** vs 灰绿色短条 **金属椅 0.8 → 1.6 分**，直观展示清理先后；旁注“占出口 ≥15% 不论材质都会提醒”。

---

## Slide 7 · 全楼统一清理顺序表与历史自调 / Unified Cleanup Queue & History Self-Adjustment

### 中文版面文字（直接上页）
- **页眉标题**：输出一张“先清谁”的总表，系统按历史告诉你下一站去哪
- **全楼统一清理顺序表示例（按隐患分从高到低自动排序）**：

| 排序 | 隐患分 | 点位 | 类别 | 占通道 | 滞留轮数 | 状态标签 | 物业一线闭环按钮 |
|---|---|---|---|---|---|---|---|
| **#1** | **15.6** | B 出口门前 | 0 易燃物 | 13% | 第 3 轮 | 反复堆放・响铃提醒 | 对 / 认错了 / 新设施 / 已清 |
| **#2** | **7.8** | A 楼梯口 | 0 易燃物 | 13% | 第 1 轮 | 新增待观察 | 对 / 认错了 / 新设施 / 已清 |
| **#3** | **3.9** | A 楼梯口 | 认不出 | 13% | 第 1 轮 | 需要人看 | 对 / 认错了 / 新设施 / 已清 |
| **#4** | **0.8** | A 楼梯口 | 1 不易燃物 | 13% | 第 1 轮 | 低优先挡道 | 对 / 认错了 / 新设施 / 已清 |

- **按历史自己调整机制**：
  - **防打扰提醒**：仅在连续滞留 **≥ 2 轮** 且隐患分 **> 6** 时触发本机声音提醒。
  - **反复堆放自调**：同一地点“清了又堆”达到门槛（**演示门槛降为 2 次 ／ 实际部署为 7 天内 3 次**）→ 自动打标 **反复堆放**。
  - **自动重排路线**：下一轮排最前、一轮看两次、停留时间加倍（2×）；界面醒目提示 **下一站：B**（巡检序列由 A→B→C 自动调为 **B→A→B→C**，隔站回访、不原地重复计轮）。
  - **精简日志**：仅在状态变化时写入一条 CSV 记录，便于物业复盘。

### English Slide Text (Ready to Drop In)
- **Headline**: One Building-Wide Cleanup Priority Table + Automatic Next-Stop Guidance
- **Example Unified Cleanup Priority Queue (Sorted Descending by Score)**:

| Rank | Score | Spot | Class | Occupancy | Rounds | Flags | Staff Action Bar |
|---|---|---|---|---|---|---|---|
| **#1** | **15.6** | B · Fire Exit | 0 Flammable | 13% | Round 3 | Repeat Dumping · Alert | Correct / Wrong / New Fixture / Cleared |
| **#2** | **7.8** | A · Stairwell | 0 Flammable | 13% | Round 1 | Newly Observed | Correct / Wrong / New Fixture / Cleared |
| **#3** | **3.9** | A · Stairwell | Unknown | 13% | Round 1 | Needs Human Review | Correct / Wrong / New Fixture / Cleared |
| **#4** | **0.8** | A · Stairwell | 1 Non-Flammable | 13% | Round 1 | Low-Priority Blockage | Correct / Wrong / New Fixture / Cleared |

- **History-Driven Self-Adjustment Rules**:
  - **Calm Escalation**: Local chime triggers only when persisted **≥ 2 rounds AND score > 6**.
  - **Repeat Dumping Trigger**: Spot cleared and dumped again past threshold (**Demo threshold: 2× / Deployment: 3× within 7 days**) → tagged **Repeat Dumping**.
  - **Automatic Re-Scheduling**: Promoted to the front of the next round, inspected **twice per round** with doubled dwell (2×); top banner guides **Next Stop: B** (schedule shifts from A→B→C to **B→A→B→C** — revisited after another spot, never counted twice in place).
  - **State-Change-Only CSV**: Writes one compact row only when status changes, keeping audit logs clean.

### 版式与视觉建议 / Visual Layout Notes
- **上方 60%**：直接展示清晰直观的“全楼统一清理顺序表”（#1 红色高亮 15.6 分，#2 橙色 7.8 分，#3 琥珀虚线 3.9 分，#4 灰绿 0.8 分）。
- **下方 40%**：左侧放一条状态对比栏（**默认序列：A → B → C** 变为 **自调序列：B → B → A → C**），右侧突出一枚蓝色导航标签 **下一站：B（出口门前 · 反复堆放优先）**，底部小字明确写清 **演示门槛 2 次 / 部署 7 天 3 次**。

---

## Slide 8 · 数据规划与质量审计 / Data Strategy & Quality Audit

### 中文版面文字（直接上页）
- **页眉标题**：严守“只分两类”与数据卫生：宁用干净小数据，不喂泄露脏数据
- **严格两类定义（固定顺序，不加第三类，不单拎某一物品）**：
  - **0 易燃物**：纸箱、塑料袋、垃圾袋、泡沫、废纸、布料、沙发、床垫、木柜/桌凳/木板、塑料椅、行李箱、婴儿车、家电、煤气罐、电动车等（均作为类别标注示例）。
  - **1 不易燃物**：自行车、铁梯、铁皮柜、金属手推车、轮椅、玻璃瓶、易拉罐、陶瓷花盆、铁桶、金属折叠椅、金属工具等。
  - **大小不作标签**：由畅通区多边形交集占比直接量算。
- **均衡配比与严格防泄露评测**：
  - 每类不少于 **50 个框** 起（尽量 1:1 均衡，聚焦高频清晰原型）＋ 约 **10% 空楼道图**（Confirm no object 专治误报）。
  - 仅用合规开源库（CC BY 4.0 / MIT，如 Passage block detection、Waste 等 [待填最终实际采用张数]）＋ 自拍图；放弃无许可证库（如 lift-Ebike）。
  - 两组物理隔离测试集（绝不进入训练集，职责严格分开）：**A 组 20 张真实室内楼道照（专测模型识别与迭代）** + **B 组 20 张会场桌面道具照（专测端到端流程，不冒充真实楼道识别率）**。
- **数据审计实证 · 为什么主动淘汰公开库 "fire dataset3 1418"（1,336 张）**：
  - 脚本审计发现：100% 为 **≤ 256px** 有损缩略图（80.4% 竖屏）；验证集存在 **12.9%（32/248）跨集同源泄露**（13 对 MD5 相同，34 对视觉完全一致）；31 张微信障碍物照被错标为空负样本；墙上消防栓被误标成杂物；单一 blockage 类把易燃物与金属混在一起。

### English Slide Text (Ready to Drop In)
- **Headline**: Strict 2-Class Discipline & Forensic Data Audit — Clean Small Data Beats Leaky Scale
- **Fixed 2-Class Taxonomy (No 3rd Class, Never Single Out One Item)**:
  - **0 Flammable**: Cardboard boxes, plastic/trash bags, foam, paper, textiles, sofas, mattresses, wooden furniture, luggage, strollers, appliances, gas cylinders, e-bikes (listed purely as class examples).
  - **1 Non-Flammable**: Bicycles, metal ladders, steel cabinets, metal carts, wheelchairs, glass bottles, cans, ceramic pots, metal drums, metal folding chairs, metal tools.
  - **No Size Labels**: Occupancy is computed geometrically via safety-polygon overlap.
- **Balanced Split & Leak-Free Holdout Sets**:
  - **≥ 50 boxes per class** (balanced 1:1 on high-frequency visual prototypes) + **~10% empty corridor negatives** to suppress fixture false alarms.
  - Strictly licensed sources only (CC BY 4.0 / MIT such as Passage block detection & Waste [Fill final counts]) + team photos; excluded unlicensed sets (e.g., lift-Ebike).
  - Two isolated test sets kept completely outside training with separate roles: **Set A (20 real indoor corridor photos — measures real recognition)** + **Set B (20 tabletop venue props — tests end-to-end pipeline only)**.
- **Honest Audit — Why We Rejected Public Dataset "fire dataset3 1418" (1,336 imgs)**:
  - Our script audit uncovered: 100% lossy **≤ 256px** thumbnails (80.4% portrait), **12.9% (32/248) train/val source leakage** (13 MD5 identical pairs, 34 exact visual duplicates), 31 real obstacle photos mislabeled as empty negatives, fire hydrants boxed as clutter, and a single coarse class mixing flammable & metal items.

### 版式与视觉建议 / Visual Layout Notes
- **左栏（55%）**：两张对照卡片（**0 易燃物** 暖红边 vs **1 不易燃物** 蓝灰边），下方一行条状配比图（均衡正样本 + 10% 空楼道 + 独立隔离 A/B 测试集）。
- **右栏（45%）**：浅琥珀底色 **“数据体检警示卡”**，列出对 "fire dataset3 1418" 查出的 4 项硬数据（≤256px、12.9% 泄露、31 张假负样本、消防栓错标），用红叉标注“已主动淘汰”，直击 20% AI 与数据理解高分。

---

## Slide 9 · 一轮真实迭代：v1 → v2 / One Round of Iteration (v1 → v2)

### 中文版面文字（直接上页）
- **页眉标题**：同一套 20 张真实楼道照上做一轮定点迭代，只报真实整数张数
- **同口径对比结果（A 组 20 张真实室内楼道照，只报整数、不报小数百分比）**：
  - **核心变化**：[待填：A组20张实测 — v1：20 张里认对 X 张 → v2：20 张里认对 Y 张]
  - **会场桌面道具参考（B 组 20 张，仅测流程）**：[待填：B组20张实测 — v1：20 张里认对 __ 张 → v2：20 张里认对 __ 张]
- **四步迭代记录**：
  1. **v1 基线诊断**：0 易燃物认对 [待填：__ / __ 张]、1 不易燃物认对 [待填：__ / __ 张]、空楼道误报 [待填：__ 张]。
  2. **错因拆解（只看真错例）**：
     - 漏检 / 暗光与半遮挡易燃物：[待填：__ 张]
     - 易燃 ↔ 不易燃互混（反光金属或外观接近椅类）：[待填：__ 张]
     - 空楼道背景误报（消防箱、墙角阴影、反光地砖）：[待填：__ 张]
  3. **针对性补数（不盲目灌水）**：补采同角度暗光/遮挡正样本 [待填：+__ 张] ＋ 针对误报的空楼道难负样本 [待填：+__ 张] ＋ 清理歧义标注框。
  4. **v2 原卷复测**：在完全未动的同一批 20 张真图上复测验证；仍有把握不足的边界物体，交由 **认不出（系数 1·需人看）** 安全兜底。（注：若当日未及完成 v2 训练，则如实只展示 v1 真实整数成绩与错因分类，绝不编造数据。）

### English Slide Text (Ready to Drop In)
- **Headline**: One Targeted Iteration (v1 → v2) on the Exact Same 20 Real Corridor Photos
- **Same-Benchmark Result (Set A — 20 Real Indoor Corridors, Integer Counts Only)**:
  - **Headline Gain**: [Pending: Set A 20-photo real test — v1: X / 20 correct → v2: Y / 20 correct]
  - **Venue Prop Pipeline Check (Set B — 20 Photos)**: [Pending: Set B 20-photo test — v1: __ / 20 → v2: __ / 20]
- **4-Step Iteration Loop**:
  1. **v1 Baseline**: Class 0 correct [Pending: __ / __], Class 1 correct [Pending: __ / __], Empty-Corridor False Alarms [Pending: __].
  2. **Error Breakdown**:
     - Missed dim / occluded flammables: [Pending: __ photos]
     - Flammable vs Non-Flammable swap (reflective frames / look-alike silhouettes): [Pending: __ photos]
     - Empty-corridor false positives (fire boxes, shadows, reflections): [Pending: __ photos]
  3. **Targeted Data Fix**: Added [Pending: +__] dim/occluded corridor positives + [Pending: +__] hard empty-corridor negatives + pruned ambiguous boxes.
  4. **v2 Re-Test**: Re-evaluated on the untouched 20-photo benchmark; residual low-confidence edge cases safely fall back to **Unknown (Needs Human Review)**. (If v2 is still pending at freeze, report honest v1 counts + error breakdown only — never fabricate.)

### 版式与视觉建议 / Visual Layout Notes
- **顶部**：大字箭头对比条 **v1：[待填 X / 20 张]  ──▶  v2：[待填 Y / 20 张]**，配一行小字标注“评测集全程锁定未变动，绝不拿仿真充识别率”。
- **中部左右对拼**：左侧放 1–2 张 **v1 错例原图**（如误报消防箱或漏检暗处纸箱，红圈标出），右侧放对应 **v2 修正后检测图**（绿框标出），直观可查。
- **底部**：三栏紧凑错因统计条（漏检 / 两类互混 / 空楼道误报），一眼看出迭代逻辑。

---

## Slide 10 · 系统实测结果与错例剖析 / System Test Results & Error Cases

### 中文版面文字（直接上页）
- **页眉标题**：30 分钟真实设备全链路实测：既有硬数据，也亮明失败案例
- **点位识别单项实测**：3 点位 × 5 次（含角度轻偏）＝ **[待填：15次认对 X 次]**（采用 [待填：ORB / ArUco]）；未知场景拒识 [待填：__ / 3 次]。

#### 30 分钟结构化系统测试记录表（真实设备实测）

| 测试项目 | 验证目标 | 实测结果 |
|---|---|---|
| **1. 空楼道巡检（含光线变化/人过）** | 保持“畅通”，记录误报次数 | [待填：30分钟实测 — 共测 __ 次，误报 __ 次] |
| **2. 同尺寸金属椅 vs 纸箱堆** | 模型把两者分对，纸箱排在金属椅前；两者占出口 ≥15% 时都提醒 | [待填：分类正确 __ / __ 次，排序正确 __ / __ 次，堵塞提醒 __ / __ 次] |
| **3. 纸箱连续留置 1→2→3 轮** | 分值递增，第 2 轮且 >6 分发声提醒 | [待填：1/2/3 轮得分 __ / __ / __，提醒触发正常/异常] |
| **4. 清了又堆 ≥2 次（演示门槛）** | 自动打标“反复堆放”且下一轮优先双检 | [待填：触发轮次，下一站正确跳至 __] |
| **5. 异常拒识（未知物/遮挡/暗光/陌生点位）** | 每次均明确拒识，绝不误报“畅通” | [待填：共测 __ 次，明确拒识 __ 次] |
| **6. 树莓派 5 + STS3215 云台稳定运行** | 30 分钟无崩溃，416px 推理延迟满足巡检节奏 | [待填：单帧 __ ms / 约 __ FPS，连续运行 __ 分钟] |

- **2–3 个真实错例剖析（坦诚复盘）**：
  - **错例 1**：[待填场景：如暗角深色纸箱] — 现象 [待填] → 原因 [待填] → 处理 [待填：触发“认不出·需人看”并计划补暗光样本]
  - **错例 2**：[待填场景：如喷漆金属椅与木椅外观接近] — 现象 [待填] → 原因 [待填] → 处理 [待填]
  - **错例 3（选填）**：[待填场景：如大面积反光白墙] — 现象 [待填] → 原因 [待填] → 处理 [待填：已切 ArUco 退路解决]
- **诚实口径声明**：本页仅填真实树莓派 5 + ESP32 + 2× STS3215 云台 + USB 摄像头及自训 2 类 best.pt 的实测数据；开发阶段跑通的离线软件仿真属于 **流程集成自测（不代表识别准确率）**。

### English Slide Text (Ready to Drop In)
- **Headline**: 30-Minute Structured Hardware Test — Real Measurements & Honest Failure Cases
- **Spot Recognition Test**: 3 spots × 5 trials (with slight angle offsets) = **[Pending: X / 15 correct]** ([Pending: ORB / ArUco]); unknown-location rejection [Pending: __ / 3].

#### 30-Minute Structured System Test Summary (Physical Device)

| Test Scenario | Pass Criterion | Measured Result |
|---|---|---|
| **1. Clean corridor (light shift / passer-by)** | Stay Clear; log any false alarms | [Pending 30-min test: __ runs, __ false alarms] |
| **2. Same-size metal chair vs cardboard** | ~10× score gap; cardboard ranks #1 | [Pending: Chair __ vs Box __; rank OK __ / __] |
| **3. Persistent cardboard (Rounds 1→2→3)** | Escalating score; chime on Round 2 (>6) | [Pending: R1/R2/R3 __ / __ / __; chime OK] |
| **4. Repeat dumping (≥2× demo threshold)** | Flags Repeat Dumping; moves first ×2 next round | [Pending: Flagged OK; Next Stop -> __] |
| **5. Fail-safe abstention (unknown/dark/blocked)** | Explicit abstention every time, never false Clear | [Pending: __ / __ explicit abstentions] |
| **6. Raspberry Pi 5 + STS3215 stability** | 30 min continuous run, zero crashes (416px) | [Pending: __ ms/frame (~__ FPS), __ min OK] |

- **2–3 Honest Error Cases**:
  - **Case 1**: [Pending scene] — Observed [Pending] → Root cause [Pending] → Mitigation [Pending]
  - **Case 2**: [Pending scene] — Observed [Pending] → Root cause [Pending] → Mitigation [Pending]
  - **Case 3 (optional)**: [Pending scene] — Observed [Pending] → Root cause [Pending] → Mitigation [Pending]
- **Honest Verification Boundary**: This slide reports physical Raspberry Pi 5 + ESP32 + 2× STS3215 + USB camera runs with our trained 2-class best.pt only; offline software simulation checks are strictly **pipeline integration self-tests (NOT recognition accuracy)**.

### 版式与视觉建议 / Visual Layout Notes
- **左 62%**：紧凑的 6 行实测汇总表 + 顶部一行醒目“15 次认对 X 次”指标徽章 + 底部一行灰字口径声明（区分流程集成自测与真机识别实测）。
- **右 38%**：2–3 张带红框的小尺寸真实错例卡片，每张仅写三短行：现象 / 原因 / 兜底与改法。评委非常看重团队是否敢展示失败案例。

---

## Slide 11 · 单一核心局限、下一步验证与三步推广 / Limitation, Next Test & 3-Step Scaling

### 中文版面文字（直接上页）
- **页眉标题**：坦诚承认一个核心局限，并用三步走把它落到真实楼栋
- **唯一核心局限（不贪多，直指本质）**：
  - **普通摄像头只看得到外观，看不到箱子里面和真实重量**：一个塞满书报的纸箱与一个空纸箱在镜头里长得一样；同时现有易燃与位置权重仍是粗粒度初始值，不能替代专业消防荷载计量。
- **下一步最关键的测试（1 周真实楼栋排序对照）**：
  - 在 1 栋真实高层住宅试跑 **1 周**，将系统每天排出的 **Top-5 清理顺序表**，与资深物业主任人工现场排出的 **Top-5** 做盲测对比，直接检验“排出来的先后顺序，物业到底认不认”，并据此校准系数。
- **三步务实推广路线（全程本地推理，视频不上云）**：
  1. **第 1 步 · 单层试点**：选 1 个楼层 3–5 个关键逃生口，试跑 1–2 周调顺参考图、告警节奏与员工操作习惯。
  2. **第 2 步 · 整栋复用现有监控**：不再逐点买云台，直接接入楼道已有监控视频流，由楼内弱电间 1 台共享边缘小主机轮询推理。
  3. **第 3 步 · 小区/片区热点汇总**：汇总多栋楼的“反复堆放”点位与高发时段，帮助物业与社区从“天天事后清障”转向“重点楼层提前宣导与定向治理”。

### English Slide Text (Ready to Drop In)
- **Headline**: One Core Limitation, One Real-World Next Test, and a 3-Step Rollout Path
- **Our Single Main Limitation**:
  - **An RGB camera only sees the exterior — not contents or mass**: A cardboard box packed tightly with paper looks identical to an empty box, and our starter coefficients remain coarse approximations rather than calibrated calorimetric fire-load measurements.
- **The Next Test We Would Run (1-Week Real-Building Ranking Alignment)**:
  - Run a **1-week trial in one real residential tower**, blindly comparing our system's daily **Top-5 cleanup ranking** against experienced property managers' manual Top-5 order, then tune coefficients from real disagreement cases.
- **3-Step Scaling Path (Local-Only Processing, No Cloud Video Upload)**:
  1. **Step 1 — 1-Floor Pilot**: Validate reference zones, thresholds, and staff workflow across 3–5 key exits on one floor for 1–2 weeks.
  2. **Step 2 — 1-Building Existing CCTV + Shared Edge Mini-PC**: Reuse existing corridor CCTV feeds on one shared edge computer in the building's utility room — no per-spot gimbal required.
  3. **Step 3 — Estate / District Repeat-Dumping Aggregation**: Aggregate chronic repeat-dumping hotspots and peak hours across buildings so management shifts from reactive clearing to targeted resident outreach.

### 版式与视觉建议 / Visual Layout Notes
- **左半区（上下两块）**：
  - 上方橙色浅底卡片：**“唯一核心局限：满箱与空箱外观相同 + 权重偏粗”**（配一个“两个外形一模一样的纸箱，一个问号实心、一个空心”的极简示意图）。
  - 下方蓝色浅底卡片：**“下一步验证：1 周真楼 Top-5 排序一致率盲测”**。
- **右半区**：阶梯式三步推广图（Step 1 单层试点 ↗ Step 2 整栋现有监控 + 共享边缘主机 ↗ Step 3 小区/片区热点汇总），底部加一枚绿色小盾牌图标：**“全部图像本地处理，不上传住户画面”**。
- **合规提醒**：本页严禁写入任何未经核实的硬件或部署报价数字。

---

## Slide 12 · 参考文献、开源许可与生成式 AI 披露 / References, Licences & Generative AI Disclosure

### 中文与英文统一引用版面（直接上页）

#### 1. 法规、官方消防统计与 SDG / Regulations, Official Fire Statistics & SDG
- **应急管理部令第 5 号**《高层民用建筑消防安全管理规定》（2021 年公布施行），第 28 条 — https://www.mem.gov.cn/
- **香港消防处（HKFSD）**：防火执法与火警危险投诉统计公报（2024 年 8,050 张消除火警危险通知书、2023 年 3,673 张、2024 年 16,640 宗紧急投诉；另见 2024 年度回顾公开统计口径）— https://www.hkfsd.gov.hk/ ｜ https://data.gov.hk/
- **香港特别行政区政府新闻公报**（2026 年 1 月 13 日）：《消防處於油尖旺區展開消防安全巡查及執法行動》（《消防（消除火警危險）規例》第 95F 章）— https://www.info.gov.hk/
- **London Fire Brigade (LFB)**：*Fire Safety Guidance Note GN84 — Fires in Communal Areas*（2022 年 281 宗公共区域火警及婴儿车起火案例）— https://www.london-fire.gov.uk/
- **United Nations SDGs**：SDG 11（Target 11.1 & Target 11.5）— https://sdgs.un.org/goals/goal11

#### 2. 学术文献与防火热值参考 / Academic & Fire-Load References
- **Zhou, Y.-C., Hu, Z.-Z., Yan, K.-X., & Lin, J.-R. (2021).** *Deep Learning-Based Instance Segmentation for Indoor Fire Load Recognition*. IEEE Access, 9, 148771–148782. https://doi.org/10.1109/ACCESS.2021.3124831 （AP50 59.2%，较人工火荷载勘察提速约 1200 倍）
- **CATAS**（European Reference Laboratory for Wood & Furniture）：Fire Reaction & Calorific Value / Fire Load Reference（UNI EN 14918；木/纸板约 15–19 MJ/kg，塑料约 25–45 MJ/kg，金属 0 MJ/kg）— https://catas.com/

#### 3. 软件、工作坊工具与数据集许可 / Software, Workshop Tools & Dataset Licences
- **Ultralytics YOLO11**（AGPL-3.0）：https://github.com/ultralytics/ultralytics ｜ **OpenCV**（Apache-2.0，ORB / ArUco / 差分）：https://opencv.org/
- **HKU GEA AI Workshop**：Workshop Labeler（https://hkuenggal.github.io/yolo-dataset-labeler/）、Colab 训练模板与课程指南（https://ryrobotics.notion.site/hku-gea-ai-workshop）
- **采用数据集（CC BY 4.0 / MIT）**：Passage block detection（CC BY 4.0，Roboflow Universe）、Waste（MIT，Roboflow Universe）及团队自拍图 [待填最终采用张数与公开数据集页链接]
- **经审计后主动弃用（未进训练）**："fire dataset3 1418" by wang-zi（CC BY 4.0，因 12.9% 跨集泄露与 256px 缩略图淘汰）；lift-Ebike（无许可证，淘汰）

#### 4. 生成式 AI 使用透明披露表 / Generative AI Disclosure (HKU GEA Rule 5D)

| 工具 / Tool | 使用环节 / Where Used | 使用原因与人工把关 / Why & Human Verification |
|---|---|---|
| [待填实际使用的 AI 编程工具名，如 Antigravity / Claude / ChatGPT] | 树莓派 5 巡检后端、ESP32/STS3215 云台控制、现场 15 次认地点与 30 分钟实测脚本（scripts）及 Web 巡检界面脚手架 | 在 1 天工作坊时间窗内加快现场可运行工具与界面搭建；两类定义、隐患公式与历史排班规则均由全组敲定并在树莓派 5 真机核验 |
| [待填实际使用的 AI 编程工具名] | 数据集质量审计、防泄露查重与真实照片评测工具（tools 质检与对比出图脚本） | 自动排查 256px 缩略图、MD5/哈希跨集泄露与非法类别，减少人工漏看；数据集取舍与人工抽检由组员完成 |
| [待填实际使用的 AI 文本辅助工具名] | 幻灯片双语文字精简、4 分 45 秒口语节奏校对与答辩高频问答练习清单 | 压缩 5 分钟讲稿字数并优化中英文表达；所有法规条文、官方数字、照片标注与实测成绩均由组员逐项核实 |

### 版式与视觉建议 / Visual Layout Notes
- **双栏紧凑排布（字体不小于 10–11pt，保证投影后排可辨）**：左栏放“1. 法规与官方数据 + 2. 学术参考 + 3. 软件与数据集许可”；右栏放“4. 生成式 AI 透明披露表（Tool / Where / Why 三列清晰呈现）”。
- 页面底部居中留一句收尾致谢：**Thank You · Q&A — Team monster maker**。
