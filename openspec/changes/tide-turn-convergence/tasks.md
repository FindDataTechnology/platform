# Tasks

## 1. 回合证据与收敛判据（纯函数）

- [ ] 1.1 `agent-runner/acp-task-runner.js::runTask` 暴露每轮结果信封：`{ text, stopReason, deliverable, round, usage, ... }`；`stopReason` 由 `agent-runner/harness/acp.js::turn` 透出；`deliverable` 由派发侧探测后回填（runner 不碰工作区）。不改 ACP 回合协议（仍是一条 `session/prompt` → 一个 `stopReason`）。
- [ ] 1.2 `server/tide-convergence.js::classifyConvergence`：纯函数，输入 `stopReason + deliverable 观察 + task 声明`，输出 `converged | not_converged | inconclusive`；不读文本长度。附 `probeDeliverable`（git 一次读：白名单命中 / 分支领先提交 / `observed:null` = 判不了）与 `settleReasonLabel`。
- [ ] 1.3 `server/tide-convergence.test.js`：开场白式回合（`end_turn` + 无交付）→ `not_converged`；白名单文件变更 / 分支提交 → `converged`；声明「无需交付」（问答）→ `converged`；探测不可用 / 缺 stopReason → `inconclusive`；文本再长也不改判（文本不是输入）。

## 2. 派发侧收敛闸门

- [ ] 2.1 `server/tide-dispatch.js`：settle 之前插收敛判定；`not_converged` → 同一 attempt 内续跑下一轮（提示词「进度不完整，请继续」+ 上一轮末尾进度与观察），轮数上限默认 3（`TIDE_CONVERGENCE_ROUNDS` 可配，`0` 为回滚开关）。
- [ ] 2.2 轮数耗尽仍不收敛 → `settleTask(reason:"incomplete")`；`incomplete` 并入既有终止词表（`lib/turn-claim.js`），与 `interrupted` 同族：落 `ready`、`countsAsFailure=false`、标签「未跑完」，不新增任务状态。
- [ ] 2.3 每轮收敛理由写 `task_events`（`task.convergence`，含 round/verdict/reason/stopReason/交付观察）；结算 evidence 含最终收敛结论与交付观察（白名单命中、分支提交数、全部改动文件）。
- [ ] 2.4 `server/tide-dispatch.test.js`：首轮开场白 → 续跑后收敛 → settle ok 且 `converged`；耗尽 → `incomplete` 且 `status ≠ done`；轮数可配；`task.convergence` 事件逐轮齐全。

## 3. ACP 未知 subtype 静默

- [ ] 3.1 `agent-runner/harness/acp.js`：未知 `sessionUpdate` 子类型（含 `thinking_tokens`）静默跳过（不打印、不升级为回合失败，计数器供观测）；agent 进程 stderr 的 `Unexpected case: {type:"system"…}` 行按 kind 计数、只首次告警，不再逐行放大；已知事件（文本/usage/tool）路径不变。
- [ ] 3.2 `test/acp-stream-subtypes.test.mjs`：注入未知 subtype（`thinking_tokens`）+ 已知事件，断言无逐行噪声日志、文本/stopReason/usage/tool 事件行为不变。

## 4. 真机验收

- [ ] 4.1 本地真 ACP（claude-code-acp 或 `doubao acp serve`）复现「只开场白就 end_turn」：派发不再 ok，要么续跑、要么记 `incomplete`（`scripts/verify-tide-convergence.mjs` 输出贴回）。
- [ ] 4.2 同一真 ACP 的「真完成回合」仍 ok（白名单文件真实落盘 → 首轮 converged）。
- [ ] 4.3 `openspec validate tide-turn-convergence --strict` 通过。
