## Context

蒸馏的两条触发链路是：MCP 写面 `notifyCapture`（即时、去抖后入 pending）与定时兜底扫描（每 10 分钟、
要求 owner 余量 > 100k）。`802eb42` 之前的兜底扫描对包根有两个盲点，实测造成 162 分钟滞留：

1. **发现面**：`projects` 集合只来自 `recentObservations(2000)`；材料全在 note/handoff 的 project 观测为 0，
   连候选集都进不去。人根分支当时已用 `distinctProjects()`（页索引），包根没有。
2. **排队门限**：包根只看 `maxObservationRowid - obs_cursor >= 200`；观测为 0 时恒为 false。

## Goals / Non-Goals

**Goals:**

- 把「材料在哪都能被发现」写成契约，使删除该行为会违反 spec 而不是只让单测变红。
- 明确「扣住之后必须有后续重试来源」，避免退避到期却无人再调度的静止态。

**Non-Goals:**

- 不改去抖时长（u-根 60s / 包根 5min）、日预算、`FALLBACK_CURSOR_LAG = 200`、截断判定阈值。
- 不引入新的重试队列或后台线程；沿用现有 drain + 兜底扫描两条链路。

## Decisions

### D1. 发现面统一走页索引，而不是「再补一条观测查询」

`distinctProjects()` 是 `SELECT DISTINCT project FROM pages`，代价低且是**唯一**知道「该 project 存在过」的地方
（观测表对 note-only project 是空的）。人根早已这么做，包根对齐即可——同一根代码路径，不需要两套发现逻辑。

**备选（否决）**：在包根额外扫 `handoffs` 表取 project 列表。否决理由：又多一条发现路径，且仍漏掉「只有 note」的情形。

### D2. 排队门限对两族对称：`obsLag || noteLag || handoffLag`

保留 `FALLBACK_CURSOR_LAG = 200` 作为**观测**的批量门限（观测流噪声大，攒批更划算），但 note/handoff
是**显式写入**、量小且确定，一到就该处理——这与 u-根现有语义一致。

**代价**：包根在「有未游标 note」时会以兜底扫描周期（10 分钟）而不是攒到 200 条才跑，蒸馏调用次数上升。
这是有意的取舍：滞留 54 条 note 的代价高于多跑几次；且日预算闸门（逐片检查、增量记账）仍在上方兜底。

### D3. 重试来源沿用兜底扫描，不为 hold 单独建队列

`holdCursorForTruncation()` 置 `next_attempt_at` 后，`distillOne` 会尊重退避；下一次兜底扫描若发现
「仍有未游标化材料」，自然重新入 pending。**不把 key 直接塞回 pending**：那样会绕过退避，形成忙等。

**风险**：若某 scope 的材料一直触顶，会以「退避 → 重试 → 再触顶」循环，直到 `gaps` 达上限被标记
`extract_truncated_skipped`。这是设计内的收敛路径（上限默认 3 轮）。

## Risks / Trade-offs

- **[包根蒸馏频率上升，成本增加]** → 日预算闸门逐片生效；且 note/handoff 本身量小，单次材料少时抽取更快。
- **[页索引扫描在大根上变慢]** → `distinctProjects()` 是 DISTINCT 查询，走 `pages(project)` 现有索引；
  实测生产最大根 5,079 页，代价可忽略。
- **[契约写得比实现严]** → 新场景「只有 note/handoff 的包根也会被发现」与单测
  `d-root: a held batch is attempted again within 30 minutes` 一一对应，实现已存在（`802eb42`）。

## Migration Plan

代码已上线（`sha-e6fdc82` 起生效），本变更只补契约：无迁移、无回滚动作。
若将来要回退该行为，需同时修改本 spec——这正是本变更的目的。
