# 楼道易燃物巡检 · 4 分 45 秒双人讲稿（中英双语）与 21 张评委高频问答卡
# Corridor Flammable Clutter Patrol — 4m 45s Dual-Speaker Script (ZH & EN) & 21 Judge Q&A Cards

- **团队 / Team**：monster maker 组（HKU GEA AI Workshop，2026-12-10）
- **总时长目标 / Target Duration**：**4 分 45 秒**（在 5:00 硬限内留出 15 秒缓冲，绝不超时被切麦）＋ **3 分钟评委问答**
- **分工方式 / Speakers**：
  - **Speaker A（主讲与数据）**：负责开场痛点与法规证据（0:00–0:45）、方案总览引出（0:45–1:00）、数据审计与实测结果（3:00–4:00）
  - **Speaker B（机制、现场演示与收尾）**：负责核心设计与公式（1:00–1:40）、Guide 6 五步实机演示（1:40–3:00）、局限与三步推广收尾（4:00–4:45）
- **上台前口诀**：不背书面语、不念公式字母、每换一页停顿半秒、演示前先打开声音开关；如实机摄像头或投影卡顿超过 5 秒，**直接切到录好的实机备播画面继续解说，不停顿、不道歉超过一句话**。

---

## 时间轴总览 / Timing Roadmap

| 时间段 | 时长 | 主讲 | 对应页面 | 核心任务 |
|---|---|---|---|---|
| **0:00 – 0:45** | 45 秒 | Speaker A | Slide 1 – 2 | 开场抓人 + 痛点、法规、香港执法数、伦敦 GN84 案例、SDG 11.1 & 11.5 |
| **0:45 – 1:40** | 55 秒 | A → B | Slide 3 – 6 | 一句话方案 + 四步闭环 + 核心创新“按历史自己调整” + 认地点诚实定位 + 隐患分公式 |
| **1:40 – 3:00** | 80 秒 | Speaker B | Slide 7 + 实机 | **Guide 6 五步演示**：认地点畅通 → 金属椅 vs 纸箱 → 留置多轮响声提醒 → 清了又堆标反复堆放与下一站 → 拒识兜底 |
| **3:00 – 4:00** | 60 秒 | Speaker A | Slide 8 – 10 | 两类数据规范 + 淘汰泄露公开库 + 同 20 张真图 v1→v2 迭代 + 15 次认地点与 30 分钟实测及错例 |
| **4:00 – 4:45** | 45 秒 | Speaker B | Slide 11 – 12 | 单一核心局限（满箱空箱外观相同）+ 1 周真楼排序测试 + 三步推广 + 透明致谢收尾 |

---

## 第一部分：自然口语中文版（4 分 45 秒实测节奏逐字稿）

> **节奏标定**：按舞台稳健语速约 230 字/分钟 + 约 25 秒演示操作/换页停顿，全稿严格控在 **~980 字**，实念稳落 **4 分 35 秒 – 4 分 45 秒**。

### 0:00 – 0:45 ｜ 开场、问题与证据（Slide 1 – 2 · Speaker A · 约 170 字）

**[切 Slide 1 → 2，语速沉稳]**

各位评委好，我们是 monster maker 组，项目是 **Burn List**——楼道易燃物巡检。

楼道堆物早就违法：内地应急管理部第 28 条严禁占用疏散通道；香港消防处 2024 年发出 **8,050 张**消除火警危险通知书，较 2023 年 **3,673 张**翻倍，紧急投诉 **16,640 宗**，2026 年 1 月 13 日再按第 95F 章检控。伦敦消防局 GN84 记录 2022 年 **281 宗**公共区火警，一辆走廊婴儿车起火就致 **21 人**护送脱险、**2 人**吸浓烟送院。

人手有限，物业不知先清哪一堆——这正是我们要解决的，对应 **SDG 11.1** 与 **11.5**。

---

### 0:45 – 1:40 ｜ 方案、核心创新与隐患公式（Slide 3 – 6 · Speaker A → B · 约 215 字）

**[切 Slide 3 · Speaker A]**

一句话：直接用工作坊官方的树莓派 5 加 STS3215 双轴云台和 USB 摄像头，跑通“认地点、差分加两类识别、算分排总表、按历史自调”四步闭环。细节交给队友。

**[切 Slide 4 → 5 → 6 · Speaker B 接麦]**

纯检测模型常误报消防箱、漏陌生杂物、不分轻重且没记忆。我们的**核心创新是“按历史自己调整”**：久放不移自动提权提醒，清了又堆下轮排首位、查两次。

**[切 Slide 5]**

认地点用 **ORB**、白墙退回 **ArUco**；坦诚说明，**这是现成工具而非创新**，实测 15 次对 **[待填：X] 次**。

**[切 Slide 6]**

清理顺序按：**易燃系数 × 占通道% × 位置系数 × 轮数系数 ÷ 10**。大小靠多边形重叠实测；按 CATAS 热值常识，易燃 **2**、不易燃 **0.2**；出口 **3**、尽头 **1**；轮数上限 **2**。同占 A 点 13%，纸箱 **7.8 到 15.6 分**，金属椅仅 **0.8 到 1.6 分**，系数均为可调初始值。

---

