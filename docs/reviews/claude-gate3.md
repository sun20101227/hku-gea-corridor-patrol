# Gate 3 独立审查（Claude Code）

- 审查对象：`main @ abcdf9c`（Gemini swarm 冻结版本）
- 审查方式：独立运行 Gate 1/2，逐条核对 CLAUDE.md 硬规则，用只读脚本调用项目自身函数复现问题
- 标记：【已复现】实际运行过并有输出；【按代码推演】读代码得出的调用链，未端到端运行

## Round 1 结论：FINAL VERDICT: HOLD

swarm 自审（`docs/reviews/swarm-cold-critique-v3-1.md` §8）给出的 PASS 8.2/10 不成立。下列问题会直接影响真实演示或答辩数字的真实性。

## Gate 结果

| Gate | 结果 |
|---|---|
| Gate 1，UTF-8 控制台（`PYTHONIOENCODING=utf-8`） | **83 个测试，2 个 ERROR**：`test_cli_smoke_test_subprocess`、`test_cli_self_test_subprocess`。子进程用 `text=True` 按本机 cp1252 解码子进程的 UTF-8 输出，`proc.stdout` 为 `None`（`tests/test_field_scripts.py:225, 324`） |
| Gate 1，Windows 默认控制台（cp1252） | **83 个测试，2 FAIL + 4 ERROR**，全部是 `UnicodeEncodeError`（脚本和工具打印中文） |
| Gate 2（`tsc -b --noEmit` + `npm run build`） | 通过 |

swarm 报告的"83/83 OK"在本机两种控制台下都不成立。

## 阻塞项（P0）

| # | 问题 | 位置 | 证据 |
|---|---|---|---|
| P0-1 | 不易燃物堵出口不报警：C 点永远不报警（满占用最高 4.0 分），A/B 点需占 66.8% 且两轮；测试 `test_vision.py:647` 明确断言"金属椅堵 B 点三轮不报警"；CLAUDE.md 第 1 条把该规则锁成硬规则 | `backend/vision/hazard_scoring.py:27, 33, 384`；`tests/test_vision.py:647-653` | 【已复现】`compute_hazard_score('non_flammable',100,1.0,3)=4.0`，`('non_flammable',50,3.0,2)=4.5` |
| P0-2 | 模型加载失败时静默退回 MockYoloDetector，真摄像头下检测结果恒为空，`connection` 仍显示 `live_hardware`；类名不在词表内全部变 unknown 且无报错；NCNN 目录无法加载 | `backend/vision/yolo_detector.py:230, 552-566`；`backend/hardware/camera_capture.py:148-150`；`backend/core/patrol_engine.py:1433` | 【已复现】真 USB 摄像头类 + 缺 ultralytics → `MockYoloDetector`、`detect()=[]`、connection=`live_hardware`；`_classify_label('burnable')=('unknown',…)` |
| P0-3 | 轮次没有时间概念；排班 `B,B,A,C` 中 B→B 原地到达也加一轮，B 点物体约 13 秒即进入第 2 轮并响铃；Slide 7 已改写为描述该行为 | `hazard_scoring.py:263`；`patrol_engine.py:559, 770, 792, 1144, 1175`；`pitch/SLIDES_DRAFT_12PAGES.md:255, 272, 277` | 【已复现】`CrossRoundTracker.update_spot` 连调两次（间隔 0.1ms）→ rounds=2、sound_alert=True；B→B 加轮【按代码推演】 |
| P0-4 | 树莓派默认无行人模型（setup_pi.sh 不获取 `yolo11n.pt`，加载器不下载），站立的人第二次到访即成为"认不出"并响铃 | `backend/config.py:102`；`yolo_detector.py:225-237`；`scripts/setup_pi.sh`；`hazard_scoring.py:287-290` | 【已复现】80×240 人形差分块，第 2 次到访 unknown 15.8%、score 7.09、sound_alert=True |
| P0-5 | 无摄像头启动时，仿真卡通参考图被写入 `data/refs` 持久保存；热插拔切到真摄像头后不作废，真实画面永久与卡通参考图比对（MISALIGNED/UNKNOWN_SPOT），重启后依旧 | `patrol_engine.py:2031-2060`（`save_reference` 于 :2043）、`:636`（热插拔不清参考图） | 【按代码推演】；`data/logs/events.csv` 已有同类连续 MISALIGNED 记录 |
| P0-6 | 30 分钟测试 `chair_vs_box`、`edge_cases` 两阶段永远判 PASS（全程 CLEAR 也 PASS），且表头写"Slide 10 可直接粘贴" | `scripts/run_30min_test.py:30-33, 36` | 【已复现】`is_false_alarm(stage, 全CLEAR) == False`，渲染为 PASS |
| P0-7 | 类别映射用子串匹配，且数据集与检测器两套词表互相矛盾：消火栓箱、电表箱、信箱、墙纸 → 易燃；`steel_box`→0 而 `metal_box`→1；`electric_fan`→E-bike；`recycle_box`→Bicycle；含"人"的标签→Person | `tools/audit_dataset.py:13-30, 64-71`；`yolo_detector.py:65, 82, 163, 173, 175` | 【已复现】32 个楼道标签逐一调用 |
| P0-8 | 控制接口零鉴权，默认绑定 `0.0.0.0`，CORS 放行局域网来源：任何人可改阈值使系统失明（`min_brightness=255`）、释力、写 EEPROM（"YES" 只防手滑） | `backend/config.py:87`；`backend/server/app.py:456-471` 及全部 POST 路由；`backend/server/schemas.py:405-411` | 【按代码推演】 |

