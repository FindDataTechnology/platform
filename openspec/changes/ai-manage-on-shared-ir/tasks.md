# Tasks

> 依赖变更 ①（已实现）：`lib/team-structure.js` 的 `membersFromLive`/`diffTeamStructure`/`applyTeamDiff`/`validateTeamStructure`（22/22 测试绿）。本变更把这些纯函数组合成「诊断→修复→复验」的岗位。
>
> **本批已落（可跑、已验证）**：`lib/fleet-ops-manager.js`（repair brain 13/13）+ `docs/fleet-templates/ops-manager.seed.json`（seed 4/4）+ `scripts/test-repair-ops-flow.mjs`（**7/7**：真 fleet DB 上验证「修复过真 validateFleetDraft → 经真 applyFleetDraft 落地 → 未批准零落地 → 漂移拒绝 → 回滚回前态」）；`biome` 干净；`openspec validate` 通过。**除真实失败数据验收（需线上/CI）外，变更 ② 的核心闭环已全部实现并本地验绿。**

## 1. 纯修复派生（`lib/fleet-ops-manager.js`）

- [x] 1.1 `repairDraft({diagnoses, liveRows, modelRoster})`：现役行经 `membersFromLive` 得正本成员；按每诊断 `error_kind` 施加白名单动作（budget→fallbackModel/effort/model；timeout→cadence.turnTimeoutMs；model_upstream→fallbackModel/model），得 `desired`，输出 `diffTeamStructure(live, desired)`。**验证**：单测覆盖三类各自只动白名单键、`applyTeamDiff(diff)` 回放等于 desired——全绿。
- [x] 1.2 证据不足分支：无健康候选/无 turn-timeout 证据/未知 kind → 返回 `{ok:false, reason, missingEvidence:[...]}`；空差分（无需修，如已有 fallback）返回 `{ok:true, noRepairNeeded:true}` 另态。**验证**：单测「无健康候选→证据不足而非空修」「无 turn-timeout 证据→证据不足」「未知 kind 不猜」「no-repair 与 insufficient 可区分」——全绿。
- [x] 1.3 白名单越界拒收：抽出 `whitelistViolations(diagnoses, before, after)` 纯函数，`repairDraft` 走它。**验证**：负例**真驱动**守卫——budget 下改 `kpiSlots` 被判 `kpiSlots` 违规；budget 下改 cadence 被判违规（cadence 只对 timeout 且仅 turnTimeoutMs 合法）；effort 对 budget 合法不误报——全绿（不是集合成员断言的代理）。

## 2. 复验三态（`verifyOutcome`）

- [x] 2.1 `verifyOutcome({kind, beforeCount, afterCount})` → `improved|unchanged|insufficient-evidence` + 前后计数。**验证**：单测三态各一；样本 < `MIN_VERIFY_SAMPLE`(3) → insufficient；计数未降 → unchanged（不写已修复）；三态集合exhaustive且互异——全绿。

## 3. 岗位接线（复用既有车道）

- [x] 3.1 管理者岗位种子：`docs/fleet-templates/ops-manager.seed.json`（category agent，单岗「运维管理者」，persona 六纪律，mcpServers 仅 `fleet_list/fleet_spec_read/fleet_turns_read/fleet_draft`+`propose_action`，无 fleet_apply/publish/cast/approve）。**验证**：`scripts/test-fleet-ops-manager-seed.mjs`——过 `validatePackManifest`（种子是单 agent 无 `fleet` 段，故 parseFleetTemplate 不适用，改验 pack 清单+工具面）、工具面无落地写、**负例**塞入 `fleet_apply` 被 checks 抓到——4/4 绿。
- [x] 3.2a 渲染层：`renderRepairOps(diff)` 把 `{adds,updates,removes}` 渲染成既有 `members[].op` 形态（每条 update 只带变更键），拒绝含 add/remove 的修复。**验证**：`scripts/test-repair-ops-flow.mjs`——真 fleet + 真 `validateFleetDraft`，budget 修复渲染为 `{op:"update",ref,fallbackModel:"glm-cheap"}` 且过校验——绿。
- [x] 3.2b 落地集成：渲染的 ops 经既有 `applyFleetDraft` 落地。**验证**：`scripts/test-repair-ops-flow.mjs`（6/6 绿）——「未批准零落地」（draft/render 不写成员行）「落地经真 `applyFleetDraft`，成员行 `fallbackModel` 变更为 glm-cheap」「漂移拒绝：落地前删岗 → apply `stage==="revalidation"`」。
  - 余：真正的 **owner-inbox 批准 UI** 本地无法 e2e（需 HTTP 会话/前端），仅测了「apply 落地/零落地/漂移拒绝」这条数据面；批准门本身由既有 `owner-inbox` 契约保证，未在本单测覆盖。
- [x] 3.3 回滚：以修复前结构为目标再走 draft/apply。**验证**：`scripts/test-repair-ops-flow.mjs`——回滚 = `diffTeamStructure(现役, 修复前正本)` → `renderRepairOps` → 真 `applyFleetDraft`，成员行 `fallbackModel` 回到 `null`（实测确认 `{op:"update",fallbackModel:null}` 经 apply 真清空该列，非「null 当保留」），全程无手工改行——7/7 绿。

## 4. 验证与收口

- [x] 4.1 本地只跑受影响单文件做红绿对照：`test-fleet-ops-manager.mjs`(13/13)、`test-repair-ops-flow.mjs`(3/3，真 fleet+真 `validateFleetDraft`)、`test-fleet-architect.mjs`(11/11 未被扰动)、`biome`(0)；全量交 CI（本机 8GB 不跑）。**验证**：相关单测绿（先红后绿留痕：SQLite NOT NULL owner_email 曾红，补 id/ownerEmail 后绿）。
- [x] 4.2 `openspec validate --changes ai-manage-on-shared-ir` 通过。**验证**：validate 绿（✓；同批 `sidebar-pinned-and-recent` 红非本变更，属他人在途）。

## Workflow follow-up

- 全量交 GitHub Actions CI（本机不跑 ~2600 用例）。
- 与变更 ① 的 3.x（架构师 desired-state 翻转）解耦：本能力渲染 diff→ops 走既有 `fleet_draft`，不依赖 3.1；若 3.1 落地后，可把渲染层替换为直接 desired-state，语义不变。
- 需在真实失败数据上验收（对应 `criterion-must-fire-on-real-data`）：用一支预算打满的现役舰队跑一轮，证明修复提案真被诊断触发、批准后指标可观测。
