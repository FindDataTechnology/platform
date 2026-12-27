---
lane: fix
stories:
  - us-wp-tenant-isolation
---

# Change: wire-platform-tenant-isolation-evidence

## Why

`us-wp-tenant-isolation`（企业之间互不可见、互不可调）的实现已经落地在兄弟仓：
`fd-wire` 的 `cell-manager` 在开户授权束里给每家客户铸独立的
`mcp-wire-cell-<cid>` scope（`server_access` 只放行自己的 `fd-wire-cell-<cid>`、
`ui_permissions.list_service` 只声明自己的 cell）并以 `group-restricted` +
`wire-cust-<cid>` 可见组注册条目；`fd-mcp-registry` 的 scope 解析、目录
`GET /api/servers` 过滤与 auth_server `/validate`（`server_access` 精确匹配）
据此实现「A 的 key 只看到共享业务面 + 自己 cell，调别家 cell 被 403 拒」。
但本仓蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，
Goal Loop 因而持续把它列为 story gap，场景证据链无法闭合。

本 change 只补故事证据载体与可复跑场景判据，不改已经生效的兄弟仓实现，不改故事
正文与 ready 状态（不把故事标成 verified）。

## Stories

- `us-wp-tenant-isolation` — 企业之间互不可见、互不可调（A1 列目录只见共享业务面 + 自己 cell；A2 用 A 的 key 调 B 的 cell 被拒、不返回 B 数据）。

## What Changes

- 在 `product-blueprints/wire-platform.yaml` 的 `us-wp-tenant-isolation` 故事上登记
  `links.changes: [wire-platform-tenant-isolation-evidence]`，并追加蓝图 history v5。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 把两条验收场景 `A1` / `A2`
  绑定到可复跑探针。
- 新增 `scripts/test-wire-platform-tenant-isolation.mjs` + `scripts/wire-tenant-isolation-probe.py`：
  - 真实运行兄弟仓 `fd-wire/cell-manager` 的隔离/授权束 pytest 7 例；
  - 真实调用 `CellManager.provision` 建 A/`acme`、B/`globex` 两个 cell，并用真实
    `CellGrant.grant` + `HttpRegistryClient` 构造授权束 payload，断言 A/B 的 scope
    `server_access` / `group_mappings` / `ui_permissions` 与 `group-restricted`
    可见组只指向自己那一个 cell；
  - A1：把捕获的 scope 文档 + 共享业务面 scope `mcp-business-wire-execute` 灌入内存
    scope 仓库，真实走 `map_cognito_groups_to_scopes` + `_derive_user_context` 解析 A
    的 key 组，再经 `registry.main.app` 真实 `GET /api/servers`（`ServerService`
    的权限过滤）断言结果只含共享业务面 + A 的 cell，B 的 cell 及其标记不出现在响应里；
  - A2：用真实 `wgk-` patch-key 走 `auth_server` `/validate`（patch-key 分支 +
    `validate_server_tool_access`）请求 B 的 cell 端点，断言 403 且无 `valid`/B 数据，
    自己 cell 与共享业务面 200；并验证反向 B→A 同样 403。
- 新增 `specs/wire-platform-tenant-isolation/spec.md` 规格增量，锁住租户隔离口径与
  场景判据。

## Non-goals

- 不改兄弟仓 `fd-wire` 的 `cell-manager` 与 `fd-mcp-registry` 的 auth_server /
  registry 实现；
- 不改 `product-blueprints/wire-platform.yaml` 的既有故事正文与 ready 状态；
- 不在本仓重复实现 cell 生命周期、scope 解析或网关鉴权。

## Impact

- 文档：`product-blueprints/wire-platform.yaml`、
  `openspec/changes/wire-platform-tenant-isolation-evidence/*`。
- 测试：`scripts/test-wire-platform-tenant-isolation.mjs`、
  `scripts/wire-tenant-isolation-probe.py`（依赖兄弟仓检出或 `FD_WIRE_ROOT` /
  `FD_REGISTRY_ROOT`；兄弟仓/运行依赖缺失时探针报红而非放绿）。