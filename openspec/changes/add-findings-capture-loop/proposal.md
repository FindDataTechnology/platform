---
story: none
story_exempt_reason: "review findings 采集闭环——tide 提案产线的输入机制；产品故事由 tide 蓝图另行承接"
---
# Proposal: add-findings-capture-loop

## Why（数据）

- **findings 有真量、且天然分级（真实台账，2026-12-13 13:14）：**

  ```bash
  sqlite3 ~/.facet/tide.db "SELECT COUNT(*) FROM wave_reviews; \
    SELECT COUNT(*) FROM wave_reviews WHERE reasons!='[]' AND reasons IS NOT NULL; \
    SELECT verdict,COUNT(*) FROM wave_reviews GROUP BY verdict;"
  ```

  真实输出：`549` 行审核判词，`495` 行带非空 reasons，其中 `block=392 / pass=157`。
  reasons 已是分级文本（实样取自 `change_id='add-human-tide-board'` 的 block 行）：

  > `["MUST1 验证链未到真判定环: gh run list --commit 9429029965 -> [] ..."]`
  > `["BLOCK1 无CI: git ls-remote github refs/heads/drive/add-human-tide 空", ...]`

  即 `BLOCK*/MUST*/SHOULD FIX/NIT` 前缀在真实数据里已存在，只是没有人按级消费。

- **findings 没有任何下游（缺席证明 + 负向对照）：**
  - `wave_events` 全台账只有两种 kind：`wave.closed=2164`、`drive.proposal_suggestions=1`；
    后者的唯一一条 detail 只有 `{gaps,covered,claimed}`（`scripts/tide-drive.mjs:632-676`
    的蓝图缺口扫描是当前唯一生产者），**零条 findings 来源的事件**。
    复跑：`sqlite3 ~/.facet/tide.db "SELECT kind,COUNT(*) FROM wave_events GROUP BY kind;"`
  - `wave_reviews` 的读者只有展示/准入/返工三处：`scripts/tide-blueprint.mjs:420-470,731-733`
    （看板展示 reasons）、`scripts/tide-drive.mjs:184,226`（取最新 verdict 判 rework）、
    `scripts/tide.mjs:1258-1341`（review-state 写/读）。**无任何聚合进提案的读者**：
    `grep -rn "findings" scripts/tide-drive.mjs` 只命中 `:307` 一行注释。
  - **归档即丢失**：`scripts/tide-archive-sweep.mjs` 全文 `grep -c review` = `0`——归档判据
    （卡全终态 + strict，`:69-100`）与 `openspec archive`（`:88`）之间没有采集动作。
    实测已有 **8 个已归档 change** 带 block 判词（`add-human-tide-board` 21 条、
    `tide-watch-notify`、`tide-product-blueprint` 等），这些 reasons 永久留在台账里，
    归档后更无人再读。
- **提案岗输入契约只认一个通道**：`.facet/pack/tide-coding-roles/tide-proposer/system-prompt.md:3`
  写明输入为「①主人给的蓝图/目标；②drive 的建议清单事件」。`drive.proposal_suggestions`
  现在只装蓝图缺口，审核 findings 因此**永远进不了提案回合**——这正是 b7 02:00 审计
  「review findings 无下游」的机制缺口。

## What Changes

1. **纯函数分级模块**（新 `scripts/lib/findings-loop.mjs`，零 IO）：
   `classifyFinding(text,{source})` 按 `BLOCK*/MUST*`（blocker）、`SHOULD FIX*`（should-fix）、
   `NIT*/MINOR*`（nit）分级并按关键词归类（ci/spec/gate/scope/runtime/process）；
   无前缀时按来源给默认级（block 判词→should-fix，失败 gate 检查→blocker）。
   `captureFindings({changeId,reviews,gateFailures,escalations})` 去重（指纹对 sha/时间戳
   归一）、按时间降序、上限 20；`openFindings({inbox,consumed})` 过滤已消费指纹。
2. **归档前采集进改进箱**：`tide-archive-sweep` 在 `openspec archive` 前读该 change 的
   `wave_reviews.reasons`（仅 block 行）、`task.gate` 的失败检查、`task.escalated`，
   分类后向 `wave_events` 写**每 change 至多一条** `drive.improvement_findings`
   （wave_id=`drive`；`task_events` 的 task_id 是硬外键，wave 级事件必须落 wave_events，
   见 `lib/wave-ledger.js:127-159`）；幂等、空 findings 不写、采集失败只告警不阻断归档。
3. **提案建议通道合并 findings**：`tide drive` 每轮读改进箱最新事件与消费事件，把未消费
   findings 并入 `drive.proposal_suggestions` 的 `detail.findings`（与 `gaps` 并列，
   向后兼容）；`--json` 增 `suggestions.findings`；gaps 与 findings 都未变时不写事件。
4. **消费动词**：`tide findings list [--json]`（只读开放清单）与
   `tide findings consume <fingerprint> --change <id>`（写 `drive.findings_consumed` 事件，
   幂等；未知指纹 rc=2）。提案岗立完 change 后逐条 consume，下一轮建议自动剔除。

## Impact

- 代码面：`scripts/lib/findings-loop.mjs`（新）、`scripts/test-findings-loop.mjs`（新）、
  `scripts/tide-archive-sweep.mjs`（采集接线）、`scripts/test-findings-archive-capture.mjs`（新）、
  `scripts/tide-drive.mjs`（建议合并）、`scripts/tide.mjs`（findings 子命令）、
  `scripts/test-findings-suggestions.mjs`（新）。
- 状态面：复用 `wave_events`（无 schema 变更），新增两种 kind：
  `drive.improvement_findings` / `drive.findings_consumed`；`drive.proposal_suggestions`
  detail 增可选 `findings` 键（旧读者不受影响）。
- 行为面：archive-sweep 多一次只读台账查询；drive 每轮多读改进箱事件（毫秒级）；
  派发决策零变化。
- 基线：`c92de345b90ebc867189a377fcc583ea60f6c7eb`（任务卡给定基线）。

## 判据

- 本 change skeleton 自身：`node scripts/check-optimization-skeletons.mjs add-findings-capture-loop` rc=0。
- 实施验收（后续卡）：`node --test scripts/test-findings-loop.mjs`、
  `node --test scripts/test-findings-archive-capture.mjs`、
  `node --test scripts/test-findings-suggestions.mjs` 全绿；含负向对照——pass 判词不产
  finding、已消费指纹不再进建议、同 change 重复采集幂等。
- `npx openspec validate add-findings-capture-loop --strict` rc=0。
