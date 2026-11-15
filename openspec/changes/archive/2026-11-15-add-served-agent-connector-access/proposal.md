# add-served-agent-connector-access

## Why

已被服务化的 agent（萬星 served agent）今天用的连接器令牌，是**部署者本人**在部署时铸的一枚长期凭证（`deployment-bindings.js:202`）：部署者账号 → 衰减子令牌 → 落 `deployment_secrets` → 描述符只带引用 → runner 组装成 `Authorization: Bearer`（`compose.js:418-430`）。

于是当访客点开对话页、发一句话让 agent 去查自己的订单、或者外部调用者经 A2A 发一回合时，**写的是部署者的 SaaS 账号**：没有 consent 记录、actor 侧没有归属、审计只能看到「部署者调了」。连接器侧的代调机制（`service_pat` + `x-oo-connector-actor-sub` + consent 三档，`tenant-auth.ts:193-235`）实现完整却零调用者——两侧文档长期互指「等对面」。

这不是接线遗漏，而是四个已核实的硬约束共同堵住的：

| # | 约束 | 证据 |
|---|---|---|
| C1 | **一个 runner 子进程服务该 agent 的全部访客**（childKey = agentKey），MCP 行在 spawn 时生成一次 | `agent-runner/manager.js:621-623`、`:1392`；`compose.js` `materializeAgentHome` |
| C2 | **原始 sub 明确不许进服务平面**：「Hashed here; the raw sub never travels to the serving plane」 | `fd-wanxing/services/wanxing-facade/chat.js:698`（以及同处把 sub 哈希成 32 位 scope 的 `:410`） |
| C3 | **连接器的代调要求 actor 已登记身份**：`resolveServicePat` → `store.getIdentity(issuer, actorSub)`；而身份只在 OIDC 回调里登记 | `tenant-auth.ts:220`；`tenant-routes.ts:282` 是 `upsertIdentity` 的唯一调用点 |
| C4 | **只有「登录访客」有真 sub**：anon 访客的 sub 是 `anon:<vid>`；A2A 调用者按设计根本没有 sub（sub2api 键不出门面） | `chat.js:289,293`；`a2a.js:7` |

C1+C2 决定「不能靠静态 MCP 行 + 便宜地塞个数组」；C3+C4 决定「OBO 的适用范围比『所有访客』窄得多」。

## What Changes

- **连接器访问分两类，按「谁在跑」而不是按产品分**：
  - **无访客的 agent**（个人/任务/内部运行，跑的就是部署者本人）→ 保持现状：部署时铸、静态行、部署者身份。语义本来就对。
  - **有访客的 agent**（`descriptor.facade` 为真的 served agent）→ 连接器行不再静态注入；改由**平台中介的工具**在回合内按调用者身份执行。
- **中介形状照既有先例**：runner 里已有宿主提供的工具回调 `onMatter`（`manager.js:1536-1553`），它在**调用那一刻**读 `activeSessions`（`${key}` = 当前 session、`${key}\u0000scope` = 当前访客 scope）再平台侧执行。连接器动作走同一形状：agent 调一个平台工具 → paas 用**该回合的 actor** 调连接器（`service_pat` + `x-oo-connector-actor-sub`）。
- **actor 身份不经 runner**：门面在回合开始时把 `session/context → actorSub` 登记到 paas 的内部通道（facade→paas 已有的内部调用面），runner 与 `mcp.patch.yml` 一行都不带 sub。C2 的边界不动。
- **适用人群明确收窄**：只有**登录访客**（tier=tenant）走代调。anon 访客与 A2A 调用者不代调——前者没有身份（`anon:<vid>`），后者按设计不带 sub。二者回落到部署者绑定的既有语义，并在使用面如实说明「当前回合以部署者身份执行」，MUST NOT 假装是按你本人执行。
- **身份前提显式化**：连接器的代调要求 actor 已登记（C3）。平台 SHALL 在代调前判定 actor 是否已在连接器登记；未登记时给出「去连接器登录一次以启用按你身份执行」的可执行提示，MUST NOT 静默回落成部署者身份（那正是本变更要消灭的混淆）。
- **审计与可见性接入既有 usage 投影**：代调产生的 run 归 actor 的租户，因此「这条绑定被谁用过」在连接器侧本来就可查（`/api/tenant/runs` 的 `patName` 口径）。本变更让壹座侧的使用回放能区分「部署者自己跑」与「代访客跑」。