### 1:40 – 3:00 ｜ Guide 6 五步实机演示（Slide 7 + 实机窗口 · Speaker B · 约 230 字 + 约 18 秒操作停顿）

**[切实时控制台，每步干脆利落]**

直接看五步现场演示。

- **一、认地点与畅通基准** *（对准 A 稳住 1 秒）*：稳住一秒锁定 **A 楼梯口**，绿框为畅通区，显示**畅通**。
- **二、金属椅对比纸箱** *（放金属椅，再换纸箱）*：金属椅判 **1 不易燃物**，占道 13%，仅 **0.8 分**垫底；换同尺寸纸箱，判 **0 易燃物**，跳至 **7.8 分**冲上总表第一。
- **三、留置提权与提醒** *（点 +1 巡查轮 两次，听提示音）*：第 2 轮仍未清，跨轮追到同一堆，涨到 **11.7 分**——满 2 轮且超 6 分才轻响提醒；第 3 轮封顶 **15.6 分**。
- **四、反复堆放自调** *（切到 B 出口门前，点 已清 再复堆 2 次）*：切到 **B 出口门前**，清后又堆，演示门槛降为 **2 次**（部署为 **7 天 3 次**），立刻标**反复堆放**，下轮排班自动调为 **B→A→B→C**（一轮隔站回访两次、停留翻倍），顶部提示**下一站：B**。
- **五、诚实拒识** *（换陌生道具 → 再挡镜头或偏离）*：陌生杂物由差分标**认不出・需人看**；挡镜头或未知角落，明报**看不清**或**不认识这个地方**，绝不假报畅通。

> **1 秒备播救场词（仅卡顿超 5 秒时说）**：「现场光线波动，我直接切刚才同一台树莓派 5 录好的备份演示，请看右侧排序……」

---

### 3:00 – 4:00 ｜ 数据卫生、一轮迭代与实测（Slide 8 – 10 · Speaker A · 约 215 字）

**[切 Slide 8 · Speaker A 接麦]**

数据死守 **0 易燃物** 和 **1 不易燃物** 两类，不加第三类，不单拎某一物品；每类 50+ 框均衡配比，加 10% 空楼道防误报。

公开库 *fire dataset3 1418* 经审计被淘汰：全为 256px 竖屏缩略图，验证集 **12.9%** 泄露，31 张真杂物错标空图且框了消防栓；无证库也不用。只用 CC BY 4.0、MIT 与自拍图，**A 组 20 张真楼道专测识别**，**B 组 20 张道具专测流程**，全部物理隔离。

**[切 Slide 9]**

在同一批 **20 张真楼道照**上做一轮迭代：v1 认对 **[待填：A组20张实测 X]/20 张**，按错因定向补暗光正样本与空楼道负样本后，v2 同卷升至 **[待填：Y]/20 张**。

**[切 Slide 10]**

树莓派 5 与双轴云台套件跑完 **30 分钟真实测试**：点位 15 次对 **[待填：X] 次**，延迟约 **[待填：30分钟实测 ms] 毫秒**、零崩溃；右栏也如实列出错例，由“需人看”兜底。

---

### 4:00 – 4:45 ｜ 单一局限、下一步与三步推广（Slide 11 – 12 · Speaker B · 约 165 字）

**[切 Slide 11 · Speaker B]**

坦诚说一个核心局限：**摄像头只看表面，满箱书和空纸箱外观一样**，现有系数也仍偏粗。

因此下一步去真实居民楼试跑 **1 周**，盲测比较我们的 Top-5 清理顺序与物业主任人工排序的一致率。

推广分三步：**单层试点**磨合阈值；**整栋复用现有监控**加一台共享边缘主机，视频本地不上云，无需逐点装云台；**小区与片区汇总反复堆放热点**，把治理从被动清障转向提前宣导。

**[切 Slide 12，微笑停顿]**

参考文献、开源许可与生成式 AI 披露都在此页。我们是 monster maker 组，谢谢评委，欢迎提问！

---

## 第二部分：Polished Spoken HKU English Script (4m 45s Stage-Timed Verbatim)

> **Pacing Calibration**: At a clear, unhurried HKU presentation pace (~140 wpm) plus ~25 seconds for live demo beats and transitions, this script runs **~610 words** — landing cleanly at **4:35 – 4:45**.

### 0:00 – 0:45 | Hook, Problem & Evidence (Slide 1 – 2 · Speaker A · ~100 words)

**[Slide 1 → 2, calm, steady cadence]**

Good afternoon judges. We are team **monster maker**, presenting **Corridor Flammable Clutter Patrol**.

Corridor clutter is already illegal: Mainland MEM Decree 5, Article 28 bans it, and Hong Kong FSD issued **8,050** abatement notices in 2024—over double **3,673** in 2023—with **16,640** urgent complaints and Cap. 95F prosecutions on January 13, 2026. London Fire Brigade **GN84** recorded **281** communal fires in 2022; one hallway buggy fire led to **21** residents escorted out and **2** hospitalized for smoke.

Stretched staff need to clear the worst risk first—supporting **SDG 11.1** and **11.5**.

---

### 0:45 – 1:40 | Solution, Core Innovation & Formula (Slide 3 – 6 · Speaker A → B · ~125 words)

**[Slide 3 · Speaker A]**

