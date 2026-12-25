# capability-assembly — 修订草稿生命周期、批准应用与看板交互审批（facet-capset-revision-apply）

## ADDED Requirements

### Requirement: 能力修订账本与草稿状态叠加

`lib/capability-revisions.js` MUST 以 `capability-revisions/1` 账本记录草稿生命周期（`draft → approved → applied` 或 `draft|approved → rejected`），落 `<root>/capability-revisions.json`（`FACET_CAPABILITY_REVISIONS_FILE` 覆盖），原子写并审计 `approval / independentReview / rejection / application` 与草稿快照。`readCapabilityLoop` MUST 把账本决定叠加到草稿输出并附 `revisions{file,updatedAt,counts,records,calibrations}`；损坏账本 MUST 抛 `INVALID_REVISION_LEDGER`。草稿生成本身 MUST 继续不写任何文件。

#### Scenario: 账本叠加到闭环读面
- **WHEN** 账本中某草稿记为 approved/application，调用 `readCapabilityLoop`
- **THEN** 对应草稿 `status="approved"` 且带 `approval.by` 等字段，`revisions.counts` 计数正确、`records` 含摘要；无账本时草稿仍为 `status="draft"`

#### Scenario: 损坏账本不静默
- **WHEN** `<root>/capability-revisions.json` 非法 JSON 或 schema 不匹配
- **THEN** `readRevisionLedger` 抛 `error.code="INVALID_REVISION_LEDGER"`

### Requirement: 草稿批准/拒绝与验证体系独立复核门

`approveCapabilityRevision` MUST 要求非空 `by`，仅允许 `draft → approved`；`requiresIndependentReview` 的验证体系草稿 MUST 要求非空 `reviewBy` 且 `reviewBy !== by`（否则 `INDEPENDENT_REVIEW_REQUIRED` / `REVIEWER_MUST_DIFFER_FROM_APPROVER`）。`rejectCapabilityRevision` MUST 仅允许 `draft|approved → rejected`；`applied/rejected` 为终态，重复决定 MUST 抛 `REVISION_STATE_INVALID`。`applyCapabilityRevision` MUST 要求已有 approved 记录（否则 `REVISION_NOT_APPROVED`）。

#### Scenario: 验证体系草稿须他人复核
- **WHEN** 对 verification-system 草稿以 `by=alice` 批准但不给 `reviewBy`、或 `reviewBy=alice`
- **THEN** 分别抛 `INDEPENDENT_REVIEW_REQUIRED`、`REVIEWER_MUST_DIFFER_FROM_APPROVER`；改 `reviewBy=bob` 后 `status="approved"` 且 `independentReview.by="bob"`

#### Scenario: 状态机与终态
- **WHEN** 对已 applied 或 rejected 的草稿再次 approve/reject/apply，或对未批准草稿 apply
- **THEN** 前两者抛 `REVISION_STATE_INVALID`，后者抛 `REVISION_NOT_APPROVED`

### Requirement: 批准后的结构化应用

`applyCapabilityRevision` MUST 仅在已有 approved 记录时应用并写账本：`recalibrate-cost` 按 `evidence.suggestedCost` 四舍五入取正整数改 `packs/<pack>/manifest.json` 的 `capabilities[].cost`；`revise-capability`/`rewrite-triggers` 须 `patch`（triggers/summary/requires/cost，经 `validateCapabilityDeclarations` 校验）否则 `PATCH_REQUIRED`。

#### Scenario: recalibrate-cost 自动落 manifest
- **WHEN** 批准并 apply `demo-pack:alpha` 的 recalibrate-cost 草稿（`suggestedCost=420.4`）
- **THEN** manifest `capabilities[alpha].cost` 由 100 变为 420，`application.changes[0]` 记录 field/before/after；重复 apply 抛 `REVISION_STATE_INVALID`

#### Scenario: revise/rewrite 补丁校验
- **WHEN** revise-capability 无 patch、patch 含非法键、triggers 为空数组或能力不存在
- **THEN** 分别抛 `PATCH_REQUIRED` / `PATCH_INVALID` / `PATCH_INVALID` / `CAPABILITY_NOT_FOUND`；给合法 patch 后 manifest 字段更新

