# Proposal

## Why

潮汐派发把「回合返回了非空文本」当成「任务做完了」：`dispatchTask` 只要 `runner.runTask` 正常返回就 `settleTask(reason:"ok")`。但 claude-code-acp 常见的行为是**只回一句开场白**（「我先看看仓库…」）就 `end_turn`，一个文件也没改、一个提交也没有——派发侧却记为 ok，任务回到 `ready`，波次读到的是一次「成功」，闸门随后只看到「白名单文件 0 个变更」。这是**静默假成功**：没有任何一处说「这一轮其实没交付」，重派/续跑都不会发生。

2026-12-09 本机实测（`/tmp/tide-acp` 的 claude-code-acp 0.16.2）确认了两件事：

- 这种回合的 `stopReason` 就是正常的 `end_turn`，文本非空——**文本长度与 stopReason 都不足以证明交付**。
- 该适配器对 SDK 的 `system/thinking_tokens` 消息走 `unreachable()`（`@zed-industries/claude-code-acp/dist/utils.js:81`），**每行**打一条 `Unexpected case: {...}` 到 stderr；adapter 用 `stdio: inherit` 把它原样放大进 runner 日志，成为逐行噪声。

## What Changes

- **回合结果带证据**（`agent-runner/acp-task-runner.js::runTask`）：每轮返回 `{ text, stopReason, deliverable, round, usage, ... }`。`stopReason` 由 ACP adapter 透出；`deliverable` 由派发侧探测后回填（runner 看不见工作区）。**不改 ACP 回合协议**（仍是 `session/prompt` 一条 prompt、一个 stopReason）。
- **收敛判据是一个纯函数**（新 `server/tide-convergence.js::classifyConvergence`）：输入 `stopReason + 交付观察 + 任务声明`，输出 `converged | not_converged | inconclusive`。**不读文本长度**。
- **派发侧闸门**（`server/tide-dispatch.js`）：settle 之前先判收敛；`not_converged` → 在**同一 attempt** 内续跑下一轮（提示词带「进度不完整，请继续」+ 上一轮末尾进度），轮数上限默认 3（`TIDE_CONVERGENCE_ROUNDS` 可配）。
- **轮数耗尽仍不收敛** → `settleTask(reason:"incomplete")`：`incomplete` 并入既有终止词表，与 `interrupted` 同族（落 `ready`、不进失败分母），读面标签「未跑完」。不新增任务状态。
- **每轮收敛理由进 `task_events`**（`task.convergence`），evidence 带交付观察（白名单命中、分支新提交、全部改动文件）。
- **ACP 未知 subtype 静默**（`agent-runner/harness/acp.js`）：未知 `sessionUpdate` 子类型（含 `thinking_tokens`）跳过不打印；agent 侧 `Unexpected case` 的系统消息噪声按 kind 计数，不再逐行放大。

## Capabilities

### New Capabilities

- **`tide-task-dispatch`**：任务派发的回合收敛契约——每轮回合必须携带可判定的结束证据（stopReason + 交付观察），派发在 settle 前判定收敛，不收敛在同一 attempt 内续跑，耗尽记 `incomplete`；判据不得以文本长度/非空文本代替交付证据。

### Modified Capabilities

- **`harness-adapter`**：ADDED——ACP 适配器对未知 `sessionUpdate`/stream-json 子类型必须静默跳过（不得逐行打印、不得升级为回合失败），已知子类型的处理不变；agent 进程自身对未知 subtype 的重复告警不得逐行放大进 runner 日志。

## Impact

- **代码**：
  - `agent-runner/harness/acp.js`（turn 结果透出 `stopReason`；未知 update 静默；stderr 噪声按 kind 收敛）
  - `agent-runner/acp-task-runner.js`（`runTask` 每轮信封：`stopReason/text/deliverable/round`；轮次 key）
  - `server/tide-convergence.js`（新：纯判据 + git 交付探测 + 续跑提示词判据标签）
  - `server/tide-dispatch.js`（settle 前收敛闸门 + 同 attempt 续跑 + `incomplete` 结算）
  - `server/tide-task-card.js` / `server/tide-task-fields.js`（任务声明 `deliverable: required|none`，问答类任务允许空白名单）
  - `lib/turn-claim.js` / `lib/wave-ledger.js`（`incomplete` 并入终止词表 + `SETTLE_TARGET` + `recordTaskEvent`）
- **测试**：`server/tide-convergence.test.js`（纯判据 1.3）、`server/tide-dispatch.test.js`（续跑/耗尽 2.4）、`test/acp-stream-subtypes.test.mjs`（3.2）、`scripts/verify-tide-convergence.mjs`（4.1/4.2 真 ACP）
- **兼容**：收敛探测不可用（非 git 工作区、无 cwd）→ `inconclusive`，按既有行为 settle ok，不把「判不了」变成失败；`TIDE_CONVERGENCE_ROUNDS=0` 是回滚开关（退化为一轮、不判收敛）。
- **非目标**：不改 ACP 回合协议；不新增任务状态；不以收敛判据替代闸门（质量仍归 `runTideGate`）；不修 vendored `claude-code-acp` 本身。
