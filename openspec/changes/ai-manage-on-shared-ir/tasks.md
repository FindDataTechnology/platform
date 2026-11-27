# Tasks

> 依赖变更 ①（已实现）：`lib/team-structure.js` 的 `membersFromLive`/`diffTeamStructure`/`applyTeamDiff`/`validateTeamStructure`（22/22 测试绿）。本变更把这些纯函数组合成「诊断→修复→复验」的岗位。
>
> **本批已落（可跑、已验证）**：`lib/fleet-ops-manager.js` + `scripts/test-fleet-ops-manager.mjs`（**13/13 绿**）；`scripts/test-repair-ops-flow.mjs`（**3/3 绿**，真 fleet + 真 `validateFleetDraft`）；`biome` 干净。修复大脑、复验三态、渲染层与「ops 过真校验器」已落；批准/落地集成（3.2b）、岗位种子（3.1）、回滚（3.3）与真实失败数据验收待办。

## 1. 纯修复派生（`lib/fleet-ops-manager.js`）

- [x] 1.1 `repairDraft({diagnoses, liveRows, modelRoster})`：现役行经 `membersFromLive` 得正本成员；按每诊断 `error_kind` 施加白名单动作（budget→fallbackModel/effort/model；timeout→cadence.turnTimeoutMs；model_upstream→fallbackModel/model），得 `desired`，输出 `diffTeamStructure(live, desired)`。**验证**：单测覆盖三类各自只动白名单键、`applyTeamDiff(diff)` 回放等于 desired——全绿。
- [x] 1.2 证据不足分支：无健康候选/无 turn-timeout 证据/未知 kind → 返回 `{ok:false, reason, missingEvidence:[...]}`；空差分（无需修，如已有 fallback）返回 `{ok:true, noRepairNeeded:true}` 另态。**验证**：单测「无健康候选→证据不足而非空修」「无 turn-timeout 证据→证据不足」「未知 kind 不猜」「no-repair 与 insufficient 可区分」——全绿。
- [x] 1.3 白名单越界拒收：抽出 `whitelistViolations(diagnoses, before, after)` 纯函数，`repairDraft` 走它。**验证**：负例**真驱动**守卫——budget 下改 `kpiSlots` 被判 `kpiSlots` 违规；budget 下改 cadence 被判违规（cadence 只对 timeout 且仅 turnTimeoutMs 合法）；effort 对 budget 合法不误报——全绿（不是集合成员断言的代理）。

## 2. 复验三态（`verifyOutcome`）

- [x] 2.1 `verifyOutcome({kind, beforeCount, afterCount})` → `improved|unchanged|insufficient-evidence` + 前后计数。**验证**：单测三态各一；样本 < `MIN_VERIFY_SAMPLE`(3) → insufficient；计数未降 → unchanged（不写已修复）；三态集合exhaustive且互异——全绿。

## 3. 岗位接线（复用既有车道）

- [ ] 3.1 新增管理者岗位种子（fleet 模板）：节奏岗，persona 纪律「管编制不管作战」；`allowTools` 仅含诊断/回合读 + `fleet_draft` + 提案写；无 `fleet_apply`/approve/publish。**验证**：种子过 `parseFleetTemplate` 与 pack 清单校验；工具面断言无落地写（如 `scripts/test-*` 一例）。
- [x] 3.2a 渲染层：`renderRepairOps(diff)` 把 `{adds,updates,removes}` 渲染成既有 `members[].op` 形态（每条 update 只带变更键），并拒绝含 add/remove 的修复（修复永不增删岗）。**验证**：`scripts/test-repair-ops-flow.mjs`——**真**建现役 fleet + 真 `validateFleetDraft`，budget 修复渲染为 `{op:"update",ref,fallbackModel:"glm-cheap"}` 且过校验；无健康候选→不渲染；含 add→拒绝——3/3 绿。
  - 余：批准车道（owner-inbox）与 apply 落地的集成断言、漂移拒绝的 e2e 仍未接——见 3.2b。
- [ ] 3.2b 批准 + 落地集成：批准经 owner-inbox；落地经既有 `fleet_apply`（revalidate+漂移拒绝）。**验证**：集成「未批准零落地、批准后落地、漂移拒绝」。
- [ ] 3.3 回滚：以修复前结构为目标再走 draft/apply。**验证**：单测/集成「回滚后成员行回到前态、过程可审计、无手工改行」。

## 4. 验证与收口

- [x] 4.1 本地只跑受影响单文件做红绿对照：`test-fleet-ops-manager.mjs`(13/13)、`test-repair-ops-flow.mjs`(3/3，真 fleet+真 `validateFleetDraft`)、`test-fleet-architect.mjs`(11/11 未被扰动)、`biome`(0)；全量交 CI（本机 8GB 不跑）。**验证**：相关单测绿（先红后绿留痕：SQLite NOT NULL owner_email 曾红，补 id/ownerEmail 后绿）。
- [x] 4.2 `openspec validate --changes ai-manage-on-shared-ir` 通过。**验证**：validate 绿（✓；同批 `sidebar-pinned-and-recent` 红非本变更，属他人在途）。

## Workflow follow-up

- 全量交 GitHub Actions CI（本机不跑 ~2600 用例）。
- 与变更 ① 的 3.x（架构师 desired-state 翻转）解耦：本能力渲染 diff→ops 走既有 `fleet_draft`，不依赖 3.1；若 3.1 落地后，可把渲染层替换为直接 desired-state，语义不变。
- 需在真实失败数据上验收（对应 `criterion-must-fire-on-real-data`）：用一支预算打满的现役舰队跑一轮，证明修复提案真被诊断触发、批准后指标可观测。