## 高优先级（P1）

| # | 问题 | 位置 |
|---|---|---|
| P1-1 | 参考图采集无检查：不核对云台位姿/点位、不做质量检查，且清空该点位全部隐患，可一键把杂物"漂白"成背景 | `patrol_engine.py:1764-1796`（`clear_spot` 于 :1778） |
| P1-2 | 审计工具无法检查训练集与 A/B 组测试集之间的泄露（只比较同一输入内的 split）；`--remap-roboflow` 不打印映射表，多数据源合并会同名覆盖 | `tools/audit_dataset.py:39-44, 142-154, 166-194` |
| P1-3 | 热插拔探测在采集线程内同步执行 `USBCameraStream.start()`，每 3.5 秒一次，成功切换时还要等待 `_inspection_lock`；可能卡住画面 | `patrol_engine.py:636, 719` |
| P1-4 | 所有脚本/工具入口无 UTF-8 输出设置 | `scripts/*.py`、`tools/*.py` |
| P1-5 | 主题已改为易燃物，优先级仍为 `P1_EBIKE`；`app.py` 版本 1.0.0、描述 "e-bike fire-hazard monitoring" | `patrol_engine.py:254, 895, 912, 1159`；`backend/server/app.py:445-448` |
| P1-6 | 视频流中断时用卡通画布顶替，并绘制 7 个写死坐标的"ORB 特征点" | `frontend/src/components/CorridorCanvas.tsx:1249, 1639` |

## 热插拔专项结论
- `camera_capture.py` 的卡帧超时：重连成功时同步刷新 `_latest_ts`，不会形成重连死循环。✔
- 前端 2.5 秒重连定时器：effect 清理正确，无泄漏。✔
- 锁顺序 `_inspection_lock → _sim_capture_lock → _lock` 在热插拔、参考图采集、巡检三条路径上一致，未发现死锁。✔
- 问题见 P0-5、P1-3。

## CLAUDE.md 硬规则核对
| 规则 | 结论 |
|---|---|
| 1 STS3215 安全 | 寄存器、YES 双重校验、软限位、仿真回退均在；但 YES 不是访问控制（见 P0-8） |
| 2 CV 流程 | 对齐后同一矩阵变换、YOLO 跑在 warped 帧、24px 腐蚀、MISALIGNED 显式弃权均在；检测器静默退化违反"诚实来源"（P0-2） |
| 3 归一化 API 契约 | 符合；`is_simulated` 未覆盖检测器来源（P0-2） |
| 4 双语 i18n | 未发现 en 模式中文泄漏 |
| 5 单命令部署 | SPA 挂载与 imgsz 自动选择符合 |
| 第 1 条（swarm 版）评分规则 | 规则本身与项目引用的法规依据冲突（P0-1），需修订 |

## 处理计划
按 P0-2 → P0-1 → P0-3 → P0-4/P0-5 → P0-6/P0-7 → P0-8/P1-1 顺序修复，每项附回归测试；修完后在本文件追加 Round 2 复审。
