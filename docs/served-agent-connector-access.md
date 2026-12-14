# 分身怎么用客户的连接器（访客视角）

> 面向产品 / 售前 / 客户成功 / 运维。机制细节见
> `openspec/specs/served-agent-connector-access/spec.md`（本变更合入后）与
> `openspec/changes/add-served-agent-connector-access/design.md`。
> 角色绑定的那一半（包声明"我要一个 WMS"、客户说"我的 WMS 是旺店通"）见
> [`connector-role-bindings.md`](./connector-role-bindings.md)——那份讲**客户自己**在连接器里
> 选系统，这份讲**别人的分身**替访客去调。

## 一句话

**分身是给别人用的。** 装包的人（部署者）不是唯一会跟它说话的人，所以那枚"部署期注入的静态
连接器凭证"认证的是**错的人**。平台改成：每次连接器动作执行时，按**那一回合**的调用者身份
决定以谁的名义执行。

## 为什么不能给每个访客铸一枚令牌

技术上能做到，但那是错的：访客是流动的（一次会话、一个外部分享链接），给他铸一枚长期令牌，
等于把"谁在写我的数据"这件事固化在一个没人回收的凭证上。所以平台只在**一枚**部署者服务身份
上附加"代调头"（`x-oo-connector-actor-sub`），身份由连接器那边认——连接器认人只认它自己的
登录回调，平台不替它发身份。

## 四种身份，四种答案

判定基于**服务面在回合开始时给出的身份事实**，不是猜测，也不是进程里的记忆：

| 这一回合是谁在说话 | 平台怎么做 | 客户/访客看到什么 |
|---|---|---|
| 共享 IdP 下**已登录**的访客 | 以**该访客**名义执行（代调） | 归属记在访客名下 |
| **匿名**访客（身份形如 `anon:<vid>`） | 以**部署者**身份执行，**并且说出来** | `Connector answered (as the deployer (this visitor has no connector identity)).` |
| 无身份的外部协议调用者（凭调用键接入） | 同上：部署者身份 + 说出来 | 同上 |
| **没有访客**的回合（定时 / 内部调度） | 用部署者绑定（本来即部署者本人） | `Connector answered (as the deployer (no visitor on this turn)).` |

两条**不许**做的：有身份时静默回落（会让调用者误判"谁在写我的数据"）、无身份时静默代调
（等于冒充）。回落的可见性不是一句 UI 文案，而是**工具结果文本本身**——模型读到这行，
访客就能读到。

## 两种"用不了"必须分开

这是最容易做成一句「无法执行」而害人白跑一趟的地方：

| 情形 | 码 | 真实含义 | 该做什么 |
|---|---|---|---|
| 这一回合带了访客 scope，但**平台/服务面这一侧的登记链断了** | `actor_registration_missing`（409） | **运维问题**：身份解析的登记环节坏了 | 找运维；平台**不代调也不回落** |
| 访客身份**在连接器侧没登记** | `actor_unregistered`（401） | 访客没在连接器登录过 | 访客自己去连接器登录一次（提示里带连接器地址） |
| 连接器**没开代调档位** | `obo_disabled`（401） | 部署没开这个能力 | 运维开启 |
| 访客的连接器账号被**停用** | `actor_disabled`（401） | 账号状态问题 | 运维恢复 |
| 该部署**没被授权**给这个应用 | `consent_missing`（401） | 缺一次确认授权 | 访客在连接器里确认（提示带地址） |

`actor_registration_missing` 与 `actor_unregistered` **必须分开报**：前者是"我们这一环断了"，
后者是"你还没登录过"。合并成一句，会把运维故障说成访客的操作问题，或者反过来让访客反复
登录一个永远不会有结果的页面。

## 拒绝码与"这是谁的活"

平台侧（`gateway/packs-internal-routes.js`）刻意让**没发起调用的拒绝**看起来也不像一次成功的
往返——监控看状态码就能分出层次：

