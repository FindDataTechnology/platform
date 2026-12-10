# Design

## Context

See proposal.md — Why。关键现状：

- `server/tide-dispatch.js` 结算段：`result.cancelled` → cancelled；否则一律 `settleTask(reason:"ok")`，evidence 只截 `result.text` 前 1000 字，**不判交付物**。
- `agent-runner/harness/acp.js`：只在 `!text_acc.trim()` 时抛 `-32005` 空回合；有开场白就有文本，不触发。
- `agent-runner/acp-task-runner.js::runTask` 一轮 `adapter.turn` 就返回，无续跑概念。
- 全仓无 `maxTurns`/累计回合。
- gate（`wire-tide-gate-verdict-into-settle`）管"跑完后由 gate 判 done"，但那 0/23 未做；本条管更前置的一环。

## Goals / Non-Goals

- **Goal**：未收敛的回合不记 ok/done；续跑或记 incomplete。
- **Goal**：未知流事件静默。
- **Non-Goal**：不重定义 gate/done 语义（那是 `tide-verified-completion`）。
- **Non-Goal**：不改模型、不改 adapter 的 turn 协议本身。

## Decisions

### D1：收敛判据 = 交付物 + adapter 收敛原因，不看文本长度

判"收敛"用确定信号：① adapter 返回的收敛原因非正常 `end_turn`（max_tokens/工具未完成→未收敛）；② 是否出现可核验交付物（白名单文件改动 / 分支提交 / 声明的产物路径 / 退出码）。纯文本不计数。

- 备选：按 token 数/文本长度启发式。否决——长度不是收敛证据，正是当前假成功来源。

### D2：续跑在同一 attempt 内，轮数上限封顶

未收敛不立刻换 attempt（那会走 stale/重领），而在同 attempt 内续派，最多 N 轮（默认小、可配）。用尽记 `incomplete`。这样"多轮才出活"的模型（本会话实测 claude-code-acp）能跑完，而"始终不出活"的不会被无限续。

- 备选：未收敛直接 fail。否决——会把"多轮推进"误判失败。

### D3：incomplete 是诚实终态，与 interrupted 同族

`incomplete` 与 `interrupted` 都"不计失败率但要可见"。复用既有终态词表（`lib/turn-claim.js` 的 TERMINAL_REASONS），不新增第二套命名。

### D4：未知流 subtype 静默

adapter 的 update 分派对未知 subtype `continue`，不 print。

## Risks / Trade-offs

- [收敛判据误伤纯问答任务] → 任务卡可显式声明"无需交付物"豁免；默认对 coding 类要求交付物。
- [续跑放大 token] → 轮数上限小 + 每轮带进度提示减少空转。
- [交付物探测的边界] → 复用现有"白名单文件/分支"读取，不自造新的 diff 引擎。

## Migration Plan

1. `acp-task-runner` 暴露每轮收敛原因/交付物观测。
2. `tide-dispatch` 结算前加判据 + 续跑循环 + `incomplete` 结算。
3. adapter 未知 subtype 静默。
4. 回滚：判据为派发层附加分支，移除即回到"非空文本即 ok"；adapter 静默是纯降噪。

## Open Questions

- 续跑上限默认值（建议 3）与是否按任务类型区分——先全局默认，后续按需。
- 交付物探测是否纳入"产物路径"声明——先支持白名单文件 + 分支提交，产物路径后补。
