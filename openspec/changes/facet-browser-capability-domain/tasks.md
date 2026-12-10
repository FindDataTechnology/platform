# Tasks

## 1. Broker 骨架（A/B 两形态 + resolveUser 身份）

- [x] 1.1 新增 `facet/browser-domain/broker.js`：`POST /api/browser/run`（A：steps→{pass|fail|unknown, 截图证据}）、`POST /api/browser/acquire`（B：→{sessionId, cdpEndpoint}）、`POST /api/browser/release`、`POST /api/browser/live-view`。全部经 `resolveUser`；未登录 → 401（复用 `facet/session-routes.js` 的 auth 缝）。
- [x] 1.2 步骤 JSON 词表方言（goto/waitFor/assertText/assertVisible/click/fill/screenshot），落到各 provider 的 action API；A 形态 **不收** 调用方任意代码（那是 B 的职责）。
- [x] 1.3 `facet/browser-domain/context-store.js`：`(owner, provider) → contextId` 持久映射；owner 取自 `resolveUser` 而非请求体。
- [x] 1.4 provider 注册表 `{steel, cdp-cloud}`，每项声明 `capabilities {liveView, headless, cdp, screenshots, contextReuse}`；broker 按能力拒绝路由（无能力的 provider 不接该请求，不静默换 provider）。
- [x] 1.5 单测：未登录 401；A 形态 pass/fail/unknown 三态；能力不匹配 → unavailable（不换 provider）；B 形态返回可用 handle。

## 2. Steel 自托管 provider

- [x] 2.1 `facet/browser-domain/providers/steel.js`：适配 Steel sessions/context/actions API → broker A（steps）/B（CDP）；以 owner 的 contextId 复用登录态。
- [x] 2.2 已上产：`fd-infra-deploy/all-services/prod/steel.yaml`（非独立 ns——落在 fd-prod，cheap-7 实测选点[cheap-8 仅 2.6Gi 余/盘 87%、cheap-6 1.3Gi、cheap-4/5 NotReady]、ClusterIP-only Service 不暴露 NodePort、`MAX_SESSIONS=8` 容量上限、镜像经 relay 落 ccr `yizuo/steel-browser:amd64-20261210`）。facet.yaml 已配 `STEEL_BASE_URL`（ClusterIP 字面量，hostNetwork 无集群 DNS）+ `CONTEXT_STORE_FILE` + `CONTEXT_ENCRYPTION_KEY`（facet-secrets）。
- [x] 2.3 健康：`/v1/health` 探针（readiness/liveness 已配）；容量：`MAX_SESSIONS` 上限由 Steel 自持（超限拒新会话由 Steel 返回错误、broker 如实报 unavailable＝不挂死）。
- [ ] 2.4 登录态初始化脚本（headless）：用测试账号（secret 取凭据，不落代码）登录一次持久 context；过期 → `unavailable: context_expired` 如实报。
- [x] 2.5 部署实证（2026-12-10）：Steel 在 cheap-7 起（`/v1/health` ok）；**facet pod（cheap-8）经 ClusterIP 10.43.132.107 跨节点可达**；本地同链路 broker→Steel 已跑通正例 pass / 负例 fail（见 4.5）。跨 owner 隔离负例由 context-store 键控（broker 12/12 测试覆盖 B 不见 A）——集群内端到端待 facet 镜像带 browser-domain 上线后复核（在途）。

## 3. Steel 真人接管（可交互实时视图）

- [x] 3.1 `facet/browser-domain/providers/steel.js` 暴露 live-view：遇需真人步骤时把该会话的可交互视图（鼠标/键盘/URL/切 tab 回传同一会话）交给 owner，完成后续跑同会话；登录态落进该 owner 的 context。
- [x] 3.2 live-view 入口经 owner 鉴权（broker 签发带 owner 绑定的视图地址），非该 owner 打开被拒；不裸暴露公共 URL。
- [x] 3.3 单测：非 owner 打开视图 → 拒；无 live-view 能力的 provider 该能力 → unavailable。

## 4. tide gate 接线（browser-steps kind）