In one sentence: using the official Raspberry Pi 5, ESP32, 2× STS3215 pan-tilt gimbal, and USB camera, we run a four-step loop—spot check, baseline diff plus two-class detection, hazard ranking, and history-driven re-routing. Over to my teammate.

**[Slide 4 → 5 → 6 · Speaker B]**

Detection-only models false-alarm on fire cabinets, miss unseen junk, ignore fuel differences, and forget repeat dumpers. Our **core innovation is history-driven self-adjustment**: persistent clutter escalates, and repeat-dumping spots jump first for double checks.

**[Slide 5]**

Matching Spots A, B, and C uses **ORB**, falling back to **ArUco**—**an off-the-shelf tool, not our innovation**—scoring **[Pending: X] of 15**.

**[Slide 6]**

Our formula: **Flammability × occupancy % × location × rounds ÷ 10**. Polygon overlap measures size; grounded in **CATAS** fire-load values, flammable gets **2** vs **0.2**, exits **3**, rounds cap at **2**. At 13%, cardboard scores **7.8 to 15.6** vs **0.8 to 1.6** for a metal chair—all tunable starter weights.

---

### 1:40 – 3:00 | Guide 6 Five-Step Live Demo (Slide 7 + Live Console · Speaker B · ~145 words + ~18s action beats)

**[Switch to live console; one clear beat per step]**

Watch all five steps live.

- **Step 1 — Spot lock** *(Aim at Spot A, hold 1s)*: Hold one second—locks onto **Spot A, Stairwell**, projects the green clear zone, reads **Clear**.
- **Step 2 — Metal vs cardboard** *(Show chair, then boxes)*: Metal chair: **Class 1, Non-Flammable**, 13%, just **0.8** at the bottom. Same-size cardboard: **Class 0, Flammable**, **7.8**, jumping straight to **Rank #1**.
- **Step 3 — Persistence & chime** *(Click +1 Round twice, pause for chime)*: Round 2 climbs to **11.7**—two consecutive rounds above 6 triggers this gentle local chime. Round 3 caps at **15.6**.
- **Step 4 — Repeat dumping** *(Switch to Spot B Fire Exit; click Cleared, re-dump twice)*: Now at **Spot B, Fire Exit**—clear it, then dump again. Demo threshold is **2×** (deployment **3× in 7 days**). It flags **Repeat Dumping**, reorders the schedule to **B→A→B→C** (visited twice per cycle with another spot in between, doubled dwell), and guides **Next Stop: Spot B**.
- **Step 5 — Honest abstention** *(Show unknown prop, then block lens)*: Unseen clutter triggers **Unknown — Needs Human Review** via diff; block the lens or aim off-spot, and it reports **Unreadable** or **Unknown Spot**—never a fake Clear.

> **1-Second Backup Cue (only if camera stalls >5s)**: *"Lighting shifted in the room, so I'm switching cleanly to our earlier Raspberry Pi 5 backup recording—watch the priority queue..."*

---

### 3:00 – 4:00 | Data Hygiene, v1 → v2 & System Tests (Slide 8 – 10 · Speaker A · ~130 words)

**[Slide 8 · Speaker A]**

We locked strictly two classes—**0 Flammable** and **1 Non-Flammable**—no third class, never singling out one item—balanced at 50+ boxes per class plus **10% empty corridors**.

We audited and rejected *fire dataset3 1418*: all sub-256px portrait thumbnails, **12.9%** train/val leakage, 31 real obstacles mislabeled empty, and fire hydrants boxed as clutter. We kept only CC BY 4.0 and MIT sets plus our own photos, keeping **20 real corridors (Set A, recognition)** and **20 tabletop props (Set B, pipeline)** isolated.

**[Slide 9]**

On those **exact 20 real corridors**, v1 hit **[Pending: Set A X]/20**; adding targeted dim positives and hard negatives lifted v2 to **[Pending: Y]/20**.

**[Slide 10]**

Our **30-minute real test** on Raspberry Pi 5 with the STS3215 gimbal scored **[Pending: X]/15** spot matches at **[Pending: ms] ms**/frame, zero crashes, with honest error cases caught by human review.

---

### 4:00 – 4:45 | Limitation, Next Test & 3-Step Scaling (Slide 11 – 12 · Speaker B · ~95 words)

**[Slide 11 · Speaker B]**

Our **one main limitation**: an RGB camera only sees the exterior—a full box looks identical to an empty one, and our starter weights stay coarse.

Our **next test** is a **one-week trial in a real tower**, comparing our daily Top-5 queue against a veteran property manager's ranking.

Scaling takes three steps: a **one-floor pilot**; **one building reusing existing CCTV** on one shared local mini-PC with zero cloud upload; and **estate-wide hotspot aggregation** for prevention.

**[Slide 12, pause half a beat]**

References, licences, and generative AI disclosures are listed here. We are **monster maker**—thank you, and welcome your questions.

---

## 第三部分：21 张评委高频问答卡（16 张核心防线 + 3 张评测诚实防线 + 2 张必考加分题）
## Judge Q&A Cards (16 Core Defense + 3 Evaluation Honesty + 2 Bonus Deep-Dive Cards)

> **答辩口诀**：先给一句正面结论（5 秒）→ 补一条硬依据或数字（15 秒）→ 如涉及局限坦诚承认并给兜底（5 秒）。**每题控制在 25–30 秒，绝不抢答、绝不编造数字，绝不拿仿真充识别准确率。**

