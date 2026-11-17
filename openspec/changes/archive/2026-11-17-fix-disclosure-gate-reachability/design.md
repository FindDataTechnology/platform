## Context

裁决通道是「runner 在把对外文本交出去之前，问 cell 这段能不能发」。它天然是**机器对机器**的调用，
却长在一条只服务**人**的入口后面。今晚实测证明：凭据配齐也过不去。

## D1 · 为什么 cell 层的豁免救不了它

`AUTH_EXEMPT_PREFIXES` 是 **cell 进程**里的门。请求要先经过网关（`platform` 的 3100 是
`node gateway/index.js`），而网关末尾有一条兜底：

```js
app.use(async (req, res) => {
  const user = resolveUser(req);          // Logto cookie / MP JWT
  if (!user) return rejectUnauthenticated(req, res);
  dispatchToCell(req, res, user);         // 按用户身份路由到 cell
});
```

没有用户就没有路由——而"路由到哪个 cell"正是裁决的前提（策略按 cell 存）。
所以这不是"补个豁免"能解决的：**缺的是路由键**。

## D2 · 路由键：部署点名，服务端解析，绝不信任调用方

三个候选，选 B：

| 方案 | 否决/采纳理由 |
|---|---|
| A 调用方在请求体里给邮箱，网关直接信 | ❌ 伪造即越权：任何拿到 bearer 的进程都能问别人的策略，甚至能借别人的策略拿到放行 |
| B 部署在**请求头**里点名 owner，网关用 bearer 验证后转发 | ✅ 与既有先例同形：`x-input-request-owner` 就是"descriptor 不带部署者邮箱，owner 由部署环境点名" |
| C runner 直连 cell 端口 | ❌ 绕过网关等于绕开唯一定义身份的层；且 runner 不知道 cell 地址 |

**为什么 B 不是"信任调用方自述"**：头的可信性**完全来自 bearer**——没有有效 bearer，头被忽略、
请求 401。bearer 是部署注入的，只有该 runner 有。这与 `x-forwarded-*` + 网关 secret 的关系同构。
但要在规格里写死一条：**头只在 bearer 通过后参与路由**，且路由目标必须是已存在的 cell，
不存在即 404，不得回落到"默认 cell"（回落会让 A 的文本按 B 的策略裁决）。

## D3 · 机器门的位置与形状

- 位置：兜底 `app.use` **之前**（先例：`gateway/bot-webhooks.js` 就是排在兜底前的机器入口；
  排在后面等于没注册）。
- 鉴权：`MANDATE_VERDICT_TOKEN`，常数时间比较走唯一实现（`secretMatches`）；
  未配置 → 503（不是放行），错误 → 401。与 cell 内端点姿态一致。
- 不做的事：不再加一层用户身份校验（那正好是要解决的问题）；不复用 gateway secret
  （它属于另一条信任链，混用会把两扇门绑死）。

## D4 · 体检必须探可达性

`verdict-token` 项的现有判据是 env 非空。今晚它把"配了凭据"读成了"通道可用"，
而实测一次都没通过。改为：带 bearer 真打一次端点，2xx 且 `decision` 字段形状合法才算 ok；
否则 blocked，detail 写清是哪一段失败（无凭据 / 401 / 超时 / 非 JSON）。

**为什么必须真打**：这条链上每一段失败都长得像"没配"。`/models` 200 当推理可用、
`READY` 当队列健康——本仓栽过不止一次。

## D5 · 明确不做

- **不缓存裁决**：缓存的过期窗口就是越权窗口，且无法被测试覆盖（原设计已写明）。
- **不让网关自己判策略**：网关没有 cell 的策略数据，判出来的话就是第二套真相。
- **不改 `AUTH_EXEMPT_PREFIXES`**：cell 层豁免是对的，缺的是网关层的门；改前者会让人以为
  "豁免已就位"（今晚就是被这个假象骗的）。

## 风险

- **风险**：新增一扇不需要用户身份的门 → 攻击面 +1。**缓解**：它只做一件事（问策略），
  只回 `{ok, decision, reason, violations}`，不读数据、不写数据；凭据常数时间比较；
  头只在 bearer 通过后生效；路由目标必须真实存在。
- **风险**：owner 头点错 → 按别人的策略裁决。**缓解**：记为规格场景，验收时用"两个 cell 各一条
  策略、断言互不串"的用例钉住（正反各一次），而不是只测 happy path。

## D2 修订（2026-11-11 20:2x，**被生产数据判掉**）

