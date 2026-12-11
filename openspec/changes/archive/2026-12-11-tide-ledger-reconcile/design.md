# Design

## Context

见 proposal.md — Why。三个已实测的事实决定实现形状：

- 台账 36 条 ready 的分类实况（已用一次性脚本核过）：archived 17 / active 16 / elsewhere 3 / missing 0。
- 事件链证据：`bl-tide-human-surface` 的 `settled→ready` 后无任何台账更新，但归档目录存在——「归档不回写台账」是现状机制，不是偶发。
- 状态机既有词表（`lib/wave-ledger.js`）：`SETTLE_TARGET.ok = "ready"`，`done` 只由 `completeTask(gate pass)` 产生（wire-tide-gate 语义）。reconcile 要在不破坏这条语义的前提下写 done。
- 维护范围真源：`fd-infra-deploy/tools/maintenance-roots.txt`（type ∈ root/satellite/snapshot/vendor/ignore）。
- finddata-40 的裁决（对话记录）：分类口径 `archived→done` / `superseded` / `orphaned`，且 worktree 存在性必须查。

## Goals / Non-Goals

**Goals:**
- `tide reconcile [--apply]` 一条命令让台账与仓库现实对齐，默认报告态
- 五类分类（archived/active/elsewhere/superseded/orphaned）计数与明细
- `orphanedReady` 进 `queueHealth`，假信号变可观测指标
- loop 内 report-only 巡检
- 幂等：重复 `--apply` 零变更

**Non-Goals:**
- 不改 gate 判据、不改 `done` 的 gate 来源语义（reconcile 的 done 走独立事件 `task.reconciled`，与 `task.gate` 可区分）
- 不自动删除 orphaned/superseded 任务（人工裁决）
- 不清理 worktree（那是既有 hygiene 闸的职责；这里只识别存在性）
- 不改状态机词表（不加 `reconciled` 专态——用事件区分，避免波及所有读 `status==="done"` 的消费者）
- 不做跨机台账同步

## Decisions

### D1 done 复用现有词，靠事件类型区分来源

**选择**：reconcile 把台账写为 `done`（既有状态），事件写 `task.reconciled`；gate 的 done 事件仍是 `task.gate`+`task.settled`。读面要区分来源时看事件流。

**理由**：新增 `reconciled` 状态会波及所有 `status==="done"` 判断（看板/console/统计/既有测试）——这是 `wire-tide-gate` 的 Risks 里点名过的坑。事件区分成本为零。

**备选**：新状态 `reconciled`——被否（状态机词表扩张，波及面大）。

### D2 默认报告态，`--apply` 才写

**选择**：`tide reconcile` 不带 flag = report；`--apply` = 写。loop 内永远 report。

**理由**：reconcile 改台账终态，误写会污染统计。报告态先让人看清分类再决定。这也满足「先跑一轮拍现状」的运营需求。

**备选**：默认写——被否（不可逆风险）。

### D3 分类口径与优先级

**选择**：逐任务判定，优先级从高到低：
1. change 归档命中（任意维护根）→ `archived`（`--apply` 时转 done）
2. change 在维护根的其他 openspec 根 active → `elsewhere`（不动，列出）
3. 本仓 active → `active`（不动，不列明细——这是正常在途）
4. change 目录到处都没有 → 再查 worktree/repo 路径：
   - 路径不存在 → `orphaned`
   - 路径存在 → `superseded`

worktree 存在性只对 4 起作用——归档优先于 worktree（归档了的任务即使 worktree 还在也转 done）。

**理由**：归档是「已完成」的最强证据；active 是「正常在途」不该进噪音；4 的两分告诉人「是丢了活（orphaned）还是活被合并/弃用但目录删了（superseded）」。

**备选**：先查 worktree——被否（会误伤 worktree 已清理但 change 已归档的大量正常完成案例）。

### D4 维护根从清单推导，带降级

**选择**：读 `fd-infra-deploy/tools/maintenance-roots.txt`，对 `root`/`satellite` 类型的路径拼 `<path>/openspec/changes` 与 `archive`；清单不可读 → 降级为「本仓 + `~/finddata`」并输出注明。

**理由**：工作区有多个独立 openspec 根（各仓自带 + 工作区根），硬编码单根会漏；但清单不在 tide 仓内（跨仓依赖），需要降级路径保证 tide 单独安装也能用。

**备选**：只扫本仓——被否（3 条 elsewhere 的实况证明会漏）。

### D5 `orphanedReady` 进 queueHealth 而非新顶层键

**选择**：`queueHealthView()` 增 `orphanedReady`，与既有九键并列；loop 每轮 report 后写。

**理由**：`tide-runtime-observability` 已把 queueHealth 定为运行时健康读数聚合处，孤儿计数正属此列；新顶层键会造成读面分裂。

**备选**：新顶层 `reconcile` 对象——被否（与既有 observability 面分裂）。

### D6 复用 tide.mjs 的命令骨架，不新脚本

**选择**：`reconcile` 作 `scripts/tide.mjs` 的第九个子命令（现 8 个：status/budget/list/show/events/dispatch/ask/pair-repair/env-round）；分类逻辑抽纯函数导出，供 loop 与测试复用。

**理由**：`tide help`、`--json`、`--db` 的既有骨架直接可用；独立脚本会分裂命令面（tide-cli-surface spec 已要求 help/未知子命令语义）。

**备选**：独立 `scripts/tide-reconcile.mjs`——被否（命令面分裂）。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| reconcile 的 done 被误读为「gate 验过」 | 事件类型不同（`task.reconciled` vs `task.gate`）；`tide show` 的摘要头按事件来源显示「归档回写」与「gate pass」两种措辞 |
| 维护根清单缺失导致漏扫 | 降级 + 输出注明；不静默 |
| 跨机/跨 worktree 的 change 目录在别的盘 | `elsewhere/orphaned` 分类如实列出，不假装已处理 |
| 归档目录名解析（`YYYY-MM-DD-<change>`）格式变化 | 解析失败的单列进 `superseded` 并注明「archive 目录名不可解析」；测试覆盖格式 |
| `--apply` 与 conductor loop 同时写台账 | reconcile 用与 settle 相同的写事务；`task.reconciled` 幂等（已 done 的任务不再判） |

## Migration Plan

1. 纯函数 `classifyReadyTasks({tasks, roots, fs})` 实现 + 单测（五类夹具 + 幂等 + 降级）。
2. `tide reconcile [--apply]` 命令接入 `scripts/tide.mjs`；`--json` 形态。
3. `queueHealth.orphanedReady` 接入 `status --json` 与 `--help` 更新。
4. conductor loop 尾部 report-only 钩子。
5. **现状快照**：跑一次 `tide reconcile`（report 态）把 36 条的分类拍出来，落 change 的 notes/。
6. 人工审阅后跑 `--apply`，验证 ready 36 → 19、done 增加 17、幂等。
7. 归档本 change；specs 同步。

## Open Questions

无——分类口径、状态语义、扫描范围均由实测与 finddata-40 的裁决定死。唯一运营变量是「elsewhere 的 3 条如何处置」（等分类报告出来再人工决定）。