---

### Q1 · 为什么只分“0 易燃物 / 1 不易燃物”两类，不细分成 20 种具体物品？
**Why only 2 classes (Flammable vs Non-Flammable) instead of 20 specific item classes?**

- **中文回答（~25 秒）**：物业在楼道里排清理先后，真正需要知道的是 **“易不易燃 × 占通道多少 × 位置 × 放了几轮”**，而不是统计今天走廊里具体有二十种什么家具。在工作坊一天的数据量下，强行拆成 20 类会让每类样本极少、标注分歧大，而且永远列不完居民会堆什么新东西。收口到“0 易燃物 / 1 不易燃物”两类，标注更稳、泛化更好，再加上基准差分兜底“认不出”，正好把有限数据用在最关键的决策边界上。
- **English Answer (~25s)**: To prioritize cleanup, property staff only need to know **"Flammable vs Non-Flammable × corridor share × location × rounds left behind"**—not an inventory of twenty furniture types. Under a one-day dataset budget, 20 fine classes starve each class of samples, create noisy labels, and still miss novel household junk. Two classes label cleaner, generalize better, and pair with baseline differencing for unknown items.

---

### Q2 · 为什么不把“大杂物 / 小杂物”做成类别标签？
**Why not label object size ("large" vs "small") as a class?**

- **中文回答（~20 秒）**：因为“大”和“小”在透视画面里本来就是相对的，而且不同楼道宽度不一样，人工贴大中小标签既主观又不一致。我们直接用检测框和预先标定好的“必须畅通区域”多边形求重叠面积，再除以畅通区总面积，算出精确的占通道百分比。几何直接能算出来的量，就不应该让神经网络去猜。
- **English Answer (~20s)**: "Large" and "small" are subjective and shift with camera distance and corridor width. Instead of asking YOLO to guess size, we project the spot's calibrated must-stay-clear polygon onto the frame and measure the exact geometric overlap percentage. Whenever geometry gives an exact measurement, we shouldn't turn it into a noisy class label.

---

### Q3 · 纸箱、布料、木柜、家电外观差这么远，全塞进“0 易燃物”一类，YOLO 真学得出来吗？
**Flammable items look wildly different visually — can a single "Flammable" class actually generalize?**

- **中文回答（~30 秒）**：这是我们自己最先警惕的本体论风险。YOLO 看的是纹理轮廓，不是化学阻燃性。如果把 50 个框平均撒在 16 种物体上，每种只剩两三个框，模型肯定学废。我们的做法有两个：第一，训练集聚焦楼道里最高频、视觉轮廓最清晰的几个原型（如纸箱、袋类、木/布家具 vs 自行车、金属车、金属容器），并剔除材质混杂的歧义椅类；第二，凡是低置信度或视觉模棱两可的异物，绝不硬猜，直接交给基准差分进入“认不出（系数 1・需人看）”，把风险留给人工确认。
- **English Answer (~30s)**: That was our biggest data concern too—YOLO sees texture and shape, not chemistry. Spreading 50 boxes thinly across 16 disparate objects fails. We handle it two ways: first, we concentrate training on high-frequency, visually distinct corridor prototypes and drop ambiguous mixed-material chairs; second, whenever confidence is low or ambiguous, our baseline differencing catches the object cleanly as "Unknown — Needs Human Review" at weight 1 rather than forcing a wild guess.

---

### Q4 · 你们的隐患分系数（2 vs 0.2、位置 3/2/1、轮数 1/1.5/2）是不是拍脑袋定的？依据在哪？
**Are your hazard score weights arbitrary? What is your basis for 2 vs 0.2?**

- **中文回答（~25 秒）**：我们非常坦诚——这组数字是团队设定的**初始启发值**，不是国家消防规范里的强制常数。但它的量级是有物理依据的：参考欧洲家具防火检测机构 CATAS 与燃烧热值常识，纸板和木材约 15–19 MJ/kg，塑料泡沫可达 25–45 MJ/kg，而金属是 0 MJ/kg（不燃，只造成物理挡道），所以我们设了 10 比 1（2 对 0.2）的初始差距，既让易燃物优先清，又不把挡路的金属算成 0 分。同时系统把这些系数做成了物业可调参数，真正落地前会通过 1 周真楼排序对照校准。
- **English Answer (~25s)**: To be completely honest, they are team starter values, not statutory constants—but the order of magnitude is physically grounded. Referencing CATAS and standard calorific values, cardboard and wood carry roughly 15–19 MJ/kg and plastics 25–45 MJ/kg, whereas metal is 0 MJ/kg—it won't burn, though it still blocks escape. That's why we set a 10:1 starting ratio (2 vs 0.2) instead of zeroing out metal, and made every coefficient tunable by property management during our planned one-week building trial.

---

### Q5 · 为什么把“按历史自己调整”当核心创新，而不是 YOLO 或认地点？
**Why is history-driven self-adjustment your core innovation rather than YOLO or spot recognition?**

