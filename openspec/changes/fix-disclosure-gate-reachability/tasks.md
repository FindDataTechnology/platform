# Tasks — fix-disclosure-gate-reachability

## 1. 网关机器门（先决）

- [x] 1.1 在兜底 `app.use` **之前**注册 `POST /api/actions/mandate-verdict`，鉴权 `MANDATE_VERDICT_TOKEN`（常数时间，复用 `secretMatches`）
- [x] 1.2 未配置 → 503；凭据错 → 401（两种拒绝同形，不泄露"配没配"）
- [x] 1.3 owner 头**只在凭据通过后**读取；点名不存在的 cell → 404，**禁止回落默认 cell**
- [x] 1.4 转发时按目标 cell 注入既有转发头（网关 secret 那套），不新造身份通道

## 2. runner 侧

- [ ] 2.1 `agent-runner-serving.yaml` 补 `MANDATE_VERDICT_URL` 与 `MANDATE_VERDICT_OWNER`（**与凭据同笔落地**：单独加 URL 只会是惰性配置，反而方便下次误读成已就绪）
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

## 5. 未做（本 change 明确不做）

- [ ] 5.1 不缓存裁决；不动 `AUTH_EXEMPT_PREFIXES`；不让网关自己判策略
