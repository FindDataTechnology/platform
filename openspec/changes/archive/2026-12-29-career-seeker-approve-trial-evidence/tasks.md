# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/trial-approval.js`（纯函数内核：求职者侧三件套审核与拍板 `reviewTrialProposal`、追加范围重立三件套 `reviewScopeExpansion`、开工门禁 `gateTrialStart`；边界本体复用 `lib/trial-produce.js` 的 `confirmTrialBoundary`，拍板记录 `ta-*` 内容寻址）
- [x] 1.2 新增 `scripts/trial-approval.mjs`（CLI：`review` / `expand` / `start`，`--input` / `--boundary` / `--record` / `--out` / `--json`，退出码 0=批准/允许 1=拒绝/不开工 2=用法或 IO 错误）
- [x] 1.3 新增 `lib/trial-approval.test.mjs`（内核单测 + CLI 端到端，含批准边界交给 `trial-produce` 内核执行）
- [x] 1.4 在 `scripts/test-career-stories.mjs` 新增 `us-h-seeker-approve-trial.acc-h-trial-1` / `acc-h-trial-2` 两条真跑 CLI 场景判据（临时目录、不联网、不写用户账本）
- [x] 1.5 新增 `openspec/changes/career-seeker-approve-trial-evidence/acceptance.yaml` 与 `specs/career-seeker-approve-trial-evidence/spec.md`，以 `command-succeeds` 声明覆盖 `acc-h-trial-1` / `acc-h-trial-2`
- [x] 1.6 在 `product-blueprints/career.yaml` 为 `us-h-seeker-approve-trial` 登记 `links.changes: [career-seeker-approve-trial-evidence]`，蓝图 version 19→20、updated 2026-12-29 并追加 history v20（故事正文、两条验收场景与 `status: ready` 不变）

## 2. 验证

- [x] 2.1 `node scripts/test-career-stories.mjs --story us-h-seeker-approve-trial --scenario acc-h-trial-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-career-stories.mjs --story us-h-seeker-approve-trial --scenario acc-h-trial-2` → pass（exit 0）
- [x] 2.3 `node --test lib/trial-approval.test.mjs` → 全绿
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs career-seeker-approve-trial-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml` → OK — 23 story(ies), version 20
- [x] 2.6 `/opt/homebrew/bin/openspec validate career-seeker-approve-trial-evidence --strict` → valid
- [x] 2.7 `biome check`、`node --check`、`git diff --check` 通过

## 3. 诚实边界 / 未做（不改故事状态）

- [x] 3.1 蓝图场景写「由我确认」：本实现要求提案显式带 `seekerApproval: { approved: true, at, by? }`（`by` 若给出必须等于 `seeker`）并核验 `consent.confirmedBy` 同时含 `seeker` 与 `counterparty`；不做真实登录/身份认证/电子签名，拍板记录为本地内容寻址 JSON（`ta-*`）
- [x] 3.2 蓝图场景写「对方发起或要求一次试作」：提案由本地 JSON 输入提供（`--input <file|->`），不接远端承诺登记服务或招聘平台，不联网
- [x] 3.3 蓝图场景写「先重立三件套再继续」：本实现要求给出全量 `reestablished`（不是增量补丁）并经求职者再次拍板；新边界必须 id 变化且不丢弃旧已确认交付物；追加项与交付物条目的自由文本对应关系不做语义匹配，按「新边界确实变化且覆盖旧交付物」判定
- [x] 3.4 边界本体复用 `lib/trial-produce.js` 的 `confirmTrialBoundary`（`tb-*` 内容寻址），拍板记录用 `ta-*` 内容寻址；纯函数 + 本地 JSON，不写用户目录默认账本；故事 `status` 保持 `ready`，不手改 verified（由 Tide gate/verdict 结算）

## Workflow follow-up

- 归档 `career-seeker-approve-trial-evidence` 时按流程把 `specs/career-seeker-approve-trial-evidence/spec.md` 合并进 `openspec/specs/`。
- `product-blueprints/career.yaml` 的 `us-h-seeker-approve-trial` `status` 保持 `ready`，由 Tide gate/verdict 按场景证据结算。
