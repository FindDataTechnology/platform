# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-external-proxy` 登记 `links.changes: [agent-rbac-external-proxy-evidence]`（status 保持 ready），蓝图 version 64→65 并追加 history v65
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 覆盖 A1–A4 四条场景，判据命令为 `node --test test/rbac-external-proxy-story.test.mjs && node scripts/test-rbac-external-proxy.mjs --story us-rbac-external-proxy --scenario <A1|A2|A3|A4>`
- [x] 1.3 新增 `specs/agent-rbac-external-proxy/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-external-proxy/spec.md`
- [x] 1.4 新增真子进程验收探针 `scripts/test-rbac-external-proxy.mjs`（真起 `node scripts/rbac-proxy.mjs` CLI 子进程 + 真 `registerRbacRoutes` loopback + 桩上游 + 真签名凭证，逐场景复跑 A1–A4）
- [x] 1.5 补全 `docs/tide/sprints/sprint-1798513213040/pkt-032-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 复跑 `node --test test/rbac-external-proxy-story.test.mjs` → tests 4 / pass 4 / fail 0
- [x] 2.2 复跑 `node scripts/test-rbac-external-proxy.mjs --all` → `PASS us-rbac-external-proxy A1|A2|A3|A4`，末行 `RBAC_EXTERNAL_PROXY pass`
- [x] 2.3 复跑逐场景 `--story us-rbac-external-proxy --scenario A1|A2|A3|A4`
- [x] 2.4 复跑相关回归 `node --test test/rbac-business-proxy.test.mjs test/rbac-authorize-identity.test.mjs test/rbac-business-api.test.mjs`
- [x] 2.5 通过 `node scripts/check-story-acceptance-decl.mjs agent-rbac-external-proxy-evidence`
- [x] 2.6 通过 `node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`
- [x] 2.7 通过 `openspec validate agent-rbac-external-proxy-evidence --strict`
- [x] 2.8 通过 `node_modules/.bin/biome check scripts/test-rbac-external-proxy.mjs` 与 `git diff --check`

## Workflow follow-up

- 归档时同步合并 `specs/agent-rbac-external-proxy/spec.md` 到 `openspec/specs/agent-rbac-external-proxy/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态（蓝图 status 保持 ready，不手改 verified）。
- 真实上游 / 数据库级验收（`scripts/rbac-erp-acceptance.mjs`）属既有权衡证据；本故事判据为自包含的端到端测试 + 真 CLI 子进程探针。