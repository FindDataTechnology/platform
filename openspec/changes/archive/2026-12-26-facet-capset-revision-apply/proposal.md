---
stories: [us-capset-verify-loop]
lane: deep
---

# Proposal: facet-capset-revision-apply — 修订草稿的生命周期、批准应用与看板交互审批

## Stories

- us-capset-verify-loop

## Why（把「只报告不生效」的最后一段接上）

前几轮把验证结果反哺能力的闭环做到了「归因 → 草稿 → 指标 → 看板只读 → 巡检告警」，
但草稿始终停在 `status="draft"` + `requiresHumanApproval`：没有任何机制记录谁批准、谁独立复核、
批准后改哪里、何时生效；看板也只能看不能批。闭环因此只有「感知」没有「行动」，
用户仍要靠人肉读 JSON 再去改 manifest / 能力档案。本轮补齐修订生命周期本身：

1. **没有账本**：草稿每次重新生成，批准/拒绝/应用无处落账，审计不可追溯。
2. **没有应用路径**：四类对象的草稿中，`recalibrate-cost` 与 `request-permission` 有结构化目标值
   可以确定性落文件；`revise-capability` / `rewrite-triggers` / `calibrate-acceptance` 需要人给结构化补丁
   （triggers/summary/requires/cost 或 acceptanceGuide），不能由生成方自己猜着改。
3. **没有审批入口**：看板是用户的主观测面，草稿列表只能看 status=draft，无法在页面上批准/拒绝/应用。
4. **验证体系的独立性要落到机制上**：`requiresIndependentReview` 目前只是标记，必须在批准时强制
   复核人非空且与批准人不同，且伪造的无复核 approved 记录在 apply 时仍被拒。

## What Changes

1. **宿主账本 `lib/capability-revisions.js`（capability-revisions/1）**
   - 账本文件 `<root>/capability-revisions.json`（`FACET_CAPABILITY_REVISIONS_FILE` 可覆盖），原子写；
     记录 `draft → approved → applied` / `draft|approved → rejected`，审计
     `approval{by,at,method,note}`、`independentReview{by,at,note}`、`rejection{by,at,reason}`、
     `application{by,at,method,changed,changes[],calibration?}` 与草稿快照；损坏账本抛 `INVALID_REVISION_LEDGER`。
   - `approveCapabilityRevision`：`by` 必填；`requiresIndependentReview` 草稿必须给 `reviewBy` 且
     `reviewBy !== by`（`INDEPENDENT_REVIEW_REQUIRED` / `REVIEWER_MUST_DIFFER_FROM_APPROVER`）。
   - `rejectCapabilityRevision`：draft|approved → rejected；applied/rejected 终态拒改。
   - `applyCapabilityRevision`：必须已有 approved 记录（否则 `REVISION_NOT_APPROVED`）：
     - `capability-manifest:recalibrate-cost` 从 `evidence.suggestedCost` 四舍五入取正整数改 `packs/<pack>/manifest.json`
       `capabilities[].cost`（无可用值需 `patch.cost`）；
     - `capability-manifest:revise-capability` / `resource:rewrite-triggers` 必须给结构化 `patch`
       （triggers / summary / requires / cost），经 `validateCapabilityDeclarations` 校验后落 manifest，无 patch → `PATCH_REQUIRED`；
     - `team-profile:request-permission` 把 `evidence.missingPermissions` 追加到 `capability-profiles/` 中引用该能力的
       role.permissions（保留 YAML 注释，写后重校验档案；多 role 命中要求 `patch.profileFile + patch.role`，否则 `PROFILE_TARGET_AMBIGUOUS`）；
     - `verification-system:calibrate-acceptance` 需已记录的独立复核 + 人写 `patch.acceptanceGuide`，
       将校准写入账本 `application.calibration`（不自动改卡）。
   - `autoApplyRevisions`：显式 opt-in 的 `allow` 白名单只接受 `recalibrate-cost` / `request-permission`；
     永不自动批准/应用 `verification-system` 或 `requiresIndependentReview` 草稿；`dryRun` 只列计划不写文件；
     每个自动决策记录 `method="auto-policy"` 与 actor。
   - `readCapabilityLoop` 叠加账本：草稿输出 `status/approval/independentReview/rejection/application`，
     并附 `revisions{file,updatedAt,counts,records,calibrations}`；巡检只对 draft/approved 告警，applied/rejected 静默；
     `capability.proposals_draft` 只数 effective draft。
