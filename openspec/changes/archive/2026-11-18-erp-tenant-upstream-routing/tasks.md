# Tasks — erp-tenant-upstream-routing

## 1. 上游解析

- [x] 1.1 新增 `parseUpstreamMap(raw)`：解析 `ERP_API_UPSTREAM_MAP`（JSON）；非法 JSON / 非对象 → 返回空 map 并 warn，MUST NOT 抛错（一张配错的映射表不能让整个 ERP 入口起不来）。验证：`scripts/test-erp-proxy.mjs` 覆盖「合法两租户 / 空串 / 非法 JSON / 值非字符串 / 键为数字」五臂。
- [x] 1.2 新增 `upstreamFor(tenant, map, fallback)`：命中 map 则用它，否则回落 `fallback`，都没有返回 `null`。纯函数。验证：单测四臂（命中 / 未命中回落 / 未命中无回落返回 null / tenant 为 null）。
- [x] 1.3 `createErpProxy` 接受 `upstreamFor` 参数（与 `upstream` 互斥，`upstreamFor` 优先）。验证：既有 10 条用例全绿（说明字符串路径未变）；新增断言「两个都传时走 function」。

## 2. 拒绝语义

- [x] 2.1 解析不出上游时返回 `503 { code: "UPSTREAM_NOT_CONFIGURED" }`，消息**点名该租户**。验证：单测断言状态码、code、消息含租户标识。
- [x] 2.2 被拒的请求 MUST NOT 转发到任何上游。验证：端到端用两个假上游（a/b），断言两者都未收到请求（`hit=false`）。
- [x] 2.3 顺序：`tenant-unbound`（403）先于 `UPSTREAM_NOT_CONFIGURED`（503）——没有租户就谈不上「该租户的上游」。验证：无租户 + 无上游时返回 403 而非 503。

## 3. 路由正确性（本 change 的核心不变量）

- [x] 3.1 两租户各发各的：起两个假上游 A/B，会话 a 与 b 各请求一次，断言 A 只收到 a 的、B 只收到 b 的、且**互不串**。验证：`scripts/test-erp-proxy.mjs` 端到端。
- [x] 3.2 头里的租户与实际发往的实例同源：断言 A 收到的请求头 `x-erp-tenant === "a"`，B 的是 `"b"`——不允许「头写 a、请求发到 b」。验证：同上，双向断言。
- [x] 3.3 单上游零变化：只配 `ERP_API_UPSTREAM`、不配 map 时，两租户的请求都发往同一实例，且该实例收到的 `x-erp-tenant` 仍是各自租户。验证：单测。

## 4. 注册与配置

- [x] 4.1 `registerErpProxyRoutes` 从 env 构造：有 map 用 `upstreamFor`，否则保持 `upstream`（代码路径与今天逐字节相同）。验证：单测以两种 env 分别构造，断言选中的模式。
- [x] 4.2 `.env.example` 补 `ERP_API_UPSTREAM_MAP` 一行，注释说明「不设 = 单上游，行为不变」。验证：文件含该键。

## 5. 上线

- [x] 5.1 出片并上产（`fd-build-channel` 判路 → 快照 → 构建 → 等 relay 落地 ccr **实证 digest** → tag bump → ArgoCD → pod 内实证）。验证：pod Ready 后 ERP 接口返回预期。**已上产**：现网 `sha-92a2ae1`（src `e9cdd4aa6`，其中含本 change 的 `7647c1d53` 与 from-session 的 `5dd16d7d0`）。
- [x] 5.2 生产零变更验证：不设 `ERP_API_UPSTREAM_MAP`，断言 ERP 接口行为与上线前逐字节相同（同一请求同一响应）。**这一步必须在滚版后立刻做**——上一个 change 就是跳过了它才出事。**已做（2026-11-18）**：先证前提——生产 Deployment env 里**没有** `ERP_API_UPSTREAM_MAP`（`kubectl get deploy platform -o jsonpath` 取 env 名，grep 计数 0），绑定表两个邮箱都无 `tenant` 字段。再证等价——`scripts/test-erp-proxy-zero-change.mjs` 把「旧的 `upstream` 字符串构造」与「新的 `upstreamFor` 构造（map 为空→回落）」放在同进程，同一请求跑四条臂（GET / GET+查询串 / POST+JSON 体 / 客户端伪造身份头），断言上游收到的 method/url/身份头/请求体**逐字段相同**、状态码相同、响应体（去回显）相同；另有一条直接比对新旧身份头解析结果 `deepEqual`。26 条全绿。
- [x] 5.3 上线说明：本 change 只让平台**有能力**按租户选上游；真正多租户还需要为每个租户竖一份 `fd-erp-vertical-api`（design D5）。MUST 写进 release note，MUST NOT 让人以为改完即支持多租户。**已写**：`fd-erp/docs/erp-multitenancy-release-note.md`（release note 与运维手册共用一份），含「还没成立的多租户」三步部署动作与按错误码的排查指引。
