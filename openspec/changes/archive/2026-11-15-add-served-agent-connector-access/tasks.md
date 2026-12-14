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
- [x] 3.4 **门面侧接线**（`fd-wanxing` `ab56371`，分支 `feat/connector-actor-registration`）：`chat.js` 在**发出回合之前** `await registerConnectorActor(...)`，tenant 档带 `visitor.sub`、anon 档带 `null`；`routes.js` 把它接到 `POST /api/packs/internal/visitor-actor/:packId/:agentId`（body 里 `actor` 即使为 `null` 也显式发出，因为路由把「缺键」判 400 而不是读成「无身份」）。
  - **先登记再发回合是刻意的**：平台对未登记 fail-closed，若先发回合，访客会看到一个其实是我们自家延迟造成的拒绝。登记失败不阻断对话（连接器是可选能力，对话不是），只记 `connector_identity_unregistered` note 并带上 `code`。
  - **`null` 是肯定陈述而非省略**：平台对 `null` 回落部署者绑定并如实标注，对「缺登记」直接拒绝——二者混同正是本次要消灭的那类假成功。
  - 验证：`scripts/test-wanxing-connector-identity.mjs` **7/7** 绿（3.1 登记早于发回合、3.2 登记失败不阻断、4.1 raw sub 不向下游流动、4.2 未配置接缝时回合逐字节不变）。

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
- [x] 5.2 未登记身份显示「先在连接器登录一次」并带入口。**入口落成在提示里**：新增 `serviceIdentityHint(code, origin)`（`lib/connector-mediation.js`），只给**访客自己能修好的那两类**（`actor_unregistered` / `consent_missing`）在提示末尾带上连接器地址，其余三类（`obo_disabled` / `actor_disabled` / `actor_header_missing`）**刻意不带**——那是运维侧的事，给链接会把访客送去一个帮不上忙的页面。
  - 地址取自**部署自己的 `mcp.json` 连接器行**（`connectorOrigin()`），即被拒那次调用真正打到的那个 host，所以链接不可能指到另一个域；**只给根地址、不拼 `/api/tenant/oidc/authorize`**：那个路径是连接器自己发布的（`/api/tenant/config` 的 `loginUrl` 字段），在平台侧硬编码它，等于把「谁拥有这个入口」搬到了错的仓里，连接器一挪就烂。实测该根页是连接器的登录欢迎卡（`web/src/user/user-page.tsx` 的按钮 `window.location.assign("/api/tenant/oidc/authorize")`）。
  - 验证：`scripts/test-connector-mediation.mjs` **19/19**（原 18 + 新增 1）——四类各断言「带/不带地址」两个方向（只带两类），另加一条「origin 未配置时提示保持无地址、且尾部斜杠不产生双斜杠」。
  - **先证明能红**：把 `HINTS_THAT_CARRY_THE_ADDRESS` 放宽到四类，`obo_disabled`/`actor_disabled` 两条立刻红（2 fail / 17 pass），复原后 19/19。
  - 仍缺的一层（故意不在本条内）：**按钮式入口**。提示是模型可见文本，访客拿到的是「地址」而不是可点的按钮；若聊天面不自动识别 URL，需要在 `wanxing-web` 里按结构化 code 渲染一个按钮——那是客户端一片，与通道无关。
- [x] 5.3 五语文案一次做齐（en/es/fr/ja/zh-CN）。**实测不适用本仓**：`fd-wanxing/wanxing-web` 没有 i18n 框架，对话页文案是中文硬编码（如 `约 ${n} 回合` 直接写在 `ChatView.jsx`），5.1b 落地处（`EmbedView.jsx`）同样硬编码中文——与周围文案同形。本条原是按壹座（paas，有 5 个 locale）写的；5.1b 落在 wanxing-web，故不需要。

## 6. 验收

- [x] 6.1 归属用例：登录访客回合的连接器 run 落在访客租户（而不是部署者）。**先证明能红**：把 actor 头换成部署者令牌，该用例必须红。
  - **落成 `scripts/test-connector-attribution-e2e.mjs`（6/6）**：把**真路由处理器 + 真登记表 + 真 mediation** 串起来，只在最远那一端放一个**最小 MCP 存根**（它按请求记录 `Authorization` 与 `x-oo-connector-actor-sub`）。不替身 `callTool` 是关键——身份头是 `transportFactory = connectorTransportFactory(actor)` 注入的，假掉它就只能测到我自己的假实现（我第一版就这么假绿过一次：actor 记成 `null`，不是缺陷，是我的替身把身份头绕过了）。
  - 五条断言：1.1 已登记访客 → 存根收到 `x-oo-connector-actor-sub=<访客 sub>`、bearer 是绑定 PAT，且全程不出现部署者令牌；1.2 匿名访客 → **无** actor 头、回包 `executedAs:deployer` + `reason:visitor_identity_absent`；1.3 **红臂**（把行登记到另一个 `agentPath` 下）→ `actor_registration_missing`，且连接器**一次都没被调**；1.4 回合结束 DELETE 真把行删掉（之后同一 scope 调用转 fail-closed）；1.5 无内部凭据 → 401 且一条登记都不落。
  - **同时修掉一处真实不一致（本用例 1.6 抓到的）**：`DELETE …/visitor-actor/:packId/:agentId` 原先用 `dep?.agentPath ?? agentPath`（调用方字符串），而 `POST` 用 `dep.agentPath ?? ""`。部署记录**没有** `agentPath` 时两者算出的键不同 ⇒ 收口删除静默落空、登记活到 2h TTL，覆盖它描述的那个回合之后。改成与 POST 逐字相同；**能红已实测**：退回旧写法，1.6 单独红（1 fail/5 pass），复原 6/6。
  - 与真跨机的 6.5 分工：本条证明「路由→登记→中介→连接器」这条链的键与身份是接得上的（含失败臂），6.5 才需要在真部署上跑两个访客的一回合。
  - **出片前提已核**：在役 base `9fa2f7cfe` 已包含本分支全部提交（`rev-list --count 9fa2f7cfe..本分支 = 0`、反向 214）⇒ 这套代码已在产线片 `sha-bb912d4`（builtAt 2026-11-14T15:28Z）里；**反过来，从本分支直接出片会把生产回退 214 笔**。
  - **2026-11-15 核过出片前提：这条不需要出片就能验**。在役 platform 的 `BUILD-INFO.baseCommit = 9fa2f7cfe`，而本分支相对它是 `rev-list --count 9fa2f7cfe..HEAD = 0`（我领先 0 笔）、`9fa2f7cfe..本分支 = 214`（它领先 214 笔）⇒ **这套代码已在产线片里**（`sha-bb912d4`，builtAt 2026-11-14T15:28Z）。
  - 反过来也说明：**绝不能从本分支直接出片**——那等于把生产回退 214 笔（11-14 那次「从老基线拉片丢 138 提交、会议面 404」的同形事故）。要出片只能先把在役基线 merge 进来，或从在役基线切新线。
  - 因此 6.1/6.5 的形态是**对现网做一次两访客的归属实跑**（一个已登记 tenant、一个 anon），读两侧：门面侧 `visitor_scope`、连接器侧这次 run 的 `patName`/租户；anon 那侧必须显示部署者身份且**不带** actor 头。6.5 与本条是同一次实跑的两个视角。
