---
lane: fix
stories:
  - us-rbac-runtime-image-assets
---

# Change: agent-rbac-runtime-image-assets-evidence

## Why

`us-rbac-runtime-image-assets` 的主体实现已经落地在基线：`Dockerfile` 与 `Dockerfile.facet` 的 runtime 阶段都显式 `COPY --from=builder /app/rbac ./rbac`，`test/rbac-image-manifests.test.mjs` 锁定两份 Dockerfile 的 COPY 契约与 `rbac/` 资产可解析，生产 `platform/facet/agent-runner-c/agent-runner-serving` 已滚动并保持就绪。

但故事没有 `links.changes` 与承载 change 的 `acceptance.yaml`，实时缺口扫描仍把它列为 story gap；同时 2026-12-29 复检抓到两个真实缺口：

1. **宿主路由生成物漂移**：`node scripts/rbac-host-wire-gen.mjs --check` 报 `STALE lib/rbac-host-routes.js` 与 `STALE rbac/services/facet-host.json`——本 sprint 新增的 `/api/investment-research/alert-subscriptions*`、`/api/investment-research/caliber-diff`、`/api/investment-research/dashboard/*`、`/api/investment-research/readonly-guard/*`、`/api/investment-research/series-registry/register`、`/api/legal-text/saved-searches*`、`/api/fleets/{id}/usage-iterations/run`、`/api/securities-trading/quant/tools/{toolName}` 等 17 条写路由（及对应读路由）未进 `facet-host` 规范动作表，宿主 `rbacMiddleware` 会回退带实例 id 的 raw path，盘点显示 25 条未映射写路由而非仅 `/api/rbac` 控制面 8 条。
2. **Pod 内领域登记复检失败**：生产 Pod 内 `node scripts/rbac-onboarding.mjs check --service facet-host` 通过，但 `node scripts/rbac-onboarding.mjs domains` 报 `RBAC_DOMAINS FAILED ... ERROR 领域来源文件不存在：web/public/domains.json`——runtime 镜像只带 `web/dist/domains.json`（platform）或 `facet/web/dist/domains.json`（facet）以及 `site-plaza/capability-domains.json`，不携带 `web/public/`；生产 Pod 实际通过 ConfigMap 注入了 `DOMAINS_CATALOG_FILE=/etc/domains-catalog/domains.json`，脚本此前不读该入口，因此「运维可在 Pod 内复检服务清单与领域登记」只完成了一半。

本 change 只做最小必要修复与验收收口：按确定性生成器重生成宿主路由与 `facet-host` 清单、让 `domains` 子命令按运行时镜像顺序解析领域来源（`DOMAINS_CATALOG_FILE` → `web/public` → `web/dist` → `facet/web/public` → `facet/web/dist`）、补齐镜像契约测试与 story-evidence change，不手改故事 `status`，不重新发布生产。

## Stories

- `us-rbac-runtime-image-assets` — RBAC 生产发布与运行时镜像内治理资产（r-owner / r-builder / r-operator）。

## What Changes

1. 重跑确定性生成器 `node scripts/rbac-host-wire-gen.mjs`：
   - `lib/rbac-host-routes.js` 补入 17 条宿主写路由（`investment-research` 11 条、`legal-text` 4 条、`fleets` 1 条、`securities-trading` 1 条）；
   - `rbac/services/facet-host.json` 由 926 动作（449 写 + 477 读）同步为 **961 动作（466 写 + 495 读）**（生成器同时收编新增读路由）；
   - `node scripts/rbac-host-wire-gen.mjs --check` 恢复 `HOST_WIRE_CHECK OK HOST_WIRE actions=961 writes=466 reads=495`；`node scripts/rbac-host-inventory.mjs` 从 `total=1016 reads=511 writes=505 mappedWrites=480 unmappedWrites=25` 收敛为 `mappedWrites=497 unmappedWrites=8`，未映射仅剩 `/api/rbac` 控制面 8 条。
2. `scripts/rbac-onboarding.mjs` 的 `cmdDomains` 新增 `resolveDomainsSource()`：按 `DOMAINS_CATALOG_FILE` 环境变量（生产 Pod 挂载 `/etc/domains-catalog/domains.json`）→ `web/public/domains.json` → `web/dist/domains.json` → `facet/web/public/domains.json` → `facet/web/dist/domains.json` 顺序取第一个存在且 `domains` 为数组的 JSON；坏候选跳过继续回退（与 `lib/domains-catalog.js` 同一语义）；`site-plaza/capability-domains.json` 仍必检。仓库本地（`web/public` 存在）输出保持 `RBAC_DOMAINS OK domains=30/30 services=22 errors=0`；生产 Pod 内不再因缺 `web/public` 报错。
3. `test/rbac-image-manifests.test.mjs` 从 3 条扩展到 **7 条**：
   - 保留 runtime COPY `/app/rbac` 两条与资产自包含一条；
   - 新增 runtime 阶段最小依赖闭包契约（`scripts`、`lib`、`package.json`、`site-plaza/capability-domains.json`、platform `web/dist` / facet 整目录 `facet` 与 builder 强制 copy `facet/web/dist/domains.json`）；
   - 新增 3 条真实子进程测试：按 Dockerfile 实际携带文件铺出临时 runtime 镜像树（不含 `web/public`），分别在 platform 布局、facet 布局、仅 `DOMAINS_CATALOG_FILE` 挂载布局下真跑 `node scripts/rbac-onboarding.mjs domains --json` 与 `check --json`，断言 exit 0、domains 30/30、errors 0、`facet-host` 动作数等于清单、`acp-chat` repo=self 扫描可执行；挂载布局下无 env 时诚实 exit 1 并提示候选。
