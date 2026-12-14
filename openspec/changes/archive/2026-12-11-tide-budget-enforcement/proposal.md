# Proposal

## Why

tide 的 session 并发预算（`session_budget` 表：maxLive 7、maxNewPerHour、maxChildrenPerSession、per-harness ceilings）只在 **conductor 路径**生效：`admitSession`/`closeSession` 在全仓只有 `server/tide-conductor.js:136/149` 两个调用点。

而 `tide dispatch`（即 `scripts/tide-run-backlog.mjs`，操作员日常派发的主入口）**完全不经过 budget**：它的唯一并发约束是 `--limit`（写成 wave capacity，默认 4）。实证：2026-12-10 晚间连开 3-4 路并行波次（board-hardening / conv-replay / consume 系列）全部走 run-backlog，budget 闸一次未生效，`tide budget status` 的 live 数与真实在跑的 ACP 会话数脱钩。

更值得记的是对照：`scripts/verify-fleet-capacity-alignment.mjs` 存在的目的叫「capacity alignment」，实际只比对 `--limit` 字面量与 `maxChildrenPerSession` 数字相等——数字对齐即绿，而执行路径根本不消费那张表。这是「判据域不得比其名声窄」的现成案例：闸验的是抄写，不是语义。

## What Changes

- **run-backlog 接 budget**：`tide-run-backlog.mjs` 在 dispatch 每个 task 前调 `admitSession({sessionId, taskId, agent: <harness名>, perHarness, total, limits})`；settle 或收尾时 `closeSession`。conductor 路径不动。
- **拒绝语义与 conductor 一致**：admit 被拒时 task 留在 offered（不丢、不静默），拒绝记录进 `session_budget_refusals`（既有机制），报告行给原因（如 `max-live-sessions`）。
- **alignment 闸增语义检查**：`verify-fleet-capacity-alignment.mjs` 增加一条「run-backlog 源码存在 admitSession 调用」的断言——防未来有人把数字改对了又把接线删了。
- **budget status 对齐**：`tide budget status` 的 live 数从此与真实并发一致（同一个表的同一个谓词）。

## Capabilities

### New Capabilities

- `tide-budget-parity`: tide 的两条派发路径（conductor 与 run-backlog）消费同一份 session 预算——admit/close 接线、拒绝语义一致、对齐闸含语义断言。

### Modified Capabilities

（无——`tide-runtime-observability` 的 budget 读数语义不动；本变更让读数首次反映真实全量。）

## Impact

- 代码：`scripts/tide-run-backlog.mjs`（dispatch 前 admit、终态 close、拒绝进报告）；`scripts/verify-fleet-capacity-alignment.mjs`（增语义断言）。
- 数据：`session_budget` 与 `session_budget_refusals` 表增行（run-backlog 路径首次写入）；无 schema 变更。
- 测试：run-backlog 的 admit 拒绝路径单测（--limit 4 + maxLive 3 时第 4 条被拒且留 offered）；alignment 闸的新断言负例（删接线即红）。
- 风险：run-backlog 也是 e2e/测试夹具的底座，admit 接线须可注入（测试里给宽松 limits 或假 ledger），避免测试环境因预算拒绝而大面积红。
- 与在途关系：与 tide-task-cancel 正交；cancel 关闭 claim 时也应关 budget session（若该 task 有 admit 记录）——留一行 task 给 cancel change 的落地批次对齐。