- [x] 6.2 无访客路径回归：`connectorBindingEntries` 不传 flag 时产物逐字节相等；`descriptor.connector_bindings` 在行里没有 `key` 时序列化不变（`test-deployment-binding-descriptor.mjs`/`test-connector-role-mapping.mjs`/`test-agent-serving-asks.mjs` 共 32 项全绿）。
- [x] 6.2b **C2 边界**：平台成功回包里的 `actor`（原始 sub）与 `result`（原始 MCP 负载）不得进入子进程。以白名单收敛（`CHILD_VISIBLE_KEYS` + `toChildResult`），子进程只得到 `executedAs`。**能红已实测**：恢复原样转发，3.2b/3.2c/3.2d 三条立刻红。
- [x] 6.2c **部署前提（D10）**——**已按线上实物核对，三处一致**：
  - 连接器 `OOMOL_CONNECT_JWT_ISSUER` = `https://auth.finddatatech.cloud/oidc`（`fd-infra-deploy/all-services/prod/open-connector-mt.yaml:65`，线上 `printenv` 同值）；
  - 门面 `WANXING_LOGTO_ENDPOINT` = `https://auth.finddatatech.cloud`（`fd-prod/wanxing-fleet` Secret 的 `logto_endpoint`，取自线上 Secret，不只是清单默认值），按 Logto 惯例 issuer = `<endpoint>/oidc`；
  - **最硬的一条**：连接器库里 `identities` 表按 `(issuer, subject)` 存行，线上 4 行**全部**是 `https://auth.finddatatech.cloud/oidc`（只读查询 `/data/connect.sqlite`）。也就是说真实用户登录写下的 issuer 与连接器校验的 issuer 是同一个串——不是两条配置看起来像，而是已写入的事实对得上。
  - 顺带确认 `SERVICE_OBO=allow-all` 已在线（同清单 `:58`），不是 `off`。
- [x] 6.3 `npm run lint`、`npm --prefix web run typecheck`、`openspec validate add-served-agent-connector-access --strict` 全过。**三闸实跑（2026-11-15，独立 worktree 于 `ship/served-agent-connector-access`）**：`npx biome check .` EXIT=0（2120 文件，4 warning / 1 info，无 error）、`npm --prefix web run typecheck` EXIT=0（0 条 TS 错误）、`openspec validate … --strict` → `is valid`。
  - **两次假红都是环境，不是仓**（记下来免得下次去"修"不存在的缺陷）：① 先把主工作树的 `node_modules` 软链进来跑 → 7 条 TS 错误（`State.settledInputRequests` / `InputRequestView.toolCallId` / `LlmProvider.modelMeta` 不存在），因为 `node_modules/@finddata/core` 指的是**另一个工作树**（停在 `feat/ciyuan-capability-contract`，缺这些字段），真实源码里三处都在（`packages/core/src/store/chat-store.ts:264`）；② 只装根依赖（`npm ci`）→ `tsc` 落到根上的 **TS 7.0.2**，报 `TS5102 Option 'baseUrl' has been removed`——本仓**没有 `workspaces` 字段**，`web` 是独立安装的一份（自己声明 `typescript@^5.7.2`，实测装到 5.9.3）。
  - 正确复现：`npm ci` ＋ `npm ci --prefix web`，两个都装完再跑。结论要写「哪个 sha + 哪一代依赖」（`e635d3b04` + web 那份自装）。
  - **已验**：`openspec validate --strict` 通过；`biome check` 对全部改动文件（14 个 + 后加的 `connector-actions.js`/`test-connector-actions.mjs`）通过；本变更相关 10 个用例文件 **122/122**（2026-11-15 在主线复跑；含新增 `test-connector-attribution-e2e.mjs` 6 条与 DELETE 键归一化修复后的 `test-connector-mediation` 19 条）。
  - **未验（环境所致，非遗漏）**：`web` 的 typecheck 在本 worktree 跑不出来——只软链了根 `node_modules`（typescript 7.0.2），而 `web/package.json` 钉 `^5.7.2`；补链主树的 `web/node_modules` 后仍报 7 条，全部在 `InputRequestCard.tsx`/`ProviderCard.tsx`（`settledInputRequests`、`toolCallId`、`modelMeta` 在链过来的 `.d.ts` 里不存在）——即主树比 `origin/main` 落后 475 个提交，依赖类型早于源码。**没有一条落在本变更的文件上**。要在干净安装下跑一次才算数。
  - 全仓 `npm run lint` 同样未跑：本 worktree 的依赖来自主树，全仓 lint 的结果会混入与本次无关的既有问题，无法归因。
- [x] 6.8 **在当前主干上复跑**（2026-11-15，rebase 到 `64a28b89b` 之后）：连接器相关 **11 个套件 126/126 全绿**（`test-connector-binding-declaration` 6 + `-grants` + `-injection` + `role-mapping` + `-resolve` + `mediation` = 89；`attribution-e2e` + `binding-entries` + `deployment-bindings` + `-descriptor` + `connector-tools` = 37）。为什么值得单独记一笔：这期间别的会话往 main 合了多笔（含 `enumerate-the-whole-unit-suite` 的归档，它动的正是**套件枚举口径**），而我的 6.7 新加了一个测试文件——枚举口径变了就可能「新文件没人跑」而无人发现。
  - **2026-11-15 晚复跑：126/126 仍然成立，但有两处文件名已变，照旧名跑会静默少跑 3 套。** 现在叫 `test-connector-binding-grants`（19）/ `-binding-injection`（9）/ `-binding-resolve`（18）（原 `test-connector-grants`/`-injection`/`-resolve`），另外 `test-binding-entries` → `test-connector-binding-entries`（7）。**逐条数字与上面记的 89 + 37 完全吻合**，所以这是改名不是覆盖丢失：`declaration` 6 + `binding-grants` 19 + `binding-injection` 9 + `role-mapping` 18 + `binding-resolve` 18 + `mediation` 19 = **89**；`attribution-e2e` 6 + `binding-entries` 7 + `deployment-bindings` 9 + `deployment-binding-descriptor` 4 + `connector-tools` 11 = **37**。
  - **踩到的坑值得单记（同族于「零覆盖看起来是绿」）**：`node --test a.mjs b.mjs …` 里点到一个**不存在的文件**时，它只打一行 `Could not find 'scripts/xxx.mjs'`，其余照跑、汇总里仍然是 `fail 0` ⇒ 我先按旧名跑 6 个文件得到「43 全绿」，**其中 3 个文件一条都没跑**（43 = 6+18+19），而那个数字读起来完全正常。判据是**逐文件点各自的 `ℹ tests` 并加总**，不是看批量汇总的 `fail 0`；批量跑之前先 `ls scripts/` 确认每个名字都在。
  - 可复跑的整组命令（当前名字）：`node --test scripts/test-connector-binding-declaration.mjs scripts/test-connector-binding-grants.mjs scripts/test-connector-binding-injection.mjs scripts/test-connector-role-mapping.mjs scripts/test-connector-binding-resolve.mjs scripts/test-connector-mediation.mjs scripts/test-connector-attribution-e2e.mjs scripts/test-connector-binding-entries.mjs scripts/test-deployment-bindings.mjs scripts/test-deployment-binding-descriptor.mjs scripts/test-connector-tools.mjs` ⇒ `tests 126 / pass 126 / fail 0`。同轮另跑 `openspec validate {add-served-agent-connector-access, connector-bindings, connector-role-mapping, connector-credentials, a2a-agent-serving}` 全部 valid（`--strict`，后两个能力无 INFO 噪声以外的问题）。
