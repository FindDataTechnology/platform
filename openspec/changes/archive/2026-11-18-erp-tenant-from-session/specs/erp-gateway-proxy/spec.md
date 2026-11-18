# erp-gateway-proxy

## Purpose

ERP 纵向 REST 服务面（`/erp/supply-chain/v1/*`）在平台 origin 下的同源入口契约。该服务以「一进程一租户」形态独立部署、只暴露集群内 ClusterIP，身份头此前为客户端自带（演示形态）；本能力把入口收敛为**服务端授信**：转发前缀不变、客户端身份头一律剥离、服务端按会话注入、无会话 fail-closed、未绑定角色不注入。租户与角色一样，都是**从会话解析**的授信结果，不是客户端能声明的东西，也不再是全局常量。

## MODIFIED Requirements

### Requirement: 身份头剥离与服务端注入

代理 SHALL 丢弃客户端送来的全部 `X-ERP-*` 请求头（`X-ERP-Tenant`、`X-ERP-Customer`、`X-ERP-Staff`、`X-ERP-Supplier`、`X-ERP-Carrier`），MUST NOT 转发给上游；并根据平台会话重新注入：

- **租户** SHALL 按会话解析，MUST NOT 取进程级全局值作为唯一来源。解析顺序：会话绑定表（归一化小写邮箱 → 租户标识）→ 部署级缺省（`ERP_TENANT_ID`）。两者皆无时 MUST 拒绝请求并说明缺少哪一项，MUST NOT 以空租户或猜测值放行。
- **`X-ERP-Staff`** 取会话账号（可用绑定表覆盖）。
- **客户/供应商/承运商** 只认绑定表（`ERP_IDENTITY_BINDINGS_FILE`），单客户演示形态可另设 `ERP_DEFAULT_CUSTOMER`。

未绑定某角色 = 不注入该头 = 服务侧如实 401/404。

#### Scenario: 伪造供应商身份不生效

- **WHEN** 已登录用户带着自填的 `X-ERP-Supplier: evil-supplier` 请求任一接口
- **THEN** 上游收到的请求中不存在 `x-erp-supplier`（或仅存在绑定表为该会话解析出的值），伪造值 MUST NOT 到达上游

#### Scenario: 改名租户头被覆盖

- **WHEN** 客户端带 `X-ERP-Tenant: other-tenant` 请求
- **THEN** 上游收到的租户头是服务端按会话解析出的值，客户端的值 MUST NOT 生效

#### Scenario: 伪造租户身份不生效

- **WHEN** 已登录用户带着自填的 `X-ERP-Tenant: other-tenant` 请求任一接口
- **THEN** 上游收到的 `x-erp-tenant` 是该会话绑定的租户（或部署缺省），MUST NOT 是客户端声明的值

#### Scenario: 未绑定角色不注入

- **WHEN** 会话账号在绑定表中没有任何客户/供应商/承运商绑定
- **THEN** 对应头不被注入（服务侧如实返回 401/404），代理 MUST NOT 用猜测值兜底

#### Scenario: 绑定表损坏时 fail-closed

- **WHEN** 绑定表文件缺失或不是合法 JSON
- **THEN** 代理按空表运行（所有角色头不注入、租户回落部署缺省或拒绝），MUST NOT 因解析失败而放行猜出来的身份

#### Scenario: 两个会话得到不同租户

- **WHEN** 会话 A 的邮箱绑定租户 `a`、会话 B 的邮箱绑定 `b`，两人请求同一接口
- **THEN** 上游分别收到 `x-erp-tenant: a` 与 `x-erp-tenant: b`
- **THEN** 任一方的响应 MUST NOT 含对方的数据

#### Scenario: 会话无租户绑定时回落部署缺省

- **WHEN** 某会话的邮箱未出现在绑定表中，且部署设了 `ERP_TENANT_ID`
- **THEN** 上游收到该部署缺省租户，行为与本次变更前逐字节一致

#### Scenario: 既无绑定也无缺省则拒绝

- **WHEN** 某会话的邮箱无租户绑定，且部署未设 `ERP_TENANT_ID`
- **THEN** 请求被拒绝并说明「缺少租户绑定」，MUST NOT 以空值或默认值放行
