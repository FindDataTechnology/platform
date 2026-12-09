# Tasks

## 1. Broker 骨架（A/B 两形态 + resolveUser 身份）

- [ ] 1.1 新增 `facet/browser-domain/broker.js`：`POST /api/browser/run`（A：steps→{pass|fail|unknown, 截图证据}）、`POST /api/browser/acquire`（B：→{sessionId, cdpEndpoint}）、`POST /api/browser/release`。全部经 `resolveUser`；未登录 → 401（复用 `facet/session-routes.js` 的 auth 缝）。
- [ ] 1.2 步骤 JSON 词表方言（goto/waitFor/assertText/assertVisible/click/fill/screenshot），落到各 provider 的 action API；A 形态 **不收** 调用方任意代码（那是 B 的职责）。
- [ ] 1.3 `facet/browser-domain/context-store.js`：`(owner, provider) → contextId/profileId` 持久映射；owner 取自 `resolveUser` 而非请求体。
- [ ] 1.4 provider 注册表 `{steel, ego-desktop, cdp-cloud}`，每项声明 `capabilities {humanLogin, handOff, headless, cdp, screenshots, contextReuse}`；broker 按能力拒绝路由（无能力的 provider 不接该请求，不静默换 provider）。
- [ ] 1.5 单测：未登录 401；A 形态 pass/fail/unknown 三态；能力不匹配 → unavailable（不换 provider）；B 形态返回可用 handle。

## 2. Steel 自托管 provider

- [ ] 2.1 `facet/browser-domain/providers/steel.js`：适配 Steel sessions/context/actions API → broker A（steps）/B（CDP）；以 owner 的 contextId 复用登录态。
- [ ] 2.2 `fd-infra-deploy/all-services/steel/values.yaml` + Application：容器化 `ghcr.io/steel-dev/steel-browser`（pin digest）、独立 ns、**仅集群内 Service + broker 共享密钥头**（不裸暴露无鉴权端口）、`maxSessions` 容量上限。
- [ ] 2.3 健康与容量：`/health` + 当前会话数暴露；超上限排队/明确拒绝（不无限等）。
- [ ] 2.4 登录态初始化脚本（headless）：用测试账号（secret 取凭据，不落代码）登录一次持久 context；过期 → `unavailable: context_expired` 如实报。
- [ ] 2.5 部署实证：集群内起 Steel，broker 经它跑一段 A 步骤（导航+断言+截图）返回 pass；跨 owner 隔离负例（B 看不到 A 登录态）。

## 3. ego 桌面 provider（补充档）

- [ ] 3.1 `facet/browser-domain/providers/ego.js`：桌面节点注册表 + `ego-browser --ego-server-name=<node> nodejs <script>` 驱动；离线节点 → unavailable。
- [ ] 3.2 `task.handOff()` 人工介入：遇验证码/2FA 暂停、保留会话、告知需人工；人工完成后续接同会话。
- [ ] 3.3 共享节点按 owner 分 profile 隔离；默认不选桌面档（仅 `needsHumanLogin` 时）。
- [ ] 3.4 单测：离线节点如实报错；handOff 后 resume；默认不选 ego。

## 4. tide gate 接线（browser-steps kind）

- [ ] 4.1 `server/browser-steps-probe.js`：实现 `browser-steps` acceptance kind，POST broker A 形态，map `{pass|fail|unknown}` + 截图证据回 task-flow。
- [ ] 4.2 `task-flow.js` 判据校验接纳 `browser-steps`（要求非空 `steps`，可选 `provider`；缺 → fail closed）；未知 kind 仍 fail closed。
- [ ] 4.3 `server/tide-gate-probes.js` / `tide-acceptance-probe.js` 接该 kind；`unknown` 不记 pass（与现有 gate 姿态一致）。
- [ ] 4.4 单测：browser-steps pass/fail/unknown；页面不可达 → unknown 不 pass；缺 steps → 校验失败。
- [ ] 4.5 真机：一个含 `browser-steps` 判据的 tide 任务，经 Steel 真跑，gate 据实判 pass；截图证据可读。

## 5. 收口

- [ ] 5.1 `openspec validate facet-browser-capability-domain --strict` 通过。
- [ ] 5.2 运维/安全边界写进 change notes：Steel beta API 锁定、真站封禁 → unknown 不假 fail、ego 桌面节点登录轮换成本、Steel 内存/并发上限对齐集群磁盘/配额纪律。
- [ ] 5.3 与 `browser-use`/`browser-lane-service` 不重叠的说明落 notes（不同轴，共存）。
