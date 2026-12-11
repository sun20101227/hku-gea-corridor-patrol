# Burn List · 楼道易燃物巡检 / Corridor Flammable Patrol (`monster maker` 组)

> **AI 协作与工程交接入口 / For AI Agents & Contributors**：先读 [`AGENTS.md`](./AGENTS.md)（架构地图、不可破坏红线与测试命令）、[`CONTRIBUTING.md`](./CONTRIBUTING.md) 与 [`docs/WORKFLOW.md`](./docs/WORKFLOW.md)。

基于香港大学全球工程联盟（HKU GEA）AI 工作坊官方硬件套件（**Raspberry Pi 5 + ESP32 舵机驱动板 + 2× Feetech/Waveshare STS3215 串口总线舵机 + USB 摄像头**）构建的本地化**楼道易燃物巡检与清理排序系统**（`monster maker` 组）。所有采集、推理、截图与日志均在本地离线完成，不上传任何楼道图像。

---

## 当前实测状态与诚实声明 / Current Verification Status

> **重要声明 — 请勿将集成仿真误认为真实模型准确率**：
> - **T1 单元测试 & T2 主机集成测试（PASS）**：仓库内 `tests/` 的自动化测试（STS3215 串口协议 Mock、基准差分与对齐逻辑、隐患分公式、FastAPI 接口、脚本语法与合成场景流程测试）仅验证**软件工程与端到端流程集成**。仿真模式下的 `MockYoloDetector` 直接读取合成场景真值框，**不代表真实 YOLO 识别准确率**。
> - **真实 2 类模型 `best.pt`（Pending On-Site）**：基于真实楼道与道具数据集训练的两类模型（`0 易燃物` / `1 不易燃物`）及 A 组（20 张真实室内楼道照）`v1 -> v2` 实测成绩，待现场训练完成后使用 `tools/eval_real_photos.py` 输出真实整数成绩。
> - **T4 Raspberry Pi 5 物理硬件实测（Pending On-Site）**：真机 5 秒硬件自检（`scripts/check_pi5_hardware.py`）、15 次认地点测试（`scripts/test_spot_recognition.py`）、30 分钟结构化测试（`scripts/run_30min_test.py`）及实机 STS3215 中点校准均标记为 **Pending On-Site Execution**，待真机通电完成后记录真实日志。

---

## 1. 核心方案与设计原则（Section 2 锁定）

1. **严格两类目标，不单独突出某一种物品**：
   - `0 易燃物`（`flammable`，系数 `2.0`）：例如纸箱、塑料袋/垃圾袋、泡沫、布料、木家具、塑料椅、行李箱、婴儿车、小家电、电动车等可燃/易燃杂物。
   - `1 不易燃物`（`non_flammable`，系数 `0.2`）：例如自行车、金属折叠椅、铁梯、金属手推车、铁皮柜、易拉罐、玻璃瓶、陶瓷花盆等。
   - **物体大小不做分类标签**：统一用 `(目标框 ∩ 必须畅通多边形面积) ÷ 多边形面积` 计算占通道百分比（`occupancy_pct`）。
   - **未覆盖差分区域（`>5%`）归为 `认不出`（系数 `1.0`，标“需要人看”）**：遇到模型未见过的杂物，仍由基准图差分捕获并交由人工复核，而不是静默漏报。
2. **统一火灾隐患分与全楼清理顺序表（§5.3 & §5.6）**：
   $$\text{隐患分} = \frac{\text{易燃系数} \times \text{占通道百分比} \times \text{位置系数} \times \text{放置轮数系数}}{10}$$
   - **位置系数**（物业可调初值）：`A` 楼梯口 = `3`、`B` 出口门前 = `3`、普通走廊 = `2`、`C` 走廊尽头 = `1`。
   - **放置轮数系数**：同点位跨轮 `IoU >= 0.5` 持续存在时，第 1 轮 `1.0`、第 2 轮 `1.5`、第 3 轮起 `2.0`（上限 `2.0`）。
   - **示例对比**：同为 `13%` 占通道且在 `A` 楼梯口，纸箱堆第 1 轮 `7.8` 分、第 3 轮 `15.6` 分；同尺寸金属椅第 1 轮 `0.78` 分、第 3 轮 `1.56` 分。