- **中文回答（~25 秒）**：因为 YOLO 检测和 ORB/ArUco 认地点都是非常成熟的现成工具，把它们拼起来只是及格的工程复用，算不上创新。真正解决物业痛点的是**跨时间维度的闭环决策**：系统记住同一物品留了多少轮、记住哪个点位“清了又堆”，然后反过来自动改写下一轮巡检的顺序、频次和提醒节奏。从“单帧看图”变成“按历史调配巡检资源”，这才是用户真正买单的设计决策。
- **English Answer (~25s)**: Because YOLO and ORB/ArUco are mature off-the-shelf components—wiring them together is good engineering, not original innovation. What actually helps a stretched property team is closing the loop over time: tracking persistence across rounds, remembering chronic clear-and-redump spots, and automatically rewriting the next patrol schedule and inspection frequency. Moving from stateless frame alerts to history-driven resource allocation is the design decision that matters for users.

---

### Q6 · 如果出现没训练过的新杂物，或者模型看错了，系统会误报成“畅通”吗？
**If an unseen item appears or YOLO misses it, will the system falsely report "Clear"?**

- **中文回答（~20 秒）**：不会。因为我们在 YOLO 前面加了一层**空楼道基准图差分**。只要畅通区域里有超过 5% 面积发生了持续结构变化，就算 YOLO 一个框都没检出来，系统也不会报“畅通”，而是立刻转入 **认不出（易燃系数 1・标需要人看）**，依然写进清理总表提醒人工看一眼。宁可多请人确认一次，也绝不假装安全。
- **English Answer (~20s)**: No. Before YOLO even classifies, our baseline differencing compares the aligned safety zone against the clean reference photo. If more than 5% of the zone changes persistently and YOLO outputs nothing, the system never defaults to "Clear"—it escalates to **Unknown (weight 1, Needs Human Review)** and puts it in the queue. We always prefer asking a human over issuing a false all-clear.

---

### Q7 · 为什么问题证据用了伦敦消防局 GN84 的伤救案例，而不是香港或内地的楼道杂物伤亡统计？
**Why cite London Fire Brigade GN84 for fire casualties instead of Hong Kong or Mainland figures?**

- **中文回答（~25 秒）**：我们专门核查了香港消防处、立法会和国家消防救援局的公开统计口径：两地官方都是按“起火原因”（电气、煮食、烟头等）和“场所类型”统计伤亡，而把“楼道杂物阻塞逃生通道”单独记在消防执法通知书和检控数字里，并没有单独拆出“楼道杂物致死伤”的公开统计。为了绝不臆造或乱拼数据，我们用内地第 28 条和香港消防处真实执法数据说明普遍性，再用有完整官方伤救记录的伦敦 GN84 案例说明后果。
- **English Answer (~25s)**: We specifically audited HKFSD, LegCo, and Mainland NFRA primary statistics. Both jurisdictions classify fire casualties by ignition cause and venue type, while logging corridor obstructions separately under abatement notices and prosecutions—neither publishes a standalone corridor-clutter casualty subtotal. Rather than extrapolating or fabricating numbers, we pair verified HK and Mainland statutory and enforcement records with London Fire Brigade GN84's documented rescue and injury case.

---

### Q8 · 消防法本来就规定楼道一点东西都不能放，全部清掉不就行了吗，为什么还要排序？
**Corridor clutter is already illegal everywhere — why rank items instead of clearing everything?**

- **中文回答（~25 秒）**：法规目标确实是“全部畅通”，但现实中一栋三十层住宅楼往往只有一两位巡楼保安。如果一轮下来发现 12 处违章，没有排序就只能按楼层顺序清，很可能先花二十分钟去搬走廊尽头一把铁椅，却把楼梯口堆了三天的纸箱留到了最后。我们的排序表不是允许低分杂物长期留着，而是帮有限人手在**第一小时先把最容易起火封路的那几堆清掉**。
- **English Answer (~25s)**: Full clearance is absolutely the legal goal, yet in practice one or two guards cover a thirty-story block. If twelve violations appear at once without prioritization, staff clear floor by floor—spending twenty minutes moving a metal chair at a dead end while cardboard sits by a fire exit for hours. Ranking doesn't excuse low-score clutter; it ensures limited manpower removes the worst ignition and escape hazards in the first hour.

---

### Q9 · 隐私怎么保护？楼道里经常有住户走过、甚至有门牌号，视频会上传云端吗？
**How do you protect resident privacy when people walk past? Does video leave the building?**

- **中文回答（~25 秒）**：全部推理都在楼内本地树莓派 5 完成，**视频流绝不上传云端，也不做任何人脸识别**。目前原型仅在本地保存触发告警或异常状态（如阻挡、偏位、看不清）的 640×480 复盘快照与状态变化 CSV，方便一线物业现场核对；正常空楼道与走过的行人不会触发持续告警，进小区正式部署时还可以叠加本地门牌/行人自动打码，并按物业制度定时自动清理本地缓存快照。
- **English Answer (~25s)**: Every inference runs locally on Raspberry Pi 5—**no video ever leaves the building to the cloud, and we run zero facial recognition**. Locally, the prototype saves 640×480 review snapshots only on active alerts or inspection faults (such as occlusion or misalignment) alongside state-change CSV rows so staff can verify events; brief passers-by do not trigger persistent alerts, and production rollout can add on-device blurring of door numbers and passers-by with automatic local retention cleanup.

---

### Q10 · “反复堆放”门槛演示是 2 次、部署是 7 天 3 次，如果住户只是正常搬家或装修怎么办？
**Why 2× in demo vs 3× in 7 days for repeat dumping — and what about moving house or renovations?**

