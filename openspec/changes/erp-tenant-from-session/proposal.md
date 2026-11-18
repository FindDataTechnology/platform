## Why

ERP 的租户是**部署级常量**：`erp-proxy.js:243` 的 `tenantId: env.ERP_TENANT_ID || "acme"`。这意味着一个部署只能服务一个客户——十个个人客户共用一套部署时，十个人会全部打进同一个租户，**读到同一本账**，恰好是 `erp-board` 明令禁止的。

而壹座的隔离单元是 cell（`sha256(email)` 一人一进程），已经有现成的 per-user 身份与数据根。缺的只是**把 cell 的身份映射成 ERP 租户**这一步。

不改这一步，共享部署只能服务一个客户；改完，一套部署就能服务 N 个个人客户，每人一本独立的账。

## What Changes

- **租户从会话推导，不再取部署常量**：`resolveIdentityHeaders` 的 `tenantId` 由「进程 env」改为「按会话邮箱解析」。
- **引入租户绑定表**：邮箱 → 租户标识，与既有的 `ERP_IDENTITY_BINDINGS` 同族（同一个文件、同一套归一化规则），新增 `tenant` 字段。
- **缺省与迁移**：绑定表无该邮箱时回落到 `ERP_TENANT_ID`（部署常量），使**现有单租户部署行为逐字节不变**。
- **fail-closed 不变**：无会话 → 401；有会话但解析不出租户且无部署缺省 → 403 并说明缺什么。
- **租户是数据隔离边界，不再只是标签**：与 `erp-tenant-schema-isolation` 合并后，租户决定 `search_path`，因此这里解析出的租户 SAHLL 与内核侧的 schema 一一对应。

**不做**：不改前缀转发、不改角色头逻辑（客户/供应商/承运商仍只认绑定表）、不改 paas 的 cell 派生方式（仍是 `sha256(email)`）、不做「一个 cell 多个租户」、不做组织（org）概念——企业客户走私有化部署，不用共享这套。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `erp-gateway-proxy`: 现有 requirement「身份头剥离与服务端注入」明写「租户取部署级常量（`ERP_TENANT_ID`）」。本次改为「租户取会话解析结果，无绑定时回落部署常量」，并把「无租户即拒绝」写成显式失败态。

## Impact

- **`paas/server/routes/erp-proxy.js`**：`resolveIdentityHeaders` 增加租户解析分支；`registerErpProxyRoutes` 不再直接传 `tenantId` 常量，改为传解析器。
- **绑定表**：`erp-identities.json` 新增 `tenant` 字段（可选）；`loadIdentityBindings` 的白名单扩充该字段。
- **既有行为**：单租户部署（绑定表无 `tenant` 字段）解析结果 == 部署常量，逐字节不变。
- **`fd-erp-vertical-api`**：不改。它的租户闸比对请求头与进程常量，本次只是让上游那个常量按租户部署多份。
- **部署形态**：共享多租户时，`fd-erp-vertical-api` 仍需**每租户一份**（它是一进程一租户）。本 change 只解决「平台侧怎么知道该把请求发给哪一份」——路由到对应上游另立 change。
