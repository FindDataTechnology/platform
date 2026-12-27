# Delta for wire-platform-tenant-isolation

## Purpose

锁定 `us-wp-tenant-isolation`（企业之间互不可见、互不可调）的故事证据口径与两条验收场景判据：A1 用 A 的 key 列目录只见共享业务面 + 自己 cell；A2 用 A 的 key 调 B 的 cell 被 403 拒且不返回 B 数据，作为 `wire-platform-tenant-isolation-evidence` 的声明与执行证据。

## ADDED Requirements

### Requirement: 企业之间目录互不可见（列目录只见共享业务面 + 自己 cell）
客户 key 的组快照 SHALL 为 `["wire-customers", "wire-cust-<customer_id>"]`（`fd-wire`
`cell-manager` 开户授权束派生）；`fd-mcp-registry` SHALL 将该组映射到共享业务面
scope `mcp-business-wire-execute` 与该客户的 per-customer scope `mcp-wire-cell-<cid>`，
后者的 `server_access` MUST 只含自己的 `fd-wire-cell-<cid>`、`ui_permissions.list_service`
MUST 只声明自己的 cell。用 A 的 key 列目录 `GET /api/servers` 时，结果 MUST 只包含共享
业务面与 A 自己的 cell，MUST NOT 出现 B 的 cell 条目或任何 B 侧信息。

#### Scenario: A 的 key 列目录看不到 B 的 cell
- **GIVEN** A（`acme`）、B（`globex`）两家企业各有一个 cell，授权束 scope 文档与
  `group-restricted` 条目均由真实 `CellGrant.grant` 产出
- **WHEN** 用 A 的 key 组快照经真实 `map_cognito_groups_to_scopes` +
  `_derive_user_context` 解析权限，再通过 `registry.main.app` 真实执行
  `GET /api/servers`
- **THEN** A 的 `accessible_servers` / `accessible_services` 只含
  `fd-find-data-business-mcp` 与 `fd-wire-cell-acme`；目录结果路径集合恰为
  `["/fd-find-data-business-mcp", "/fd-wire-cell-acme"]`，响应中不出现
  `fd-wire-cell-globex` 或任何 B 侧标记

### Requirement: 企业之间调用互不可调（A 的 key 调 B 的 cell 被拒且不返回 B 数据）
auth_server `/validate` SHALL 按 `server_access` 精确匹配校验目标 server；用 A 的
`wgk-` 客户 key 调用 B 的 cell 端点 MUST 返回 403 拒绝，且响应 MUST NOT 含 `valid`
或任何 B 的数据；用 A 的 key 调用自己 cell 与共享业务面 MUST 返回 200；反之 B 的 key
调 A 的 cell 同样 MUST 403。

#### Scenario: A 的 key 调 B 的 cell 被 403 拒
- **GIVEN** A 的客户 key 组快照为 `["wire-customers", "wire-cust-acme"]`，B 的 cell
  端点为 `/fd-wire-cell-globex/mcp`，scope 文档由真实 `CellGrant.grant` payload 构造
- **WHEN** 用 A 的 `wgk-` key 经真实 auth_server `/validate`（patch-key 分支 +
  `validate_server_tool_access`）请求 B 的 cell、A 自己的 cell 与共享业务面
- **THEN** 调 B 的 cell 返回 403、响应不含 `valid` 且不含 B 数据标记；调 A 自己的 cell
  与共享业务面均返回 200 且 `valid=true`；反向 B 的 key 调 A 的 cell 也返回 403

### Requirement: 故事场景判据以真实实现执行为证据
`scripts/test-wire-platform-tenant-isolation.mjs` SHALL 真实运行兄弟仓 `fd-wire`
`cell-manager` 的隔离/授权束 pytest 与 `scripts/wire-tenant-isolation-probe.py`
（真实 provision/grant、真实 registry scope 解析与目录路由、真实 auth_server
`/validate`），并核对 onboarding 文档 §1/§4 的隔离与 403 契约；兄弟仓或运行依赖缺失时
MUST 报红（非零退出），不得放绿或改用静态文案断言。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-wire-platform-tenant-isolation.mjs --story us-wp-tenant-isolation --scenario A1` 与 `--scenario A2`
- **THEN** 两条命令均退出 0 并输出 `pass us-wp-tenant-isolation.A1` / `.A2`；任一断言不成立或兄弟仓不可用时带具名 fail 非零退出