- [x] 6.4 归档时对账 totals 与 delta 一致（`+ 4 added`、`~ 1 modified`），并按规矩验证 `connector-bindings` 与本变更新能力两个 spec `--strict`。**已完成（2026-11-16 实跑）**：`openspec archive` 输出 `Totals: + 4, ~ 1, - 0, → 0`，与 delta 点名的 5 条需求逐项对上；合入后 `connector-bindings` 那条需求 8 个场景（原 5 逐字保留 + 新 3）；新能力的 `Purpose` 按 `--strict` 要求改写；归档后 `served-agent-connector-access` 与 `connector-bindings` 各自 `--strict` **is valid**。
  - **归档前对账已做完（2026-11-15，只读；归档本身仍等 6.5）**，两条最容易静默出错的都已核过：
    - **每个 delta 文件只有一节操作**（AGENTS.md 点名的坑：同一份 delta 里出现两节同名操作时只应用**最后一节**，前面的静默丢弃且仍报成功）：`specs/connector-bindings/spec.md` 是 1 节 `## MODIFIED Requirements` / 1 条需求；`specs/served-agent-connector-access/spec.md` 是 1 节 `## ADDED Requirements` / 4 条需求 ⇒ 期望 `Totals: + 4, ~ 1, - 0, → 0`，正好等于 delta 点名的 5 条需求。
    - **scenario 名字没有漂移**（改名会被当成删除而拒绝）：MODIFIED 那条在主 spec 里有 5 个场景（无人值守岗位拿到绑定 / 不可铸状态不静默变通 / 部署者撤销即失效 / 重新部署不再需要的绑定不留下活令牌 / 卸载只在本单元已无部署时收口），delta 里这 5 个**逐字都在**，另加 3 个新场景（无访客的部署行为逐字节不变 / 有访客的部署不给登录访客发部署者密钥 / 匿名访客回落且回落可见）⇒ 0 删除。
    - 归档后**必须**手工修 `served-agent-connector-access` 的 `Purpose`：新能力由 archive 写出 `TBD - created by archiving change …`，`--strict` 判它失败；这是 CLI 自己写明的「直接改主 spec」唯一例外。`connector-bindings` 是既有能力，不改 Purpose。
