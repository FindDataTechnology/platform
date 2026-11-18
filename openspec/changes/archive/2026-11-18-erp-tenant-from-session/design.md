# Design — erp-tenant-from-session

## Context

See `proposal.md` — Why。

实测现状（2026-11-17）：

| 事实 | 位置 | 含义 |
|---|---|---|
| 租户是部署常量 | `erp-proxy.js:243` `tenantId: env.ERP_TENANT_ID \|\| "acme"` | 一套部署只能服务一个租户 |
| 角色是会话解析 | `erp-proxy.js:96` `resolveIdentityHeaders(user, {tenantId, bindings, defaultCustomer})` | 角色已经按邮箱查表，租户没跟上 |
| 绑定表已有 | `erp-identities.json`（`ERP_IDENTITY_BINDINGS_FILE`） | 邮箱 → `{staff, customer, supplier, carrier}` |
| cell 一人一进程 | `spawner.js:27` `sha256(email)` | 每个用户已有独立数据根与身份 |
| 上游一进程一租户 | `fd-erp-vertical-api` 的 `tenant_gate` | 比对请求头与进程常量，不符即 `TENANT_DENIED` |

结论：**平台侧已经有 per-user 身份，只是租户这一维没接上去。**

## Goals / Non-Goals

**Goals**
- 一套平台部署服务 N 个个人客户，各自独立的账。
- 现有单租户部署**零行为变化**。
- 解析逻辑与角色头同源（同一张绑定表、同一套归一化规则），不新增第二份身份真源。

**Non-Goals**
- 不做组织（org）概念——企业客户走私有化，不用共享这套。
- 不做「一个 cell 多租户」——cell 恒等于一个用户，用户恒等于一个租户。
- 不做上游路由（一个平台部署要打 N 个 `fd-erp-vertical-api` 时怎么选地址）——见 Open Questions。
- 不改 cell 派生（仍是 `sha256(email)`）。

## Decisions

### D1：租户进绑定表，不新建第二张表

`erp-identities.json` 现在是 `{email: {staff, customer, supplier, carrier}}`。加一个可选字段：

```json
{
  "alice@example.com": { "tenant": "alice", "staff": "alice@example.com" },
  "bob@example.com":   { "tenant": "bob" }
}
```

理由：租户与角色是**同一类事实**（这个会话是谁、属于谁），拆成两张表必然漂移——`erp-tenant-schema-isolation` 的 design 里已经拒绝过「再建一张租户注册表」。

**必须先修的既有判定**（2026-11-17 实测）：`loadIdentityBindings` 当前用 `if (Object.keys(clean).length) out[email] = clean` 决定是否保留一条绑定，而 `clean` 只收四个角色字段。所以 `{"bob@example.com": {"tenant": "bob"}}` —— 只绑租户、不绑角色 —— 会被**整条丢弃**，`bob` 拿不到自己的租户，静默回落到部署缺省。

这个 bug 在本 change 之前无害（没有 tenant 字段），加了之后就变成「功能看起来实现了但实际不工作」。判定改成「tenant 存在 **或** 任一角色存在」。见 tasks 1.1 的前置修正。

### D2：解析顺序 绑定表 → 部署缺省 → 拒绝

```
resolveTenant(email, bindings, deploymentDefault):
  b = bindings[normalize(email)]?.tenant
  if b: return b
  if deploymentDefault: return deploymentDefault
  return null   // 调用方必须拒绝
```

三级顺序的作用：
- **第一级**让多租户成立
- **第二级**让现有部署零变化（`ERP_TENANT_ID` 仍在，绑定表无 `tenant` 字段时行为与今天逐字节相同）
- **第三级**让「配错了」表现为响亮的拒绝而不是静默的串租户

### D3：`resolveIdentityHeaders` 签名扩展而非重写

现在是 `resolveIdentityHeaders(user, { tenantId, bindings, defaultCustomer })`。改成：

```js
resolveIdentityHeaders(user, { deploymentTenantId, bindings, defaultCustomer })
```

`tenantId` 参数改名为 `deploymentTenantId`（明确它是缺省不是真源），内部先算 `tenant = resolveTenant(...)`，再决定注入或拒绝。

**为什么不用新函数**：角色与租户的注入必须原子——分两个函数就有「角色注入了但租户被判空」的中间态，那是安全边界上的不确定窗口。

### D4：拒绝的语义

| 情形 | 结果 | 理由 |
|---|---|---|
| 无会话 | 401（现状不变） | `authEnabled` 分支已有 |
| 有会话、无绑定、无缺省 | **403 + `code: "tenant-unbound"`** | 配错要比漏配响 |
| 有会话、绑定表损坏 | 按空表跑 → 回落缺省 → 或 403 | 与既有「绑定表损坏 fail-closed」同族 |

`403` 而不是 `401`：调用方身份是有效的，缺的是租户归属——这是**授权**问题不是**认证**问题。错误码带 `tenant-unbound` 便于客户端与运维辨别。

### D5：与 `erp-tenant-schema-isolation` 的接合点