3. **核心创新 — 按历史自己调整**：
   - **当场提醒**：同一物品连续放置 `>= 2` 轮且隐患分 `> 6.0` 时触发本地声音/界面提醒。
   - **反复堆放自调度**：某点位“清了又堆”达到阈值（现场演示 `2` 次 / 实际部署 `7 天 3 次`）后自动打标 **`反复堆放`**，下一轮排到最前、一轮查两次并加倍停留，界面实时给出 **`下一站：<点位>`**。
4. **现成工具认地点 + 明确拒识**：
   - 先做约 1 秒帧稳定等待，再以 **ArUco（`DICT_4X4_50` ID `0/1/2`）** 或 **ORB 特征匹配（`>= 30` 匹配且 `>= 1.5×` 第二名 + RANSAC 单应性变换）** 匹配 `A/B/C` 参考点位并将安全多边形投影到实时画面（明确声明：认地点采用现成视觉工具，不是本组宣称的算法创新）。
   - 明确输出拒识状态：`看不清`（过暗/模糊/遮挡）、`不认识这个地方`（未注册走廊）、`对不准`（几何变换超限），避免瞎报。

---

## 2. 三个清晰入口（按现场场景选用）

### 入口 1：Raspberry Pi 5 完整巡检控制台（`backend/` + `frontend/`）

单命令同时提供后端视觉推理、STS3215 双轴云台控制、MJPEG 实时流、WebSocket 遥测与中英双语前端控制台：

```bash
# 1. Raspberry Pi OS Bookworm 一次性环境安装（PEP-668 独立 .venv，安装 ftservo-python-sdk + 依赖）
chmod +x scripts/setup_pi.sh scripts/run_sentinel.sh
./scripts/setup_pi.sh

# 1b. 放模型、设管理员密码（只需一次）
#     best.pt（团队训练的 2 类模型）+ yolo11n.pt（行人屏蔽）放在仓库根目录或 models/；
#     接了真摄像头却加载不了 best.pt 时服务会拒绝启动（--allow-no-model 可强行启动，界面红色横幅）
source .venv/bin/activate
python3 -m backend.main --set-admin-password   # 网页右上角"登录"用 admin + 这个密码；不登录只能看不能控制

# 2. 构建前端生产包（或电脑构建后拷贝 frontend/dist/）
cd frontend && npm install && npm run build && cd ..

# 3. 启动完整控制台：接 HDMI 显示器（有 DISPLAY / WAYLAND_DISPLAY）时自动弹出 Chromium 预览窗口
./scripts/run_sentinel.sh
# 舞台全屏无边框模式：
./scripts/run_sentinel.sh --kiosk
# 无头 SSH（禁用自动开浏览器）：
./scripts/run_sentinel.sh --no-browser

# 直接调用 Python：
source .venv/bin/activate
python3 -m backend.main --port 8000 --serial auto --cam 0 --model best.pt
```

Windows / macOS 笔记本集成仿真启动：

```powershell
# PowerShell 一键启动（集成仿真模式，自动打开浏览器）
.\scripts\run_sentinel.ps1 -Sim -OpenBrowser

# 或分终端开发模式（Vite 代理 /api 与 /ws -> :8000）：
python -m backend.main --port 8000 --sim
# 第二终端：
cd frontend; npm install; npm run dev
```

当 `frontend/dist/index.html` 已构建时，FastAPI 自动在 `/` 挂载前端页面。界面支持中英文切换（`L` 键），所有仿真模式数据均显式标注 `is_simulated: true`（`集成仿真 / 非模型准确率`）。

### 入口 2：Raspberry Pi 5 现场实测脚本（`scripts/` + `assets/markers/`）