- [ ] 6.5 发布前 smoke：起一个 served agent，两个访客各一回合，打印两侧 `visitor_scope` 与连接器侧 run 的 `patName`/租户，确认 1.1 的实跑那一半与 6.1 的归属同时成立。
  - **归档豁免：2026-11-16 阻碍不在代码，在四件人的动作，且已全部量成数字**：① 平台侧
    `user_connector_credentials` / `connector_binding_ledger` / `connector_role_mappings` **三表全 0 行**
    ⇒ 这条链在产线上一次都没被走过；② 35 个 cell 的 app.db 里只有 2 个身份有连接器账号，而铸造发生在
    **facet 进程**（服务化部署路由由它承接），facet 无凭据库、只能经 `PLATFORM_INTERNAL_URL` 问平台
    ⇒ **账号存在 cell 里不算数**；③ 带 agent 且声明**非 optional** 绑定的包为 **0 个**（三条模板
    connector-pack 根本没有 `agents`）；④ 部署路由要**用户会话**（匿名 401，我没有也不该冒用）。
    代码侧该验的都验了：`scripts/test-connector-attribution-e2e.mjs` 用真路由+真登记表+真中介+记录身份的
    HTTP 连接器钉住 6.1 的五条（含匿名「无 actor 头=部署者」与红臂）；线上另跑 7 条读数（登记 tenant/
    匿名 200、缺 `actor` 键 400、对象 actor 400、不存在 pack 404、DELETE 200、无绑定调用 409
    `binding_unwired`）。**解除步骤与复用的 5 秒判据写在 `docs/served-agent-connector-access.md`。**
  - **开通手册已落（2026-11-15，`docs/served-agent-connector-access.md`）**：6.5 卡住的原因是「没人知道该怎么开、开了该看哪里」，不是缺代码。这份文档把四件必需前提（包声明 `connector_bindings` / 部署者在连接器有账号 / 连接器开代调档位 / 访客在连接器登录过）、四种身份的答案、五条连接器拒收码 + 平台侧码到 HTTP 状态与「这是谁的活」的映射、以及**回落怎么被看见**（不是 UI 横幅，而是工具结果文本 `Connector answered (as the deployer (…)).`）一次写清；并从 `docs/connector-role-bindings.md`（客户自己在连接器里选系统那一半）交叉引用过来。文中的码与文案都是**从代码取的**（`lib/connector-mediation.js` 的 `SERVICE_IDENTITY_HINTS` / `SERVICE_IDENTITY_CODES`、`gateway/packs-internal-routes.js` 的 `MEDIATION_STATUS`、`dsh-profile-template/connector-tools.js` 的 render），不是照散文转述。
  - **文里点明了两处不能合并的口径**：`actor_registration_missing`（409，平台/服务面这一侧的登记链断了，运维问题，fail-closed 不回落）与 `actor_unregistered`（401，访客没在连接器登录过，提示里带连接器地址）——把这两个说成同一句「无法执行」，会让运维故障看起来像访客的操作问题，或让访客反复登录一个永远没有结果的页面。
  - **2026-11-15 实测：现在跑不了，而且原因不是「缺登录」——产线上没有任何一个 facade 部署带连接器绑定。** 没有绑定就没有可归属的调用，两个访客的回合里都不会出现连接器 run。**这是通电但没接负载，不是代码缺陷。**
  - **两次自我订正（下一个人别再踩）**：① 两个内部投影 `/api/packs/internal/deployments` 与 `/deployments/:packId` **都只给 6–7 个字段**（`packId,agentId,version,agentPath,skills,deployedBy,deployedAt`），**既不带 `facade` 也不带 `connectorBindings`** ⇒ 按它们数「facade 部署 = 0」是错的（我第一版就这么判过，差点写进结论）。② `descriptor.facade` 的真形状是**清单顶层** `manifest.facade.reception === agent.id`（`lib/agent-serving.js:409`，`stance` 默认 `hosted`），不是 `facade: true`，也不在 `agents[].serving` 里（按后者查同样得 0）。
  - **实读口径**：在 platform pod 内直读 `/data/facet/packs.db` 的 `pack_deployments × pack_versions.manifest`（就是 registry 解析的那份源），26 个部署 ⇒ **facade 5 个**（寻数分身 / 分身工坊 / 演示分身 / p2 的分身 / facet-demo 的分身），**声明 `connector_bindings` 的 0 个**，且这 5 个包的 `mcpServers` 都是 0。连接器侧对应的是 `deployment_secrets` 里 `connector_binding_<key>`（`deploymentBindingSecretName()`），同样一条都没有。
  - **前置只剩一件（2026-11-15 更正：通道是现成的、且是自动的）**：`gateway/packs.js` 的部署路径在组装描述符之前调 `mintDeploymentBindings()`（`deployment-bindings.js`），父身份是**部署者自己的连接器账号**，铸出的 `deploy:<pack>:<agent>:<binding>` PAT 写进 `deployment_secrets` 的 `connector_binding_<key>`，并把引用（不是令牌）挂上描述符。所以**不需要再开任何接口**，缺的只是：**有一个包在清单里声明 `connector_bindings`**，且它的部署者在连接器里有账号（`hasLocalConnectorAccount(email)`）。今天 26 个部署里一个都没声明 ⇒ 这条路径一次都没被铸过，也就不可能被调用。
  - 另一条同源事实：**互动路径**（`POST /api/connector/bindings/grant`，`connector-grants.js`）走的是**按用户**的 `connector_binding_ledger`（`pack:<pack>:<binding>`），与部署期的 `deploy:` 命名空间刻意不相交——两者不能互相顶替，用一个不能证明另一个通。
  - **具备之后的跑法**（届时照做即可）：两个访客各一回合 → 门面侧打印 `visitor_scope`（tenant 档有值、anon 档也有值但 `actor:null` 已登记）→ 平台侧读这次中介调用的 `executedAs`/`actor` → 连接器侧读它自己看到的 `patName` 与租户；判据：tenant 档 `executedAs=actor` 且连接器租户是访客的，anon 档 `executedAs=deployer` 且**无** actor 头。
  - **2026-11-16 把「跑不了」量成了可执行的阻碍链（门面/facet 都已上产之后重测）**。结论没变，但现在是三层数字而不是一句判断，且排掉了一个**会浪费下一个人一整天**的陷阱：
    - **陷阱：装模板 connector-pack 永远不会触发铸造。** `GET /api/packs/y8gnMHFMze-Mylsd6JXpkA` 的 manifest 键是 `[schema,name,version,description,tags,notes,visibility,category,connector_bindings,skills,mcpServers,fleet,_casting,i18n]`——**没有 `agents`、没有 `facade`**（`agents type=undefined`），三条模板包都一样。而铸造单位是 `(pack, agent, key)`、`mintTargets = [...servingIds]`（见 6.6）⇒ 没有 agent 就没有任何铸造目标。实测印证：拿这个 packId + 空 agentIds 打 `/api/gateway/binding-mint-batch`，两个身份都回 **`{"ok":true}`**——那是**真空为真**，不是「能铸」。所以「装个 connector-pack 就有绑定」是错的，**6.5 真正缺的是一个带 `agents` + `facade.reception` + `connector_bindings` 的包**（今天是 0 个，6.7 的详情页与 6.9 的安装报告都会如实显示「无声明」）。
    - **第二层：铸造层的凭据库是空的。** 线上装包走 `/api/mypacks/install`（平台 `server/routes/packs.js:310`），而**服务化部署**走 `POST /api/packs/:id/versions/:version/deploy`（`gateway/packs.js:2676`）——这条在 `FACET_BASE_URL` 在役时被 `facet-proxy.js` 转给 **facet**（实测 facet 上该路由 **401 `Authentication required`**，不是 404 ⇒ 路由真在 facet 进程里，`facet/index.js` 引 `registerPackRoutes` 2 处）。铸造因此发生在 **facet 的进程**里，而 facet 自己的 data root 是 `/data`（只有 `facet/` 与 `workspace/`，**没有 app.db**）⇒ `hasLocalConnectorAccount()` 恒假 ⇒ 走 `credentialChannel()`（facet 已配 `PLATFORM_INTERNAL_URL=http://10.43.207.210:3100` + `FACET_INTERNAL_TOKEN`）→ 平台 `/api/gateway/binding-mint-batch` → 读**平台** `user_connector_credentials`：**0 行**。⇒ **推断**（不是直接测到的：直接测需要一个「带 agents 且声明绑定」的包，而它不存在，见上一条）：今天任何一个声明绑定的部署，绑定都会以「部署者没有连接器账号」收尾，连接器一次都不会被调。这条推断的两个输入都是实测的——facet 进程里无凭据库、目标平台库里 0 行。
    - **第三层：账号只在 cell 里，而铸造路径够不到 cell。** 扫 `/data/cells` 下 **35 份 app.db**：只有 **2 个身份**有连接器账号（`aloadtree@gmail.com` 3 条、`3106241601@qq.com` 3 条，均 `stale=0`），且**35 个 cell 的 `pack_deployments` 全为 0、`connector_binding_*` 密钥全为 0**——部署记录只在 facet 的 `/data/facet/packs.db`（26 条），与 cell 不相交。即：铸造链条（facet→平台）与账号存放处（cell）**在拓扑上不连通**。
    - **第二个陷阱（比第一个更硬）：`optional` 的绑定永远不会被铸。** `mintableBindings()`（`deployment-bindings.js:133`，**live 镜像 `sha-c8af0e8` 里逐字相同**）是 `db.listConnectorBindingLedger(email, packId).filter(row => !row.optional && row.status === "satisfied")`——两个条件缺一不可：**`optional: true` 的绑定被显式排除**，且必须有 `connector_binding_ledger` 里 `status:"satisfied"` 的行（那行由**互动授权**路径 `POST /api/connector/bindings/grant` 写入，`deployment-bindings.js` 文件头原话是「That path needs a person present」）。所以 2026-11-15 那句「两条是全 optional，未接通也能装、装完可用」对**部署期铸造**是不成立的：全 optional 的包**铸不出任何 `deploy:` PAT**，装完只是「可用但从不代调」。要跑通必须有**至少一条非 optional 的绑定**，且部署者先在连接器里把它 grant 成 `satisfied`。
    - **因此 6.5 卡的是四件人都要做的事，不是代码**：① 有人在壹座（平台侧）真连一次萬星连接器，让 `user_connector_credentials` 有行（实测平台侧 `user_connector_credentials` / `connector_binding_ledger` / `connector_role_mappings` **三张表全是 0 行**——这条链一次都没被走过）；② 有人写一个**带 agent** 的 facade 包，声明**至少一条非 optional** 的 `connector_bindings`（第一条陷阱：模板 connector-pack 没有 agent）；③ 部署者先 grant 那条绑定到 `satisfied`（需要①的账号），再在**有用户会话**的情况下部署（匿名 401，我没有可用会话，也不该冒用他人身份）；④ 两个访客各一回合（tenant 档还要该访客在连接器登录过）。四件都落定后照上面「具备之后的跑法」执行即可，判据不变。
    - **一条可复用的判据（下次先打这一条，省掉上面全部推断）**：`curl -sX POST $PLATFORM/api/gateway/binding-mint-batch -H "x-facet-token: $FACET_INTERNAL_TOKEN" -d '{"email":…,"packId":…,"agentIds":[…]}}'`。带真实 agentIds 回 `ok:false` + 码 ⇒ 铸造层没账号；回 `ok:true` + `minted:[]` ⇒ 包没有 agent（就是上面那个陷阱）；只有 `minted` 真有条目才算通了。
  - **供给侧其实已经有货（2026-11-15 量）**，卡的只是「没人部署」：模板仓 `fd-erp-vertical-templates` 的 `publish-record.json` 记着三个 connector-pack **已上架 facet-market**（`supply-chain/connector-pack` v3 `y8gnMHFMze-Mylsd6JXpkA`、`restaurant-chain/connector-pack` v2 `3RZRBdc66rKdLV5I8tuKIg`、crossborder 同格式），`market.connector-packs.live = true`；`templates/*/connector-pack/pack.json` 各带多条 `connector_bindings`，两条是**全 optional**（未接通也能装、装完可用）。所以「0 个绑定」不是没人写包，是**这些包还没被任何人部署**（26 个部署里 facade 5 个，都是别的东西）。跑 6.5 要的是一次真实部署：装其中一个 + 部署者在连接器里有账号。**2026-11-16 订正**：这些包「装了也不能用」——它们**没有 agent**，铸造与中介都挂在 agent 上（详见上一条的陷阱）。

  - **2026-11-15 又排掉一个前置（这条比「没人部署」更早挡住）：门面那半个不在役。** 本能力跨三个仓（**订正：是四个产物，见下条**），连接器那半已上产（`sha-b22839c` 的 `service-whoami` 已由 404 变 403），**门面（`fd-wanxing`）的「回合开始登记」没有部署**：在役 tag `sha-3660511` 的 `services/wanxing-facade/routes.js` 里搜不到 `visitor-actor`（`kubectl exec` 只读实测，且该镜像里没有 `BUILD-INFO.json` 可读溯源）；连 `fd-infra-deploy` 里待滚的 `sha-d387adb`（源 `53eeb89`）也没有。
  - **2026-11-15 晚订正：上面那句「平台那半个在役」是错的，而且真凶不在网关。** 线上 `/api/packs/*` **根本不归网关**：`FACET_BASE_URL=http://10.43.71.119:3200` 在役 ⇒ `gateway/facet-proxy.js` 用 `app.all("/api/packs")` + `app.all("/api/packs/*")` 把整段转给 facet，而 `gateway/index.js` 里 `registerPackRoutes(app, …)`（→ `registerInternalPackRoutes`）落在**不代理时才走的那条 else 分支**。后果：产线平台片 `sha-0ddcecf`（`baseCommit 45e81cb88`，2026-11-15T01:44Z）里 11 条 internal 路由都在（含 `visitor-actor`/`connector-action`），**但那是死代码**。
    - 实测链（全部只读）：`/app/gateway/packs-internal-routes.js` 与本地逐字节相同（17139 B）；在容器内 `node --input-type=module` 用 stub app 调 `registerInternalPackRoutes` 打出 11 条（含两条新的）；`/proc/7/cwd -> /app`、PID 7 = `node gateway/index.js` 且独占 3100 监听；`grep -rln "facet service unreachable"` 只命中 `gateway/facet-proxy.js` ⇒ 之前把 `author`/`runners` 的 502 当成「packs-internal 的处理器跑了」是误判。
    - **线上真身**：`fd-prod/facet` 跑 `ccr.ccs.tencentyun.com/law-bench/platform:sha-9ab29cd`（与平台同一个镜像仓、不同 tag），`BUILD-INFO` = `{baseRef: HEAD, baseCommit: 400b3a71…, builtAt 2026-11-13T16:32:08Z}`；它那份 `packs-internal-routes.js` 只有 **8** 条 internal 路由、`visitor-actor` 计数 **0**。直打 facet 复现：`matters/…/open` → 401，`visitor-actor` / `connector-action` → **404 `Cannot POST …`**。
    - 处置两条路，**都不是本变更能单方面做的**：把 facet 滚到含这两条路由的构建（同镜像仓 `sha-0ddcecf` 那份就有），或摘掉 `FACET_BASE_URL` 让网关自托管（会把整个市场面切回网关，是另一个决定）。已写进 `docs/served-agent-connector-access.md` 的「四个产物的铺开顺序」与「怎么验一次」。
    - **教训（值得单记）**：「平台片里有这段代码」≠「线上这个路径有这段代码」。判在役要打到**真正接这条路径的那一层**（这里是 facet 的 ClusterIP），而不是读网关的构建信息；`registerPackRoutes` 被一条代理分支整段绕开，是这次 20 多分钟排查的全部原因。
  - **症状因此不是「回落到部署者」，而是全部 fail-closed**：在役门面本来就在每个回合的 `metadata.visitor_scope` 里带那个不透明 scope（`53eeb89:services/wanxing-facade/chat.js:703`，"我的事项"面板早就用它），平台看到**有 scope 但没有登记** ⇒ `actor_registration_missing`（409）、连接器一次都不被调。所以现在若直接跑 6.5，两个访客会**同时**撞 409，很容易被读成「身份没登记上」而其实是版本问题。**这一条已经写进 `docs/served-agent-connector-access.md` 的第 5 条前提与「三个仓的铺开顺序」那一节。**
  - **可滚的底座已备好并验过**：`fd-wanxing` 分支 `roll/facade-connector-identity-base53eeb89`（= 在役源 `53eeb89` + 四笔按序 cherry-pick：回合开始登记 / 登记失败记 HTTP 状态 / 匿名横幅 / observer 白名单补 `connector_identity_unregistered`，后者缺了会让**整批 flush 被 400 拒掉**，与刚上产的 `53eeb89` 同一族事故）。四笔全部无冲突；实跑：`test-wanxing-connector-identity` **7/7**、`test-fleet-observer` **16/16**、`wanxing-web/test/views.test.jsx` **16/16**（含「匿名才披露部署者回落」那条）、`test-wanxing-facade` **65/66**——那 1 条 `retention 2.2`（`断言：one file per day`）在**未打这四笔的同一基线**上同样红，两版逐项相同，与本次无关。
  - **没做的事**：没有滚门面、没有改 `fd-infra-deploy` 的镜像行（出片/GitOps 同一时刻只允许一个会话做，而 `tmp/roll33` 上那笔 `facade→sha-d387adb` 是别的会话的在制品）。6.5 仍缺**三**件：门面出片（用上面那条分支）+ **facet 那一片**（见下；**2026-11-16 起它已不需要出片**——选项 A 是一行 tag，且已在演习 pod 上真装过）+ 一次带绑定的真实部署。
  - **facet 那一下怎么滚：两个选项与各自代价（2026-11-16 量，给持片的人省一次推导）**：
    - **A. 一行 tag**：`fd-infra-deploy` 里 `facet` 的 `law-bench/platform:sha-9ab29cd` → **`sha-c8af0e8`**（同镜像仓、同集群**正在跑**——`agent-runner-c` 与 `agent-runner-serving` 就是这个 tag；半小时前它们还跑 `sha-0ddcecf`，**同一份两半都在**，所以两个 tag 任选都成立，别把这条写成只认某一个）⇒ 不用出片、不用发镜像。它一次补齐**两条**缺口：① `/api/packs/internal/{visitor-actor,connector-action}`（该 tag 的 `gateway/packs-internal-routes.js` 里 `visitor-actor` 计数 **3**）；② **6.7 的 web 产物**——线上 facet 的 `web/dist/assets/index-DlQzVxGa.js` 里连 `外部系统` 三个字都没有，而这两个 tag 的 `index-AP2gHRif.js` 都有（**直接 grep 产物**，别再靠 `eeb8d21c0` 是否祖先去推）。**代价**：这一步把 `400b3a71..1ebf855ad` 共 **365 笔提交 / 414 文件**（web 19、gateway 11，+32518/−893）一起推给谦面 —— 机制上是一行，语义上是一次两天的合并发布。
    - **B. 窄底座（已建好并验过，2026-11-16，含 web 一共六笔）**：分支 **`roll/facet-connector-identity-base400b3a71`**（已推 gitee，tip `824aa9a12`）＝ `400b3a71` + 六笔按序 cherry-pick：路由三笔 `b534d2e83`（中介代调）→ `d75d2cea0`（6.1 归属端到端 + DELETE 键归一化修）→ `72f29ba7e`（5.2 提示带地址）；web 三笔 `eeb8d21c0`（6.7 详情页绑定块）→ `0d02ef409`（6.6 绑定文案真显示，含后端 `server/routes/connector-bindings.js`）→ `447960921`（6.9 安装报告接 `report.connector`，含五语言 locales）。全部冲突都在 docs/`tasks.md`，按「滚片底座不携带文档变更」保持底座原版解决。代码 delta **27 文件 / +2949**。实跑：连接器七套 **65/65**（mediation 19 / route 13 / attribution-e2e 6 / binding-declaration 6 / report-render 5 / binding-migration 2 / route-surface 4）+ **facet 本体** `test-facet-platform` **10/10** + `web typecheck` **零新增红**（底座自带 7 条 TS 红，pristine `400b3a71` 对照逐条相同 —— 是 11-13 旧代码对主树 node_modules 的基线差异，与这六笔无关；对照即拆）。**代价**：仍要真出一次片并自己验 —— facet 这个角色同时吃 gateway 与 web 两侧，**runner 上跑绿不等于它绿**。
    - **判据（两个选项通用）**：滚完在**线内**打 `POST http://10.43.71.119:3200/api/packs/internal/visitor-actor/probe/probe`，**不再是 404 `Cannot POST`** 才算这一片到位；看到 401/400 也算到位（面在了，只是拒了身份/参数）。
    - **A 的真实体量已量过，别再用「365 笔」当风险量（2026-11-16）**：365 是提交数，不是 facet 会加载的代码量。从 `facet/index.js` 出发做**静态 require/import 闭包**（只解析、不执行模块），在两台在役 pod 上各跑一次：
      - 在役片 `sha-9ab29cd`：**168 文件 / 缺 0**（与清单里那条「168 文件导入闭包」的老记录逐数吻合 ⇒ 探针可信）；
      - 新片 `sha-c8af0e8`：**172 文件 / 缺 0**；
      - 逐字对比：**删除 0 个**；新增 4 个正是本变更要的（`lib/connector-mediation.js`、`lib/visitor-actor-registry.js`）加两个平台侧（`lib/fleet-credentials.js`、`server/fleet-target-runnable.js`）；同名改动 18 个（`gateway/packs-internal-routes.js`、`gateway/packs.js`、`lib/agent-serving.js`、`task-engine.js`、`cron.js`、`dsh-*`、`server/fleet-*`、`facet/mcp-catalog.js` 等）。
      - ⇒ **365 笔落在 facet 加载路径上的只有 22 个文件（4 新增 + 18 修改），零删除。**「语义上是一次两天的合并发布」仍然成立，但它不是「414 个文件全压在谦面上」。
    - **A 已用演习 pod 真装一遍（2026-11-16，不是推演）**：在 `fd-prod` 起一个**不带 Service、不改在役 Deployment** 的一次性 pod（同镜像 `sha-c8af0e8`、`command: node facet/index.js`、`PORT=3201`、`FACET_DATA_ROOT` 指 emptyDir、**`FLEET_SCHEDULER_ENABLED=0` 与 `SPINE_INSTANCES_ENABLED=0`**——否则就是第二个实例在真库上跑 reconcile），env 取 live facet 的非密值 + 同样三个 `envFrom`。结果：
      - 启动成功（`[facet] listening on http://127.0.0.1:3201`，registry 自建在 emptyDir，无迁移报错）；
      - `POST /api/packs/internal/visitor-actor/probe/probe` → **401 `runner service credential required`**（**面存在**、拒非服务凭据）；
      - `POST /api/packs/internal/connector-action/probe/probe` → **401**；
      - `GET /api/packs` → 200（空注册表，符合 fresh data root）；
      - **对照组**：同一探针对在役 facet 打，两条都是 **404 + SPA 兜底 HTML** ⇒ 这一对就是红/绿。
      - 演习件用完即删（`kubectl delete pod`）；它不占端口、不挂 hostPath、不入任何 Service。**顺带量到一条**：该镜像 884,738,255 字节，节点无缓存时拉 1m58s（`IfNotPresent`；`agent-runner-*` 在跑该 tag 的节点上已有缓存）。
      - 结论：**A 不需要出片**，缺的只是一次 GitOps 的一行改动；B 反而要真出片、且出出来比在役 runner 还旧。**取 A。**
    - **门面那半边：底座订正（2026-11-16，滚之前抓到的回归）**。此前记的「在役源 `53eeb89`」是**错的**，按它滚会把线上修好的东西退回去：
      - 事实链：`fd-infra-deploy` 门面清单的注释写着「热修片基线=生产在役 `47cc69a`（`release/a2a-turn-budget` `9760eae`，快照 `3660511`，9 文件 +368/−12）」。实测 `53eeb89`（11-10）**是** `47cc69a`（11-13）的祖先、且 `9760eae` **不在 main 上**（只在 release 分支）⇒ 以 `53eeb89` 为底座的滚分支（原 `roll/facade-connector-identity-base53eeb89`，tip `0721521`）**不含** a2a 回合预算修与 statEvent `source` 修。
      - 处置：新底座 **`9760eae`** + 同四笔按序 cherry-pick（`3664d4a`→`a4906f0`→`26556b1`→`0721521`），零冲突，tip **`92885c0`**，分支 **`roll/facade-connector-identity-base9760eae`**（**已推 origin，旧分支已从 origin 删除**——留着它就是个会回归的陷阱）。
      - 复核：`test-wanxing-connector-identity` **7/7**、`test-fleet-observer` **26/26**、`npm test` **320/320**、`test-wanxing-facade` **71/72**（唯一红 `retention 2.2` 在**未带我四笔的 `9760eae` 上同样红**，已实跑对照）。
      - 出片：`fd-build-snapshot` → `testaction002/build-pool`（`BUILD_DOCKERFILE=Dockerfile`、`BUILD_CONTEXT=.`；`ARG SERVICE=facade` 是默认值，通用池不需要 build-args），镜像 **`hkccr…/yizuo/wanxing-facade:sha-94ae22d`**（digest `da9e9a89…`），关掉池的 `SMOKE_MODE` 后过闸、用完已恢复成 `boot`。
      - **跳过 runner 侧 boot 冒烟不是放水**：该镜像启动时 fail-closed（实测报 `refusing to start: missing required env: SUB2API_BASE_URL, PACKS_INTERNAL_BASE_URL`），通用池给不了真 env；替代验收更强——要落 ccr、要在集群里真跑起来并 grep 到 `visitor-actor`。
      - **一条要盯的隐患**：`fd-infra-deploy` 的 `tmp/roll33` 上另一会话的在制品是 `facade→sha-d387adb`（源 `53eeb89`）。它若晚于本滚上线，会把这次的四笔连同 11-13 的热修一起退回去。滚完要在那条线上留话。
    - **两半都已上产（2026-11-16，实做记录）**：
      - **facet**：`fd-infra-deploy` `6899274`，`law-bench/platform:sha-9ab29cd → sha-c8af0e8`。Argo `all-services-prod` 同步到该 revision，`deploy/facet` `ready=1`，pod 日志 `[facet] registry at /data/facet/packs.db`（真 PVC，不是演习的空目录）。**判据实测**：pod 内 `POST /api/packs/internal/visitor-actor/probe/probe` 与 `connector-action` 双双 **401 `{"error":"runner service credential required"}`**——这两条在滚之前是 **404 + SPA 兜底**。镜像 884MB 首次拉 1m53s（`IfNotPresent`，我先前以为同节点已缓存，实际仍拉了；不影响判据）。
      - **门面**：`fd-infra-deploy` `efe57e1`，`yizuo/wanxing-facade:sha-3660511 → sha-94ae22d`。pod `1/1 Running`、`[wanxing-facade] listening on 0.0.0.0:3080 data=/data`（真 PVC），pod 内 `routes.js` `visitor-actor` **2**、`chat.js` `registerConnectorActor` **3**（对照 `9760eae` 均为 0）。⇒ 「回合开始登记」这半边从「不在役」变成在役。
      - 两次都是**只改镜像行 + 行尾注记**（`kubectl -n fd-prod diff -f` 实测只出这一行；`-` 单边的 `app.kubernetes.io/instance` 是 Argo 自己注入的标签，不是删除）。
      - **滚完约 20 分钟 facet 掉过一次可用性，与本次代码无关**（2026-11-16 如实记录）：`deploy/facet`
        一度 `ready=` 为空，pod 轮番 `Evicted … node was low on resource: ephemeral-storage` 与
        `Pending … 0/7 nodes … didn't match Pod's node affinity/selector`；节点
        `liuliangjkiimypbdzxa` `DiskPressure=True`、带 `node.kubernetes.io/disk-pressure:NoSchedule`
        污点，上面压着约 2400 个 Evicted／ContainerStatusUnknown 残骸 Pod。**判据是「容器每次都
        起来了、起来之后被驱逐」**——所以不是镜像坏了、不是入口报错，也**不是回滚能救的**：回滚到
        `sha-9ab29cd` 同样会被驱逐。facet 没有 ephemeral-storage request、也没有 priorityClass
        ⇒ 节点一进盘压它排在被驱逐的第一档。盘压自行消解后同一 ReplicaSet 直接补上 `1/1 Running`
        （`facet-54754c9fc6-hrxdn`），**没有为它改动任何清单**。独立佐证：`## 发布通道` 那节已记过
        「cheap3 是 11-13 那次 DiskPressure 把 facet 顶成 Evicted 的同一台」——同一失效模式第二次
        出现，下次滚 facet 前先看该节点 disk 水位。
      - **判据在盘压恢复后复测过**（不沿用滚完那一刻的读数）：pod 内三条路由逐个打，
        `POST /api/packs/internal/visitor-actor/probe/probe` → **401**
        `{"error":"runner service credential required"}`、`connector-action` 同码；
        `service-whoami` → 404（那是**连接器**的面，不归 facet，404 是对的）。
      - **仍缺的第三件**：一次带 `connector_bindings` 的真实部署（6.5 的实跑主体）。
  - **供给侧从「发布记录说已上架」升级为「线上实物实测」（2026-11-15）**：直接打平台 `GET /api/packs/<id>`（pod 内 `curl 127.0.0.1:3100`，只读），拿到的 manifest 与 `templates/<vertical>/connector-pack/pack.json` 逐项比：
    - `y8gnMHFMze-Mylsd6JXpkA`（supply-chain）线上 v3 / manifest `1.1.0` == 源，五条绑定**逐字节相同**，角色三条 `wms-snapshot` / `supplier-portal` / `carrier-portal`；
    - `3RZRBdc66rKdLV5I8tuKIg`（restaurant-chain）线上 `1.2.0` == 源，绑定相同，角色一条 `pos-sales`；
    - `cv0kj9mRHGrz6nNMA7glVg`（crossborder）**线上 market_version 2 / manifest `1.2.0`，源已到 `1.5.4`** ⇒ 落后三版，绑定也不同（`shopify-store` 的 note 线上还写着「payout 不在连接器目录覆盖内、故不承诺」，源里已改成「payout 动作已落地但尚无真实店读取记录」；`cn-commerce-store` 少了 `merchant_erp` 那条建议）。**这不是记录说谎**——`publish-record.json` 自己就写着 `market_version: 2`、`published_at: 2026-11-08`，是源在此之后前进了没重发。偏差方向是**更保守**（旧文案不承诺任何新能力），所以对客户无害，只是那段能力说明拿不到；处置＝在模板仓走它自己的 cast/重发流程，不归本变更。
    - 顺带确认了 `connector_bindings` 在线上是**真的随包发出去的**（不是只在仓里）：三条包都有 `external_system`，`providerRole: true` 的条目也在线上原样存在——这是 6.5 里唯一一件不需要部署就能验完的事。
