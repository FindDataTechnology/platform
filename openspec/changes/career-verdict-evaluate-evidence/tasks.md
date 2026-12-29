# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/verdict-evaluate.js`（纯函数内核：`evaluateCommitment` 按冻结判据逐条求值产出三态裁决、`evaluateAndRegister` 复用 `commitment-ledger` 的 `registerVerdict` 登记 `v-*`；触发校验 `deadline` / `declared-done`；非执行者视角 `EVALUATOR_IS_EXECUTOR`；执行者自评剔除 `excludedEvidence`；`dataUnreadable` → undecidable + 缺失清单点名；冻结判据不打折）
- [x] 1.2 新增 `scripts/verdict-evaluate.mjs`（CLI：`evaluate`，`--ledger` / `--commitment` / `--input` / `--now` / `--trigger` / `--verdict-by` / `--executor` / `--declared-by` / `--expires-at` / `--register` / `--out` / `--json`；读 `observations[].dataFile` 失败标 `dataUnreadable`；退出码 0=求值完成 1=拒绝求值 2=用法或 IO 错误）
- [x] 1.3 新增 `lib/verdict-evaluate.test.mjs`（9 条单测 + CLI 端到端：三态与证据引用、自评剔除、声明完成触发、未到期拒绝、执行者即裁决者拒绝、数据读不到 undecidable、冻结判据 vs v2、`--register` 幂等）
- [x] 1.4 在 `scripts/test-career-stories.mjs` 新增 `us-a-verdict-evaluate.acc-a-verdict-1` / `acc-a-verdict-2` 两条真跑 CLI 场景判据（临时目录、不联网、不写用户账本）
- [x] 1.5 新增 `openspec/changes/career-verdict-evaluate-evidence/acceptance.yaml` 与 `specs/career-verdict-evaluate-evidence/spec.md`，以 `command-succeeds` 声明覆盖 `acc-a-verdict-1` / `acc-a-verdict-2`
- [x] 1.6 在 `product-blueprints/career.yaml` 为 `us-a-verdict-evaluate` 登记 `links.changes: [career-verdict-evaluate-evidence]`，蓝图 version 20→21、updated 2026-12-29 并追加 history v21（故事正文、两条验收场景与 `status: ready` 不变）

## 2. 验证

- [x] 2.1 `node scripts/test-career-stories.mjs --story us-a-verdict-evaluate --scenario acc-a-verdict-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-career-stories.mjs --story us-a-verdict-evaluate --scenario acc-a-verdict-2` → pass（exit 0）
- [x] 2.3 `node --test lib/verdict-evaluate.test.mjs` → tests 9 / pass 9 / fail 0
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs career-verdict-evaluate-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml` → OK — 23 story(ies), version 21
- [x] 2.6 `openspec validate career-verdict-evaluate-evidence --strict` → valid
- [x] 2.7 `node --check`、`git diff --check` 通过

## 3. 诚实边界 / 未做（不改故事状态）

- [x] 3.1 蓝图场景写「承诺到期或候选方声明完成」：显式 `trigger=deadline`（要求 `now >= deadline`）或 `trigger=declared-done` + `declaredBy`；不接远端承诺登记服务、不联网
- [x] 3.2 蓝图场景写「按冻结判据逐条求值」：取承诺登记时的 `commitment.criteria` / `commitment.criteriaVersion` 冻结清单，账本后来升版到 v2 不改写老承诺求值口径；判据 kind 不做语义自动判定，观测数据由 `observations[].outcome` / `dataFile` 提供
- [x] 3.3 蓝图场景写「执行者自评不计入」：按证据来源（`by === executor` / `source=self-assessment` / `kind=self-report` / `selfAssessment=true`）剔除到 `excludedEvidence`，剔除后无独立证据 → undecidable + `criterion:<名>:independent-evidence`；不判断证据内容语义真伪
- [x] 3.4 蓝图场景写「所需数据读不到 → undecidable（不是 fail 不是 pass），缺失清单点名缺什么」：`dataFile` 读不到/解析失败标 `dataUnreadable`，`missing` 含 `criterion:<名>:data-unreadable(<路径>): <错误>`；observation 缺失 → `criterion:<名>:observation-missing`
- [x] 3.5 裁决有效期 `expiresAt` 默认 `now + 30d`（可由输入覆盖），承诺到期后才求值时裁决不因沿用旧 deadline 立刻过期；入账后由既有 `stale-scan` 标陈旧
- [x] 3.6 不改 `lib/commitment-ledger.js` schema、不改 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`；故事 `status` 保持 `ready`，不手改 verified

## Workflow follow-up

- 归档 `career-verdict-evaluate-evidence` 时按流程把 `specs/career-verdict-evaluate-evidence/spec.md` 合并进 `openspec/specs/`。
- `product-blueprints/career.yaml` 的 `us-a-verdict-evaluate` `status` 保持 `ready`，由 Tide gate/verdict 按场景证据结算。