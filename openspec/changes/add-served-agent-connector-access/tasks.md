# Tasks — add-served-agent-connector-access

> 实施前必须先落三个决策（proposal 末节 / design D7）。决策 0 未定时，1.1 之后的任务都不该开工。
>
> **2026-11-14 实施落在独立 worktree** `paas-connector-obo`（分支 `feat/served-agent-connector-access`，基线 `origin/main@dabb44bd3`）——主工作树当时有 5109 项改动且在别人的特性分支上，按多会话协定不碰。

## 0. 决策闸（人工）

- [x] 0.1 定 actor 载体：**门面登记**（scope → actor）。理由见 proposal §决策 1：守住 C2「raw sub 不进服务平面」，runner 与 profile 里一行 sub 都没有。
- [x] 0.2 定未登记身份的处置：**报错提示，不做 JIT**。理由：JIT 会把连接器的身份权威从 OIDC 挪到「谁先带 sub 调过来」。
- [x] 0.3 定 `SERVICE_OBO` 档位：**先 `allow-all`**，同意界面就绪后再翻 `consent`；同时要求部署的服务令牌按最小范围铸造。

## 1. 先验明事实（决定 D4 的键）

- [x] 1.1 键的结论：**用现成的 `visitor_scope`**，不需要新增 contextId 表。依据是代码核对（`fd-wanxing/services/wanxing-facade/chat.js:698` 对所有档位都哈希出 32 位 scope；`agent-runner/manager.js:999` 把它按回合写进 `activeSessions` 的 `${key}\u0000scope`），不是起 served agent 实跑。
  - **尚未做的那一半**：两个访客各一回合、打印两侧标识的实跑核对。留作发布前 smoke（见 6.5）。
- [x] 1.2 对照样本：**今天没有任何真实 facade pack 声明 `connector_bindings`**（`packs/facade-builder/manifest.json`、`packs/finddata-facade/manifest.json` 均为 `null`）。因此「facade 静态行」的现状样本就是空集——分类修正在当前部署上是**零行为变化**，不需要环境开关兜底。

## 2. 分类：把「有访客」与「无访客」分开

- [x] 2.1 `agent-runner/compose.js`：`connectorBindingEntries(bindings, secretValues, { facade })` 在 `facade: true` 时恒返回 `[]`；`manager.js` 的调用点传 `Boolean(descriptor.facade)`。验证：`scripts/test-connector-binding-entries.mjs` 两用例——facade 即使密钥齐全也为空；非 facade（含不传 flag 的旧调用）逐字节相等。
- [x] 2.2 **保留部署期铸造**（任务文里允许的括号选项），不标记 `mediated` 字段：anon/A2A 回落路径仍需要这枚令牌，删了会让「本来就该以部署者身份执行」的回合失去连接器能力。facade 的差别只在于**不注入静态行**。验证：无需新代码——铸造入口 `mintableBindings` 由 manifest 驱动，今天无 facade pack 声明即无铸造。
- [x] 2.3 迁移由构造保证：facade 描述符不再携带静态行，已部署的 facade agent 在下次重部署时产出的 `mcp.patch.yml` 就没有连接器行；旧行随旧 profile 目录被替换。**当前无对象可迁**（见 1.2）。

## 3. 回合身份登记（facade → paas）

- [x] 3.1 内部登记面：`POST /api/packs/internal/visitor-actor/:packId/:agentId`，body `{scope, actor, agent_path?}`；**`actor` 键必须显式出现**（`null` = 门面声明「这访客没有身份」，缺键 = 400）。验证：`scripts/test-visitor-actor-route.mjs` 4.1/4.2/4.3。
- [x] 3.2 回合边界：登记按 `(packId, agentId, agentPath, scope)` 键控、TTL 2h（> 任何可配 turn budget），每次回合开始刷新；另有 `DELETE` 供回合结束收口。验证：`scripts/test-visitor-actor-registry.mjs` 3.1/4.1、`agent-runner` 侧跨部署不串号 2.1/2.2。
- [x] 3.3 通道用既有内部服务凭据（`createInternalAuth`，与 `visitor_scope` 同域），无新增对外面。验证：路由用例 1.1、5.2 断言无凭据 401 且不落任何登记。
- [ ] 3.4 **门面侧接线**（`fd-wanxing/services/wanxing-facade/chat.js`，另一仓）：回合开始调 3.1，tenant 档带 sub、anon 档带 `null`。当前未做——本条是整条链唯一还缺的一段。

