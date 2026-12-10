# Proposal

## Why

tide 的派发把「回合返回了非空文本」当成 `ok` 结算（`server/tide-dispatch.js` 拿 `result.text` 就 `settleTask(reason:"ok")`），而 ACP adapter 只在**完全无输出**时抛错（`acp.js` 的 `-32005` 空回合）。2026-12-09 真跑 tide proposer 时实测：claude-code-acp 常常**只回一句开场白（"我先看看仓库…"）就 `end_turn`**，什么都没交付——这被判成正常完成。叠加 `wire-tide-gate-verdict-into-settle` 尚未接线（gate 0/23），任务的"完成"完全建立在"回合没抛错"上，是静默假成功。

本 change 补在 gate 之前那一环：判「这一轮到底算不算跑完」——回合内未收敛（只开场、未落交付物）时**续跑或如实记 incomplete**，绝不记 done。顺带修布局日志噪声。

## What Changes

- **回合收敛判定**：派发在结算前，用一个确定性的"收敛判据"判断本轮是否真推进了任务——至少看：是否可核验交付物（文件/分支/退出码/声明产物）出现，或 adapter 报告了非 `end_turn` 的收敛原因（`max_tokens`/工具未完成等）。仅"有文本"不算收敛。
- **续跑**：未收敛时在**同一 attempt 内**续派下一轮（带"进度未完成、继续"的提示 + 已观测到的进度），有轮数上限，超限记 `incomplete`。
- **诚实结算**：未收敛且续跑用尽 → `settleTask(reason:"incomplete")`，不进 `ok`、不进 `done`；`incomplete` 与 `interrupted` 同一族（不计失败率，但明确"没干完"）。
- **流式噪声**：`agent-runner/harness/acp.js` 对未知的 stream-json subtype（如 `thinking_tokens`）静默忽略，不再逐条 `Unexpected case` 打印。

## Capabilities

### New Capabilities

- `tide-turn-convergence`: 一轮回合是否"跑完"的确定性判定与处理——未收敛续跑、超限记 incomplete、绝不把"只开场"当完成；未知流事件不再污染日志。

### Modified Capabilities

(none)

## Impact

- **代码**：`server/tide-dispatch.js`（结算前加收敛判定 + 续跑循环）、`agent-runner/acp-task-runner.js`（暴露每轮的收敛原因/进度）、`agent-runner/harness/acp.js`（未知 subtype 静默）、`lib/wave-ledger.js`（`incomplete` 终态若尚无）。
- **数据**：`task_events` 增记每轮收敛原因；无新表。
- **依赖**：与 `wire-tide-gate-verdict-into-settle` 正交——那条管"跑完后怎么判完成"，本条管"这轮算不算跑完"；两条都到位后，"done" 才同时要求"收敛"与"gate pass"。
- **风险**：收敛判据过严会误伤"合法的短回复任务"。缓解：判据以"是否有可核验交付物 / adapter 非 end_turn 收敛"为主，纯问答类任务显式标注为"无需交付物"可豁免。
- **验收**：复现"只回开场即 end_turn"的假回合，dispatch 不再记 ok，而是续跑或记 `incomplete`；真实干完的回合仍正常 ok。