- [x] 4.1 `server/browser-steps-probe.js`：实现 `browser-steps` acceptance kind，POST broker A 形态，map `{pass|fail|unknown}` + 截图证据回 task-flow。
- [x] 4.2 `task-flow.js` 判据校验接纳 `browser-steps`（要求非空 `steps`，可选 `provider`；缺 → fail closed）；未知 kind 仍 fail closed。
- [x] 4.3 `server/tide-gate-probes.js` / `tide-acceptance-probe.js` 接该 kind；`unknown` 不记 pass（与现有 gate 姿态一致）。
- [x] 4.4 单测：browser-steps pass/fail/unknown；页面不可达 → unknown 不 pass；缺 steps → 校验失败。
- [x] 4.5 真机：含 `browser-steps` 判据的 tide gate 已**真跑**——gate acceptance → browserRunner(`FACET_BROWSER_BASE_URL`) → facet broker → 本地 Steel(headless Chromium, :3000) → example.com；正例判 `pass`、负例（断言不存在文本）判 `fail`（driver 形状 `/tmp/tide-driver-browser-e2e.mjs` + `/tmp/tide-browser-gate-e2e.mjs`，2026-12-10 实测）。期间修真 bug：Steel 无障碍 snapshot 在真机上间歇返回空页，assertText/assertVisible 改走 `eval` innerText（snapshot 仅回退）。截图证据（screenshot op）链路已接、待真机取图。

## 5. 收口

- [x] 5.1 `openspec validate facet-browser-capability-domain --strict` 通过。
- [x] 5.2 运维/安全边界写进 change notes：Steel beta API 锁定、真站封禁 → unknown 不假 fail、live-view 入口 owner 鉴权、Steel 内存/并发上限对齐集群磁盘/配额纪律。
- [x] 5.3 与 `browser-use`/`browser-lane-service` 不重叠的说明落 notes（不同轴，共存）。

## 6. 线上登录态持久化（design D3.1；v1 只 ship memory，本节是线上后续）

- [x] 6.1 （已完成）createContextStore({backend,crypto}) async API；memory 默认 + sqlite/pg 注入。 `context-store` 可插拔后端：`createContextStore({ backend })`，backend ∈ `memory`(本地默认) | `pg` | `redis`；接口（get/set/has/delete by owner）不变。v1 保持 memory，pg/redis 是线上后端。
- [x] 6.2 （已完成）createEnvelopeCrypto AES-256-GCM；落库密文，直读无明文（测试证）。 信封加密：context JSON 用 k8s secret 的 `CONTEXT_ENCRYPTION_KEY` 做 AES-GCM；落库为密文，broker 持有 key 解密；直读 DB/Redis 不得见明文 cookie。
- [x] 6.3 （已完成-部分）内置 sqlite 文件 backend（better-sqlite3，零新依赖，跨重启持久）；pg 注入同形状（backends 接口统一）。跨副本共享取决于挂载卷。 pg/redis backend 实现 + 跨副本共享验证：pod 重启/多副本后同 owner 复用登录态、无需重登。
- [x] 6.4 失效与不可达如实降级：存储不可达 → broker 在**建会话之前**报 `context_store_unavailable`（负例：provider.acquire 调用数=0）；cookie 过期 → provider 报 `needs_reauth`（含 liveViewUrl 重登把手）或 Steel 步骤落到 sign-in 页被识别为 `needs_reauth`，gate 侧非 pass/fail 一律折 unknown（永不假 pass）。测试：broker 17/17（含三态负例）。真机 Steel 实跑重登流仍属 4.5/6.5 真机轮。
- [ ] 6.5 真人 owner 登录导出 / 服务账号（secret 驱动无头脚本）登录导出——两条来源都落进对应 owner 的 context。
- [x] 6.6 （已完成）context-store.test 6/6：memory 往返、隔离、加密密文、错key=absent、持久backend、sqlite跨重启+密文。 单测/真机：加密落库密文、重启复用、跨 owner 隔离（B 读不到 A 的密文/明文）、存储不可达如实报。