| 码 | HTTP | 谁的活 |
|---|---|---|
| `deployment_identity_required` / `tool_required` / `binding_unknown` | 400 | 调用方（分身/编排）传参不对 |
| `actor_registration_missing` / `binding_unwired` / `binding_secret_missing` | 409 | 运维（登记链 / 包声明资源缺口 / 部署凭证缺失） |
| `actor_header_missing` / `actor_unregistered` / `actor_disabled` / `obo_disabled` / `consent_missing` | 401 | 访客或运维，按上表分 |
| `connector_unreachable` / `connector_preflight_rejected` / `connector_tool_error` | 502 | 连接器侧 |
| `connector_timeout` | 504 | 连接器侧（慢） |
| `connector_not_configured` | 503 | 运维（该部署没有连接器行） |

只有两条提示会**带上连接器地址**（`actor_unregistered` / `consent_missing`），因为只有这两条
的修法发生在连接器自己的界面里；其余码由运维或平台修，给访客一个链接只会把他送到一个帮不
上忙的页面。地址取自该部署 `mcp.json` 里的连接器行（即这次调用**实际打过去**的那个 host），
所以链接不会指向另一台机器。

## 开通前提（五条，缺一不通）

1. **包在清单里声明 `connector_bindings`，而且这个包得有 `agents`**——两条缺一都不铸。铸造的
   单位是 `(pack, agent, key)`（`mintTargets = [...servingIds]`），**没有 agent 就没有铸造目标**。
   2026-11-16 实测：模板仓那三个已上架的 connector-pack（`y8gnMHFMze-Mylsd6JXpkA` /
   `3RZRBdc66rKdLV5I8tuKIg` / `cv0kj9mRHGrz6nNMA7glVg`）的 manifest 里**只有
   `connector_bindings`，没有 `agents`、没有 `facade`** ⇒ 装它们不会有任何连接器能力：拿它们打
   `POST /api/gateway/binding-mint-batch` 回 `{"ok":true}`，那是「没有目标于是真空为真」，不是
   「铸上了」。要跑通得用一个**带 facade agent 的包**，并声明**至少一条非 optional 的**绑定
   ——`mintableBindings()`（`deployment-bindings.js:133`）的过滤是
   `.filter(row => !row.optional && row.status === "satisfied")`：**`optional` 的绑定永远不会
   被铸**，所以"全 optional、未接通也能装"的包装完是「可用但从不代调」，不是「通了」。（今天产线
   26 个部署里 0 个声明，所以这条路径整体是"通电但没接负载"，不是缺陷。）
   **供给侧现状（2026-11-16 逐个读市场清单）**：三个已上架竖直 connector-pack 里，
   `仓配分销 v3` 有 2 条必需（`kingdee-cloud` / `payments-merchant`）+ 3 条 optional，
   能真正代调；**`餐饮连锁 v2`（`pos-sales` / `payments-merchant`）与 `跨境电商 v2`
   （`shopify-store` / `cn-commerce-store`）的全部绑定都是 optional** ⇒ 这两个包**结构上
   永远铸不出 `deploy:` PAT**，即使给它们补上 agent 也一样。要拿它们做代调演示，得先由
   模板仓把至少一条改成必需（或新增一条必需绑定再重发版本）。
3. **那条非 optional 的绑定要先被 grant 成 `satisfied`**——部署期只铸 `connector_binding_ledger`
   里 `status:"satisfied"` 的行，那行由**互动授权**写入（`POST /api/connector/bindings/grant`，
   源码原话是 "That path needs a person present"）。缺这一行时部署**照样成功**，只是没有任何
   `deploy:` PAT 被铸出来，连接器不会被调。
2. **部署者在连接器里有账号，而且要在"铸造那一层"看得见**——部署期铸
   `deploy:<pack>:<agent>:<binding>` 的父身份就是部署者自己。铸失败**不阻断部署**，只在部署结果
   里如实报告（`no_account` / `empty_scope` / `connector_not_configured` 三种码，各有各的修法）。
   容易踩的是"账号在哪儿"：服务化部署（`POST /api/packs/:id/versions/:v/deploy`）在
   `FACET_BASE_URL` 在役时**由 facet 承接**，而 facet 自己没有凭据库，只能经
   `PLATFORM_INTERNAL_URL` 问平台 ⇒ **账号存在 cell 里不算数**（2026-11-16 实测：平台
   `user_connector_credentials` **0 行**，35 个 cell 的 app.db 里只有 2 个身份有账号，且 35 个
   cell 的 `connector_binding_*` 密钥全为 0）。所以在壹座里连一次连接器之后，要连的是"部署时会
   被问到的那一份"。
