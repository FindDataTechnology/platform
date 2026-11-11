# Tasks — fix-disclosure-gate-reachability

## 1. 网关机器门（先决）

- [x] 1.1 在兜底 `app.use` **之前**注册 `POST /api/actions/mandate-verdict`，鉴权 `MANDATE_VERDICT_TOKEN`（常数时间，复用 `secretMatches`）
- [x] 1.2 未配置 → 503；凭据错 → 401（两种拒绝同形，不泄露"配没配"）
- [x] 1.3 owner 头**只在凭据通过后**读取；点名不存在的 cell → 404，**禁止回落默认 cell**
- [x] 1.4 转发时按目标 cell 注入既有转发头（网关 secret 那套），不新造身份通道

## 2. runner 侧

- [ ] 2.1 **已阻塞（2026-11-11 数据判掉）** `agent-runner-serving.yaml` 的 `MANDATE_VERDICT_OWNER` 无正确取值：唯一部署属主 ops-seed 无 cell（→404），在跑的真人 cell 是 aloadtree（→拿别人策略）。改法见 design D2 修订：owner 由服务端从被服务条目解析，需网关读 packs 注册表
- [x] 2.2 `agent-runner/index.js` 的裁决客户端带上 owner 头（现有"两者齐全才构造"的逻辑不动）
- [x] 2.3 缺任一项 → 客户端为 null → 闸门以 `no_verdict_client` 失败关闭（现状不变）

## 3. 体检

- [x] 3.1 `lib/personal-agent-readiness.js` 的 `verdict-token` 项改为**真探一次**：2xx + `decision` 形状合法才算 ok
- [x] 3.2 detail 写明失败段（未配置 / 401 / 超时 / 非 JSON），不再只说"已注入"
- [x] 3.3 负例必红：只配 token 不配 URL 时该项必须是 `blocked`（今晚的假绿要能被这一个用例钉死）

## 4. 验收（在产）

- [ ] 4.1 两 cell 各配一条不同策略，点名 A 请求不得拿到 B 的裁决（正反各一次）
- [ ] 4.2 无凭据 / 错凭据 / 不存在的 cell 三种拒绝逐一实测
- [ ] 4.3 体检项在"未配 URL"与"配齐"两态下分别 blocked / ok
- [ ] 4.4 出片后按固定闸核：`mandate-verdict` 路由与机器门都在片内（`fd-verify-platform-image` 加一条）

## 4b. 归属解析（本轮已改道：不用跨服务）

- [x] 4b.1 local feed 的 `/api/agents` 回包自报 `owner`（`server.js` 传 `ctx.cellUserEmail`）
- [x] 4b.2 runner 拉名单时记住 `feedOwner`，裁决请求带上；拿不到就不带（网关 400 失败关闭）
- [x] 4b.3 契约测试：`scripts/test-mandate-owner-from-feed.mjs`（含"两份 feed 不串"）
- [ ] 4b.4 上片后按两 cell 各一条策略做在产验收（点名 A 不得拿到 B）

## 4c. 原计划（已否决：需要网关跨服务读 packs，成本不划算）

- [ ] 4b.1 归属解析：裁决请求只报"正在服务的条目"，平台侧按 `pack_deployments.deployed_by` → `cell_registry.owner_email` 解析 cell
- [ ] 4b.2 解析不到（属主无 cell）→ 404，失败关闭；**不得**回落到任何一个在跑的 cell
- [ ] 4b.3 该解析要能被并发 cell 复用：缓存并带失效，缓存窗口不得长于策略变更的容忍窗

## 5. 未做（本 change 明确不做）

- [ ] 5.1 不缓存裁决；不动 `AUTH_EXEMPT_PREFIXES`；不让网关自己判策略
