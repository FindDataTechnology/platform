---
stories: [us-change-solution-review-gate]
---

## Stories

- us-change-solution-review-gate — 解决方案先被人审过再写码：蓝图到实现之间有人工审阅与调整门

# Proposal: change-proposal-review-gate — 蓝图与代码之间的人工方案审阅门

> 用户 2026-12-15：「我觉得可能需要一个机制，就是在蓝图到代码实现之间，类似于
> 把解决方案以可视化的方式让人审核和调整的机制」。

## Why（现状断档实测）

- **蓝图侧已有完整审批生命周期**：`server/routes/blueprints.js` 的
  draft→validate→approve（:308 `stampApproval` 记录 by/at）→cast。蓝图层的人审
  是有的。
- **change 侧完全没有门**：提案岗（tide-proposer）产出 proposal.md + tasks.yaml
  后，drive 下一拍（15s）就会派卡写码——**人从「故事」直接跳到「机器在写码」**，
  中间最该人审的「解决方案」（拆几张卡、每张卡判据、文件面、顺序）没有审阅点。
  今晚的连锁事故（判据文件漏收编、滞后树回退、方案域过宽）一半是方案缺陷——
  有人事前看一眼 tasks.yaml 就能拦下。
- **可视面空白**：HumanBoardView 只看卡状态，不看方案；没有任何界面能「显示
  tasks.yaml 的卡链图 + 判据清单 + 文件面」供人改。
- 既有可复用件充分：studio 蓝图编辑面（StudioView + 三桶画布）、taint
  approve 路由形态（by/at 落库）、`/api/tide/lanes` 聚合、卡详情抽屉。

## What（三层，每层可独立裁决）

### A. change 侧审批门（数据与判据层）

- `.openspec.yaml` 增 `approval` 键：`{status: proposed|approved|changes_requested,
  by, at, note}`。缺省视为 **approved**（存量 change 不被冻结——向后兼容）。
- 提案岗（role=proposer）产出的新 change 默认 `proposed`；dispatch 发现
  `proposed` 或 `changes_requested` 的 change MUST 跳过派发并报具名理由
  （`change_awaiting_review` / `change_changes_requested`），不是静默。
- 人工审批工具：`tide change approve|request-changes <changeId> --note`（CLI，
  写 .openspec.yaml + 台账 wave_events 审计）。
- 判据：proposed 的 change 派发被拒且理由具名；approve 后可派；无 approval
  键的老 change 行为字节等价。

### B. 方案可视化审阅面（看板）

- 看板新「方案」页签：对每个 proposed change 渲染**卡链图**（tasks.yaml 的
  needs 依赖→流程图）、每卡判据清单（id/kind/command 原文可展开）、文件面
  （fileWhitelist 域）、accepted harness；数据源 = 新路由
  `GET /api/tide/changes/:id/plan`（读 tasks.yaml + 台账，纯读）。
- 页内动作：approve（A 的同一命令路径）、request-changes 带 note、就地编辑
  tasks.yaml 的 acceptance command（写回文件 + 审计事件，复用 studio 的
  「AI 起草是人审加速器」纪律：编辑只落文件、不直接派发）。

### C. 派发前的人审门编排

- 提案岗回合收尾事件 `change.proposed`（含 plan 摘要：卡数/判据数/文件面）；
  drive 的 inspector 面把「等审的 change 数」纳入巡检读数（existing inspect
  命令加一行，不新建探针）。
- 判据：提案岗产出后台账出现 change.proposed 事件；inspect 输出含「等审 N」。

## 验收判据

1. A：`tide change request-changes X` 后 `drive --dry-run` 对 X 报
   `change_changes_requested` 且无 launch；`tide change approve X` 后该理由消失。
2. B：`GET /api/tide/changes/:id/plan` 返回 {cards:[{id,kind,needs,acceptance,whitelist}], flow}
   且与 tasks.yaml 逐字段一致（真读断言）；proposed 与 approved 的 change 都可读。
3. C：提案岗 fixture 回合后台账有 change.proposed；inspect 输出含「等审 N」。
