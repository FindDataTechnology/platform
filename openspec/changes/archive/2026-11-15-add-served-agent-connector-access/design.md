# Design — add-served-agent-connector-access

本变更的每一条结论都来自对现有代码的核对，四个硬约束见 proposal 的表。这里只记**怎么解**与**为什么不选别的**。

## D1 分类单位的修正：按「谁在跑」，不按产品

现在的注入是「只要包声明了 `connector_bindings` 就静态注入」，它把两件性质不同的事混在一起：

- **agent 就是部署者本人的延伸**（个人助理、定时任务、内部运行）——静态令牌在语义上是**正确**的，改它反而错。
- **agent 对外服务，来访者不是部署者**（`descriptor.facade` 为真的 served agent）——静态令牌在语义上是**错误**的：它把「部署者的账号」冒充成「来访者的账号」。

所以判据取 `descriptor.facade`，而不是取产品线或包。这条判据在本仓已有先例：`onMatter` 就是「只为 facade 描述符接线」（`manager.js:1533-1536`）。

**这条分类是整份设计的支点**：先承认「无访客 agent 现状是对的」，才可能把变更面收窄到 facade agent，也才不需要重做一遍已验证的部署期铸造链。

## D2 中介工具：抄 `onMatter` 的形状，不发明新机制

runner 里已经有一个**按回合取身份**的宿主工具回调：

```js
// manager.js:1536-1553（节选）
...(descriptor.facade ? {
  onMatter: async (payload) => {
    const out = await this.matters.handle({
      packId: descriptor.packId, agentId: descriptor.agentId, agent: key,
      session: this.activeSessions.get(key) ?? null,
      scope: this.activeSessions.get(`${key}\u0000scope`) ?? null,
      op: payload?.op, args: payload?.args,
    });
    ...
  },
} : {}),
```

三个属性正是连接器访问需要的：**只在调用那一刻读身份**（所以一个进程服务多个访客也不串号）、**单写者纪律保证不竞态**（每子进程同时只有一个回合）、**只在 facade 描述符上存在**（分类天然对齐 D1）。

连接器动作照此加一个回调（`onConnectorAction` 或等价），payload 带 `actionId`/`input`，结果回给 agent。agent 侧看到的是一个平台工具，不再是「某个 SaaS 的 MCP 服务器」——这一步是必要的：只有平台才知道「这一回合的调用者是谁」，把它留在 agent 手里就必然要静态令牌。

## D3 actor 身份怎么到平台：门面登记，runner 不见 sub

`chat.js:698` 的注释是本变更唯一要碰的既有决策：

> Visitor scope ... Hashed here; **the raw sub never travels to the serving plane.**

推荐做法是**不碰这条边界**：门面（wanxing-facade）本来就持有 `visitor.sub`（`chat.js:289` 的 tenant 分支），让门面在回合开始时把 `(回合标识 → actorSub)` 登记到 paas 的内部通道，paas 在中介工具执行时按回合标识查 actor，再带 `x-oo-connector-actor-sub` 调连接器。

这样：
- runner 与 `mcp.patch.yml` 里一行 sub 都没有（C2 守住）；
- paas 是平台内部一跳，与既有 `visitor_scope`（facade→paas）同一信任域，不新增对外暴露面；
- 登记有回合边界，天然 TTL（回合结束即失效），不会变成一张长期的身份表。

被否决的两条：
- **扩展 A2A metadata 带 `actor_sub`**：这是把 sub 直接送进服务平面，与 C2 正面冲突。要选它，必须先改那条注释背后的决策并说明为什么值得——不是本变更顺手能做掉的。
- **给连接器加「无 actor 服务读」档**：本变更的写/读都要落到具体租户，无 actor 恰恰没有租户，解错了题（这条在 `add-catalog-read-surface` 里也已经排除过一次）。

## D4 回合标识：用已经流动的 `visitor_scope`，不新增键（已验明，原「待验」作废）

门面发回合时已经在 A2A metadata 里带 `visitor_scope`（`chat.js:699-703`），runner 把它按回合写进
`activeSessions`（`manager.js:999`），中介工具回调能就地读到——**这条通道今天就在跑，不需要新键**。

而且它是**所有档位共有**的：登录访客的 scope 是 `sha256("visitor:" + sub)`（`chat.js:698`），
匿名访客的 scope 是 `sha256("visitor:" + "anon:<vid>")`（`sub` 由 `chat.js:293` 铸造）。因此同一个
scope 既能标识「谁」，也能标识「谁没有身份」——门面对两种情形都登记，平台据此三态判定：

