# Tasks — fix-disclosure-gate-reachability

## 1. 网关机器门（先决）

- [x] 1.1 在兜底 `app.use` **之前**注册 `POST /api/actions/mandate-verdict`，鉴权 `MANDATE_VERDICT_TOKEN`（常数时间，复用 `secretMatches`）
- [x] 1.2 未配置 → 503；凭据错 → 401（两种拒绝同形，不泄露"配没配"）
- [x] 1.3 owner 头**只在凭据通过后**读取；点名不存在的 cell → 404，**禁止回落默认 cell**
- [x] 1.4 转发时按目标 cell 注入既有转发头（网关 secret 那套），不新造身份通道

## 2. runner 侧

- [x] 2.1 **已解阻塞（改道，不再要 env owner）** 原计划给 `agent-runner-serving.yaml` 填 `MANDATE_VERDICT_OWNER`，被生产数据判掉：唯一部署属主 ops-seed 无 cell（→404），在跑的真人 cell 是 aloadtree（→拿别人策略），填谁都错。现按 design D2 修订执行：owner 是**数据**，由 cell 的 local feed 自报，runner 记住后随请求带上；deployment 里**不设**该 env（实测 `MANDATE_VERDICT_OWNER=<unset>` 即预期态）。落地边界见 §6。
- [x] 2.2 `agent-runner/index.js` 的裁决客户端带上 owner 头（现有"两者齐全才构造"的逻辑不动）
- [x] 2.3 缺任一项 → 客户端为 null → 闸门以 `no_verdict_client` 失败关闭（现状不变）

## 3. 体检

- [x] 3.1 `lib/personal-agent-readiness.js` 的 `verdict-token` 项改为**真探一次**：2xx + `decision` 形状合法才算 ok
- [x] 3.2 detail 写明失败段（未配置 / 401 / 超时 / 非 JSON），不再只说"已注入"
- [x] 3.3 负例必红：只配 token 不配 URL 时该项必须是 `blocked`（今晚的假绿要能被这一个用例钉死）

## 4. 验收（在产）

在产实测（2026-11-11，片 `sha-f34ed77` / 提交树 `9d2efb3e5`，`ae4222be2` 为其祖先；pod 内 `door_module=1 door_in_index=2`）：

- [x] 4.2 无凭据 / 错凭据 / 不存在的 cell 三种拒绝逐一实测 —— 实测：无凭据 `401 unauthorized`、错凭据 `401 unauthorized`（两者同形）、带正确凭据但不带 owner 头 `400 x-mandate-owner is required`、点名不存在的 owner `404 no running cell for that owner`
- [x] 4.3 体检项两态实测 —— 探针模块在 pod 内直跑：正确 owner+凭据 `reachable=true`，错凭据 `reachable=false`（正反对照都有）；`verdict-token` 项的三态逻辑由 `lib/personal-agent-readiness.test.js` 14/14 钉住。**未做**：带登录态打一次 `/personal-agent/readiness` 端点（需真会话 cookie，本轮没有）
- [x] 4.4 出片后按固定闸核 —— `tools/fd-verify-platform-image` 已加 C9 两条断言（`/app/gateway/mandate-door.js:decideMandateDoor` 与 `/app/gateway/index.js:decideMandateDoor`）；新片 `sha-f34ed77` 复跑仍是 `door_module=1 door_in_index=2`
- [x] 4.1 **结构级已证，内容级待差异化策略** —— 三个在跑 cell（`aloadtree@gmail.com` / `platform-test@findmail.com` / `3106241601@qq.com`）分别点名均 `200`，且每个 cell 的 local feed 自报的 owner 与点名值一一对应；点不存在的 owner 得 `404`（无默认回落）。**内容级对照（A 拿到 B 的策略）做不了**：三个 cell 全为 `no_policy`，要做出差异必须往真实账号写一条委托状策略——那是生产授权列，按红线②不在无人裁决时改，留给用户定

## 4b. 归属解析（本轮已改道：不用跨服务）