4. 新增 `openspec/changes/agent-rbac-runtime-image-assets-evidence/*`（proposal / acceptance / tasks / spec delta）并同步 `openspec/specs/rbac-runtime-image-assets/spec.md`：`acceptance.yaml` 用 `command-succeeds` 把 `us-rbac-runtime-image-assets.A1` 绑定到自包含判据 `node --test test/rbac-image-manifests.test.mjs && node scripts/rbac-host-wire-gen.mjs --check && node scripts/rbac-onboarding.mjs check --service facet-host && node scripts/rbac-onboarding.mjs domains`。
5. `product-blueprints/agent-rbac.yaml`：为 `us-rbac-runtime-image-assets` 登记 `links.changes: [agent-rbac-runtime-image-assets-evidence]`（`status: ready` 保持不变），A1 `then` 的镜像契约测试数从旧快照 `2 pass` 同步为当前 `7 pass` 并注明含 runtime 镜像树内 check/domains 实跑；蓝图 `version: 54 → 55`，追加 `history` v55。

## 判据口径

- `node --test test/rbac-image-manifests.test.mjs` → `tests 7 / pass 7 / fail 0 / skipped 0`（含 platform / facet / DOMAINS_CATALOG_FILE 三种 runtime 镜像树内真跑 `rbac-onboarding check/domains`）。
- `node scripts/rbac-host-wire-gen.mjs --check` → `HOST_WIRE_CHECK OK HOST_WIRE actions=961 writes=466 reads=495`；`node scripts/rbac-host-inventory.mjs` → `HOST_INVENTORY total=1016 reads=511 writes=505 mappedWrites=497 unmappedWrites=8`（未映射仅 `/api/rbac` 控制面）。
- `node scripts/rbac-onboarding.mjs check --service facet-host` → `RBAC_ONBOARDING_CHECK OK services=1 actions=961 errors=0 warnings=1`（`facet-host [internal/enforce] actions=961 roles=3 scan=off`，唯一 warn 既有的「内部系统未配 scan」）。
- `node scripts/rbac-onboarding.mjs domains` → `RBAC_DOMAINS OK domains=30/30 services=22 byStatus={"http-api":18,"mcp-surface":4,"platform-host":6,"no-api":2} errors=0`（修复前生产 Pod 内该命令报 `领域来源文件不存在：web/public/domains.json`，因镜像不带 `web/public`；挂载/镜像内置候选修复后同口径通过）。
- 生产实测（2026-12-29，只读复检）：`kubectl --context cheap -n fd-prod get deploy platform facet agent-runner-c agent-runner-serving` 四者均 `1/1` 就绪；`https://facet.finddatatech.cloud/api/health` 200、`/api/rbac/settings` 401、`/api/rbac/catalog` 401；`https://platform.finddatatech.cloud/healthz` 200、`/api/rbac/settings` 401、`/api/rbac/catalog` 401；生产 Pod 内 `/app/rbac` 存在 `domains.json`、`onboarding-sources.json`、`services`（22 份），`check --service facet-host` OK（facet actions=924 / platform actions=912，为当前线上镜像口径），`domains` 修复前 FAILED（见上）。本次修复随下一次镜像快照生效后 Pod 内 `domains` 复检转绿；当前线上镜像尚未包含本修复。

## Non-goals

- 不改 `product-blueprints/agent-rbac.yaml` 的故事 `status`（保持 `ready`，verified 由 Tide gate/verdict 按证据判定）；
- 不改历史归档 change，不在本轮重新发布生产/出新镜像；
- 不改 `scripts/rbac-host-wire-gen.mjs` 的生成规则、动作命名或 `lib/rbac-wire.js` 的显式映射表；
- 不改 `server.js`、`facet/` 的业务路由（本轮不触碰上次落地冲突文件名 `server.js`，`lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json` 仅在当前 main 基线上由生成器确定性重写）。

## Impact

- 生成物：`lib/rbac-host-routes.js`、`rbac/services/facet-host.json`（由生成器重写）。
- 脚本：`scripts/rbac-onboarding.mjs`（`domains` 领域来源候选解析）。
- 测试：`test/rbac-image-manifests.test.mjs`（+4 条，共 7 条）。
- 文档/规格：`openspec/changes/agent-rbac-runtime-image-assets-evidence/*`、`openspec/specs/rbac-runtime-image-assets/spec.md`、`product-blueprints/agent-rbac.yaml`（links + A1 实测快照 + version 55 + history v55）、`docs/tide/sprints/sprint-20261229-032154/pkt-108-change-summary/instance.json`。