3. **连接器侧开了代调档位**——否则每次都被 `obo_disabled` 拒。
4. **访客在连接器登录过**（想以本人名义时）——没登录过就是匿名或未登记，落到上表。
5. **门面（萬星 facade）在役的版本里有"回合开始登记"那一半**——见下一节。这一条最容易漏：
   它不在平台里，也不在连接器里，而在第三个仓。

## 四个产物的铺开顺序（缺一半长什么样）

这条能力跨四个产物（三个仓 + 一个同样吃这套代码的服务），任何一半没铺，症状都不在"以为它会
在"的地方：

| 产物 | 它负责的那半边 | 缺了会怎样 |
|---|---|---|
| `paas`（壹座网关） | 登记表、四种身份的判定、代调头、拒绝码 | 连接器动作这条路整个不存在（没人发起调用） |
| `open-connector-mt`（连接器） | 认代调头、把执行归到那个 actor 的租户 | 票换到了而执行还记在服务身份上 |
| `fd-wanxing`（门面） | **回合开始时把 `visitor_scope → actor` 登记上去** | **所有访问者（含已登录）都收到 `actor_registration_missing`** |
| `facet`（谦面服务） | **在线上真正接住 `/api/packs/*` 的那一层** | **两条新路由直接 404**（`Cannot POST …`，连接器一次都不被调） |

最后一行为什么是它而不是网关：**`FACET_BASE_URL` 一旦配置，网关就不再自托管 pack 面**——
`gateway/facet-proxy.js` 用 `app.all("/api/packs")` + `app.all("/api/packs/*")` 把整段转发给
facet，`gateway/index.js` 里那句 `registerPackRoutes(app, …)` 落在**不代理时才走的分支**里。
所以"平台片里有这段代码"**不等于**"线上这个路径有这段代码"：要判的是 facet 那一侧的构建。

门面缺了那一半为什么不"回落到部署者"：门面本来就在每个回合的 `metadata.visitor_scope` 里带了
那个不透明 scope（"我的事项"面板早就用它），平台看到**有 scope 但没有登记**，按设计 fail-closed
——"没人说这个访客是谁"不等于"这个访客是匿名"。所以症状是一次都不成功、且提示说的是"登记链
断了"，而不是悄悄以部署者身份执行。

2026-11-15 实测（要重跑就照这四处查）：

- **网关那半个在役、但它不在线上接这条路径**：产线平台片 `sha-0ddcecf`（`baseCommit`
  `45e81cb88`，2026-11-15T01:44Z）的 `/app/gateway/packs-internal-routes.js` 里 11 条 internal
  路由都在（含 `visitor-actor` 与 `connector-action`）——**这段代码是死的**，因为线上
  `FACET_BASE_URL=http://10.43.71.119:3200` 让它绕开自托管分支。
- **连接器那半个在役**：`sha-b22839c`，`GET /api/tenant/service-whoami` 由 404 变 403
  （403 = 面存在但拒绝了非服务令牌），启动日志有 `service OBO: allow-all` 那行。
- **门面那半个不在役**：在役 tag `sha-3660511`，其 `services/wanxing-facade/routes.js` 里
  **没有** `visitor-actor` 这一处调用；当时在 `fd-infra-deploy` 里待滚的 `sha-d387adb`
  （源 `53eeb89`）同样没有。可滚的底座已备好：`fd-wanxing` 分支
  `roll/facade-connector-identity-base53eeb89`（= 在役源 `53eeb89` + 四笔：登记、登记失败的
  HTTP 状态、匿名横幅、observer 白名单），实跑：身份 7/7、observer 16/16、web 16/16、门面
  65/66（那 1 条 `retention 2.2` 在未打这四笔的同一基线上同样红，与本次无关）。