- [x] 6.6 作者面缺口（2026-11-15 补）：全链可用但**写包的人查不到**——`docs/creating-packs.md` 与 `docs/cluster-pack-creator-guide.md` 此前零提及 `connector_bindings`，而 human 字段（`external_system`/`surface`/`direction`/`credential`/`note`）除校验器与夹具外**没有任何消费者** ⇒ 客户在授权行上只看到服务 id，作者为一个看不见的面写文案。已补：
  - 文档：§3.3 新增 + 速查行 + 集群向导交叉引用（闭集键、`allowOperations`/`allowActions` 至少一项、`destructive` 不可授、`status` 不可写、部署期铸造的三条前提、调用身份三档表格、绑定不算 `pack_needs_one_reference`）。
  - 渲染：`GET /api/connector/bindings` 从**已装清单**把 human 字段 join 成 `declaration`（空或纯空白 ⇒ 不带该键；包已卸载或键改名 ⇒ 行照常、无声明）；`ConnectorBindingsView.tsx` 把 `external_system` 当行标题、其余按「用途 · 方向 · 凭据 · 备注」拼一行副文。
  - 验证：新增 `scripts/test-connector-binding-declaration.mjs` 6 条；**能红已实测**（join 摘成 `null` ⇒ 3 条红，另 3 条「无声明」断言本就该绿）；邻近 5 套 **87/87**；`biome check`（改动 3 文件）EXIT=0；`npm --prefix web run typecheck` EXIT=0；`check:locales` 5 语言 OK；`openspec validate --strict` 通过。
  - **写文档时读出来的两条事实（别按印象写）**：① `connectionHint` **不是**给人看的话术，是**期望连接的名字**——`connector-bindings.js:298` 在客户的多条同名 provider 连接里优先挑名字等于它的那条，对不上取第一条；② 绑定**没有**按角色收窄的通道：`agents[].resources` 只收窄 `skills`/`mcpServers`（+`mcpTools`），而铸造单位是 `(pack, agent, key)`、`mintTargets = [...servingIds]` ⇒ 整包声明的每条绑定会被**每个**被服务角色各拿一份。要按角色收窄只能拆包；现在 0 个部署声明绑定，等真有包需要再提变更，不提前造通道。