面向官方 **Raspberry Pi 5 + ESP32 + 2× STS3215 + USB 摄像头** 的三套现场验证脚本（均支持无头自检参数用于主机 CI）：

```bash
source .venv/bin/activate

# 0. 打印 A4 ArUco 标定纸（5cm x 5cm，含 A/B/C 点位标记与裁剪线）
#    文件位置：assets/markers/print_sheet_a4.png（可用 scripts/generate_aruco_sheet.py 重新生成）

# 1. 5 秒只读硬件自检（主板型号、ESP32 串口、Servo 1/2 ping/模式/电压/温度/负载、USB 摄像头 FPS、YOLO）
python3 scripts/check_pi5_hardware.py --serial auto

# 2. Guide 4 的 15 次认地点测试（A/B/C 各 5 次 + 3 次未知点位；可选 --use-gimbal 自动转云台，或 --self-test）
python3 scripts/test_spot_recognition.py --cam 0 --mode orb

# 3. 5 阶段 30 分钟结构化测试，记录各阶段误报并导出 Slide 10 Markdown 结果表（支持 --smoke-test）
python3 scripts/run_30min_test.py --cam 0 --model best.pt
```

### 入口 3：数据集质检与真图评测工具 `tools/`（Guide 2 / 2B / 4）

用于在训练前排查脏数据、合并重映射公开数据集，并在**真实照片**上客观评测 `v1 -> v2`（输出 `20 张里认对 X 张` 的整数成绩，不使用误导性小数百分比）：

```bash
# 1. 质检 YOLO 数据集（严查非法第 3 类、bbox 越界、低清竖屏缩略图、train/val MD5+dHash 泄露）
python3 tools/audit_dataset.py --input Labeled_data.zip

#    可选：将 Roboflow 公开数据集安全重映射为严格两类（0 易燃物 / 1 不易燃物），自动丢弃无关类
python3 tools/audit_dataset.py --input raw_roboflow_dir --remap-roboflow raw_roboflow_dir/data.yaml --out clean_2class_dataset

# 2. 在 A 组（20 张真实室内楼道照）或 B 组（20 张会场道具照）上评测真实模型 v1 / v2，生成错例卡片与报告
python3 tools/eval_real_photos.py --model v1.pt --model-v2 v2.pt --images group_a_20/ --labels group_a_labels/ --out eval_out

# 3. 在真实楼道照片文件夹上量化基准差分（BaselineDiffAnalyzer）的误报率、检出率与对不准率
python3 tools/benchmark_baseline_diff.py --ref empty_ref.jpg --clear-dir clear_imgs/ --lighting-dir light_imgs/ --clutter-dir clutter_imgs/
```

---

## 3. 官方 HKU GEA 硬件接线与安全校验（Raspberry Pi 5 + ESP32 + 2× STS3215）

| 部件 | 规格与默认配置 |
|---|---|
| 主板 | Raspberry Pi 5（Raspberry Pi OS Bookworm，PEP-668 独立 `.venv`，5 V / 5 A USB-C 供电） |
| 舵机驱动板 | ESP32 串口驱动板（USB-C 连接 Pi 5，`--serial auto` 自动探测 `/dev/serial/by-id/*`、`/dev/ttyUSB*`、`/dev/ttyACM*`，`115200` baud，12 V 独立供电） |
| 舵机 SDK 与协议 | `scservo_sdk`（`ftservo-python-sdk`，自动回退查找 `~/gimbal`），Servo ID `1`（Yaw 水平）/ ID `2`（Pitch 俯仰），`0..4095`，中点 `2048` |
| 安全保护 | 双层精确 `confirm == "YES"` EEPROM 中点校准门禁（`ADDR_OFFSET=31`, `ADDR_MODE=33`, `ADDR_TORQUE=40 -> 128`, `ADDR_EEPROM_LOCK=55`）、线程安全软限位、自由释放（Freewheel）力矩互锁与手动接管自动暂停巡检 |
| USB 摄像头 | Linux 优先 `V4L2` + `MJPG`（`640×480`），自动回退探测索引 `0..3`，独立抓帧线程清缓冲 |
| YOLO 推理尺寸 | `--imgsz` 在 ARM / Pi 5 自动选 `416`，x86 自动选 `640` |

