# Tasks: facet-capset-revision-apply

> 机器可读的任务来源是 `tasks.yaml`；本文件是人读投影 + 勾选进度。
>
> 执行说明（2026-12-25）：本轮无 token 开波次，MainAgent 在 worktree `facet-capset-formalize-20261225-wt`
> 直接手工实现 3 张实现卡并逐条跑 `tasks.yaml` 全部 13 条验收命令（全部 PASS），未派 Tide 卡、未建 wave、
> 未写入 task_ledger（如实说明，不伪造 done 行）。

## 1. 实现

- [x] 1.1 修订账本 + 生命周期内核 + 闭环叠加
  - 新增 `lib/capability-revisions.js`（`capability-revisions/1`）：账本 `<root>/capability-revisions.json`（`FACET_CAPABILITY_REVISIONS_FILE` 覆盖）原子写；
    `approveCapabilityRevision`（`draft→approved`，`requiresIndependentReview` 须 `reviewBy` 非空且 ≠ `by`）、
    `rejectCapabilityRevision`（`draft|approved→rejected`，applied/rejected 终态 `REVISION_STATE_INVALID`）、
    `applyCapabilityRevision`（须已 approved，否则 `REVISION_NOT_APPROVED`；按对象落文件/账本）、
    `autoApplyRevisions`（显式 `allow` 子集 `[recalibrate-cost, request-permission]`，永不自动批 verification-system，dryRun 不写）。
  - 目标应用：`recalibrate-cost` 按 `evidence.suggestedCost` 四舍五入改 manifest `capabilities[].cost`；
    `revise-capability`/`rewrite-triggers` 须结构化 `patch`（triggers/summary/requires/cost）经 `validateCapabilityDeclarations` 校验；
    `request-permission` 把 `missingPermissions` 追加到引用该能力的 capability-profile role.permissions（`yaml` parseDocument 保留注释，写后重校验，歧义需 `profileFile+role`）；
    `verification-system` 须已记录独立复核 + 人写 `acceptanceGuide`，校准写入 `application.calibration`。
  - `lib/capability-loop.js`：`readCapabilityLoop` 叠加账本（草稿带 `status/approval/independentReview/rejection/application` + 顶层 `revisions{file,updatedAt,counts,records,calibrations}`）；
    `capabilityLoopRound` 只对 draft/approved 告警（applied/rejected 静默，approved 标「已批准，待应用」）。
  - `lib/facet-capability-collector.js`：`capability.proposals_draft` 只数 effective draft。
  - 测试：新增 `lib/capability-revisions.test.mjs`（9）；扩充 `lib/capability-loop.test.mjs`（5）、`lib/facet-capability-collector.test.mjs`（4）。
  - 证据：`revisions-suite-green`（18/18）、`revisions-wired-in-files` PASS。
- [x] 1.2 CLI 命令 + HTTP 写接口
  - `facet/cli/capability-commands.mjs`：新增 `revisions`（含 `--status`）、`approve <id> --by [--review-by] [--note]`、`reject <id> --by [--reason]`、
    `apply <id> --by [--patch|--patch-file] [--profiles-dir]`、`autoapply --by --allow <actions> [--dry-run]`；`propose` 输出追加 `revisions`。
  - `facet/capability-routes.js`：注册 `POST /api/capability/revisions/{approve,reject,apply,autoapply}`（`resolveUser` 匿名 401 不读库，
    actor 取自认证用户、不信任 body.by，受全局 rbacMiddleware 写闸；错误结构化 400/404/409/503 + `error.code`）；
    `GET /api/capability/loop` 响应追加 `revisions`。
  - 测试：新增 `facet/cli/capability-revisions-cli.test.mjs`（真实 work book 端到端）；`facet/capability-routes.test.mjs` 扩到 9 条（写路由鉴权/错误码/actor/账本审计）。
  - 证据：`cli-lifecycle-green`（9/9）、`routes-green`（9/9）、`cli-routes-wired` PASS。
- [x] 1.3 看板交互式审批面板
  - `facet/web/public/observability.html`：新增「已应用修订」pill、审批轨迹列与批准/拒绝/应用按钮（`capDecision(kind, encId)` POST 写接口）；
    验证体系草稿批准 prompt 独立复核人；revise/rewrite 应用 prompt 补丁 JSON；verification-system 应用 prompt acceptanceGuide；展示「已应用的验证体系校准」；失败落 `#caperr`。
  - 测试：`facet/observability-html.test.mjs` 断言新元素/按钮/capDecision/提示文案与内联脚本可编译。
  - 证据：`dashboard-suite-green`（11/11）、`dashboard-approval-wired` PASS。

## 2. 评审与验证

- [x] 2.1 review（tide-reviewer 代审，MainAgent，2026-12-25，无 token 未派 review 卡）
  - 对拍 spec 6 条 Requirement / 12 个 Scenario：账本状态机与独立复核门 fail-closed；apply 只从 approved 出发且文件改动前校验 manifest/profile；
    验证体系伪造无复核 approved 记录仍被拒；autoapply 白名单只放行结构化动作且永不放行 verification-system；HTTP actor 来自认证用户；
    看板按钮与错误提示闭环；巡检/collector 只计 active 草稿。
  - 证据：`openspec-strict-zero`（Change is valid，0 warning）、`spec-scenario-coverage`（req=6 scenarios=12）、`all-revision-tests-green`（38/38）。
- [x] 2.2 verify（tide-verifier 代验，MainAgent，2026-12-25）
  - `real-workbook-loop-with-revisions` PASS：真实 `~/.facet` work book（backend=sqlite、packs=16、proposals=0、applied=0，`revisions.file=~/.facet/capability-revisions.json`，如实报告真实台账暂无带快照结算记录）。
  - `regression-green-verify` PASS：25 tests / 25 pass / 0 fail（含 verify-loop、profile-runtime、CLI、ontology、drive 巡检接线）。
  - 蓝图 `product-blueprints/facet-capability-assembly.yaml` version 5 通过 `check-product-blueprint --strict`（6 stories）；`check-story-acceptance-decl` 通过；`check-product-blueprint changes --strict` 通过。