## Capabilities

### New Capabilities

- `served-agent-connector-access`: 有访客的 served agent 如何获得连接器能力——按回合的 actor 归属、中介工具形状、适用人群边界、身份前提与回落语义。

### Modified Capabilities

- `connector-bindings`: 部署期铸造的绑定令牌不再注入有访客的 served agent（改由中介工具提供），无访客 agent 与 anon/A2A 回落路径保持静态注入。

## Non-goals

- **不给 anon 访客做代调**：他们没有身份，代调只会把「谁在写」这个问题变成假答案。要支持就先有身份，那是访客体系的事，不在本变更。
- **不给 A2A 调用者做代调**：sub2api 键不出门面是既定设计（`a2a.js:7`），要做需要一张 sub2api 账户 ↔ OIDC sub 的映射表，属独立裁定。
- **不解决「访客从未登录连接器」的自动开户**：连接器身份只在 OIDC 回调登记（C3）。是否要在代调首次使用时即时登记（JIT provisioning）涉及连接器的身份模型，单独立项；本变更只把「未登记」如实报出来。
- **不把 sub 传给 runner**：C2 的边界不动。若最终选定跨边界方案，须先改那条注释所代表的决策，不在本变更里顺手改。
- **不改连接器的代调与 consent 语义**：`service_pat` + actor 头 + 三档 consent 已实现，本变更只做调用方。
- **不做 per-visitor 的按量计费**：代调落 actor 租户，账单归属另立。

## Impact

- **代码**：`agent-runner/manager.js`（facade 描述符下不再注入静态连接器行，改挂中介工具回调）；`compose.js`（facade agent 跳过 `connectorBindingEntries`）；新增中介工具（paas 侧服务）+ 其调用连接器的一跳；`gateway/packs-internal-routes.js` 或等价内部面（facade 登记回合 actor）；`lib/agent-serving.js`（描述符不再携带 facade agent 的 `connector_bindings`，或携带但标记 `mediated: true`）。
- **API**：新增 facade→paas 的回合身份登记（内部面，仅内网 + 既有内部凭据）；新增工具入口（对 agent 可见）。
- **DB**：回合 actor 登记若不落库则为内存；若需跨进程则为短 TTL 表。**待定，见 design D4。**
- **依赖**：连接器 `service_pat`（已实现）+ 该部署 `SERVICE_OBO` 不为 `off`（当前默认翻档需 ops 动作）。
- **风险**：这是本系列里唯一跨仓、且要碰「一条注释背后的隐私决策」的变更。失败模式是**把不该代调的回合代调了**（写进别人的 SaaS 账号），因此判定必须 fail-closed：身份不明 → 不代调、如实说。
- **验收**：facade agent 不再产生静态连接器行；登录访客回合的连接器 run 落在访客租户（不是部署者租户）；anon 回合不代调且提示如实；身份未登记时给出「去登录一次」而不是回落；无访客 agent 的行与今日逐字节一致；`openspec validate add-served-agent-connector-access --strict`。

## 决策（2026-11-13 已定，用户授权代定）

1. **actor 载体 = 门面登记**：门面把「该回合的 `visitor_scope` → actorSub」登记到平台内部通道。runner 与 profile 里一行 sub 都没有，`chat.js:698` 那条边界不动。scope 是这条通道上**已经在流**的键（所有档位都有），不需要新造。
2. **未登记身份 = 报错提示，不做 JIT 登记**：JIT 会变成「任何持服务令牌者带一个 sub 即可开户」的隐式路径，把连接器身份的权威从 OIDC 挪走。
3. **`SERVICE_OBO` = 先 `allow-all`**，同意界面就绪后再翻 `consent`；同时部署的服务令牌按最小范围铸造。

附带的必要前置：连接器侧让服务身份的失败**可预检、原因可区分**（`obo_disabled` / `actor_unregistered` / `consent_missing` / 缺 actor 头），否则第 2 条要求的「去登录」与「找运维开档位」只能靠猜。该前置由 `open-connector-mt` 的同批 change 提供。