## 4. 中介工具（runner 侧回调 + paas 侧执行）

- [x] 4.1 runner 挂 `onConnectorCall`（照 `onMatter` 形状，仅 `descriptor.facade`）：`agent-runner/connector-actions.js` + `harness/dsh.js`（`connectorCall/send` 分发与 `connectorCall/result` 应答）+ `harness/registry.js` 转发 + manager 两个 spawn 点。子侧工具面 `connector_bindings` / `connector_call` 由 `connector.patch.yml` 插入（`ConnectorSdkServer extends MattersSdkServer`）。验证：`scripts/test-connector-actions.mjs`（12）、`scripts/test-connector-tools.mjs`（11）、`scripts/test-connector-patch.mjs`（5）。
- [x] 4.2 paas 侧执行：`lib/connector-mediation.js` 按登记取 actor，经 `GET /api/tenant/service-whoami` 预检后以 `service_pat` + `x-oo-connector-actor-sub` 调连接器。验证：`scripts/test-connector-mediation.mjs` 3.1 断言预检与工具调用都带 actor 头、bearer 是绑定 PAT。
- [x] 4.3 四态可区分且都不发起成功路径调用：`actor_registration_missing` / `actor_unregistered` / `obo_disabled` / `connector_unreachable`（另有 `consent_missing`、`actor_disabled`、`actor_header_missing`）。验证：同套用例 4.1/4.2/5.x/6.1/6.2/6.3，理由码互不相同。
- [x] 4.4 失败不回落：四条失败路径都断言 `calls.length === 0`（连接器 fake 一次都没被调）。**能红已实测**：把 `missing` 合并进回落分支，4.1/4.2 立刻红。

## 5. 使用面如实呈现

- [x] 5.1a **模型侧**已如实：`connector_call` 的返回文案区分三态——`as the visitor` / `as the deployer (this visitor has no connector identity)` / `as the deployer (no visitor on this turn)`。拒绝时第一行是「The connector call was not made: <hint>」，不是成功口吻。验证：`scripts/test-connector-tools.mjs` 2.3/2.4。
- [x] 5.1b **访客侧横幅**：落成 `wanxing-web/src/views/EmbedView.jsx`（`fd-wanxing` `004f561`，分支 `feat/connector-actor-registration`）：`tier === "anon"` 时在标题栏下显示「未登录：如需访问外部系统（订单、库存等），将以部署者身份执行，而不是你本人。」
  - **订正先前的判断**：我一度把这条记成「缺一条回合级执行方式信号从 runner 回到门面」，属**误判**。实测 `/status` 早就对两档都返回 `tier`（`fd-wanxing/services/wanxing-facade/chat.js:365-404`：anon 返 `tier:"anon"`，tenant 返 `tier:"tenant"`），组件首屏就已知道自己在哪一档；这条**不需要新通道**，是一个条件渲染。
  - **措辞是条件式的**（「如需访问外部系统」）而不是「本次以部署者身份执行」：从不碰连接器的回合没有可披露的东西，写成断言式是另一种不实。
  - **`#/chat/<slug>` 不需要改**：那条车道在未登录时直接显示「登录萬星后即可与 agent 对话」的门，匿名用户根本进不去对话，因此没有「匿名回合」这一形态。
  - **收起态不渲染**：`open` 为假时只渲染启动按钮、没有对话，也就没有可披露的回合。
  - 验证：`wanxing-web/test/views.test.jsx` 两向断言（匿名含提示与「而不是你本人」；同一 slug 带存量租户凭证则不出现、且显示 email），`npm test` **57/57** 绿、`npm run build` 通过。