- **facet 那半个不在役，且它就是线上 404 的直接来源**：`fd-prod/facet` 跑
  `law-bench/platform:sha-9ab29cd`（与平台**同一个镜像仓、不同 tag**），`BUILD-INFO.baseCommit`
  `400b3a71`、`builtAt` **2026-11-13T16:32:08Z**；它那份 `packs-internal-routes.js` 只有 8 条
  internal 路由、`visitor-actor` 计数 **0**。直接打 `http://10.43.71.119:3200` 复现：
  `matters/…/open` → 401，`visitor-actor` / `connector-action` → 404 `Cannot POST …`。
  ⇒ 这条路径要么把 facet 滚到含这两条路由的构建（同镜像仓里 `sha-0ddcecf` 那份就有），
  要么先把 `FACET_BASE_URL` 摘掉让网关自托管——后者会把整个市场面切回网关，是另一个决定。


## 平台刻意不做的事

- **不自动给访客建身份**。未知就是未知；自动建会把"这个人是谁"的裁量权从连接器的 OIDC 登录
  挪到平台手里。
- **不给访客发长期令牌**。代调头是一次性的，跟着回合走。
- **不在有身份但链路失败时回落**。失败就如实失败。
- **不把身份写进运行时 profile / 注入行**。原始身份标识只存在于平台内存里的一次调用，
  同一进程服务该分身的**所有**访客，任何"spawn 时快照"的做法都会串号。

## 怎么验一次（真机）

**先确认第 5 条**：门面在役版本里有登记那一半。否则两个访客都会撞上 409，读起来像身份问题
而其实是版本问题——这一条一排除，剩下的才是身份。**再确认 facet 那一条**（`FACET_BASE_URL`
在役时线上 `/api/packs/*` 全归它）：一条 `POST /api/packs/internal/visitor-actor/probe/probe`
在**线内**返回 404 就说明它还没滚到含这两条路由的构建，此时在网关侧怎么查都没用。

一次真部署 + 两个访客就够，看三处：

1. **两个访客各一回合**，让分身各调一次连接器动作；
2. 看返回文本里的 `executedAs`：登录访客应为 `as the visitor`，匿名为
   `as the deployer (this visitor has no connector identity)`；
3. 看**连接器侧**那条执行记录的租户：登录访客的调用必须归到**访客**租户，不是部署者租户；
   且两个访客之间不得串号。

再加一条静态检查：该部署的运行时 profile 与注入行里**不得**出现原始身份标识，登录访客与
匿名访客的 profile 必须没有身份差异。

### 已经验到哪一步了（2026-11-16 线上实测，直接用服务凭证打 facet）

不需要真部署就能验的那半边**已经跑过**（pack `Ut_bJMuW5KxAD83KImPmlg` / agent `reception`，
在 facet pod 内 `Bearer $AGENT_SERVING_REGISTRY_TOKEN` 打 `127.0.0.1:3200`）：

| 探针 | 结果 |
|---|---|
| 登记 tenant（`actor: "<sub>"`） | **200** |
| 登记匿名（`actor: null`） | **200** |
| 登记时不带 `actor` 键 | **400** `actor is required: a subject, or null for a visitor with no identity` |
| `actor` 传成对象（`{sub:…}`） | **400** `actor must be null or a non-empty subject of at most 200 characters` |
| 不存在的 pack | **404** `no such deployment` |
| 撤销登记（DELETE + scope） | **200** |
| 带 scope 调连接器动作（该包**没有**绑定） | **409** `binding_unwired` |

**两条读法（否则会误判）**：
- **`binding_unwired` 在身份判定之前发火**。所以「没有绑定」的包上，`actor_registration_missing`
  根本轮不到出现——**别拿「我只看到 binding_unwired」证明身份链断了**。要观察身份四种答案，前提是
  那个部署**真的有非 optional 绑定且已 grant 成 satisfied**（见前提 1/3）。
- 剩下的**只有一段没验过**：有绑定时的 `executedAs` 与连接器侧租户归属，也就是下面第 1–3 步。
  它卡在三件人的动作上（连账号 / 写带 agent 且带非 optional 绑定的包 / 有会话地部署），
  不是代码。
