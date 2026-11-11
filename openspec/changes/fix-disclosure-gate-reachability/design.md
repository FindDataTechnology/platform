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
