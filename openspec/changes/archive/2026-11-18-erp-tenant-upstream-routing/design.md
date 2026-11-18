# Design — erp-tenant-upstream-routing

## Context

See `proposal.md` — Why。前一个 change `erp-tenant-from-session` 已完成会话 → 租户的解析（`resolveTenant`），本 change 接上「租户 → 上游」。

实测（2026-11-18）：

| 事实 | 值 |
|---|---|
| 一个 `fd-erp-vertical-api` 实际占用 | 4m CPU / 45Mi 内存 |
| 它的 requests | 20m / 96Mi |
| 集群余量 | 40 core / 22 Gi |
| 十租户实例合计 | 40m / 450Mi（占余量 0.1% / 2%） |

结论：**一租户一实例的资源成本可忽略**，真问题是运维（N 份清单、N 次滚版）与「怎么让平台知道该发哪儿」。

## Goals / Non-Goals

**Goals**
- 一套平台部署服务 N 个租户，各自打到自己的上游实例。
- 单上游部署**零行为变化**（这是能安全上产的前提）。
- 上游选择与租户解析**同源**——同一个 `resolveTenant` 的结果，不允许分叉成两次计算。

**Non-Goals**
- 不改 `fd-erp-vertical-api`：它的「一进程一租户」是它的规格，也是 appliance 单租户形态的同构基础。
- 不做 k8s 清单模板（部署动作）。
- 不做租户开通自动化（要串内核 `tenant create` + 竖 Deployment + 配 env，是编排问题）。
- 不做负载均衡/单租户多副本（一个租户的流量撑不满一个实例）。

## Decisions

### D1：`ERP_API_UPSTREAM_MAP` 是 JSON，键是租户标识、值是上游基址

```json
{"acme": "http://fd-erp-vertical-api-acme:8000",
 "beta": "http://fd-erp-vertical-api-beta:8000"}
```

理由：租户标识的白名单（`[a-z0-9_]`、≤32）在内核侧已定，用它当键不需要额外规则；JSON 便于 k8s env 直接注入，也比逗号分隔的 `a=http://x,b=http://y` 少一类解析 bug（URL 里有冒号）。

### D2：`upstream` 参数接受「字符串或函数」

```js
createErpProxy({ upstream, ... })          // 现状：字符串，所有租户共用
createErpProxy({ upstreamFor, ... })       // 新：tenant => url | null
```

两者互斥，都给时 `upstreamFor` 优先。**为什么不用一个参数兼两种类型**：调用点读起来会分不清「这是固定地址」还是「这是解析器」；显式两个名字，上线时一眼能看出走哪条。

`registerErpProxyRoutes` 从 env 构造：有 `ERP_API_UPSTREAM_MAP` 就用 `upstreamFor`，否则保持 `upstream`——**单上游部署的代码路径与今天逐字节相同**。

### D3：解析不出上游时 503，且不回落到别人的

这是本 change 唯一的安全边界。若回落到缺省上游，会发生：租户 A 的请求被发到租户 B 的实例，B 的 `tenant_gate` 比对 `X-ERP-Tenant: a` ≠ 进程常量 `b` → 403 `TENANT_DENIED`。

**看起来安全**（上游会拒），但实际上：这个 403 的语义是「B 拒绝了 A」，与「配置缺失」完全不同——运维看到 403 会去查租户绑定，而真正的问题是某个租户没配上游。**让错误说它自己是什么**：503 + 点名租户。

### D4：上游在身份头注入之后选，但用同一个租户变量

```
tenant = resolveTenant(...)          // 一次
if (!tenant) → 403 tenant-unbound    // 前一 change
headers['x-erp-tenant'] = tenant
upstream = upstreamFor(tenant)       // 用同一个 tenant
if (!upstream) → 503
```

顺序上 `upstreamFor` 在注入之后（代码可读性：先把身份算清再选路），但**取的是同一个变量**。这不是巧合，是本 change 的核心不变量：**头里写的租户与请求实际发往的实例必须是同一个租户**。

### D5：运维形态——每租户一份 Deployment

同一份 `fd-infra-deploy/all-services/prod/fd-erp-vertical-api.yaml` 改三处：
- `metadata.name` / Service 名加租户后缀
- `ERP_TENANT_ID`（来自该租户的 Secret）
- `ERP_LEDGER_DATABASE_URL` 可共用（内核侧已 schema 隔离）

平台侧只加一条 env：`ERP_API_UPSTREAM_MAP={"acme":"http://...-acme:8000"}`。

**这一步不在本 change 的代码里**——它是部署动作。写在这里是为了让「代码做完了但还不能用」这件事有据可查。

**接合点（↔ `erp-tenant-from-session` D5、`erp-tenant-schema-isolation` D2）**：三个 change 共用同一个字符串——`erp-tenant-from-session` 从会话算出它，本 change 用它选上游实例，`erp-tenant-schema-isolation` 用它派生 schema。`ERP_API_UPSTREAM_MAP` 的键、绑定表里的 `tenant` 字段、`X-ERP-Tenant` 头、`schema_for()` 的入参**必须是同一个 slug**（不带前缀）。

这一致性不是靠人记：平台侧在本 change 里加了 `isValidTenantSlug`（与本 change 之前的 `resolveTenant` 一起用），形状不合白名单的值在平台侧就判 400 `invalid-tenant`，不会作为头飘到上游被内核以 `TENANT_DENIED`/`INVALID_ARGUMENT` 冒出来——那种错误码会把「配错了」伪装成「上游业务拒绝」，运维照着查数据永远查不出来。跨侧判据见 `scripts/check_erp_tenant_slug_contract.py`。

## Risks / Trade-offs

| 风险 | 处置 |
|---|---|
| `ERP_API_UPSTREAM_MAP` 写了但漏了某个租户 | 503 点名该租户（D3）；`tenant list --check-versions` 是内核侧的对应判据 |
| 租户标识在两侧不一致（绑定表写 `acme`、map 写 `tenant_acme`） | 两侧都用**不带前缀的 slug**；内核 `schema_for` 才加前缀（见前一个 change 的 design D5 对照表） |
| N 份 Deployment 滚版成本 | 承认这是代价；实例资源可忽略，滚版可以用一个脚本批量（非本 change） |
| 上游实例挂了 | 与今天单实例挂了一样——没有额外失败模式，也没有额外容错（本 change 不做重试） |

## Migration Plan

1. 加 `upstreamFor`：从 `ERP_API_UPSTREAM_MAP` 解析，缺省回落到 `ERP_API_UPSTREAM`
2. `createErpProxy` 接受两个参数之一，`upstreamFor` 优先
3. 无上游时 503 `UPSTREAM_NOT_CONFIGURED`
4. 单测：单上游零变化 / 两租户各发各的 / 缺配置时 503 且不转发
5. 生产：不设 `ERP_API_UPSTREAM_MAP` ⇒ 行为逐字节不变

**回滚**：删掉 `ERP_API_UPSTREAM_MAP` 一行即回到单上游。

## Open Questions

- 租户开通时怎么自动竖一份 Deployment+Service？那是编排（可以是一条脚本，也可以接进内核的 `tenant create`）。本 change 不做，但 `tenant create` 与它的接合点值得记下来。
