# Tasks

## 1. 故事证据载体

- [x] 1.1 重跑 `node scripts/rbac-host-wire-gen.mjs` 同步 `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json`（+17 条写路由，共 961 动作 = 466 写 + 495 读；`--check` 通过，未映射写路由收敛为 `/api/rbac` 控制面 8 条）
- [x] 1.2 `scripts/rbac-onboarding.mjs` 的 `cmdDomains` 新增 `resolveDomainsSource()`：按 `DOMAINS_CATALOG_FILE` → `web/public/domains.json` → `web/dist/domains.json` → `facet/web/public/domains.json` → `facet/web/dist/domains.json` 解析领域来源，修复 runtime 镜像无 `web/public` 时 Pod 内 `domains` 报错
- [x] 1.3 `test/rbac-image-manifests.test.mjs` 扩展到 7 条：runtime 依赖闭包契约 + platform / facet / `DOMAINS_CATALOG_FILE` 三种 runtime 镜像树内真跑 `check` / `domains`
- [x] 1.4 新增 `openspec/changes/agent-rbac-runtime-image-assets-evidence/acceptance.yaml`，以 `command-succeeds` 把 `us-rbac-runtime-image-assets.A1` 绑定到 `node --test test/rbac-image-manifests.test.mjs && node scripts/rbac-host-wire-gen.mjs --check && node scripts/rbac-onboarding.mjs check --service facet-host && node scripts/rbac-onboarding.mjs domains`
- [x] 1.5 新增 `specs/rbac-runtime-image-assets/spec.md` 规格增量并同步 `openspec/specs/rbac-runtime-image-assets/spec.md`
- [x] 1.6 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-runtime-image-assets` 登记 `links.changes: [agent-rbac-runtime-image-assets-evidence]`（`status: ready` 保持不改），A1 `then` 镜像契约测试计数同步为 7 pass，version 54 → 55，追加 history v55
- [x] 1.7 补全 `docs/tide/sprints/sprint-20261229-032154/pkt-108-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node --test test/rbac-image-manifests.test.mjs` → `tests 7 / pass 7 / fail 0`
- [x] 2.2 `node scripts/rbac-host-wire-gen.mjs --check && node scripts/rbac-onboarding.mjs check --service facet-host && node scripts/rbac-onboarding.mjs domains` 全部 exit 0
- [x] 2.3 `node --test test/rbac-host-wire.test.mjs test/rbac-host-inventory.test.mjs test/rbac-image-manifests.test.mjs` 全绿
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs agent-rbac-runtime-image-assets-evidence` → 1 scenario declaration valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-runtime-image-assets-evidence --strict` 与 `git diff --check` 全部通过
- [x] 2.6 生产只读复检（2026-12-29）：四 Deployment 1/1 就绪；facet `/api/health` 200、platform `/healthz` 200；双端 `/api/rbac/catalog` 与 `/api/rbac/settings` 401；Pod 内 `check --service facet-host` OK，`domains` 修复前 FAILED（缺 `web/public/domains.json`，随下一次镜像快照生效）

## Workflow follow-up

- 归档时把 `specs/rbac-runtime-image-assets/spec.md` 合并进 `openspec/specs/rbac-runtime-image-assets/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- 下一次公开快照发布后，在 Pod 内复跑 `node scripts/rbac-onboarding.mjs check --service facet-host && node scripts/rbac-onboarding.mjs domains`，确认 runtime 镜像内 `domains` 由 FAILED 转 OK。
- 后续新增宿主路由后重跑 `node scripts/rbac-host-wire-gen.mjs` 并提交两份生成物，保持 `--check` 绿。