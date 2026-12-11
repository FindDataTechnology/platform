# Proposal

## Why

tide 台账（`~/.facet/tide.db`）与仓库现实已经脱钩。全量核对 36 条 `ready` 任务对应的 change 落点：

| 实际状态 | 数量 |
|---|---|
| change 已归档（`openspec/changes/archive/`） | **17** |
| change 仍在 active changes | 16 |
| change 不在本仓（工作区根 openspec / 其他 worktree） | 3 |
| 完全找不到 | 0 |

成因是流程性的：worker 回合结束 → `settleTask` 落 `ready` → gate 未通电（见 `electrify-tide-gate`）→ 人或别的会话**直接手工合并 + `openspec archive`** → 台账永远停在 `ready`，没有事件记录这件事。事件链逐条核过（如 `bl-tide-human-surface`：`settled→ready` 之后无任何台账更新，但归档目录 `2026-12-10-tide-human-surface/` 真实存在）。

双重恶果：

1. **`tide status` 的 ready 计数是假信号**——36 条里 20 条实际已完成/已搬走，读者无从分辨「跑完没验」与「做完归档了」；
2. 即使 gate 通电，这 20 条也**不会自己转 done**——worktree 已删、session 已亡，re-gate 不可能发生，会永久滞留。台账沦为只增不减的垃圾堆，`tide` 的任何统计失去意义。

本变更给台账加一个 **reconcile 读者**：把「change 归档」这一仓库事实回写为台账终态，让两边对得上。这同时兑现工作区约束 `closed-loop-must-have-probe-and-reader`——台账有了与仓库现实对账的读者，而非只有写入没有校验。

## What Changes

- **新增 `tide reconcile` 读面命令**（`scripts/tide.mjs`）：对每条 `ready` 且带 `changeId` 的任务，在维护范围（本仓 active + archive、工作区根 `openspec/changes`）查找对应 change：
  - 命中 archive → 台账写 `task.reconciled {reason: "change_archived", archivePath}`，状态 → `done`
  - 命中别处 active（跨仓/工作区根）→ 记 `elsewhere`，不转态，列出供人工
  - 完全找不到 → 记 `orphaned`，列出（不自动删）
- **默认只报告（`--dry-run` 语义），`--apply` 才写**：reconcile 改的是台账状态，必须显式 opt-in 写入；报告形态打印分类计数 + 逐条明细。
- **conductor loop 每轮末尾跑一次 report-only reconcile**（不写），把 `orphaned` 计数进 `tide status --json` 的 `queueHealth`（新增 `orphanedReady` 键），让假信号变成可观测指标。
- **不改 gate 判据、不改任务状态机语义**——`done` 仍只由 gate pass 产生（`wire-tide-gate` 的语义不动）；reconcile 是**台账对账**，语义上是「这个任务对应的 change 已经被人合并且归档了，台账应当承认这个事实」，事件类型独立（`task.reconciled`），与 `task.gate` 可区分。

## Capabilities

### New Capabilities

- `tide-ledger-reconcile`: tide 台账与仓库 change 落点对账的读面——归档回写、跨处识别、孤儿列出、报告/写入两态，以及 loop 内的 report-only 读数。

### Modified Capabilities

（无——`tide-runtime-observability` 的 queueHealth 键集合以本变更新增 `orphanedReady` 的方式扩展，属增量，随本 change 的 delta 表达；不改既有键语义。）

## Impact

- 代码：`scripts/tide.mjs`（新增 `reconcile` 命令 + `waveSummary` 可复用分类函数）、`scripts/tide-run-backlog.mjs`（loop 尾部 report-only 钩子，可选）。
- 测试：新增 `scripts/tide-reconcile.test.mjs`；负例自证——归档目录删掉后同一条从 `archived` 变 `orphaned`。
- 数据：`task_events` 新增 `task.reconciled` 事件类型与 `task_ledger` 的 status 转移（ready→done，仅 `--apply`）；无表结构变更。
- 验收（真实数据）：跑 `tide reconcile --apply` 后，17 条已归档任务的台账转 `done`；`tide status` 的 ready 计数从 36 降到 19（16 active + 3 别处）；`orphaned` 为 0。台账与仓库对账后再次运行应幂等（第二次无变更）。
- 风险：`done` 语义被 reconcile 写入——须与 gate 的 `done` 在事件与列上可区分（事件类型不同；如需更强区分，status 可考虑 `reconciled` 专态，但会改状态机词表，倾向不加）。
- 与在途关系：`electrify-tide-gate` 修「gate 能不能判」，本变更修「判完/归档后台账认不认账」；两者正交，可并行。