上电前断电接线，确保手指远离 3D 打印齿轮。实机中点校准可在 Web 控制台点击 **校准 / Calibrate**，微调对齐正前方后输入大写 **`YES`** 写入 EEPROM（接口层与驱动层均独立校验 `confirm == "YES"`）。

---

## 4. 常用 CLI 参数与环境变量（`backend.main`）

| CLI 参数 | 环境变量 | 默认值 | 说明 |
|---|---|---|---|
| `--host` / `--port` | `SENTINEL_HOST` / `SENTINEL_PORT` | `0.0.0.0` / `8000` | HTTP / WebSocket 服务监听地址与端口 |
| `--sim` | `SENTINEL_FORCE_SIM` | `false` | 强制启用集成仿真模式（合成场景 + 虚拟云台） |
| `--serial` | `SENTINEL_SERIAL_PORT` | `auto` | ESP32 串口设备（`auto` 自动探测或手动指定 `/dev/ttyUSB0`） |
| `--cam` | `SENTINEL_CAM_INDEX` | `0` | USB 摄像头索引（Linux 下失败时自动探测 `0..3`） |
| `--model` | `SENTINEL_MODEL` | `best.pt` | 主检测权重（2 类 `0 易燃物 / 1 不易燃物`，兼容官方头盔模型） |
| `--imgsz` | `SENTINEL_IMGSZ` | `auto` | 推理尺寸（ARM / Pi 5 自动 `416`，x86 自动 `640`） |
| `--recognition-mode` | `SENTINEL_RECOGNITION_MODE` | `auto` | 认地点模式：`auto`（ArUco 优先，回退 ORB）/ `aruco` / `orb` |
| `--repeat-threshold` | `SENTINEL_REPEAT_THRESHOLD` | `2` | 反复堆放门槛（演示 `2` 次，实际部署 `3` 次） |
| `--open` / `--no-open` | `SENTINEL_AUTO_OPEN` | Linux 桌面默认开 | 就绪后自动打开预览窗口（`--no-open` / `--no-browser` 用于无头 SSH） |
| `--kiosk` | `SENTINEL_KIOSK` | `false` | 在 Pi 5 上以 Chromium `--kiosk` 全屏无边框启动 |

---

## 5. REST & WebSocket API 速查

启动后端后可访问 `/docs` 查看完整 OpenAPI 文档。所有 API/WebSocket 返回的 `bbox`、`zone`、`polygon` 严格归一化在 `0.0..1.0`。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/health`, `/api/status` | 健康检查与完整 `SentinelState` 快照（含 V3 `cleanup_queue`、`spot_match`、`patrol_schedule`） |
| `GET` | `/api/stream?overlay=hud\|diff\|raw` | 异步 MJPEG 实时视频流 |
| `GET` | `/api/alerts/{filename}` | 带路径穿越防护的本地告警截图 |
| `WS` | `/ws/telemetry` | ~5 Hz + 状态变化即时推送的实时遥测 |
| `POST` | `/api/patrol/advance-round` | 推进巡查轮次（更新跨轮 `IoU` 计轮、隐患分、响铃与反复堆放排程） |
| `POST` | `/api/cleanup/{item_id}/action` | 人工复核：`confirm_correct`（对）/ `mark_wrong`（认错了→负样本库）/ `new_facility`（新设施→更新基准）/ `mark_cleared`（已清→计入清了又堆） |
| `POST` | `/api/config/recognition` | 切换认地点模式（`auto`/`aruco`/`orb`）与反复堆放门槛（`2` 或 `3`） |
| `POST` | `/api/mode`, `/api/patrol/toggle` | 切换 `patrol`/`track`/`manual` 模式或启停自动巡检 |
| `POST` | `/api/presets/{spot_id}/{goto,save-pose,zone}` | 切换点位（`A`/`B`/`C`）、保存云台姿态、更新归一化安全区 |
| `POST` | `/api/reference/capture` | 采集并保存当前或指定点位的空楼道基准图 |
| `POST` | `/api/gimbal/{move,jog,center,torque,calibrate}` | 云台绝对/点动/归中、力矩开关（Freewheel 互锁）与 `confirm=="YES"` EEPROM 校准 |
| `POST` | `/api/config/{pid,thresholds}` | 在线调节 PID 参数与画质/检测阈值 |
| `GET` / `POST` | `/api/incidents`, `/api/incidents/{id}/review`, `/api/analytics/weekly`, `/api/sim/scenario` | 历史记录、兼容复核接口、点位统计与集成仿真场景切换 |

---

## 6. 运行自动化测试

```bash
# 运行全部后端、Pi 5 现场脚本与评测工具测试
python3 -m unittest discover -s tests -v

