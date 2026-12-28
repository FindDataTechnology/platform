# 03 · 场景旅程（Scenario Journey）

> 槽位：③ 场景旅程 ｜ rev: 1 ｜ 更新：2026-12-28
> 依据：`product-blueprints/agent-rbac.yaml` v40、`docs/rbac-rule-layer.md` v1.3、`lib/rbac-decision.js` / `lib/rbac-directory.js` / `lib/rbac-mcp-adapter.js` 与对应单测

## 角色速记

| 角色 | 在场景里做什么 |
|---|---|
| 产品拥有者 / 团队主人 | 建策略与团队授权，审批岗位声明，撤销权限，查决策 |
| AI agent（岗位） | 按岗位声明调用工具 / 读写目录 / 调业务 API；越界收到明确拒绝 |
| 服务 / 业务 API 调用方 | 携带主体身份调用受保护写接口；进入统一裁决 |
| 运维者 | 看决策与权限面报警，确认限制真的在跑 |

## 主场景 S1：一次合规调用（allow 全程留痕）

**触发**：团队主人给 `team-legal` 授 `tool:legal.*` 的 `call` allow（enforce），`agent-legal-01` 属于该团队且岗位未另行收窄。

| 步 | 动作 | 产出 | 异常分支 |
|---|---|---|---|
| 1 | 建策略 `p-team-allow-legal`：principal `{kind: team, id: team-legal}`，actions `[call]`，resource `tool:legal.*`，effect `allow`，mode `enforce` | 策略对象 | 字段非法 → `validatePolicy` 返回 `{ok:false, errors[]}`，保存面 400 拒收（S5） |
| 2 | 保存策略到 `rbac_policies` | 策略记录（含 conditions / mode） | DB 失败 → 请求失败，不默认放行 |
| 3 | Agent 发起调用：`call tool:legal.search` | 裁决输入 `principal + action + resource + policies` | 策略读面失败 → fail-closed（S6） |
| 4 | 统一裁决 `evaluate()`：主体匹配 → 动作匹配 → 资源匹配（`tool:legal.*` 尾部前缀）→ 岗位收窄检查 → deny 优先检查 → allow | `verdict=allow, decision=true, policyId=p-team-allow-legal, mode=enforce` | 无命中 → 默认档（Agent 默认 deny） |
| 5 | 落决策记录 `decisionRecord()` | `rbac_decisions` / `fleet_rbac_decisions` 一行（统一 schema） | 落库失败按实现记录日志；裁决结果不回退成放行 |
| 6 | 执行面放行并返回；运维在 `#/rbac` 决策表按主体/时间查到这条 | 可审计闭环 | — |

## 主场景 S2：越权 / 岗位收窄（deny enforced）

**触发**：同一团队授权 `tool:legal.*`，但岗位 `legal-reviewer` 自己的声明只包含 `tool:legal.search`，现在调用 `call tool:legal.publish`。

1. 裁决先发现岗位声明存在 → 只按岗位声明这张「只能收窄的允许清单」检查；
2. 岗位声明未覆盖 `call tool:legal.publish` → 直接返回 `verdict=deny, decision=false, enforced=true`，`reason=岗位声明收窄：岗位 legal-reviewer 的声明未覆盖 call tool:legal.publish`；
3. 决策记录写入统一 schema，`policyId` 指向岗位声明；
4. 对照：把岗位声明全部删除后，同一调用回到团队继承 → allow（单测 `us-rbac-role-inheritance` A1 的负例对照）。

**异常分支 · 岗位越界声明**：岗位声明团队授权之外的工具 → 保存时由 `validateRoleDeclaration` 拒收并点名越界条目（400 `ROLE_OUT_OF_TEAM_SCOPE`），不静默截断。

## 主场景 S3：撤销即时生效（下一请求即拒）

1. 管理员删除 `p-team-allow-legal`（软删）或通过团队 RBAC DELETE 撤销权限；
2. 策略不缓存，下一请求重新读库 → 没有策略命中 → Agent 默认档 `default-deny`，`decision=false, enforced=true`；
3. `rbac_decisions` 里能按 principal 查到撤销前的 `allow` 与撤销后的 `default-deny` 两条相反判定；
4. **失败场景 · 缓存未失效（已防住）**：若实现缓存策略，撤销后可能继续 allow；本设计的纯函数 + 热读是硬约束，测试 `撤销即时生效的纯函数侧` 与路由 E2E 覆盖。

## 主场景 S4：影子档收编（只记不拦，但不掉以轻心）

**触发**：迁移期新建一条 `mode: shadow` 的 deny 策略，命中了 `delete tool:legal.search`。

- 返回：`verdict=deny, decision=true, enforced=false, reason=命中 deny 策略 …（影子档：只记录不拦截）`；
- 决策记录照常落库（`verdict=deny`），用于观察「如果 enforce 会拦多少」；
- **异常分支 · 误把影子当已生效**：运维读面必须看到 `mode=shadow` 与 `enforced=false`；切到 `enforce` 后同一请求才 `403 RBAC_DENIED`。新建策略默认 `mode=enforce`（2026-12-25 第三轮收编）。

## 主场景 S5：条件求值失败（fail-closed）

**触发**：策略带 conditions（如 `args.amount <= 1000` 且 `env.tenant == acme`）。

| 情况 | 结果 |
|---|---|
| 条件合法、求值为 true | 按策略命中（allow / deny 正常参与判序） |
| 条件合法、求值为 false | 该策略不命中，不抛错 |
| 条件非法 / 缺上下文 / 求值异常（allow） | 按未命中处理（不放行） |
| 条件非法 / 缺上下文 / 求值异常（deny） | 按命中处理，reason 标「条件求值失败 fail-closed」 |
| 保存面非法条件（空对象、深度 >5、节点 >64、分支 >32、`__proto__` 字段） | `validatePolicy` 直接 `{ok:false}` → 400 拒收，不落库 |

## 失败场景 S6：权限面未生效 / 依赖不可达（如实报警，不沉默放行）

- **ACP 二进制从不发 `session/request_permission`** → `permissionSurfaceStatus()` 如实返回「无权限请求面 → 未生效」，回合结束记 `RBAC_SURFACE_UNENFORCED` 日志/SSE/快照报警；`GET /api/rbac/surface` 聚合 `ok=false unenforced=1`（此场景是已记录的降级面，不是靠猜）。
- **MCP adapter 远端失败 / 无身份 / 策略读面异常** → fail-closed，拒绝调用且不转发到业务路由（`RBAC_DENIED` / 503 `RBAC_UNAVAILABLE`，取决于入口）。
- **业务 API 写路由不在服务清单** → `guard.unmatched=deny` 直接 403 `RBAC_ROUTE_UNMAPPED`，不退回旧鉴权。

## 关键口径（写代码前先看 05）

- 动作只允许 `read / create / update / delete / call`；未知动作 fail-closed。
- 资源模式只有 `*`、尾部 `prefix*`、精确值；不支持正则/glob。
- 岗位声明只能收窄团队授权；空数组真实收窄到空；未声明层不约束。
- 默认档：Agent / 服务 / MCP / `/api/rbac/authorize` 为 deny；人类账号在 Facet HTTP 沿用登录鉴权默认 allow（显式 deny 仍可拦）。
- 决策记录统一 schema：`principalKind / principalId / teamId / action / resource / verdict / decision / enforced / policyId / mode / reason / channel / requestId / at`。