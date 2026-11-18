## Why

前一个 change（`erp-tenant-from-session`）让平台侧算出了每个会话该用哪个租户，但**没解决"发给谁"**：`erp-proxy.js` 只有一份 `upstream`（`ERP_API_UPSTREAM`），而上游 `fd-erp-vertical-api` 是进程级单租户（`tenant_gate` 比对请求头与进程常量，不符即 `TENANT_DENIED`）。

于是现状是：一套部署多租户时，除缺省租户外其它租户会被上游 403。**能力做了一半，路没通。**

实测成本（2026-11-18）：一个 `fd-erp-vertical-api` 实例实际占用 **4m CPU / 45Mi 内存**（requests 20m/96Mi）；集群余量 40 core / 22Gi。十个客户 = 40m/450Mi——**资源不是瓶颈**。

所以正解是「每租户一个实例 + 平台按租户选地址」，而不是「让 vertical-api 支持多租户」——后者要推翻它自己的「一进程一租户」规格，且与 appliance 的单租户形态分叉（用户明确要求「个人版设计好企业版好做」）。

## What Changes

- **上游从单一地址变成按租户可配**：新增 `ERP_API_UPSTREAM_MAP`（JSON：租户标识 → 上游基址）。命中则用命中的，否则回落到现有 `ERP_API_UPSTREAM`——**单上游部署逐字节不变**。
- **命中不到上游时 503 并点名**：`UPSTREAM_NOT_CONFIGURED`，消息说明该租户没有配置上游（而不是静默用别人的上游，那会把 A 的单据发给 B 的实例）。
- **路由决策在注入身份头之后**：租户来自 `resolveTenant`（前一 change），上游选择是它的直接函数——两者必须同源，否则会出现「头里写 a、请求发给 b」。

**不做**：不改 `fd-erp-vertical-api`（它的一进程一租户规格保持不变）、不做 k8s 清单模板（部署动作，不是代码能力）、不做租户开通的自动编排（另立）、不做负载均衡/多副本（每租户一实例足够）。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `erp-gateway-proxy`: 现有 requirement 只说「转发到配置的上游服务（`ERP_API_UPSTREAM`）」，隐含「一份上游」。本次补：上游 SHALL 按租户解析，未配置该租户的上游时 MUST 拒绝而不是回落到别人的。

## Impact

- **`paas/server/routes/erp-proxy.js`**：`createErpProxy` 的 `upstream` 参数接受「函数或字符串」；新增 `resolveUpstream(tenant)`。
- **部署**：`ERP_API_UPSTREAM_MAP` 是新 env，不设则行为不变。
- **不影响的**：`fd-erp-vertical-api`、内核、团队包、change 2 已实现的会话解析。
- **运维**：每租户一份 `fd-erp-vertical-api` Deployment（同清单改 `ERP_TENANT_ID` + Service 名），这是部署动作，见 design 的运维章节。
