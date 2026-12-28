# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/serious-social.yaml` 为 `us-zhiyu-room-scope` 登记 `links.changes: [serious-social-room-scope-evidence]`，蓝图 version 9→10、updated 2026-12-29 并追加 history v10（故事正文、acceptance 文本与 `status: draft` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-serious-social-stories.mjs --story us-zhiyu-room-scope --scenario acc-zhiyu-scope-1`，声明覆盖 `us-zhiyu-room-scope.acc-zhiyu-scope-1`
- [x] 1.3 新增 `specs/serious-social-room-scope-evidence/spec.md` 规格增量，锁住跨空间读面/写面互不可见、作用域只认 ACTIVE 席位与可复跑探针口径
- [x] 1.4 核验既有探针 `scripts/test-serious-social-stories.mjs` 的 `us-zhiyu-room-scope.acc-zhiyu-scope-1` 锚定 `gateway/zhiyu/store.js` / `gateway/zhiyu/index.js` / `gateway/fleet-room-bridge.js` / `gateway/zhiyu/capture-ingest.js` / `gateway/zhiyu/meeting-agent-routes.js` 的真实收口并真跑 `scripts/test-zhiyu-room-scope.mjs`（不读静态文案、不伪造回执）
- [x] 1.5 核验既有测试 `scripts/test-zhiyu-room-scope.mjs` 走真实 `registerZhiyuRoutes` + `registerFleetRoomBridge` + `createCaptureIngestHandler` 的 loopback HTTP 路径，覆盖 A/B 独立空间互不可见（读面/写面/topics/notifications/metrics 双向）与退场/被移除成员/会议机器面收口

## 2. 验证

- [x] 2.1 `node scripts/test-serious-social-stories.mjs --story us-zhiyu-room-scope --scenario acc-zhiyu-scope-1` → `pass us-zhiyu-room-scope.acc-zhiyu-scope-1: 真跑：A/B 独立空间 → B 成员查不到 A 的会话/成员/嵌入席位；退场成员即刻收口`（exit 0）
- [x] 2.2 `node --test scripts/test-zhiyu-room-scope.mjs` → `tests 2 / pass 2 / fail 0`（含 `acc-zhiyu-scope-1` 与退场/被移除成员收口）
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs serious-social-room-scope-evidence` → `serious-social-room-scope-evidence: 1 scenario declaration(s) valid`
- [x] 2.4 `node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-social.yaml` → `product-blueprints/serious-social.yaml: OK — 7 story(ies), version 10`，strict 通过
- [x] 2.5 `openspec validate serious-social-room-scope-evidence --strict` → `Change 'serious-social-room-scope-evidence' is valid`
- [x] 2.6 story-gap-scan：story 侧 `links.changes = ["serious-social-room-scope-evidence"]`，`loadInFlightPlans` 中已被 `serious-social-room-scope-evidence` 认领
- [x] 2.7 `node scripts/check-product-blueprint.mjs changes --strict` → 仍 10 处违反（全部为基线既有、与本次改动无关）；输出中不含 `serious-social-room-scope-evidence` / `us-zhiyu-room-scope`
- [x] 2.8 `git diff --check` 无输出（exit 0）

## Workflow follow-up

- 归档时把 `specs/serious-social-room-scope-evidence/spec.md` 合并进 `openspec/specs/serious-social-room-scope-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: draft` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。