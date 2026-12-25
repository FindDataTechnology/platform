---
stories: [us-capset-verify-loop]
lane: deep
---

# Proposal: facet-capset-verify-loop — 用验证结果反向迭代能力清单、自有资源、团队档案与验证体系本身

## Stories

- us-capset-verify-loop

## Why（蓝图故事 `us-capset-verify-loop`，上一 change 明确 Out of scope）

`facet-capset-runtime-auto` 让工作卡带着 capability-set/1 快照结算，evidence/ledger 行记录了
`capabilitySet{digest,goal,role,selected[]}` 与真实 usage tokens——但「哪套能力 → 什么结果」还没有
归因指标，能力清单/资源/团队档案/验证体系四类对象也不会因结果而改进。用户定调：搭配自迭代方案
（验证体系等），软件在 AI 的干预下不断长成适合用户目标；并可反过来优化验证体系、自有资源、
自有能力体系、智能体团队。本 change 落内核归因 + 草稿生成 + CLI 可见面，草稿一律 draft、
人批后才生效，验证体系判据修订额外要求分层独立复核。

## What Changes

1. **内核 `packages/facet-kernel/src/capability-attribution.js`（新，纯函数）**
   - `capabilityAttribution({tasks, evidence, ledger, catalog, window})` → `capability-attribution/1`：
     - 从 `tasks[].card.capabilitySet` 计每能力 `selectedCount` / `executedTaskCount` / `enteredExecutionRate`、
       `deferredReasons{no_match,budget,max_optional,other}`、`excludedReasons{permission,other}` 与 `missingPermissions[]`；
     - 执行以带 `capabilitySet` 引用的 evidence 行为准；ledger 行按 task+digest+selected 匹配补真实 tokens，
       无 evidence 的 taskId 用 ledger 行顶执行；同 task+digest 已由 evidence 表示则 ledger 不重复计；
     - 真实 tokens = `usage.tokensIn + usage.tokensOut` 按本次 selected 能力数均摊；每能力输出
       `declaredCost` / `realTokensSamples` / `avgRealTokens` / `costDeviationRatio`，及
       `costDeviation{overestimated,aligned,underestimated,unknown}`（±0.3 内 aligned）；
     - `totals{snapshots,executions,evidenceExecutions,ledgerExecutions,pass,fail,unknown,capabilities,catalogAtoms}`；
     - `window` 支持 `since/until`（ISO 或 epoch ms），非法时间或 since>until 抛错；空输入返回零值结构。
   - `proposeCapabilityRevisions(attribution, {thresholds, generatedAt})` → `capability-proposals/1`：
     按 `DEFAULT_PROPOSAL_THRESHOLDS{minExecutions:3,minPassRate:0.5,minDeferredNoMatch:3,minCostDeviation:0.5,minCostSamples:2,minUnknownRate:0.34,minPermissionExclusions:3}`
     （可调）产出四类对象的修订草稿：
     - `capability-manifest` / `revise-capability`：执行次数 ≥ minExecutions 且验收通过率 < minPassRate；
     - `capability-manifest` / `recalibrate-cost`：执行次数 ≥ minCostSamples 且 |costDeviationRatio| > minCostDeviation（suggestedCost=avgRealTokens）；
     - `resource` / `rewrite-triggers`：deferred no_match ≥ minDeferredNoMatch 且 selectedCount === 0；
     - `team-profile` / `request-permission`：excluded(reason=permission) ≥ minPermissionExclusions（带 missingPermissions）；
     - `verification-system` / `calibrate-acceptance`：unknown 占比 ≥ minUnknownRate（capabilityId=null）。
     每条草稿 `id="prop:<target>:<capId|global>:<action>"`、`status:"draft"`、`requiresHumanApproval:true`、
     `requiresIndependentReview`（仅 verification-system 为 true），含 `reason/evidence/proposedChange`，
     排序 target → capabilityId → action；从不写文件、从不自动生效。
2. **CLI `facet capability attribute|propose`**（`facet/cli/capability-commands.mjs`）
   - 与 `facet work` 同 root/space/store 解析（`--root/--space/--store`，FACET_WORK_STORE_URL/BACKEND 生效），
     读 `store.listTasks(space)` 与 `listRecords("evidence"/"ledger")`；`--packs-dir` 提供 catalog（可空目录仍可跑）；`--since/--until` 过滤。
   - `attribute` 输出 `{ok, root, space, backend, packsDir, packs, skipped, attribution}`；
     `propose` 同加 `proposals`（`generatedAt` 为 ISO 时刻）；坏时间 → USAGE exit 2。
3. **内核导出**：`index.js` 导出 `capabilityAttribution` 命名空间与具名导出；`package.json` 加 `./capability-attribution`。
4. **测试**：`packages/facet-kernel/src/capability-attribution.test.js`（7，覆盖合并统计、ledger 补 tokens/顶执行去重、
   window、空输入、四类草稿与排序、unknown→verification-system、阈值可调）、`test/capability-verify-loop.test.mjs`（2，端到端：
   真实 work store 经 engine declare+tick 结算 5 张卡（3 fail + 2 unknown）→ `attribute` 读数 → `propose` 三份草稿
   （alpha revise-capability、idle resource rewrite-triggers、verification-system calibrate-acceptance），窗口过滤与空 root）。

## Out of scope

- 不做自动应用（修订草稿一律 draft，须人批；验证体系判据修订另需分层独立复核）。
- 不做定时归因任务/看板面板（后续可把 `facet capability attribute|propose` 接进 metrics/巡检）。
- 不改 work 内核 / evidence / ledger 记录结构（只读既有记录做归因）。
- 不做团队档案解析（蓝图故事 `us-capset-team-profile`，另立 change `facet-capset-team-profile`）。

## 判据（正例 + 负例自证）

- 正例：真实 work store 5 张带快照卡（3 fail：tokens 400；2 unknown：tokens 100；alpha 声明 cost 300）→
  `attribute`：snapshots=5、executions=5、fail=3、unknown=2、alpha selectedCount=5、enteredExecutionRate=1、
  acceptancePassRate=0、avgRealTokens=280、costDeviationRatio=-0.0667（aligned）；
  `propose`：count=3（`prop:capability-manifest:demo-pack:alpha:revise-capability`、
  `prop:resource:demo-pack:idle:rewrite-triggers`、`prop:verification-system:global:calibrate-acceptance`），全部 draft + human approval，
  verification-system 草稿 requiresIndependentReview=true 且 evidence.unknownRate=0.4。
- 负例：① `--since` 未来时刻 → snapshots=0/executions=0/proposals.count=0；② `--since not-a-date` → USAGE exit 2；
  ③ 空 work root → ok=true 全零且 `totals.catalogAtoms=2`；④ 非法 attribution 输入 `proposeCapabilityRevisions` → `INVALID_ATTRIBUTION`。

## 验证

- 单测：`node --test packages/facet-kernel/src/capability-attribution.test.js test/capability-verify-loop.test.mjs`
- 回归：`node --test facet/cli/capability-commands.test.mjs test/capability-runtime-auto.test.mjs test/facet-work-capability-set.test.mjs`
- 契约：`openspec validate facet-capset-verify-loop --strict`
- 真实面：`facet capability attribute --json` 与 `facet capability propose --json`（真实 `~/.facet` work book 只读）。