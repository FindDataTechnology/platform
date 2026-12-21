---
story: none
story_exempt_reason: "纯工具/测试基建：回合 BLOCKED 结论回流机制（结算状态机 + 下一轮 prompt 读 evidence_ref）——机制面，产品故事由 tide 蓝图另行承接"
---

# Proposal: tide-blocked-conclusion-flows-back — 回合说「困难」的结论必须进入下一轮任务，不再静默回 ready 无限重派

## Why（2026-12-20 06:50–07:00 巡检 #25 续，用户提问实测）

用户原话：「现在很多 acp 会话不产出任何东西，然后他的结论好像也没有进入后续的任务，比如主理人合并我观察了很多次没有任何产出，他说了困难自己又不解决，你觉得这正常吗」

实测（PG `task_events` / `task_ledger` 只读）：

- 近 24h 主理人（`--merge` 卡）：distinct claimed 9，`task.settled` 8 条里 **6 条** `evidenceRef.text` 以 `**BLOCKED(` / `STOP(` 开头（`pre_existing_dirt` / `no-admit`），24h 内 merge 转 done 仅 1 条。
- 06:49:45 `bl-add-agent-harness-layer--merge`：主理人跑 39s，`task.settled { reason: "ok", target: "ready", evidenceRef: { text: "**BLOCKED(pre_existing_dirt)** — 流程卡在 2/8 工作树清洁检查，未执行合并、未归档、未推送。…" } }`；07:00 该卡又是 `ready`，可被下一拍原样再派。
- 06:25 `bl-add-facet-pack-dashboard-ia--merge` 同 STOP；06:38 再派后豆包两轮 `opening_only_no_deliverable`（06:40:19 / 06:42:08）→ 06:42:08 `harness_escalated` 到 claude 一直跑到 06:53。
- 近 12h 全部卡 `task.settled`：`ok → ready` **85**、failed 5、interrupted 5、blocked 1；convergence：converged 64 / opening_only_not_converged 10 / stop_reason_missing 5 / deliverable_unobservable 4。

根因（两条，均在代码里可指）：

1. **结算侧**：`lib/wave-ledger.js` `settleTask` 的 `SETTLE_TARGET.ok = "ready"`（注释：「回合结束 ≠ 卡完成」）。
   - 回合文本（`evidenceRef.text`）里写着 `**BLOCKED(...)**` / `STOP(...)` 时，也被当成普通 `ok` 放回 `ready`：
     无 blocked 态、无退避、无 finding/告警，下一拍同一张卡被原样再派 → 「说了困难自己不解决」的循环。
   - 同一结论已出现过的证据只在 `evidence_ref` 里，没有任何读者消费它。
2. **派发侧**：`scripts/tide-run-backlog.mjs` 的 `promptFor` / `stewardPromptFor` / reviewer / verifier prompt 都不读 `task.evidence_ref` 的上轮结论
   （grep 无 `evidence_ref` / `evidenceRef` 进 prompt 的代码）→ 下一轮会话从零开始，上一轮说过的困难完全丢失（「结论没有进入后续的任务」）。
   - convergence 的 corrective addendum 只覆盖「续轮 opening_only」（change `tide-convergence-corrective`，1.1 failed），不覆盖跨 run 的重派。

先期止损（巡检 #25 续，已在主树例外热补）：`stewardOneShotScript` 2/8 clean guard 先 `git checkout -- .facet-acp-sessions.json` 并过滤未跟踪 `openspec/changes/*/notes/`，让主理人不再被运行期噪音挡住。

## What Changes

1. **结算侧（lib/wave-ledger.js，可加纯函数模块）**：
   - 判定「blocked 结论」：`evidenceRef.text` 去掉首尾空白后以 `**BLOCKED(`、`BLOCKED(`、`STOP(` 或含 `STOP(` 的 STOP 行开头/出现（判据函数落 lib，纯函数、可单测）。
   - `settleTask` 收到 reason=ok 且 evidenceRef.text 是 blocked 结论、且该卡本轮没有推进（target 仍将是 ready）时，除原有事件外 MUST 写一条 `task.blocked_verdict` 事件（detail 含 conclusion 摘要 ≤200 字、attempt）。
   - 同一 task 的历史 `task.blocked_verdict` 里相同 conclusion 摘要连续出现 ≥ 2 次 → 该卡 MUST 置 `blocked`（而不是 ready），事件 detail 写明 `blocked_by: "repeat_blocked_verdict"`；卡不再被每拍重派。
2. **派发侧（scripts/tide-run-backlog.mjs）**：
   - 构造任意卡（implement/review/verify/steward/merge）的 prompt 时，若该 task 的 `evidence_ref.text` 非空，MUST 在 prompt 里加一段「上一轮结论（上一次 attempt 结束时的原文，先读它再动手）」+ 截断 ≤ 2000 字；steward one-shot 同上（作为 note 段带进 prompt，脚本本身不变）。
3. **测试**：新建 `scripts/test-tide-blocked-verdict.mjs`：
   - blocked 结论判据：`**BLOCKED(pre_existing_dirt)** …`、`STOP(conflict): …` 判真；普通「已完成」判假；
   - `settleTask`（fixture 台账）：ok+BLOCKED 文本 → 有 `task.blocked_verdict`，第一次仍 ready；同结论第二次 → blocked；
   - prompt 构造：带 evidence_ref.text 的 task → prompt 含「上一轮结论」与该文本片段。

## Non-goals

- 不改 `tide-convergence-corrective`（续轮 corrective）那条线。
- 不改 gate 判词 / admit 规则。
- 不动 worktree 清理策略（clean guard 噪音已热补）。

## Risks

- 「blocked 结论」判据可能误伤正常汇报里引用 `STOP(` 字样：用「去空白后开头」为主判据，且第二次才置 blocked，仍可被人工 requeue 解除。
- 置 blocked 后需人工/巡检 `tide requeue` 或修好原因后 `tide ask`：这正是「说困难要停下被别人看见」的语义。