- [ ] 5.2 未登记身份显示「先在连接器登录一次」并带入口。**文案侧已在**：`SERVICE_IDENTITY_HINTS.actor_unregistered` 经工具结果的 `hint` 字段到达模型，模型会把「The connector call was not made: …」转述给访客。**缺的只是一处可点入口**（深链到连接器登录）：这不是通道问题，但需要客户端知道连接器的登录 URL——属配置/入口设计，独立一片。
- [x] 5.3 五语文案一次做齐（en/es/fr/ja/zh-CN）。**实测不适用本仓**：`fd-wanxing/wanxing-web` 没有 i18n 框架，对话页文案是中文硬编码（如 `约 ${n} 回合` 直接写在 `ChatView.jsx`），5.1b 落地处（`EmbedView.jsx`）同样硬编码中文——与周围文案同形。本条原是按壹座（paas，有 5 个 locale）写的；5.1b 落在 wanxing-web，故不需要。

## 6. 验收

- [ ] 6.1 归属用例：登录访客回合的连接器 run 落在访客租户（而不是部署者）。**先证明能红**：把 actor 头换成部署者令牌，该用例必须红。（当前最接近的是 mediation 3.1；端到端需 3.4 落地后才能验。）
- [x] 6.2 无访客路径回归：`connectorBindingEntries` 不传 flag 时产物逐字节相等；`descriptor.connector_bindings` 在行里没有 `key` 时序列化不变（`test-deployment-binding-descriptor.mjs`/`test-connector-role-mapping.mjs`/`test-agent-serving-asks.mjs` 共 32 项全绿）。
- [x] 6.2b **C2 边界**：平台成功回包里的 `actor`（原始 sub）与 `result`（原始 MCP 负载）不得进入子进程。以白名单收敛（`CHILD_VISIBLE_KEYS` + `toChildResult`），子进程只得到 `executedAs`。**能红已实测**：恢复原样转发，3.2b/3.2c/3.2d 三条立刻红。
- [ ] 6.2c **部署前提（D10）**：`OOMOL_CONNECT_JWT_ISSUER(连接器) == <门面 LOGTO endpoint>/oidc`，否则每个访客都得到 `actor_unregistered`（fail-closed 正确但会误导排查）。判据是那条 `service-whoami` 的 curl（见 design D10），属部署清单核对，不是代码任务。
- [ ] 6.3 `npm run lint`、`npm --prefix web run typecheck`、`openspec validate add-served-agent-connector-access --strict` 全过。
  - **已验**：`openspec validate --strict` 通过；`biome check` 对全部改动文件（14 个 + 后加的 `connector-actions.js`/`test-connector-actions.mjs`）通过；本变更相关 10 个用例文件 **112/112**。
  - **未验（环境所致，非遗漏）**：`web` 的 typecheck 在本 worktree 跑不出来——只软链了根 `node_modules`（typescript 7.0.2），而 `web/package.json` 钉 `^5.7.2`；补链主树的 `web/node_modules` 后仍报 7 条，全部在 `InputRequestCard.tsx`/`ProviderCard.tsx`（`settledInputRequests`、`toolCallId`、`modelMeta` 在链过来的 `.d.ts` 里不存在）——即主树比 `origin/main` 落后 475 个提交，依赖类型早于源码。**没有一条落在本变更的文件上**。要在干净安装下跑一次才算数。
  - 全仓 `npm run lint` 同样未跑：本 worktree 的依赖来自主树，全仓 lint 的结果会混入与本次无关的既有问题，无法归因。
- [ ] 6.4 归档时对账 totals 与 delta 一致（`+ 4 added`、`~ 1 modified`），并按规矩验证 `connector-bindings` 与本变更新能力两个 spec `--strict`。
- [ ] 6.5 发布前 smoke：起一个 served agent，两个访客各一回合，打印两侧 `visitor_scope` 与连接器侧 run 的 `patName`/租户，确认 1.1 的实跑那一半与 6.1 的归属同时成立。
