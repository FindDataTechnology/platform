# Design

## D1 为什么不在 `GET /api/connections` 上加这个投影

`GET /api/connections` 已经被三处消费：应用中心徽章（`AppCenterPage`）、设置页门总览（`CredentialDoors`）、
绑定账本视图（`ConnectorBindingsView` 读同一个响应里的 `connector.bindings`）。它是**纯本地读**：
所有条目都来自各凭据模块的 SQLite 行。

本投影不同——它要对连接器发一次 HTTP（`GET /api/tenant/connections`，8s 超时）。挂到聚合端点上，
意味着**一个不可达的连接器会拖慢每一个读连接状态的页面**，包括那些根本不关心连接器的。所以独立成
`GET /api/connector/inventory`，由卡片在挂载时自取，失败只在那一块显示「无法读取」。这与既有纪律一致：
`ConnectorBindingsView` 也是自取（它读 `/api/connections`，但账本解析在服务端已缓存）。

## D2 复用既有连接器客户端，不写第二套

```js
// server/routes/connector.js
import * as bindings from "../../connector-bindings.js";
const client = bindings.tenantClient(email);        // origin + active PAT, or null
if (!client) return res.json({ state: "unknown", code: "no_credential" });
const r = await client.connections();               // {ok:true, body:{connections:[...]}} | {ok:false, code}
if (!r.ok) return res.json({ state: "unknown", code: r.code });   // unauthorized / unavailable / not_found
return res.json({ state: "ok", connections: project(r.body.connections) });
```
- `tenantClient(email)`（`connector-bindings.js:111`）已经同时解决 origin 与「用哪个 token」——它用
  `liveConnectorToken`，即**当前 active 账号**，与 profile 注入用的是同一枚。null 是「问不了」，不是空。
- `createConnectorClient().connections()` 已经把四种失败折成码（`unavailable` / `unauthorized` /
  `not_found`），且 `unauthorized` 恰好对应「PAT 失效」——正好是规格要求与「空」分开的那一类。
- **不加新的连接器调用形态**：本变更新增的只有消费方，不是协议。

## D3 「被包声明」怎么算，以及为什么按 provider 而不是连接名

```js
// 已应用包的声明面 → 解析后的 provider 集合。与账本同一份来源。
const declared = new Set(
  bindings.listBindings(email)                    // ledger 行：packId / bindingKey / provider / role
    .map((row) => row.provider)                   // 角色绑定解析后 provider 已是客户选定的系统
    .filter(Boolean),
);
```
按 provider 判定的理由：包声明的是**系统能力**（`kingdee-cloud` 能不能读写），不是某一根连接的别名。
用户给同一个 provider 建了两根连接（`default` + `沙箱`），两根都算「包要求」——因为它们指向同一个
被要求的系统。反过来，按连接名判定会让「改了连接名」看起来像「包不要求了」。

角色绑定（`providerRole: true`）在 ledger 里 `provider` 已解析成客户选定的系统（`connector-bindings.js`
的 `resolveBinding` 写入），所以这里不需要二次解析。

## D4 UI 落在哪

`web/src/components/extensions/ConnectorConnectPanel.tsx`（既有卡片组件，284 行）内新增一段，位置在
**账号列表之后、手动粘贴区之前**：

```
┌ 萬星·连接器 ──────────────────────── [连接新账号] [连接器面板↗] [手动粘贴] ┐
│ 连接器账号——托管 SaaS 凭据…                                              │
│ · me@example.com   [当前] [已连接]                           [设为首选][断开] │
│ ─────────────────────────────────────────────────────────────────────── │
│ 已连的 SaaS                                    [去连接器浏览]              │  ← 新增
│ · github   default           自建                          [前往连接器 ↗]  │
│ · kingdee-cloud   default    包要求                        [前往连接器 ↗]  │
│ ─────────────────────────────────────────────────────────────────────── │
│ （手动粘贴区，折叠）                                                      │
└────────────────────────────────────────────────────────────────────────┘
```
- 状态三态各自一句：`unknown`（无法读取：说明是没账号 / 凭据失效 / 连接器不可达）、`ok+空`（还没有连接）、
  `ok+行`（列表）。**不合并**——这是规格里钉死的场景。
- 空态与未知态都保留「去连接器浏览」入口（`{connectorUrl}/me#catalog`），因为「还没连过」正是最需要
  这个入口的时候。
- 行内深链用 `{connectorUrl}/me?add=<service>`（另一边 `restore-app-directory-wall` 交付）。

## D5 哪些文件被触碰

| 文件 | 归属 | 动作 |
|---|---|---|
| `server/routes/connector.js` | 既有 fork 文件 | 新增 `GET /api/connector/inventory` 一节 |
| `connector-bindings.js` | 既有 fork 文件 | **不改**（`tenantClient` / `listBindings` 已够用） |
| `web/src/components/extensions/ConnectorConnectPanel.tsx` | 既有 fork 文件 | 新增清单段 + 自取 |
| `web/src/locales/{zh-CN,en,es,fr,ja}/common.json` | 既有 | 新增 `extensions.connector.inventory.*` 键 |
| `web/src/lib/connect-panels.ts` | 既有 fork 文件 | **不改**（不新增 panel id） |

无数据库变更，无迁移。

## 风险

- **每次打开卡片多一次外部调用**：8s 超时，失败只影响这一段。卡片已有 `refreshConnectorConnection()`
  自取，本清单与它并行发出，不串行等待。
- **PAT 是 active 账号的那一枚**：用户有多个账号时，清单反映的是**当前注入的那一个**，不是所有账号的并集。
  这是对的（与 agent 实际能用的能力一致），但文案必须说清「当前账号」，否则会被读成「我的全部连接」。
- **连接器 origin 缺席**：`connectorUrl` 为 null 时整段按未知处理 + 不渲染深链，不退化成空列表。