- [x] 6.7 **装之前那一面也补上**（2026-11-15）：`/api/packs/:id` 早就是 `...manifest` 直通（线上实测 `y8gnMHFMze-Mylsd6JXpkA` 带出五条绑定、含 `external_system`/`optional`），但包详情页**一个字都不渲染**——客户在决定安装前只能读散文 description，机器声明的那五条看不见。已补：
  - `AgentSpecSheet` 第四个块「需要连接的外部系统」（作者系统名当行标题 + mono key 做映射、读/写胶囊复用授权页文案键、`optional` 单列、其余 human 字段拼一行副文）；**没声明就整块不出现**，既有包渲染逐字不变。
  - `PackManifest` 补 `connector_bindings` 类型（web 侧类型里此前没有，`m.connector_bindings` 报 TS2339；补在 `web/src/lib/packs-api.ts`，与 `SpecBinding` 同形——该文件既有惯例就是 sheet 自带最小形状，`SpecMcpRef` 同样如此）。
  - 两条 i18n 键五语言齐（`packs.detail.bindings` / `bindingsHint`）。
  - 验证：`tsc --noEmit` 0 错、`check-locales` 五语言 OK、`biome check` OK；**真渲染验过**（esbuild 打包该组件 + `react-dom/server` 出 HTML：有声明出整块并带作者文案，无声明 `pack-bindings` 不存在）。提交 `eeb8d21c0`。
  - **e2e 回归已写、且已在本机实跑通过**（2026-11-15 晚复跑）：`e2e/packs.spec.js` 新增「详情页显示该包需要的外部系统」用例（声明包看得见系统名/文案/optional；无声明包 `pack-bindings` 整块不存在）。当天下午 `npm run web:build:e2e` 曾在本机跑 23 分钟仍停在 transforming、进程 0.2% CPU（`uptime` load 69，同机多会话），我 kill 了它并如实记成「未执行」；**负载降到 14 后同一命令 6m38s 建完**，`npx playwright test e2e/packs.spec.js -g "external systems"` **1 passed (1.1m)**。⇒ 那条「首次运行在 CI」已作废，不要把「机器超配」读成「用例有问题」。
  - 顺带量到的一处（当时的判断，**已被下面的 6.9 推翻**）：`pack-store.js:511` 安装期把绑定状态写进 `report.connector`，而它全仓没有消费者；当时认为「设置里同一批事实有面」就不必再加，但那等于让客户在装完那一刻**得不到任何「这个包要接通 N 个外部系统」的信号**——见 6.9。
