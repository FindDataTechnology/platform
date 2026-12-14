---
story: none
story_exempt_reason: "调度架构级机制面（任务池×槽位解耦），产品故事由 tide-dashboard 蓝图承接"
---

# Proposal: tide-task-pool — 任务池与槽位解耦

> 用户 2026-12-14 定调（原话）：「任务和槽位其实是解耦的，槽位的作用是承担需要工作的
> agent 来工作，不是存放任务的地方，任务应该存放到任务池，至于槽位运行哪些任务，应该
> 既可以主动调控，也会自动流水化处理。流水化的本质是任务池啊，任务池和槽位是解耦的」
> ＋「实施可以一个 card 生成一个任务，可以三个 card 生成一个任务，比如 cicd，可以
> 10 个 card 生成一个任务。然后任务要启动的时候在进入槽位」。

## Why（实测三证，2026-12-14 12:50 现场）

1. **槽位空转**：drive 连续多拍 `10 launch(es)` 而 `free=12-15`（18 槽），30 分钟
   `session_budget` 只开 26 个会话、活 lane 7-11 条——**每拍拉起的 lane 进去发现
   「本 change 的卡全在等」零工作即退**。
2. **工作量藏在池子里**：台账 209 张非终态卡（129 queued / 40 ready / 30 blocked）
   横跨 63 个 change——单 change 视角下「没活」，池子视角下「大把可派」。
3. **派发单元错位**：现架构 lane=change=执行胶囊，change 内卡在等需求/等判词时整条
   lane 空转；而「可派工作量」的真实颗粒是**卡**，其聚合单位（几卡合一任务）应随
   角色而变（实施 1–3 卡、review/verify 可批、CI 修复类可 10 卡）。

## What

引入三层结构，替换「lane=change」的直派：

```
任务池（cards → tasks）        槽位（slot runner）        执行
─────────────────────          ─────────────────          ────
卡池：全部可派卡                自由槽 ×N（TIDE_SESSION_   每条任务 = 1 个
  ↓ 按角色批化规则聚合          MAX_LIVE）                  agent 会话
任务队列（FIFO+优先级）    →    槽空 → 取队首任务 → 启动    （可跨 change）
  ↓ 主动调控面：提权/暂停/      任务结束 → 槽归还 → 取下一
  指定槽位/重排
```

- **任务（task）**：一次 agent 会话的全部工作单位。一个任务携带 1–N 张卡
  （批化规则见下），任务的身份 = `task-<seq>`，与 change 无关（可跨 change 聚合，
  例如同角色的 3 张 review 卡合成一个 review 任务）。
- **批化规则（按角色，配置化）**：
  - implement：1–3 卡/任务（同 change 内 needs 相邻的卡可串在同一任务里连做）
  - review / verify：1–5 卡/任务（判官型，输入独立，天然可批）
  - CI 修复类（fix-ci-* / 同 workflow 红卡）：最多 10 卡/任务
  - merge/steward：1 卡/任务（准入判断独立性强）
- **槽位**：纯执行容量，只回答「现在能跑几个任务」。槽不再绑定 change；取任务的
  顺序由任务队列决定（优先级 + FIFO + 主动调控覆盖）。
- **主动调控面**（用户点名要）：tide CLI/看板提供 `pool promote <task|card>`、
  `pool pause <change>`、`pool pin <task> --slot <n>`、`pool reprioritize`。
- **流水化**：任务结束 → 槽归还 → 自动取下一任务，全程无「按 change 轮询」的
  派发拍。

## 已知输入面（协调岗 12-14 实测补录）

- **卡池投影必须排除「同 change 内 plan 卡与 legacy 占位卡互斥」的注销行**：
  fix-ci-ci-20261213 实例——plan 卡（2.1/3.1）已 done，而 legacy 占位行
  （--review/--verify queued、verdict null）仍在台账，admit 把它算 missing 且
  steward 永远收不回。池若原样投影会**永远吐出没人能判的占位卡**。注销规则：
  同 change 存在 plan 卡（tasks.yaml 声明）时，无 tasks.yaml 声明支撑的 legacy
  行不进卡池（与 tide-legacy-card-supersede 的 supersede 判据同源）。
- **rework 面空转证据强化**：drive --rework 单轮 147 skip 中 34 条
  「no blocked review/verify card」——lane=change 直派下 change 内无判官活仍占
  lane 的又一实测面。
- ignition 语义：池化后 = 「把零行 change 注入卡池」，清单面逻辑保留，下游从
  drive 直派改为池投影（接线改动在实现卡 1.2 内落地，与协调岗的 187dcac79 /
  2da05ddd6 正交）。

## 与现有机制的关系

- `tide-card-flow-pipeline`（resident worker / 段常驻）解决的是「任务内部跨段连续
  做」；本 change 解决「任务从哪来、谁决定下一条任务、槽位怎么被喂满」——上游。
- guard/skip/ciWait 家族全部保留：它们决定「卡能不能进池」，本 change 决定
  「进池的卡怎么聚合成任务、任务怎么进槽」。
- drive 的 plan 轮从「按 change 派 lane」退化为「池同步 + 批化（写任务队列）」，
  mode 轮（steward/rework/first-dispatch）保持不变但产出物改为「入池事件」。

## 验收判据（负例先行）

- 正例：给定 40 张可派卡（跨 20 change），18 槽在 5 分钟内被喂满且**每槽任务
  都携带 ≥1 张真可派卡**（负例：任何槽在跑「零可派卡」的任务 = 空转，判失败）。
- 正例：批化规则生效——同一 review 任务里出现 ≥2 张不同 change 的 review 卡。
- 负例自证：把某 change 的卡全部置为 needs-blocked 后，该 change 不得占用任何槽
  （旧架构会为它起 lane 空转）。
- 主动调控：`pool pin` 后指定任务在指定槽位启动；`pool pause <change>` 后其卡
  不再进任务队列。
