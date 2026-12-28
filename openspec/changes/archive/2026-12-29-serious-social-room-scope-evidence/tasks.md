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

## 3. 收尾归档（pkt-041）

- [x] 3.1 归档前用 `node scripts/openspec-ensure-purpose.mjs --root . --change serious-social-room-scope-evidence` 给 delta spec 补 `## Purpose`（原状态 missing，避免归档写出占位正文使主规格 strict 必红），并改写为面向 `us-zhiyu-room-scope` 验收契约的简明 Purpose；`openspec validate serious-social-room-scope-evidence --strict` → `Change 'serious-social-room-scope-evidence' is valid`（exit 0）
- [x] 3.2 执行 `openspec archive serious-social-room-scope-evidence --yes --json`：archivedAs=2026-12-29-serious-social-room-scope-evidence、specsUpdated=true、totals added 3 / modified 0 / removed 0 / renamed 0；`.openspec.yaml`、`acceptance.yaml`、`proposal.md`、`tasks.md` 原样移入 `openspec/changes/archive/2026-12-29-serious-social-room-scope-evidence/`，规格增量合并进 `openspec/specs/serious-social-room-scope-evidence/spec.md`；活跃区不再保留该 change（`openspec list` 无此项）
- [x] 3.3 归档后复跑：`node scripts/test-serious-social-stories.mjs --story us-zhiyu-room-scope --scenario acc-zhiyu-scope-1` → `pass us-zhiyu-room-scope.acc-zhiyu-scope-1: 真跑：A/B 独立空间 → B 成员查不到 A 的会话/成员/嵌入席位；退场成员即刻收口`（exit 0）；`node --test scripts/test-zhiyu-room-scope.mjs` → `tests 2 / pass 2 / fail 0`（exit 0）；`openspec validate serious-social-room-scope-evidence --strict`（主规格）→ `Specification 'serious-social-room-scope-evidence' is valid`（exit 0）；`openspec validate --archived` 输出 `✓ change/2026-12-29-serious-social-room-scope-evidence`；`node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-social.yaml` → `OK — 7 story(ies), version 10`；`node scripts/check-product-blueprint.mjs changes --strict` 输出不含 `serious-social-room-scope-evidence` / `us-zhiyu-room-scope`（基线既有违反与本包无关）
- [x] 3.4 归档后 `scripts/check-story-acceptance-decl.mjs serious-social-room-scope-evidence` 只扫活跃区 change 目录，输出 `serious-social-room-scope-evidence: no acceptance.yaml scenarios (ok)`（exit 0）；归档 `acceptance.yaml` 与 HEAD 原件字节一致，声明有效性由归档前 `1 scenario declaration(s) valid` 佐证；`loadInFlightPlans` 归档后不再包含本 change（归档 change 跳过），blueprint 侧 `us-zhiyu-room-scope.links.changes` 仍为 `["serious-social-room-scope-evidence"]` 且 `status: draft`

## 4. 诚实边界 / 未做

- [x] 4.1 不改 `gateway/zhiyu/*`、`gateway/fleet-room-bridge.js` 运行时行为，不改 `product-blueprints/serious-social.yaml` 故事正文、acceptance 文本与 `status: draft`（verified 由 Tide gate/verdict 按场景证据结算，不手改）
- [x] 4.2 本工作树未带 `node_modules`，相关测试通过指向本机共享依赖目录的仅本地、被 `.gitignore` 忽略的 `node_modules` 符号链接运行；该链接不入库、不属于本变更内容
- [x] 4.3 仓库级 `node --test scripts/test-openspec-archive-hygiene.mjs` 仍非全绿：fail 1（并行工作包负责的其他活跃 complete-but-open change 仍列在 offender 输出中），本 change 已不在 offender 列表内（输出不含 `serious-social-room-scope-evidence`），超本包 scope 未改动其他 change
- [x] 4.4 本次收尾对 delta spec 仅做有意的 Purpose 补充（不改变 3 条 Requirement 与 3 条场景文本）；归档 `spec.md` 因此与 HEAD 原件不再逐字节一致，其余 4 个归档文件与 HEAD 原件字节一致

## Workflow follow-up

- 归档时把 `specs/serious-social-room-scope-evidence/spec.md` 合并进 `openspec/specs/serious-social-room-scope-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: draft` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。