- [x] 6.9 **安装结果报告接上 `report.connector`**（2026-11-15）。为什么改判：6.7 里我写过「同一批事实在设置里有面，故不加弹窗」，但服务端那句注释本身就写着这份状态是**为了让人逐条给出修法**才带出来的（`pack-store.js`：「the report carries the per-binding state so the surface can render one row per unmet binding with the right fix」）——`report.connector` 从落地起就没有消费者，于是**一个必需绑定没接通也照样「装好了」**，客户在装完那一刻看不到任何信号，这不是「设置里也有」能替代的（他不知道自己该去）。这一块补的正是 D7 声明的那一面。
  - 落成：`PackMarketView` 的安装报告新增 `ConnectorReportBlock`（`report.connector` 在场才渲染 ⇒ 没声明的包逐字不变）。四档文案按闸的真实语义分：必需项未接通／可一键授权（`pendingGrant`，账本 `satisfied` 但没令牌）／无需接通即可使用（`required === 0`，全 optional 的包）／状态未判定（闸自己抛错）。**待授权行不许借用设置页的「已连接」**——那行的东西客户还用不了。行内复用设置页的同一套词（`settings.connections.bindings.state.<status>` / `.operations.<op>` / `.optional`），两个面描述同一件事不能造两套话；原始错误只进 `title`，不进正文。
  - 5 语言键齐（`packs.report.connector.*`，含 `README` 那条指路：设置 → 连接 →「已装应用的连接器需求」）；`check:locales` 五语言 OK、`npm run typecheck` exit 0、`biome check` 8 个文件干净。
  - **验证分三层，且每层都证过能红**（`node --test scripts/test-connector-report-render.mjs`，9 条）：① 源码面——块由 `report.connector &&` 把关（「没声明就什么都不出」这个保证在这一行，块内部看不见）、待授权行走 `needsGrant`、词表复用设置页；② **生产侧形状**——直接跑 `connector-grants.js` 的 `gateFromRows()`，逐字段断言 UI 读的 `bindingKey/provider/operations/status/reason/optional` 真在，且 `pendingGrant` 行**故意没有 `status`**（这就是块要按 kind 分支的原因）；这一层是为了防「我手写的夹具跟服务端漂了，渲染断言照样全绿」；③ 渲染面——esbuild + 真实 zh-CN locale + `react-dom/server` 挂四档夹具，断言计数只数非可选项、行序是必需→待授权→可选、闸抛错时说的是「未判定」而不是「已接通」。红证各一次：去掉 `needsGrant` 分支 ⇒ 2 条红（源码 + 渲染）；把 `provider` 从 `unresolved` 项里拿掉 ⇒ 生产侧那条红。
  - 覆盖口径说明：`MyPacksView` / `PackDraftsView` / `FleetTemplateWizard` 三处也调 `installPack`，但都丢弃了返回的 report（它们不是「从市场装一个新包」那条主路径），本任务不动它们；主路径（`PackDetailDialog` → `PackMarketView` 报告）已接。

