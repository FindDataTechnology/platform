# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/recruiter-commitment.js`（纯函数内核：`editDraftItem` 逐条编辑 deliver/refuse、`reviewDraft` 审定 counterCase/期限/在险额、`issueCommitment` 立契入 commitment-ledger `cm-*`、`amendCommitment` 发出后改判据拒绝并提示「想换判据 = 重新立一份承诺」、`restateCommitment` 重立新承诺且老承诺原判据与裁决留存、`commitmentSnapshot` 读面快照）
- [x] 1.2 新增 `scripts/recruiter-commitment.mjs`（CLI：`edit` / `review` / `issue` / `amend` / `restate`，原子写、`--json`，默认账本 `~/.career/commitment-ledger.json` 可覆写）
- [x] 1.3 新增 `lib/recruiter-commitment.test.mjs`（8 条单测 + CLI 端到端）
- [x] 1.4 在 `scripts/test-career-stories.mjs` 新增 `us-h-recruiter-write-commitment.acc-h-commit-1` / `acc-h-commit-2` 两条真跑 CLI 场景判据（临时目录、不联网、不写用户账本）
- [x] 1.5 新增 `openspec/changes/career-recruiter-write-commitment-evidence/acceptance.yaml` 与 `specs/career-recruiter-write-commitment-evidence/spec.md`，以 `command-succeeds` 声明覆盖 `acc-h-commit-1` / `acc-h-commit-2`
- [x] 1.6 在 `product-blueprints/career.yaml` 为 `us-h-recruiter-write-commitment` 登记 `links.changes: [career-recruiter-write-commitment-evidence]`，蓝图 version 18→19、updated 2026-12-29 并追加 history v19（故事正文、两条验收场景与 `status: ready` 不变）

## 2. 验证

- [x] 2.1 `node scripts/test-career-stories.mjs --story us-h-recruiter-write-commitment --scenario acc-h-commit-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-career-stories.mjs --story us-h-recruiter-write-commitment --scenario acc-h-commit-2` → pass（exit 0）
- [x] 2.3 `node --test lib/recruiter-commitment.test.mjs` → tests 8 / pass 8 / fail 0
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs career-recruiter-write-commitment-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml` → OK — 23 story(ies), version 19
- [x] 2.6 `openspec validate career-recruiter-write-commitment-evidence --strict` → valid
- [x] 2.7 `biome check`、`node --check`、`git diff --check` 通过

## 3. 诚实边界 / 未做（不改故事状态）

- [x] 3.1 蓝图场景写「deliver/refuse 正反两面逐条可编辑」：以本地 JSON 草案 + CLI `edit` 按条 `set/add/remove` 承载，每次只改指定一条，不做前端表单（边界登记：`editDraftItem` / CLI `edit`；单测与 `acc-h-commit-1` 探针覆盖）
- [x] 3.2 蓝图场景写「每条判据带 counterCase（写不出的被拒）」：在招聘方立契入口层强制全部判据带非空 `counterCase`；底层 `commitment-ledger/v1` schema 与判据升版/陈旧扫描能力未改动；只校验非空文本、不判断语义质量（边界登记：`reviewDraft` / `issueCommitment`；单测与探针覆盖）
- [x] 3.3 蓝图场景写「期限与在险额必填」：`deadline` 合法时间归一 ISO、`atRisk` 为 >= 0 数字（允许 0，与 commitment-ledger 既有口径一致）；不接支付/托管（边界登记：`reviewDraft`；单测与探针覆盖）
- [x] 3.4 蓝图场景写「承诺发出后想改判据 → 拒绝并提示『想换判据 = 重新立一份承诺』」：`amend` 对已入账承诺的任何条款修改一律拒绝且不写账本；换判据走 `restate` 新立 `cm-*`（边界登记：`amendCommitment` / `restateCommitment`；单测与 `acc-h-commit-2` 探针覆盖）
- [x] 3.5 「老承诺带原判据与裁决留存」：账本文件零改动 + `commitment-ledger read` 读面核对；不新增独立归档文件、不改 `commitment-ledger/v1` schema（边界登记：`commitmentSnapshot` 与探针读面核对）
- [x] 3.6 故事 `status` 保持 `ready`，不手改为 verified；是否升 verified / 归档留给 Tide gate/verdict 与流程门（已核对 `product-blueprints/career.yaml` 的 `us-h-recruiter-write-commitment.status: ready`，本包未改故事状态）

## Workflow follow-up

- 归档 `career-recruiter-write-commitment-evidence` 时按流程把 `specs/career-recruiter-write-commitment-evidence/spec.md` 合并进 `openspec/specs/`。
- `product-blueprints/career.yaml` 的 `us-h-recruiter-write-commitment` `status` 保持 `ready`，由 Tide gate/verdict 按场景证据结算。