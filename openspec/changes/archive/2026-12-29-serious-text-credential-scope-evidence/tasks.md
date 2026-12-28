# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/serious-text.yaml` 为 `us-st-credential-scope` 登记 `links.changes: [serious-text-credential-scope-evidence]`，蓝图 version 11→12 并追加 history v12（故事正文与 `status: draft` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-serious-text-stories.mjs --story us-st-credential-scope --scenario acc-st-cs-1|2`，声明覆盖 `us-st-credential-scope.acc-st-cs-1` / `us-st-credential-scope.acc-st-cs-2`
- [x] 1.3 新增 `specs/serious-text-credential-scope-evidence/spec.md` 规格增量（Purpose + 3 条 ADDED Requirement），锁住三面独立凭据与吊销 agent 面后即时 401 且网页/预设面不受影响、复用已吊销凭据被拒且拒绝事件可查（谁在何时用了吊销凭据）、可复跑探针证据口径
- [x] 1.4 核验既有探针 `scripts/test-serious-text-stories.mjs` 的 `us-st-credential-scope.acc-st-cs-1|2` 直接调用真实实现 `lib/legal-text-credential-scope.js` 并逐条断言三面独立凭据/吊销即时 401/web 与 preset 不受影响、复用已吊销凭据 401 且拒绝事件记录 actor/at/credential_id/face/revoked_at、不落 token 明文

## 2. 验证

- [x] 2.1 `node scripts/test-serious-text-stories.mjs --story us-st-credential-scope --scenario acc-st-cs-1` → `pass us-st-credential-scope.acc-st-cs-1: 三面独立凭据；吊销 agent 面凭据后 agent 调用立刻 401（凭据已吊销），web/preset 面仍 200`（exit 0）
- [x] 2.2 `node scripts/test-serious-text-stories.mjs --story us-st-credential-scope --scenario acc-st-cs-2` → `pass us-st-credential-scope.acc-st-cs-2: 复用已吊销凭据被 401 拒绝（CREDENTIAL_REVOKED），拒绝事件可查：agent-runner@host-a 于 2026-12-28T11:06:00.000Z 使用 cred_agent_001`（exit 0）
- [x] 2.3 `node --test lib/legal-text-credential-scope.test.js` → `tests 10 / pass 10 / fail 0`
- [x] 2.4 `node --test server/routes/legal-text.test.js` → `tests 41 / pass 41 / fail 0`（含 4 条凭据测试与真实 loopback HTTP 全流程：吊销 agent 凭据后检索 401、网页/预设面仍 200、拒绝事件可查）
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs serious-text-credential-scope-evidence` → `serious-text-credential-scope-evidence: 2 scenario declaration(s) valid`
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-text.yaml` → `OK — 17 story(ies), version 12` / `✔ strict 通过`；`openspec validate serious-text-credential-scope-evidence --strict` → `Change 'serious-text-credential-scope-evidence' is valid`；`node scripts/openspec-ensure-purpose.mjs --root . --change serious-text-credential-scope-evidence` → 已在 delta spec 带 Purpose
- [x] 2.7 `node --test lib/story-evidence-decl.test.js` → `tests 8 / pass 8 / fail 0`；`node scripts/unit-shard.mjs --list-runnable | grep legal-text-credential-scope` → `lib/legal-text-credential-scope.test.js` 被单元分片收集
- [x] 2.8 `node --input-type=module -e 'import { scanRepoGaps } from "./lib/goal-loop-scanner.js"; …'` → `usStCredentialScopeListedAsGap=false`（serious-text 蓝图剩余 5 条其他故事缺口，目标故事不再列入）；`git diff --check` 无输出

## Workflow follow-up

- 归档时把 `specs/serious-text-credential-scope-evidence/spec.md` 合并进 `openspec/specs/serious-text-credential-scope-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: draft` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。