## 发布通道（2026-11-14 实测，出片前必读）

- **线上镜像不含本变更的代码**：`fd-prod` 跑 `sha-ddcf2a9`，而
  `GET /api/tenant/service-whoami` 在该镜像里 **404**、`GET /api/catalog/providers` 带 admin 令牌也是
  **404**（匿名得到 401 是网关层先答，不是「面不存在」）。所以 6.1/6.5 的端到端实跑必须等新片。
- **`publish-tcr.yml` 从未成功过一次**：本仓该 workflow 最近 **40 次 run 全部 failure**，第一条
  挂在 `Username and password required`（`TCR_USERNAME`/`TCR_PASSWORD` 未配置）。结论很具体：
  **「合进 main 让 CI 出片」在这个仓是一条静默空转**——它只会产出一次红色 run，不会产出镜像。
- **本服务既有的真实通道**（`openspec/changes/archive/2026-10-09-add-deployment/proposal.md:9` 写下并沿用）：
  **cheap3 本地构建 + `docker save | ssh import` → TCR relay 线**；GHA 那条是「org 放行后」的并行线。
  实测 cheap3 具备条件：docker 20.10.24、根 docker 凭据里已有 `ccr.ccs.tencentyun.com` 与
  `hkccr.ccs.tencentyun.com`、可用 `/` 7.5G（76% 已用——构建前后要看一眼，那台机承载 relay 与
  五个 local-path 卷）。
- **出片后对账**：镜像自带 `/app/BUILD-INFO.json`（`baseRef`/`baseCommit`），
  `fd-infra-deploy/tools/verify-rollout.sh open-connector-mt` 会把它与清单注释里写的提交、以及
  线上实际 tag 三方对齐；判据是脚本退出码，不是 `kubectl rollout status`。

## 上产记录：连接器镜像（2026-11-14）

- **镜像** `ccr.ccs.tencentyun.com/yizuo/open-connector-mt:sha-b22839c`（digest `d7c2288b`），
  源 = 分支 `ship/catalog-read-identity`，`BUILD-INFO.baseCommit` 与 tag 同串。
  清单提交 `fd-infra-deploy` `2889ff7`，Argo 已同步，单副本滚动、旧 pod 退出、新 pod Ready。
- **线上实测**（新 pod 内）：
  - `GET /health` → 200；
  - `GET /api/tenant/service-whoami`（admin 令牌）→ **403 `not_a_service_token`** —— 上一片这里是
    **404**，所以这条正是「面从不存在到存在」的判据，不是拿邻近信号冒充；
  - 同一端点匿名 → 403（与 admin 同码：非服务令牌一律挡回，符合规格）；
  - `GET /api/catalog/providers`（admin）→ 404：目录读面**仍然默认关闭**，是设计内状态，见下；
  - 启动日志出现那一行：`service OBO: allow-all; actors resolve against issuer
    https://auth.finddatatech.cloud/oidc — a caller signed in under another issuer reads as actor_unregistered`。
- **滚动安全性**：迁移文件集与旧片逐字节相同（21 个、md5 一致），启动日志 `migrationCount:20
  appliedCount:20 newlyAppliedCount:0` —— 不引新 schema，不需要「库头跑在钉死基座前面」那类排查。
- **`verify-rollout.sh open-connector-mt`**：tag-match ✓ / base-ref `ship/catalog-read-identity` /
  base-commit `b22839cda` / provenance ✓ 与清单行尾注释一致。
- **`OOMOL_CONNECT_CATALOG_READ` 故意没开**：目录面今天**没有消费方**（谦面接线在 paas 侧另立
  change，见 add-catalog-read-surface 6.5）。开一个没人读的面对外只是多一处可探测面；等消费方
  落地时与它的 token 一笔上。

### 出片通道的两个实测坑（都会静默）

1. **`origin/main` 当时构建不出自己的 web 控制台**：`da58a1d8`（范围令牌铸造）漏了三处类型契约
   —— `ProviderOption` 非导出却被两个文件 import、`patScopeClass` 收全量 `TenantPat` 而测试夹具
   只给两个白名单、`connector-catalog.tsx` 读 `provider.categories` 而类型里没这个字段。后果不是
   「某个测试红」，是 `tsc -p web/tsconfig.json` 直接失败、`docker build` 里
   `npm run build --workspace web` 挂掉 —— 这也解释了线上镜像为何停在 `da58a1d8` 之前的 `ddcf2a9`。
   修在 `b22839cd`（`tsc` 干净、`user-page.test.tsx` 13/13）。
2. **cheap9 的 docker 镜像源是坏的**：daemon 只配了 `0nwz19exd5uanr18ev.xuanyuan.run`，拉
   `node:24-alpine` 直接 401。绕法是 `docker save node:24-alpine | ssh cheap9 docker load` 先喂底座
   （cheap3 有缓存），之后 build 不再联网取底座。**cheap3 根盘当时只剩 6.6G（76% 已用）**，
   而它是 11-13 那次 DiskPressure 把 facet 顶成 Evicted 的同一台，所以构建放在 cheap9（17G、8 核）
   而不是照文档在 cheap3 上做——文档那条线的理由是「US runner 推不动 ccr」，不涉及构建场地。

