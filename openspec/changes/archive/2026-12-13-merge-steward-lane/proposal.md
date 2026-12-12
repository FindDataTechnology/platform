# 提案：让「合并」真的成为 tide 主理人岗位的职责（merge-steward-lane）

## Why

2026-12-11 用户第三次点破同一个问题：「为什么合并这种操作是你来做，这应该是 tide 的某个岗位的职责啊」。

事实核对（全部可复跑）：

1. **职责与工具都在**：`tide-steward` 岗位存在（fleet-packs `tide-coding-roles` 六岗之一，条款「主理人持唯一合并门串行合入」）；`tide admit` 准入 CLI 存在（openspec:expose-tide-merge-admission）；`tide-merge` 技能存在（判据、对账、归档全流程）。
2. **但今晚的每一次合并都绕过了 admit**。追认检查：`tide admit --change facet-plugin-host` → `缺失: bl-facet-plugin-host:gate, review, verify`。当天合入的三批代码（admin 配置、fd-payments 钱账内核、topology 工具面）按 tide 自己的规则全部**不可合**。协调者（Claude 会话）直接 `git merge` 了它们。
3. **更根本的是机制死路**：`mergeGateFor`（server/tide-task-plan.js:394）要求一个 change 在台账里有 **implement + review + verify 三类任务行**，且：
   - implement 行：`status=done ∧ gate=pass`
   - review 行：`latestReviewFor(...).verdict === "pass"`（读 `review_ledger` 表）
   - verify 行：`verdict=pass ∨ gate=env_gated_pending`

   而：
   - `tide-run-backlog` 对**无 tasks.yaml 的 legacy change 只建一条 implement 卡**（`scripts/tide-run-backlog.mjs:641` `kind: "implement", legacy: true`）——review/verify 行永远不存在 → `missing` 必含 `review, verify` → **admit 永远 exit 1**。哪怕走完整个 tide 流程，主理人也拿不到一张能合的卡。
   - review 行要靠 `ledger.recordReview(...)` 写入，而 **`tide` CLI 没有任何 review-state 动词**——审核岗（无论人还是 ACP lane）没有可执行的「交审核结论」命令。
   - verify 段的 `gateVerdictOf` 读 `evidenceRef.gateVerdict ?? evidenceRef.verdict`，而 `completeTask` 写 evidenceRef 时不带 byRole；合规探针（probe-role-dispatch-compliance）能判 verifier 来源，admit 判不了——两套判据各读一半。
4. **后果**：协调者成了事实上的合并岗位（口头判据 + 手工 merge），这正是用户看到的形态。岗位写了、工具建了、流程却走不通——四条硬约束里 `closed-loop-must-have-probe-and-reader` 的同族形态。

## What Changes

- **A. 台账侧：legacy change 也产 review/verify 卡（或 admit 对 legacy 形态有等价的真实判据）**
  `tide-run-backlog` 对无 tasks.yaml 的 change 建 implement 卡时，同时建**两张占位卡**：`bl-<change>--review`（kind: review, role: tide-reviewer）与 `bl-<change>--verify`（kind: verify, role: tide-verifier）。它们在 gate pass 前是 queued，由主理人（或协调者代替主理人派发时）按序派发。或者，`mergeGateFor` 接受「implement 卡的 gate detail 中 byRole=verifier 的完整四检」作为 verify 段证据（与 `probe-role-dispatch-compliance` 同判据）。**二选一，design 里定**——前者是流程正解，后者是判据统一的快赢；本提案建议**先做后者止血，再做前者**。
- **B. `tide review-state` 动词**：`tide review-state <taskId> --verdict pass|fail --reasons "..."`，写 `recordReview`（review_ledger）。审核岗（人或 ACP lane）有了可执行的结论提交命令。
- **C. `tide admit` 对 verify 段的判据统一**：不单看 `evidenceRef.verdict`，同时接受「最新 `task.gate` 事件 byRole=verifier ∧ 四检全 pass ∨ env_gated_pending」（与合规探针同一份 detail），判据只写一处。
- **D. `tide-merge` 技能与 `tide-steward` 的接线**：技能 0 步「先跑 tide admit」保留；在 admit exit 0 后，把「合并 worker 分支」写成**主理人 lane 的派发形态**（tide dispatch --role steward 或 facet chat --pack tide-coding-roles --agent tide-steward），而不是会话里手工敲 git merge。会话（协调者）只负责派发主理人回合与收编结果——永不自己 merge。
- **E. 追溯**：把本晚绕过 admit 合入的三批改动补记 `task.merge_admission` 事件（带 coordinatorOverride + 理由），让台账如实反映历史；今后 probe（新加 merge-admission-compliance，同 role-dispatch 探针的形态）在 done 任务上发现「合入但无 admit pass」即红。

## Impact

- 受影响能力：`tide-verified-completion`、`tide-gate-electrification`、`merge-admission` 相关 spec、`tide-coding-roles` pack（steward 工具面）。
- 代码面：`scripts/tide-run-backlog.mjs`（建卡）、`scripts/tide.mjs`（review-state 动词 + admit 判据）、`server/tide-task-plan.js`（mergeGateFor verify 段）、`lib/wave-ledger.js`（recordReview 已有）、新 `scripts/probe-merge-admission-compliance.mjs`、pack manifest 的 steward `mcpTools`。
- 风险：历史台账里已有大量「无 review/verify 行」的 done 卡——新判据不能改变已归档 change 的结论，只约束**未来合入**。兼容策略 design 里写。

## Stories

- `us-merge-goes-through-steward`：作为主理人，我要在 admit exit 0 之后以主理人回合完成合并（而不是任何会话手敲 git merge），这样合并有唯一门与可审计轨迹。
- `us-reviewer-files-verdict`：作为审核岗，我要用 `tide review-state` 把我的结论写进台账，让 admit 能读到它。
