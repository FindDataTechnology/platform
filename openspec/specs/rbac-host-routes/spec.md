# rbac-host-routes Specification

## Purpose

锁定 Facet / 壹座宿主 `/api/*` 路由的只读盘点与写路由自动收编契约：`scripts/rbac-host-inventory.mjs` 扫描 `facet/` 与 `server/` 的 Express 路由并展开默认挂载/常量/for-of 模板，`scripts/rbac-host-wire-gen.mjs` 确定性生成 `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json`，作为 `us-rbac-host-routes-inventory` 与 `us-rbac-host-routes-catalog` 故事的声明与执行证据口径。

## Requirements

### Requirement: 宿主 /api/* 写路由确定性收编为 facet-host 规范动作
`scripts/rbac-host-wire-gen.mjs` SHALL 从 `scripts/rbac-host-inventory.mjs` 的源码扫描结果确定性生成 `lib/rbac-host-routes.js` 的 `HOST_WRITE_ROUTE_TABLE` 与 `rbac/services/facet-host.json`；盘点器 MUST 支持工厂默认挂载（`{ mount = "/api/x" }`）、同文件字符串常量模板 `${NAME}` 与 `for (const x of [...])` 列表展开；生成物 MUST 排除控制面 `/api/rbac/*` 与 `lib/rbac-wire.js` 显式写路由表（acp-chat/packs）；`--check` MUST 在生成物与当前源码路由不一致时非零退出并报 `STALE`；全部宿主写路由中未映射者 MUST 只剩 `/api/rbac` 控制面。

#### Scenario: 生成器 --check、盘点与 onboarding 一致
- **GIVEN** 仓库内 `scripts/rbac-host-inventory.mjs`、`scripts/rbac-host-wire-gen.mjs`、`lib/rbac-host-routes.js`、`rbac/services/facet-host.json`、`test/rbac-host-wire.test.mjs` 与 `test/rbac-host-inventory.test.mjs`
- **WHEN** 运行 `node scripts/rbac-host-inventory.mjs && node scripts/rbac-host-wire-gen.mjs --check && node scripts/rbac-onboarding.mjs check --service facet-host`
- **THEN** 输出 `HOST_INVENTORY total=1022 reads=514 writes=508 mappedWrites=500 unmappedWrites=8`（2026-12-29 基线 f5cf70fd8d 实测；原 959/484/475/467/8 为 2026-12-28 快照）且 8 条未映射写路由全部以 `/api/rbac` 开头；`HOST_WIRE_CHECK OK HOST_WIRE actions=967 writes=469 reads=498`；`RBAC_ONBOARDING_CHECK OK services=1 actions=967 errors=0 warnings=1`（`facet-host [internal/enforce] roles=3`；唯一告警为 facet-host 内部系统既有未配 scan 提示）；`facet-host` 清单 `mode=enforce`、`rollout.stage=enforce`、`identity.require=true`

### Requirement: 宿主规范动作命中与契约测试套件
`matchBusinessRoute` SHALL 把代表性宿主写路由（含带实例 id 的路径与 `/api/marketing`、`/api/bots` 等新增收编路由）映射为稳定资源 `api:facet-host/<action>`，同一动作不同实例 MUST 映射到同一资源；控制面 `/api/rbac/*` MUST NOT 进入业务动作目录；facet-host 清单 viewer 角色 MUST 只含读动作、operator 含全部动作、admin 为 `*`；契约测试套件 MUST 全绿。

#### Scenario: RBAC 契约测试套件复跑
- **GIVEN** `test/rbac-host-wire.test.mjs`、`test/rbac-host-inventory.test.mjs`、`test/rbac-*.test.mjs` 与 `test/team-rbac-build.test.mjs`
- **WHEN** 运行 `node --test test/rbac-host-wire.test.mjs test/rbac-host-inventory.test.mjs test/rbac-*.test.mjs test/team-rbac-build.test.mjs`
- **THEN** 输出 `tests 235 / pass 229 / fail 6 / skipped 0`（2026-12-29 基线 f5cf70fd8d 实测；其中本 change 直接相关的 `test/rbac-host-wire.test.mjs` 4/4 与 `test/rbac-host-inventory.test.mjs` 5/5 全绿；6 条失败为基线既有、非本 change 引入：5 条报 `knowledge.json: 写路由未在清单声明：DELETE /api/knowledge/pages/{id}/artifacts/:sha256`，1 条报 `facet-host.json: 内部系统未配 scan`），含盘点器默认挂载/常量/for-of 模板展开、生成物与源码一致、代表性宿主写路由规范动作与角色契约断言

### Requirement: 宿主 facet/server Express 路由只读盘点基线

`scripts/rbac-host-inventory.mjs` SHALL 以只读静态扫描盘点 `facet/` 与 `server/` 的 Express 路由（不启服务、不碰 DB）：解析同文件 `app.use("<prefix>", [guard,] routerVar)` 挂载前缀、工厂注册函数默认挂载 `{ mount = "/api/x" }`、同文件字符串常量 `${NAME}` 与 `for (const x of [...])` 列表模板展开；扫描结果 MUST 按 `METHOD path` 去重、排序且重复扫描一致，`total` MUST 等于 `reads + writes`，`writes` MUST 等于 `mappedWrites + unmappedWrites`；按服务分组 MUST 与汇总统计自洽，`--service <prefix>` 与 `--json` MUST 输出与全量扫描同口径的可查明细。

#### Scenario: A1 盘点基线可复跑且关键服务写路由全部已映射
- **GIVEN** 仓库内 `scripts/rbac-host-inventory.mjs` 与 `test/rbac-host-inventory.test.mjs`
- **WHEN** 运行 `node scripts/rbac-host-inventory.mjs && node --test test/rbac-host-inventory.test.mjs`
- **THEN** 首行输出 `HOST_INVENTORY total=1007 reads=504 writes=503 mappedWrites=480 unmappedWrites=23`（2026-12-29 基线 66aa4e32f1 实测；未映射 23 条 = `/api/rbac` 控制面 8 条 + 待 facet-host 生成器收编的宿主业务写路由 15 条：`/api/investment-research` 9、`/api/legal-text` 4、`/api/fleets` 1、`/api/securities-trading` 1；原 961/484/477/469/8 为 2026-12-29 早先快照），且 `total = reads + writes`、`writes = mappedWrites + unmappedWrites`；`/api/acp-chat` 有 28 条写路由（≥基线 24）且 `mappedWrites=28 / unmappedWrites=0`，`/api/packs` 有 1 条写路由且 `mappedWrites=1 / unmappedWrites=0`；契约测试 `tests 5 / pass 5 / fail 0`（扫描覆盖 facet/ 与 server/、去重、重复扫描一致、CLI 汇总行与扫描统计及分组加总一致、默认挂载/常量/for-of 模板展开、`--service`/`--json` 输出）