写完实现、准备上片前做了一次前提核对，结论是：**env 级的 owner 在这个部署里没有正确取值**。
证据（只读查询，pod `platform-7bcbd44889-8h8fp`）：

```
cell_registry:      total=34   running=2
  running:          aloadtree@gmail.com, platform-test@findmail.com
pack_deployments:   deployed_by 只有 1 个值 —— ops-seed@finddatatech.cloud（无 cell）
packs.author_email: aloadtree@gmail.com x4, ops-seed@finddatatech.cloud x1
```

三条口径互相不咬合：

| 事实 | 后果 |
|---|---|
| runner 服务的是**部署**（`/api/agents`，按 `metadata.packId` + `runner_id`） | 归属只能从部署推 |
| 今天唯一的部署属主是 `ops-seed@…`，**它没有 cell** | 填它 → 门回 404，通道仍然不可用 |
| 唯一在跑的真人 cell 是 `aloadtree@gmail.com` | 填它 → 拿**别人的**策略裁决一个不属于他的 agent——正是本 change 要防的那件事 |

⇒ **env 级 owner 只在一个条件下成立：该 runner 服务的所有部署属同一个 owner，且那个 owner 有在跑的 cell。今天两条都不满足。**

### 改法（取代原 D2 的取值方式，保留"不信任调用方自述"这条原则）

owner 不该由**部署环境点名**，而应由**服务端从被服务的条目解析**：

1. runner 在裁决请求里只说它确定知道的那件事——它正在服务的 agent 条目（`key` / `metadata.packId`）；
2. 平台侧由 packs 注册表（`pack_deployments.deployed_by` → `cell_registry.owner_email`）解析出 cell；
3. 解析不到（属主没有 cell）→ 404，失败关闭。

为什么这比 env 更好：条目→属主是**数据**，不是配置；同一个 runner 以后服务多个 owner 也不会串。
代价：网关要能读 packs 注册表（它在 mcp-registry 侧，不在网关进程里），需要一次跨服务查询或缓存
——这是本改动的真正难点，也是它值得单独一轮的理由。

### 本轮停在哪儿

- 代码（网关机器门 + 体检真探）**已在发布线**且**惰性**：不配 token 时门回 503，不配 owner 头回 400，
  都不会猜到任何 cell。已上产的那一片（`b14db276f`）比这条线早一笔，不含它。
- manifest 的 `MANDATE_VERDICT_URL` / `MANDATE_VERDICT_OWNER` 与凭据**都不上**——按上面的证据，
  现在上等于往生产写一个必然错的值或一个必然 404 的值。
- 体检三态已经能如实反映：没配 → blocked；配了没探 → warn；探了不通 → blocked。所以「未上」不会被误读成「已通」。

## D2 定稿（2026-11-11 20:4x）：owner 由 cell 的 local feed 自报

上一节说"改法是服务端从部署条目解析，代价是网关要能读 packs 注册表（跨服务）"。
查完代码发现**不用跨服务**：`/api/agents` 就是每个 cell 自己的 local feed
（`server/local-agent-feed.js`，挂在 `/local-registry`），而 `server.js` 挂载它时
`ctx.cellUserEmail` 就在手边。

于是改成最省的一版：

```
cell 的 local feed  →  /api/agents 回包多一个 owner（本 cell 的主人，归一化小写）
runner 拉名单时     →  registry client 记住 feedOwner
裁决请求           →  x-mandate-owner: feedOwner（拿不到就不带）
网关机器门         →  凭据通过后才读这个头；目标是"该 owner 且 running"的 cell；否则 404
```

为什么这版更好：

| 维度 | env 点名（已废） | feed 自报（现行） |
|---|---|---|
| 取值正确性 | 单值覆盖所有部署，属主一多就错 | 每家 cell 各报各的，天然不串 |
| 信任边界 | 部署可以随便写一个别人的邮箱 | 仍是 bearer 通过后才读头；值来自读面而非人手 |
| 失败形态 | 填错 → 用别人的策略裁决（**最危险**） | 拿不到 → 不带 → 400 → 失败关闭 |
| 改动面 | 一份 manifest | 一个回包字段 + client 记忆（无跨服务、无缓存失效问题） |

`MANDATE_VERDICT_OWNER` 这个 env 保留为**兜底覆盖**（本机调试用），不再作为主路径；
manifest 里**不需要**它。

契约测试：`scripts/test-mandate-owner-from-feed.mjs` —— feed 报 owner（归一化/null）、
client 记住它、两份 feed 的 owner 互不串。