# 按模块运行
python3 -m unittest tests/test_hardware.py -v
python3 -m unittest tests/test_vision.py -v
python3 -m unittest tests/test_server.py -v
python3 -m unittest tests/test_field_scripts.py -v
python3 -m unittest tests/test_tools.py -v

# 前端严格类型检查与生产构建
cd frontend && npx tsc -b --noEmit && npm run build
```

详见 [`docs/TESTING.md`](./docs/TESTING.md)。

---

## 7. 目录结构

```text
.
├── backend/             # 完整 FastAPI 后端（hardware / vision / core / server）
├── frontend/            # React 19 + TypeScript + Tailwind v4 中英双语 Web 控制台
├── scripts/             # Pi 5 硬件自检、15 次认地点测试、30 分钟测试、ArUco 生成器与启动脚本
├── tools/               # 数据集 2 类质检/重映射、真图 v1->v2 评测、基准差分实拍评测工具
├── assets/markers/      # 可直接打印的 300 DPI ArUco 0/1/2 标记与 A4 拼版标定纸
├── pitch/               # 12 页汇报草稿、4 分 45 秒双语讲稿/18 题 Q&A、官方数据核查
├── tests/               # 硬件、视觉、服务端、现场脚本、评测工具自动化测试套件
├── openspec/            # 轻量级变更提案与任务清单（flammable-patrol-v3, workflow-hardening-v3-1）
└── docs/                # 研发工作流、路线图、测试指南、进展记录与版本说明
```

---

## 8. 隐私边界、数据署名与生成式 AI 透明声明

- **纯本地隐私边界**：所有摄像头画面、参考基准图（`data/refs/`）、告警截图（`data/alerts/`）、误报负样本（`data/negatives/`）、数据库与状态变化 CSV（`data/logs/`）均仅保留在本地设备，不做人脸识别，不向云端上传图像。
- **诚实数据来源与许可**：仿真/演示数据全程带有 `is_simulated: true` 标识，与真实硬件采集记录严格隔离。训练集仅选用许可明确的公开数据集（如 CC BY 4.0 / MIT）及本组自采图像，明确剔除无许可证数据集及经 `tools/audit_dataset.py` 检出泄露或错标的低清数据源。
- **HKU GEA 硬件基线致谢**：STS3215 寄存器映射、安全中点校准与 2 轴 PID 追踪逻辑改编自香港大学全球工程联盟（HKU GEA）AI 工作坊官方参考工程（`hkuenggal/YOLO_Camera_Tracker`）。
- **生成式 AI 使用披露**：本仓库的软件工程实现、自动化测试、评测工具脚本及技术文档草稿在 AI 编程助手协助下完成，并经过规则约束、独立冷启动代码评审与自动化测试核验；详细 `Tool / Where / Why` 披露表见 [`pitch/SLIDES_DRAFT_12PAGES.md`](./pitch/SLIDES_DRAFT_12PAGES.md)。