- [x] 4b.1 local feed 的 `/api/agents` 回包自报 `owner`（`server.js` 传 `ctx.cellUserEmail`）
- [x] 4b.2 runner 拉名单时记住 `feedOwner`，裁决请求带上；拿不到就不带（网关 400 失败关闭）
- [x] 4b.3 契约测试：`scripts/test-mandate-owner-from-feed.mjs`（含"两份 feed 不串"）
- [x] 4b.4 上片后在产验收（三 cell，结构级）—— 见 4.1；在产三个 feed 各报各的 owner：`/local-registry/api/agents` 实测 `"owner":"aloadtree@gmail.com"` / `"platform-test@findmail.com"` / `"3106241601@qq.com"`


## 4c. 原计划（已否决：需要网关跨服务读 packs，成本不划算）

- [ ] 4b.1 归属解析：裁决请求只报"正在服务的条目"，平台侧按 `pack_deployments.deployed_by` → `cell_registry.owner_email` 解析 cell
  - 归档豁免：2026-11-17 属「4c. 原计划（已否决：需要网关跨服务读 packs，成本不划算）」，已由本节之前的
    4b.1–4b.4（owner 由 local feed 自报、已在产三个 feed 各报各的 owner）取代 ⇒ 不实施、不阻塞归档。
- [ ] 4b.2 解析不到（属主无 cell）→ 404，失败关闭；**不得**回落到任何一个在跑的 cell
  - 归档豁免：2026-11-17 同上（4c 整节已否决）；失败关闭这一语义由已完成的「机器门的 owner 头只在凭据
    通过后生效」场景承接（无有效 bearer 401、点名不存在的 cell 404、不回落到默认 cell）⇒ 不实施。
- [ ] 4b.3 该解析要能被并发 cell 复用：缓存并带失效，缓存窗口不得长于策略变更的容忍窗
  - 归档豁免：2026-11-17 同上（4c 整节已否决，解析本身不落地，故无缓存面）⇒ 不实施。

## 5. 未做（本 change 明确不做）

- [ ] 5.1 不缓存裁决；不动 `AUTH_EXEMPT_PREFIXES`；不让网关自己判策略
  - 归档豁免：2026-11-17 本节标题即「本 change 明确不做」——这三条是**约束**而不是待办（它们约束的是
    实现方式：裁决不缓存、不开 exempt 前缀、网关不自判策略）。已落地的实现遵守了这三条 ⇒ 不勾、不阻塞归档。

## 6. 落地边界（2026-11-11 在产核清，写给后来者）

这条通道现在是**备好的基础设施**，不是已启用的车道。两句事实，都实测：

1. **`mandateDomain` 全仓没有生产方。** 只有消费方（`agent-runner/manager.js:1034`、`a2a.js:143`），
   没有一处写入 registry 条目。所以今天没有任何 agent 会触发披露闸——上片后行为与改造前一致，
   通道等的是个人代理那条入口。
2. **owner-from-feed 只覆盖 cell/桌面车道。** `agent-runner-serving`（集群内 serving runner）
   的 `AGENT_SERVING_REGISTRY_URL=https://mcp.finddatatech.cloud` 打的是**公网注册表**，
   不是 cell 的 `/local-registry`；那份回包没有 `owner` 顶层字段，所以该 runner 的 `feedOwner`
   恒为 null。它今天不会出事（跑的是 packs，无 `mandateDomain`），但**将来谁要把 packs 挂到
   对外车道，owner 必须改成按条目解析**（`metadata` 里带 deployer），不能指望 feed。

附带记录：`mcp.finddatatech.cloud` 此刻 `/health` 与 `/api/agents` 都是 `502`。查清了，**不是事故**：
`mcp-registry` 四套 Deployment 在迁移窗口被有意置 0（`fd-infra-deploy` `b452841`，见
`docs/node-disk-eviction.md`），Argo 报 `Synced Healthy`。副作用是 serving runner 的名单刷新
一直在 `poll failed (keeping last-good)`——沿用最后一次成功的 5 个条目，能跑但拉不到新 pack。

