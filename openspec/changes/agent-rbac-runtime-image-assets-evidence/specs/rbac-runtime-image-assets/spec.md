# rbac-runtime-image-assets Specification

## Purpose

锁定 `us-rbac-runtime-image-assets`（RBAC 生产发布与运行时镜像内治理资产）的镜像治理资产契约与 Pod 内复检口径：`Dockerfile` / `Dockerfile.facet` runtime 阶段携带 `/app/rbac` 与 `rbac-onboarding` 最小依赖闭包，镜像内可直接复跑 `node scripts/rbac-onboarding.mjs check` 与 `domains`（运行时镜像无 `web/public`，领域来源按 `DOMAINS_CATALOG_FILE` → `web/public` → `web/dist` → `facet/web/public` → `facet/web/dist` 解析）；宿主写路由生成物与 `facet-host` 清单与源码路由保持同步，作为 `us-rbac-runtime-image-assets` 故事的声明与执行证据口径。

## ADDED Requirements

### Requirement: 运行时镜像携带 RBAC 治理资产与最小复检依赖闭包

`Dockerfile` 与 `Dockerfile.facet` 的 runtime 阶段 SHALL 显式 `COPY --from=builder /app/rbac ./rbac`（整目录，不得只拷贝子目录）；runtime 阶段 MUST 同时携带 `scripts/rbac-onboarding.mjs` 的依赖闭包（`scripts/`、`lib/`、`package.json`、`site-plaza/capability-domains.json`）与镜像内领域来源（platform 的 `web/dist/domains.json`、facet 的 `facet/web/dist/domains.json`），且 `rbac/services/*.json`、`rbac/domains.json`、`rbac/onboarding-sources.json` 均可 JSON 解析。

#### Scenario: 镜像契约测试与 runtime 镜像树内 check/domains 实跑

- **GIVEN** 仓库内 `Dockerfile`、`Dockerfile.facet`、`rbac/` 资产与 `test/rbac-image-manifests.test.mjs`
- **WHEN** 运行 `node --test test/rbac-image-manifests.test.mjs`
- **THEN** 7/7 通过：两份 Dockerfile runtime 阶段均 `COPY /app/rbac ./rbac` 且携带最小依赖闭包；按镜像实际布局铺出的临时 runtime 树（platform / facet / 仅 `DOMAINS_CATALOG_FILE` 挂载，均不含 `web/public`）内真跑 `node scripts/rbac-onboarding.mjs domains --json` 与 `check --json` 均 exit 0、`domains=30/30`、`errors=0`、`facet-host` 动作数等于清单、`acp-chat` repo=self 扫描可执行；无内置 domains 且无挂载 env 时诚实 exit 1 并提示候选路径

### Requirement: 宿主写路由生成物与 facet-host 清单同步

`lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json` SHALL 由 `scripts/rbac-host-wire-gen.mjs` 按当前源码路由确定性生成并保持 `--check` 通过；`rbac/services/facet-host.json` 的动作总数 MUST 与生成结果一致（当前 961 动作 = 466 写 + 495 读），宿主未映射写路由 MUST 只剩 `/api/rbac` 控制面 8 条。

#### Scenario: 生成器一致性与宿主清单盘点

- **GIVEN** 当前仓库 `server.js`、`facet/` 路由与生成物 `lib/rbac-host-routes.js`、`rbac/services/facet-host.json`
- **WHEN** 运行 `node scripts/rbac-host-wire-gen.mjs --check && node scripts/rbac-onboarding.mjs check --service facet-host && node scripts/rbac-onboarding.mjs domains`
- **THEN** 输出 `HOST_WIRE_CHECK OK HOST_WIRE actions=961 writes=466 reads=495`、`RBAC_ONBOARDING_CHECK OK services=1 actions=961 errors=0 warnings=1`（唯一 warn 为内部系统未配 scan）、`RBAC_DOMAINS OK domains=30/30 services=22 byStatus={"http-api":18,"mcp-surface":4,"platform-host":6,"no-api":2} errors=0`；`node scripts/rbac-host-inventory.mjs` 输出 `HOST_INVENTORY total=1016 reads=511 writes=505 mappedWrites=497 unmappedWrites=8`（未映射仅 `/api/rbac` 控制面）