| 平台看到 | 含义 | 动作 |
|---|---|---|
| scope 有登记且带 actor | 登录访客 | 代调 |
| scope 有登记但 actor 为 null | 匿名访客（门面显式声明「无身份」） | 回落部署者绑定，回落可见 |
| scope 存在但无登记 | **登记缺口**（门面重启、跨实例、竞态） | fail-closed，不回落 |
| 无 scope | A2A 调用者 / 无访客回合 | 回落部署者绑定 |

「无登记」与「登记为无身份」必须分开：前者是链路坏了，后者是产品语义。把它们合成一种，就会
把故障静默变成「以部署者身份执行」——正是本变更要消灭的那类假成功。

登记的生命周期跟着回合走（TTL 有界），不落长期身份表；若门面与平台不同进程（现状即如此），
登记走既有内部凭据的 HTTP 一跳，存储用短 TTL 表或等价的进程内缓存 + 明确的 TTL 语义。

## D5 适用范围与回落：宁可少做，不许假做

| 人群 | 有真 sub | 结论 |
|---|---|---|
| 登录访客（tier=tenant） | 有（`chat.js:289`） | **代调**：连接器以该访客身份执行 |
| anon 访客 | 无（`sub = anon:<vid>`，`chat.js:293`） | **不代调**，回落部署者绑定；使用面如实说明「本回合以部署者身份执行」 |
| A2A 外部调用者 | 无（sub2api 键不出门面，`a2a.js:7`） | 同上 |
| 无访客 agent（任务/个人） | 不适用 | 静态部署者绑定（D1，现状保留） |

回落不是失败路径而是**语义边界**：anon 访客本来就没有可归的账号。但回落必须**可见**——今天的毛病正是「回落了却没人知道」，于是所有人都以为写的是自己。因此 anon/A2A 回落的回合 SHALL 在对话面留一句可读的事实，MUST NOT 静默。

## D6 身份未登记：报错，不冒充

连接器的代调要 actor 已登记（C3），而登记只发生在连接器 console 的 OIDC 回调（`tenant-routes.ts:282`）。一个从没登过连接器的访客，第一次被代调时 `getIdentity` 返回 undefined → `resolveServicePat` 返回 undefined → 401。

处置只能二选一，且**不能含糊**：

- **报错并给出可执行提示**（推荐）：连接器回 401 后，中介工具把结果翻译成「要按你本人身份执行，需要先在连接器登录一次」并带深链，MUST NOT 回落成部署者身份。用户动作明确、边界干净，代价是首次多一步。
- **即时登记（JIT）**：代调首次见到未知 sub 就 `upsertIdentity`。体验顺，但它把「身份从哪来」的权威从 OIDC 挪到了「谁先带着一个 sub 调过来」，等于给连接器开了一条隐式开户路径——这是连接器身份模型的决定，不该由 paas 的一次调用顺带做掉。

选推荐项时，`SERVICE_OBO` 的档位也有影响：`consent` 档还要求 `(tenant, service token)` 的同意记录，没有同意同样 401。因此 D7 把档位也列为待定。

## D7 三个决策（2026-11-13 定，用户授权代定）

| 待定 | 决策 | 理由 |
|---|---|---|
| actor 载体 | **门面登记**（scope → actor） | 守住 C2「raw sub 不进服务平面」；runner 与 profile 里一行 sub 都没有。跨 C2 只是把隐私决策换掉换来的方便，不值得 |
| 未登记身份 | **报错提示，不 JIT 登记** | JIT 会让「任何持服务令牌者带一个 sub」变成隐式开户路径，等于把连接器的身份权威从 OIDC 挪到调用方。宁可首次多一步登录 |
| `SERVICE_OBO` | **先 `allow-all`**，同意界面就绪后再翻 `consent` | `consent` 要 `(tenant, service token)` 同意记录且无界面时全员 401。OBO 的爆炸半径已被「以 actor 本人身份」限住，`allow-all` 起步可接受；同时要求部署的服务令牌本身按最小范围铸造 |

### D7.1 决策带来的一个必要前提：失败原因必须可区分

「未登记」「档位未开」「缺同意」在连接器侧目前都是同一个 401（`resolveServicePat` 返回 undefined
即未认证），消费方无法分辨该提示「去登录」还是「找运维开档位」。本变更因此附带一个连接器侧
的最小前置：让服务身份可以**被预检**并返回具体原因（见 `open-connector-mt` 的同批 change）。
不做这一步，D5/D6 要求的「两种不可用可区分」只能靠猜。

## D8 与已交付的两条腿怎么衔接

- **使用回放（已归档）**：代调的 run 落在 actor 租户，`patName` 仍能归到绑定。壹座侧的使用回放因此可以多一个维度（部署者自跑 / 代访客跑）；本变更只保证「可区分」，不新增 UI。
- **目录读面（连接器侧已实现、默认关闭）**：与本变更正交——那个面回答「目录有没有这个能力」，不涉及 actor。两者都依赖同一件事：`service_pat` 是「服务身份」，只有加 actor 才变成「代谁」。