- **中文回答（~25 秒）**：现场只有 5 分钟，不可能等 7 天，所以我们把演示门槛明确降到 2 次并公开标注，实际部署建议 7 天内“清了又堆”满 3 次才定性为习惯性反复堆放。对于搬家或装修，第一，连续 2 轮才发声提醒，已经过滤掉几十分钟内搬完的临时暂放；第二，物业在界面上有一键操作，可以标注临时报备或更新新设施基准，避免把报备装修错当成恶意回潮。
- **English Answer (~25s)**: We lowered the threshold to 2× solely so you can watch the full behavior inside a 5-minute pitch, and labeled it openly; real buildings use 3× within 7 days to distinguish chronic habits from one-off accidents. Brief moving-house drop-offs are already buffered by our two-round persistence rule, and staff can resolve or override scheduled renovation zones right from the review bar.

---

### Q11 · ORB 认地点遇到纯白光面墙怎么办？ArUco 贴纸被人撕掉了怎么办？
**What if plain white corridor walls defeat ORB, or an ArUco sticker gets peeled off?**

- **中文回答（~25 秒）**：这两个问题正好说明为什么我们做了双层退路和明确拒识。白墙纹理少时，只要 15 次实测 ORB 正确率低于 14 次，我们就切到成本极低、几何极稳的 ArUco 标记；如果将来贴纸被撕掉或遮住，系统检测到既无标记又无法通过 ORB 几何匹配，会直接报 **不认识这个地方** 并提醒物业补贴或核查，绝不会错把 B 点当成 A 点乱算分。而在第 2 步整栋接入固定监控流后，摄像头机位固定，这个认地点问题本身就自然消失了。
- **English Answer (~25s)**: That's exactly why we built both a fallback and explicit abstention. On low-texture white walls where ORB drops below 14/15, we switch to ArUco markers. If a sticker is ever peeled off or covered, the matcher refuses to guess and flags **Unknown Spot** so staff know immediately rather than scoring the wrong corridor. Better yet, once Step 2 connects to fixed existing corridor CCTV, camera-to-spot mapping is permanently known.

---

### Q12 · 光线变暗、楼道声控灯熄灭、大块阴影或者镜头被挡住怎么办？
**What happens when corridor lights turn off, hard shadows stretch across the floor, or the lens is blocked?**

- **中文回答（~25 秒）**：这正是我们设计**基准差分 + 质量门控**的原因。第一，差分算法结合了光照归一化亮度、边缘变化和色彩特征，并做了阴影抑制，所以光影拉长不会误报成杂物。第二，进入检测前会先测画面亮度和清晰度：一旦声控灯灭了太暗、镜头被手挡住或者被碰歪对不准参考图，系统会直接给出 **看不清** 或 **对不准**，明确提醒人工检查，绝不给出虚假的“通道畅通”。
- **English Answer (~25s)**: That's why we paired illumination-normalized baseline differencing with an upfront image quality gate. Our diff combines high-pass luminance, edges, and chromaticity with shadow suppression so shifting sunlight or corridor shadows stay quiet. If a motion-sensor light turns off, someone blocks the lens, or the camera is bumped out of alignment, the gate explicitly outputs **Unreadable** or **Misaligned** instead of faking a green Clear.

---

### Q13 · 为什么楼道里原本就有的灭火器箱、消防栓、电表箱不会天天触发误报？
**Why won't permanent fixtures like fire hydrants or extinguisher cabinets trigger constant false alarms?**

- **中文回答（~20 秒）**：因为我们在每个点位都先拍了一张**空楼道参考基准图**，灭火器箱和消防栓本来就在基准图里，一做基准差分就自动减掉了；我们还把检测限定在地上画好的“必须畅通区域”多边形内，墙面设施天然在区外。就算大楼以后合法加装了新箱子，物业点一下 **新设施**，系统就会把当前图更新为新基准，以后不再误报。
- **English Answer (~20s)**: Because every spot starts from a clean reference baseline where existing fire hydrants and cabinets are already part of the background—so baseline subtraction ignores them, and our floor safety polygon excludes wall fixtures by geometry. If management legitimately installs a new fixture later, clicking **New Fixture** updates that spot's reference baseline in one click.

---

### Q14 · 摄像头看不出纸箱里装满书还是空的，你们打算怎么解决？
**Your camera can't tell a full cardboard box from an empty one — how would you address that?**

- **中文回答（~25 秒）**：我们把它放在第 11 页作为唯一的核心局限，不想硬吹 RGB 视觉能穿透纸箱。不过在实际物业工作流里，这个问题可以务实缓解：只要门口出现纸箱且占了逃生通道，即便里面是空的，纸箱本身也是高可燃物且影响疏散，系统把它排进高优清理名单的方向依然是对的；后续如果楼栋愿意在高频死角加装低成本辅助手段，也可以结合人工复核按钮“对/认错了”不断沉淀楼栋自己的经验权重。
- **English Answer (~25s)**: We deliberately highlighted that as our single main limitation on Slide 11—standard vision simply cannot X-ray a closed box. In real building operations, though, even an empty cardboard box in a stairwell is combustible fuel and a trip hazard, so ranking it ahead of a metal chair still points staff in the right direction. Our one-week real-building trial with property managers will measure how often box contents actually change their Top-5 cleanup order.

