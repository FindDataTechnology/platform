# Proposal

## Why

壹座设置 → 连接的「萬星·连接器」卡片今天只有两半：**账号**（slot 列表，写的是你自己在连接器登录过的身份）与**绑定账本**（写的是已装包的 `connector_bindings` 声明）。**自建场景完全不可见**：用户为了自己用，在连接器里连了 GitHub / 飞书 / Notion，但只要没有任何已装的包声明它，壹座里一个字都不显示——用户会以为自己连的东西丢了，或者以为壹座「不支持」它。

数据其实已经在手边：`connector-bindings.js` 的 `tenantClient(email)` 早就用用户的 PAT 打 `/api/tenant/connections`（`createConnectorClient.connections()`），但**只有角色绑定解析在调它**；没有任何读面把它投影成「我连了哪些 SaaS」。

同时，连接器侧 `/me` 已经补上了「按 provider 浏览 + 连接」的目录墙（`open-connector-mt/restore-app-directory-wall` 交付，含 `/me?add=<service>` 深链），所以壹座这一半**不需要自己重建目录**，只需要一张清单 + 一条深链。

## What Changes

- **新增只读投影** `GET /api/connector/inventory`：用调用者自己的 active connector 账号 PAT 向连接器问 `/api/tenant/connections`，投影出该用户已配置的 SaaS 连接（service、连接名、authType），并标注每一条**是否被某个已装包声明**（与绑定账本同一份 ledger，只读 join）。
- **「萬星·连接器」卡片新增一段「你在连接器里已连的 SaaS」**：每行 provider 名 + 连接名 + 来源标注（包要求 / 自建），行尾一条 `前往连接器` 深链（`{connectorUrl}/me?add=<service>`，零粘贴直达该 provider 的表单）。
- **未知与空分开**：拿不到（无 active 账号 / PAT 失效 / 连接器不可达）渲染「无法读取」；读到空数组渲染「还没有连接」。二者 MUST NOT 合并。
- 不改任何凭据存储、铸造、注入与失效处理；不新增页面级入口；不重建 provider 目录。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `connection-center`: 「Connections section is the single home for user-level connections」补一条读面——连接器卡除账号与绑定账本外，还 SHALL 呈现该用户**已连的 SaaS 清单**（来自连接器自身的 `/api/tenant/connections`，只读），每行 SHALL 可深链直达连接器侧该 provider 的连接表单；读不到与读到空 SHALL 呈现为不同的状态。

## Impact

- 新增：`GET /api/connector/inventory` 路由（`server/routes/connector.js`，既有 connector 路由文件的下一节）。
- 复用：`connector-bindings.js` 的 `tenantClient()` / `createConnectorClient().connections()`（**不新增对连接器的调用形态**）；`connector-credentials.js` 的 `liveToken()` 与 `connectorRow()`（连接器 origin）。
- 前端：`web/src/components/extensions/ConnectorConnectPanel.tsx`（或在同文件内新的一段）＋ 五语 locale 键。
- 不新增数据库表/列，无迁移。
- 不改：绑定账本投影、grant/revoke、profile 注入、`connections` 聚合端点的既有条目形状（新增字段一律 additively 挂在 connector 条目上）。