## D9 失败模式与 fail-closed 点

本变更的危险方向单一：**把不该代调的回合代调了**（写进别人的账号）。因此每个判定点都取「不确定即不代调」：

1. 登记缺失（找不到该回合的 actor）→ 不代调，如实报。
2. actor 未登记于连接器 → 不代调，提示登录（D6）。
3. `SERVICE_OBO=off` → 不代调（连接器会 401；平台侧也不该先发）。
4. 连接器不可达 → 不代调、不回落（回落会把「代理失败」静默变成「部署者代做」，是本变更最坏的假成功）。

第 4 条特别写出来：**回落只允许发生在「本来就没有 actor」的人群**（D5 表），不允许在「有 actor 但链路失败」时发生。

## D10 一条必须写明的部署前提：两边的 issuer 得是同一个

actor 能起作用的前提是**门面认的这个人和连接器认的这个人，是同一个 IdP 里的同一个主体**。

两边各自怎么得到它（2026-11-14 核对代码）：

| 侧 | 校验逻辑 | 结论 |
|---|---|---|
| 门面 | `services/wanxing-facade/logto-auth.js:108`：`const iss = \`${endpoint}/oidc\`; if (payload.iss !== iss) return null;` 之后取 `payload.sub` | 主体来自 `<LOGTO endpoint>/oidc` 这个 issuer |
| 连接器 | `tenant-auth.ts` 的 `serviceIdentityOf`：`store.getIdentity(cfg.issuer, actorSub)`，`cfg.issuer` 取 `OOMOL_CONNECT_JWT_ISSUER` | 主体必须在该 issuer 下登记过 |

所以部署上必须是：

```
OOMOL_CONNECT_JWT_ISSUER(连接器)  ==  <门面登录用的 LOGTO endpoint>/oidc
```

对不上时不报错、不崩，症状是**每一个访客都得到 `actor_unregistered`**——fail-closed 是对的（不会写错账号），但它会把「部署配错了」伪装成「用户还没登录过」，运维会去查用户而不是查配置。

**判据（可执行，不是「两边一致」这种空话）**：取一个门面签发的 ID token，解出 `iss` 与 `sub`，然后

```bash
curl -s -o /dev/null -w '%{http_code}\n' \
  -H "Authorization: Bearer <该部署的 service_pat>" \
  -H "x-oo-connector-actor-sub: <上面解出的 sub>" \
  https://<connector>/api/tenant/service-whoami
```

200 ＝ 两边同源且该用户已登记；401 `actor_unregistered` ＝ 要么没登录过、要么 issuer 配错——**这时再用同一个 sub 走一遍门面自己的登录态接口**，能过就是 issuer 问题。

这条属于**部署清单的事，不是代码的事**：代码侧已经做到「不确定就拒绝」，本变更不再为配置错误加运行时兜底——兜底会让错配变成「有时能代调」，比全拒更难查。

## 落点与归属（预估，实施时以 tasks 为准）

| 文件 | 改动 |
|---|---|
| `agent-runner/manager.js` | facade 描述符挂连接器中介回调；`activeSessions` 读取形状复用 `onMatter` |
| `agent-runner/compose.js` | facade agent 跳过 `connectorBindingEntries`（不再生成静态行） |
| `lib/agent-serving.js` / `gateway/packs.js` | facade agent 的描述符不再要求部署期铸造（或标记 `mediated`） |
| 新增 paas 侧中介服务 | 按回合 actor 调连接器（`service_pat` + actor 头），翻译 401 |
| facade→paas 内部面 | 回合 actor 登记（与既有 `visitor_scope` 同域） |
| `fd-wanxing/services/wanxing-facade/chat.js` | 回合开始时登记 actor（tenant 档才登）；anon 档登记「无 actor」以便平台如实回落 |
| 迁移 | 视 D4 结论：内存则不迁移；落库则需一张短 TTL 表 |

## 测试计划（决定后细化）

- **分类**：facade agent 不再产生静态连接器行；无访客 agent 的行与今日逐字节一致（回归，防止顺手改错）。
- **归属**：登录访客回合的连接器调用带该访客的 actor 头；run 落在访客租户（用连接器 fake 断言 header 与租户）。
- **边界**：anon 与 A2A 回合**不带** actor 头、且对话面出现如实提示；身份未登记时出现「去登录」提示而不是部署者身份。
- **fail-closed**：登记缺失 / 连接器不可达 / `SERVICE_OBO=off` 三种情形各一条，断言「不代调、不回落、不假成功」。
- **能红**：把「actor 查不到就回落」注进去，归属用例必须红。