---

### Q15 · 树莓派 5 跑 YOLO11 速度够吗？整栋楼部署算力撑得住吗？
**Is YOLO11 on Raspberry Pi 5 fast enough, and can one edge mini-PC really handle a whole building?**

- **中文回答（~25 秒）**：完全够，因为楼道杂物巡检**根本不需要 30 帧每秒的高速追踪**！我们把树莓派 5 上的推理输入尺寸默认设为 416 像素，云台转到一个点位稳住后，几百毫秒内就能完成完整判定。推广到整栋 20–30 层楼时，杂物是以小时甚至天为单位变化的，一台共享边缘主机按每路监控几分钟轮询抓一帧的节奏，算力绰绰有余。
- **English Answer (~25s)**: More than enough, because corridor clutter doesn't move at 30 frames per second. On Raspberry Pi 5 we default to 416px inference, so once the gimbal settles at a preset, a single pass gives a verdict in a fraction of a second. Scaled to a 30-story building on existing CCTV, clutter changes over hours, not milliseconds, so one shared edge mini-PC polling snapshots every few minutes has plenty of headroom.

---

### Q16 · 你们的数据集不大，怎么证明 v1 → v2 的涨点不是过拟合或数据泄露？
**With a compact workshop dataset, how do you know your v1 → v2 gain isn't overfitting or leakage?**

- **中文回答（~25 秒）**：靠三条硬纪律：第一，我们在训练 v1 之前就把 **A 组 20 张真实室内楼道照**和 **B 组 20 张会场道具照**彻底锁死隔离，从头到尾不碰训练集；第二，引入公开数据时只拉原始未增强图，并用脚本做哈希去重，正是这套脚本帮我们抓出了 *fire dataset3 1418* 里 **12.9% 的跨集泄露**并果断淘汰；第三，v2 补数据是按 v1 的真错例定向补暗光样本和空楼道负样本，在完全未变的原卷上复测，涨点可复查。
- **English Answer (~25s)**: Three strict habits. First, we locked **Set A (20 real indoor corridors)** and **Set B (20 venue props)** completely outside training before v1 ever ran. Second, we only pull unaugmented public sources and run hash-deduplication scripts—that's literally how we caught **12.9% train/val leakage** in *fire dataset3 1418* and threw it out. Third, v2 only added targeted data for real v1 errors and was re-scored on the exact untouched 20-photo test set.

---

### Q17 · 你们没有大规模真楼道数据，软件仿真结果算不算识别准确率？
**You don't have a huge real-corridor dataset — do your simulation results count as recognition accuracy?**

- **中文回答（~25 秒）**：**绝对不算。** 我们把两类测试划得非常清楚：软件仿真和程序单元测试只属于 **“流程集成自测（不代表识别准确率）”**，用来验证认地点状态机、隐患分公式、跨轮计数、响铃条件和反复堆放排班有没有写错；真正衡量模型识别能力的，只认与训练集彻底隔离的 **A 组 20 张真实室内楼道照实测**，而且只报“20 张里认对几张”的整数结果，绝不拿仿真充准确率。
- **English Answer (~25s)**: **Definitely not.** We draw a hard line between two kinds of verification: software simulation and automated tests are strictly **pipeline integration self-tests (NOT recognition accuracy)**—they verify our spot-matching state machine, scoring math, cross-round tracking, and repeat-dumping scheduler. Actual model recognition is measured only on our held-out **Set A of 20 real indoor corridor photos**, reported strictly as integer counts out of 20.

---

### Q18 · 如果今天时间太紧，没来得及训出 v2 或只训了少量样本怎么办？
**What if today's workshop clock runs out before v2 is trained, or you only trained on a small batch?**

- **中文回答（~25 秒）**：**有多少真实结果就报多少，绝不造假、绝不拿仿真凑数。** 哪怕时间只够跑完 v1，我们也会在 A 组 20 张真实楼道照上如实报出“认对几张、漏检几张、两类互混几张、空楼道误报几张”，把明确的错例分类和定向补数计划放进下一步；同时系统架构本身不把安全押在单一模型上——只要畅通区发生 >5% 变化而模型没把握，基准差分会直接标成 **认不出・需人看** 稳妥兜底。
- **English Answer (~25s)**: **We report only what actually ran—never fabricating v2 gains or substituting simulation.** Even if time only allowed v1, we report the honest integer count on Set A plus the exact breakdown of misses, class swaps, and empty-corridor false alarms to define our next targeted data batch. Architecturally, safety never depends solely on YOLO: any >5% change inside the clear zone without a confident detection still triggers **Unknown — Needs Human Review** via baseline differencing.

---

### Q19 · 会场桌面道具和真实住宅楼道差很远，现场演示能说明什么？
**Tabletop props in a workshop look nothing like real corridors — what does your live demo actually prove?**