两个 change 独立可用，但合起来才闭环：

```
平台侧（本 change）                内核侧（schema change）
会话 → 租户标识                    租户标识 → schema
"alice@x" → "alice"        "alice" → search_path=tenant_alice
        \_______________________/
                  同一个字符串
```

契约就是**租户标识这个字符串在两处必须一致**。本 change 不约束它怎么生成（白名单在内核侧的 `schema_for`），只保证「从会话算出来的那个值」会出现在 `X-ERP-Tenant` 头里，并且一个会话永远是同一个值。

**接合点的另一半在 `erp-tenant-upstream-routing`**：那个 change 让同一个标识再决定「请求发往哪个上游实例」。三者（会话→标识、标识→schema、标识→上游）共用的都是这同一个字符串，所以 `erp-tenant-schema-isolation` 的 D2 与 `erp-tenant-upstream-routing` 的 D5 都反向引用了本 change。

判据不是靠人记：两侧各有一份取值清单（本仓 `scripts/erp-tenant-slug-cases.json`、内核仓 `tests/erp-tenant-slug-cases.json`），各自 CI 断言自己的实现与清单一致；「两份清单是否相同」由工作区脚本 `scripts/check_erp_tenant_slug_contract.py` 判（两个仓的 CI 互相看不见，只能在都可见的地方判）。

**字面形式别搞混**（实测 `schema_for('tenant_a')` 返回的正是 `tenant_tenant_a`——双前缀）：

| 概念 | 形式 | 例子 |
|---|---|---|
| 租户标识（本侧注入到 `X-ERP-Tenant`） | `[a-z0-9_]`，≤32，**无前缀** | `alice` |
| schema 名（内核侧由标识派生） | `tenant_<标识>`；`default` 除外 | `tenant_alice` |

绑定表里填的、请求头里传的，都是**标识**（`alice`），不是 schema 名。`schema_for` 的白名单会拒掉 `tenant_alice` 以外的非法字符，但**不会**拒掉 `tenant_alice` 这个本身合法的标识——它只会派生出 `tenant_tenant_alice`。所以两侧对「标识」的取值要有同一个直觉：**它就是 slug，不带前缀**。

### D6：上游路由暂不解决，但如实暴露

一个平台部署要服务 N 个租户时，N 个租户共用一个 `fd-erp-vertical-api` 是**做不到的**（它是进程级单租户，`tenant_gate` 会拒掉不属于自己的）。

本 change 完成后，平台能算出每个会话该去哪个租户，但**只有一份上游**——所以实际效果是「除缺省租户外，其它租户会被上游 403」。

这一点必须写进上线说明，MUST NOT 让运维以为改完就能服务多租户。路由（每租户一份上游 + 按租户选地址）另立 change。

## Risks / Trade-offs

| 风险 | 处置 |
|---|---|
| 上线后以为能服务多租户，实际只有缺省租户可用 | D6 写进 proposal 与 tasks 的上线说明；上层 change 未完成前`ERP_TENANT_ID` 必须设置 |
| 绑定表手写易错（邮箱大小写、空格） | 复用既有归一化（`trim().toLowerCase()`）；加单测覆盖大小写/空格/空串 |
| 租户值非法（中文、超长）导致内核侧 `schema_for` 抛错 | 本侧不校验（单一真源在内核），但要在错误信息里透传内核的 `INVALID_ARGUMENT`，不做二次包装 |
| 绑定表热更新时读到半截文件 | 既有实现已 fail-closed（解析失败按空表）；本 change 不改这一点，但要在 tasks 里加一条验证 |
| 一人多租户（同一邮箱属两家公司） | 明确不支持：一个会话一个租户。这是 D2 的第三级拒绝所表达的态度 |

## Migration Plan

1. `loadIdentityBindings` 白名单加 `tenant` 字段（可选）
2. `resolveIdentityHeaders` 加租户解析分支，`tenantId` 参数改名 `deploymentTenantId`
3. `registerErpProxyRoutes` 传 `deploymentTenantId: env.ERP_TENANT_ID`（保持现状语义）
4. 单测：六臂（有绑定/无绑定有缺省/无绑定无缺省/绑定表损坏/伪造头/两个会话不同租户）
5. 生产：绑定表不加 `tenant` 字段 ⇒ 行为逐字节不变

**回滚**：`resolveIdentityHeaders` 恢复为直接用 `deploymentTenantId`；绑定表的 `tenant` 字段留着无害。

## Open Questions

- **上游路由**：多租户共用一份 `fd-erp-vertical-api` 不行，但每租户一份意味着 N 个 Deployment。是按租户开 Deployment，还是让 `fd-erp-vertical-api` 支持多租户（那与它「一进程一租户」的规格冲突）？这个问题要在做路由那个 change 时定，**且可能要重新审视 vertical-api 的租户形态**。
- **租户标识谁生成**：本侧只消费不生成。手动填绑定表、还是开通流程自动生成？后者需要与内核的 `tenant create` 串起来。
