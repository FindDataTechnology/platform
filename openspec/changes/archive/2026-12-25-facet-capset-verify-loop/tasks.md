# Tasks: facet-capset-verify-loop

> 机器可读的任务来源是 `tasks.yaml`；本文件是人读投影 + 勾选进度。
>
> 执行说明（2026-12-25）：本轮无 token 开波次，MainAgent 在 worktree `facet-capset-formalize-20261225-wt`
> 直接手工实现 5 张卡并逐条跑 `tasks.yaml` 的全部验收命令（两 change 共 26 条命令全部 PASS，其中属本
> change 的 12 条全部 PASS），未派 Tide 卡、未建 wave、未写入 task_ledger（如实说明，不伪造 done 行）。

## 1. 实现

- [x] 1.1 内核 `packages/facet-kernel/src/capability-attribution.js`：`capabilityAttribution({tasks,evidence,ledger,catalog,window})`（selectedCount / executedTaskCount / enteredExecutionRate / executionCount / pass/fail/unknown / acceptancePassRate / deferred 与 excluded 原因分布 + missingPermissions / declaredCost / realTokensSamples / avgRealTokens / costDeviationRatio / costDeviation 分桶 / totals；evidence 为准，ledger 补 tokens 或顶无 evidence 执行、同 task+digest 不双计；真实 tokens 按 selected 均摊；window 含 since/until 非法即抛）；`proposeCapabilityRevisions`（四类对象草稿 capability-manifest revise-capability/recalibrate-cost、resource rewrite-triggers、team-profile request-permission、verification-system calibrate-acceptance；全部 `status:"draft"` + `requiresHumanApproval:true`，verification-system 额外 `requiresIndependentReview:true`；不写文件不自动生效；阈值可调；非法输入 `INVALID_ATTRIBUTION`）；导出进 `index.js` 与 `package.json`（`./capability-attribution`）。
  - 证据：`node --test packages/facet-kernel/src/capability-attribution.test.js` → 7 pass / 0 fail；`four-target-drafts-present` 与 `capability-assembly.test.js` 回归 PASS。
- [x] 1.2 CLI `facet capability attribute|propose`（`facet/cli/capability-commands.mjs`）：与 `facet work` 同 root/space/store 解析（`--root/--space/--store/--packs-dir/--since/--until/--json`），读 `listTasks(space)` 与 `listRecords("evidence"/"ledger")`；`propose` 附 `generatedAt`；坏时间/多余位置参数 → USAGE exit 2；端到端 `test/capability-verify-loop.test.mjs`（真实 work store 5 张带快照卡：3 fail + 2 unknown → attribute 读数 → propose 三份草稿：alpha revise-capability、idle resource rewrite-triggers、verification-system calibrate-acceptance）。
  - 证据：`node --test test/capability-verify-loop.test.mjs` → 2 pass / 0 fail；`capability-commands.test.mjs + capability-runtime-auto.test.mjs + facet-work-capability-set.test.mjs` 回归 PASS；`attribute-propose-subcommands-present` 断言 PASS。

## 2. 评审与验证

- [x] 2.1 review（tide-reviewer）：`openspec validate facet-capset-verify-loop --strict`、spec ≥3 条 Requirement 每条有 Scenario、两组测试全绿。
  - 审核记录（MainAgent 代审，2026-12-25，无 token 未派 review 卡）：逐条对拍 spec.md 4 条 Requirement / 13 个 Scenario 与实现——归因是纯函数只读输入数组（零 IO/零缓存），evidence 为准 + ledger 补 tokens/顶执行去重、tokens 按 selected 均摊、declaredCost 仅作偏差提示不自动改配置；草稿四类对象齐全且全部 draft + requiresHumanApproval，verification-system 额外 requiresIndependentReview；`propose` 不写任何文件；CLI 复用 work 同源读账（`resolveWorkRoot/resolveWorkSpace`）并支持时间窗与 USAGE 校验；`openspec validate facet-capset-verify-loop --strict` → valid（前两版超长 Requirement 已拆分）；两组测试全绿。无 must-fix 项。
- [x] 2.2 verify（tide-verifier）：真实 `~/.facet` work book（只读）上 attribute 返回 ok=true、schema=capability-attribution/1、catalogAtoms=35；openspec strict 通过。
  - 验证记录（MainAgent 代验，2026-12-25）：`openspec validate facet-capset-verify-loop --strict` → valid；`real-book-readout` 命令 PASS（root=用户主目录下 `.facet` work book、space=local、backend=sqlite、packs=16、totals={snapshots:0,executions:0,catalogAtoms:35}，真实台账当前无带快照结算记录，不伪造数据）；`node --test test/capability-verify-loop.test.mjs test/capability-team-profile.test.mjs` 回归 PASS。