- **中文回答（~25 秒）**：我们从不拿桌面道具的结果去吹“真实楼道准确率”，所以刻意把评测拆成了职责完全不同的两组：**A 组（20 张真实室内楼道照）专门测模型在真实环境里的识别和迭代**；**B 组（20 张桌面道具照和今天的现场演示）只用来验证端到端闭环流程**——证明点位校验、几何测占道、易燃先清、堵出口即报、跨轮提醒、反复堆放自动重排和异常拒识，在树莓派 5 与双轴云台真机上是完整跑通的。
- **English Answer (~25s)**: We never claim tabletop props equal real-corridor accuracy—that's why we explicitly split evaluation into two separate sets. **Set A (20 real indoor corridor photos)** tests real-world visual recognition and v1-to-v2 progress; **Set B (20 venue props and our live demo)** tests the end-to-end operational pipeline on real Raspberry Pi 5 + STS3215 hardware—spot verification, geometric occupancy, the 10× fuel score separation, cross-round alerts, repeat-dumping re-scheduling, and fail-safe abstention.

---

### Bonus Q20 · 为什么既用了工作坊的两轴云台巡航，又额外加了 ORB / ArUco 视觉认地点？整栋落地时也要每个拐角装云台吗？
**Bonus — Why pair the workshop STS3215 pan-tilt gimbal with ORB/ArUco visual verification, and do real buildings need gimbals everywhere?**

- **中文回答（~25 秒）**：两层原因。第一，在今天的工作坊原型里，树莓派 5 通过 ESP32 驱动 2 颗 STS3215 舵机自动巡航 A、B、C 三个预设点（并带有软限位、力矩释放和需输入 YES 的安全中点校准）；叠加 ORB/ArUco 视觉核验是为了防止舵机回差或底座被人碰歪——一旦偏位就立刻报 **对不准** 或 **不认识这个地方**，绝不盲算。第二，真正进居民楼第 2 步推广时，**不需要每个拐角买云台**，直接复用楼道现有固定监控流连到一台共享边缘主机即可。
- **English Answer (~25s)**: Two reasons. First, in our workshop prototype, Raspberry Pi 5 drives the ESP32 and 2× STS3215 servos across presets A, B, and C (protected by soft limits, freewheel torque toggle, and a strict YES-guarded midpoint calibration); layering ORB/ArUco visual verification guards against mechanical backlash or an accidental bump—flagging **Misaligned** or **Unknown Spot** instead of subtracting blindly. Second, in Step 2 real-building rollout, we **do not** mount gimbals on every corner—the exact same software simply reuses existing corridor CCTV streams on one shared edge mini-PC.

---

### Bonus Q21 · 你们是怎么审计和筛选公开数据集的？为什么把现成的 1,336 张楼道数据集给淘汰了？
**Bonus — How did you audit and filter public datasets, and why did you reject a ready-made 1,336-image corridor dataset?**

- **中文回答（~30 秒）**：我们没有“下下来直接训”，而是先跑了一遍量化取证脚本加上人工拼图抽检。结果发现那个 1,336 张的 *fire dataset3 1418* 有四个致命硬伤：第一，100% 是 256 像素以下的有损竖屏缩略图，跟我们的横屏摄像头域偏移极大；第二，按 UUID 和感知哈希查出 **12.9%（32/248）验证集正样本与训练集同源泄露**，包含 13 对完全相同的 MD5 文件和 34 对视觉重复图；第三，31 张微信导出的真障碍物照被错标成了空负样本，还把墙上消防栓标成了杂物；第四，它只有一个粗类 blockage，把纸箱和金属车糊在了一起。另外我们也淘汰了无许可证的 lift-Ebike，避免版权隐患和单一物品把类别冲歪。最后只留了 CC BY 4.0 和 MIT 的干净子集（如 Passage block detection、Waste）加自拍图，做到 1 比 1 均衡加 10% 空楼道。
- **English Answer (~30s)**: Instead of training blindly, we ran an automated forensic audit plus visual contact-sheet checks. In *fire dataset3 1418* (1,336 images), we found four deal-breakers: every image was a sub-256px lossy portrait thumbnail; hash checks exposed **12.9% (32/248) train/val source leakage** (13 identical MD5 pairs and 34 exact visual duplicates); 31 real obstacle photos were mislabeled empty while fire hydrants were boxed as clutter; and its single blockage class mixed combustibles with metal. We also excluded lift-Ebike because it lacked a licence and would skew Class 0 toward one item. That left only clean CC BY 4.0 and MIT subsets plus our own photos, balanced 1:1 with 10% empty corridors.

---

## 第四部分：上台前 60 秒自检表 / Pre-Stage Quick Check

- [ ] **节奏守门**：1:40 必须准时切入演示，3:00 必须切回 Slide 8（若演示快超时，直接跳过重复切场景，保住 Step 2 对比 + Step 4 反复堆放 + Step 5 拒识）。
- [ ] **声音检查**：演示前确认控制台提示音已开启，电脑音量调至 60% 左右，确保第 2 轮提醒清脆不刺耳。
- [ ] **备播就位**：桌面同时打开 45 秒树莓派 5 实机备份录屏；若极端情况使用离线流程仿真界面演示，必须口头明说“这里演示的是流程与排序逻辑，不代表模型识别准确率”。
- [ ] **红线复查**：全程只讲 **0 易燃物 / 1 不易燃物** 两类；绝不单拎某一种物品；绝不拿仿真充识别准确率；绝不报未经核实的硬件报价；绝不杜撰任何伤亡统计；如被问及未测完项，诚实回答“计划在下一步 1 周真楼测试中验证”。
