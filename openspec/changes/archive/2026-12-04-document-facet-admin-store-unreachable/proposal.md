# Proposal

## Why

`role-system` 规定：用户由**存储的 admin 标志**或 `ADMIN_GROUPS` 组任一判定为管理员时，对**每一个既有 admin-gated API** 都应视为管理员（`openspec/specs/role-system/spec.md`「admin flag composes」需求）。网关侧已经收口：`market` / `vendors` / `vendor-onboarding` 三条路由统一走 `makeIsAdminUser`（含 stored admin）。

但 facet 独立服务**没有**这条语义：`facet/index.js:229/240` 挂载同样三条路由时只传 `adminGroups`，不传 `isAdminUser`；三个模块的 fallback 于是只认组（`gateway/vendors.js:249`、`vendor-onboarding.js:306`、`market.js:244`）。结果是：一个仅在角色存储里带 admin 标志、但不在 `ADMIN_GROUPS=platform` 组里的用户，在 facet 的 vendor / onboarding / market admin 路由上会拿到 403；而同一用户在壹座网关侧是管理员。由于网关把 `/api/vendors`、`/api/market`、`/api/packs` 反代到 facet（`gateway/facet-proxy.js`），这个 403 在壹座浏览器里也会出现。这是与 `role-system` 规格的真实偏离，此前被标为范围外。

本 change 回答的问题是：**facet 进程能否直接读到 stored-admin 标记，从而用同一判定语义？** 结论是不能（取证见下），因此不写代码，只把这个边界记进 backlog，避免以后重复挖。

## 取证：为什么 facet 读不到 stored-admin

stored admin 标志只存在于网关自己写出的角色文档 `roles.json` 里（`gateway/roles.js` 的 in-memory doc；`assignmentFor` 的 db 参数只是把同一份 doc 包一层，不是数据库）。

| 候选读取路径 | 结论 | 证据 |
|---|---|---|
| 直读文件 | 不可达 | 网关写入 `path.join(DATA_ROOT,"roles.json")`（`gateway/index.js:681`），`DATA_ROOT = path.resolve(CELL_DATA_ROOT \|\| "cell-data")`（`:89`），生产 `CELL_DATA_ROOT=/data/cells` → `/data/cells/roles.json`。平台 pod 把 hostPath `/opt/platform` 挂到 `/data`，节点 `cheap-7`。facet pod `FACET_DATA_ROOT=/data/facet`，hostPath `/opt/platform/facet`，节点 `cheap-8`（`fd-infra-deploy/all-services/prod/platform.yaml`、`facet.yaml`）。不同节点、不同 hostPath，facet 的挂载里没有该文件。 |
| 读 DB | 不可达 | 角色指派不是 DB 表；`createRoleStore` 的读模型是进程内 doc，`assignmentFor` 的 `getDeploymentConfig` 直接返回该 doc 的 JSON（`gateway/roles.js`）。facet 无 platform 控制面 DB 访问，且 DB 里也没有这个标志。 |
| 身份转发（壹座内嵌） | 不携带 | `gateway/facet-proxy.js:30` 只转发 `{ email, groups }`；facet 的 `proxyIdentity` 只接受 `email` + `groups`（`facet/identity.js:8-23`）。即使网关解析过 stored admin，该标志也不会随身份到达 facet。 |
| 直连本次 facet 登录 | 不经过网关 | facet 公网域可以自己走 Logto 登录；这条通道上根本没有网关的 role store。且 stored admin 不在 Logto（`role-system` 历史设计记录：业务角色/标志存本地，Logto 无此角色）。 |
| HTTP 问网关 | 不可达 | 网关的 `/api/roles/assignments` 只接受 admin 会话（`gateway/index.js:747-752` 的 `isAdminUser`），没有面向 `FACET_INTERNAL_TOKEN` 的服务门；现有 facet-token 门（credential relay / trial-exec 等）都不返回角色指派。 |

因此 facet 与 stored admin 的**真源之间没有任何已建立的通道**；要支持同一语义，需要新增一条权威通道（例如网关在可信身份通道里附上已解析的 admin 位，或增加服务鉴权的角色读门），那是一个跨两个进程的独立改动，不是 facet 单侧能补的小修。本 change 不做该实现，只记录结论。

## What Changes

- **仅文档/backlog**：把上面的取证与「为何不可达」写入本 proposal 和 `tasks.md`，供后续决定是否开一条修 `role-system` 在 facet 面的一致性的 change。
- **不改任何运行时代码**：`facet/index.js`、`gateway/*`、部署清单均不动；facet 现状（只认组）保持不变。
- **明确后续修复的入口**（不在本 change 实现）：若未来要做，必须同时覆盖 (a) 壹座内嵌通道和 (b) facet 直连登录，且需要一条新的服务到服务角色读通道或共享权威存储；单改 `facet/index.js` 无法满足。

## Impact

- 能力：`role-system`（facet 面的一致性缺口被记录）、`facet-platform`、`vendor-identity`、`vendor-server-onboarding`、`market-revenue-share` 的 admin 判定面（行为不变）。
- 文件：仅新增 `openspec/changes/document-facet-admin-store-unreachable/`。
- 风险：无运行时风险（零代码）。残留风险是：规格与实现的分歧仍在，stored-admin 用户在 facet admin 路由上继续 403；本 change 的作用是让这个已知缺口有据可查，而不是修复它。
- 负例自证：普通用户（无 admin 组、无 stored 标志）在 facet 三条路由上仍 403 —— 本 change 不改判定，行为不变。