2. **CLI `facet capability revisions|approve|reject|apply|autoapply`**
   - `revisions [--status]` 列账本；`approve <id> --by [--review-by] [--note]`；`reject <id> --by [--reason]`；
     `apply <id> --by [--patch JSON|--patch-file] [--profiles-dir]`；`autoapply --by --allow <actions> [--dry-run]`；
     全部输出结构化 JSON，失败带 `error.code`。
3. **HTTP 写接口 `facet/capability-routes.js`**
   - `POST /api/capability/revisions/{approve,reject,apply,autoapply}`：`resolveUser` 鉴权（匿名 401），
     actor 取自认证用户（不信任 body.by），受全局 rbacMiddleware 写闸；错误 400/404/409/503 结构化；
     `GET /api/capability/loop` 响应追加 `revisions`。
4. **看板交互式审批 `facet/web/public/observability.html`**
   - 面板新增「已应用修订」pill、审批轨迹列与操作按钮（批准/拒绝/应用），`capDecision(kind, id)` POST 写接口；
     验证体系草稿批准时 prompt 独立复核人；revise/rewrite 应用时 prompt 补丁 JSON；verification-system 应用时 prompt acceptanceGuide；
     已应用校准列表展示；失败落 `#caperr` 不静默。
5. **测试**
   - 新增 `lib/capability-revisions.test.mjs`、`facet/cli/capability-revisions-cli.test.mjs`；
     扩充 `lib/capability-loop.test.mjs`、`lib/facet-capability-collector.test.mjs`、
     `facet/capability-routes.test.mjs`、`facet/observability-html.test.mjs`。

## 与既有 spec 的关系

既有 Requirement「proposeCapabilityRevisions 纯函数只产草稿、MUST NOT 自动应用或写文件」保持不变：
草稿生成仍不写任何文件；生效只经本轮新增的显式审批/应用命令、写接口或 opt-in autoapply 策略，
且验证体系永远需要独立复核 + 人写校准。

## Out of scope

- 不自动改 SKILL.md / persona 文本；revise-capability / rewrite-triggers 只改 manifest 的结构化字段（triggers/summary/requires/cost），
  正文改写仍需人或上层 agent 给补丁。
- 不把 verification-system 校准自动注入既有工作卡 acceptance；当前落账本 + 看板可见，供后续 change 消费。
- 不新增审批人/角色权限表（沿用 resolveUser + 既有 rbacMiddleware 写闸与账本审计）。

## 判据（正例 + 负例自证）

- 正例：`lib/capability-revisions.test.mjs` 覆盖 approve/reject 状态机、独立复核差异门、四类对象 apply（含 YAML 注释保留、
  歧义需显式 role）、autoapply 白名单与 dryRun；`facet/cli/capability-revisions-cli.test.mjs` 走真实 work book 端到端；
  `facet/capability-routes.test.mjs` 覆盖 POST 鉴权/错误码/actor 来自认证用户/审计账本；`facet/observability-html.test.mjs` 断言按钮与 capDecision。
- 负例：verification-system 无 reviewBy / 同人复核 → 409 拒绝；无 approved 记录 apply → `REVISION_NOT_APPROVED`；
  revise 无 patch → `PATCH_REQUIRED`；非法 allowlist → `INVALID_AUTO_APPLY_ALLOWLIST`；伪造无独立复核的 approved 记录 apply → `INDEPENDENT_REVIEW_REQUIRED`；
  巡检 applied/rejected 不告警、collector 只数 effective draft。