### Requirement: 团队档案与验证体系修订的应用

`request-permission` MUST 把 `evidence.missingPermissions` 追加到引用该能力的 capability-profile role.permissions（保留 YAML 注释、写后重校验；多 role 命中须 `patch.profileFile+role`，否则 `PROFILE_TARGET_AMBIGUOUS`）。`verification-system` MUST 要求已记录独立复核且 `patch.acceptanceGuide` 非空（否则 `INDEPENDENT_REVIEW_REQUIRED` / `PATCH_REQUIRED`），校准写入账本 `application.calibration`。

#### Scenario: 档案权限追加与歧义消解
- **WHEN** request-permission 草稿指向被单一 role 引用的能力；或同一能力被两个 profile role 引用
- **THEN** 前者权限追加到该 role 且 YAML 注释保留；后者无 patch 抛 `PROFILE_TARGET_AMBIGUOUS`，给 `profileFile+role` 后只改指定 role

#### Scenario: 验证体系校准须独立复核
- **WHEN** 对已有独立复核记录的 verification-system 草稿 apply 但缺 `acceptanceGuide`；或伪造的无独立复核 approved 记录 apply
- **THEN** 前者抛 `PATCH_REQUIRED`，给 `acceptanceGuide` 后 `application.calibration` 记录文本与 appliedBy；后者抛 `INDEPENDENT_REVIEW_REQUIRED`

### Requirement: 显式 autoapply 策略仅限结构化动作

`autoApplyRevisions` MUST 要求非空 `allow` 且仅接受 `recalibrate-cost` / `request-permission`（否则 `INVALID_AUTO_APPLY_ALLOWLIST`）；MUST 永不自动批准/应用 `verification-system` 或 `requiresIndependentReview` 草稿；`dryRun=true` MUST 只返回 `planned` 不写账本/文件；每个自动决策 MUST 记录 `method="auto-policy"` 与 actor `by`；单条失败 MUST 进 `failures` 不影响其余草稿。

#### Scenario: 白名单与跳过
- **WHEN** `allow=["recalibrate-cost","request-permission"]` 扫描含 cost/profile/verify/revise 草稿的 loop
- **THEN** cost/profile 变 applied（approval/application 的 method 均为 `auto-policy`），verify 进 skipped（`requires-independent-review`），revise 进 skipped（`not-allowlisted`）；`dryRun` 下无账本文件且 manifest 未改

#### Scenario: 非法白名单
- **WHEN** `allow` 为空或包含 `calibrate-acceptance`
- **THEN** 抛 `error.code="INVALID_AUTO_APPLY_ALLOWLIST"`

### Requirement: 修订决策 HTTP 写接口与看板交互式审批

`facet/capability-routes.js` MUST 注册 `POST /api/capability/revisions/{approve,reject,apply,autoapply}`：匿名 401 且不读账本，actor 取自认证用户（不信任 body.by），受全局 rbacMiddleware 写闸，错误结构化 400/404/409/503；`GET /api/capability/loop` MUST 追加 `revisions`。`observability.html` MUST 提供 approve/reject/apply 按钮（`capDecision`）与 `#caperr` 错误提示。巡检 MUST 只对 draft/approved 告警，`capability.proposals_draft` MUST 只数 effective draft。

#### Scenario: HTTP 审批闭环与错误码
- **WHEN** 匿名 POST 任一写路由；或已认证 approve verification 草稿缺 reviewBy；或 approve 后 apply cost 草稿
- **THEN** 匿名 401 且 readLoop 未调用；缺复核人 409 `INDEPENDENT_REVIEW_REQUIRED`；cost apply 200 且 manifest 成本更新、账本记录 actor 为认证用户

#### Scenario: 看板按钮与巡检过滤
- **WHEN** 静态检查 `observability.html` 与跑 `capabilityLoopRound` / collector 测试
- **THEN** 页面含 `capDecision`、三个按钮 onclick、`api/capability/revisions/` fetch、独立复核/补丁/acceptanceGuide prompt 与「已应用的验证体系校准」，内联脚本可编译；applied/rejected 草稿不告警；`capability.proposals_draft` 只计 draft