# Design

## Context

- 谦面控制面：`facet/run-bridge-client.js` 已有 `castFromTemplate`（`POST /api/fleets/from-template`，幂等 by owner+pack）、`setState/start`（`POST /api/fleets/:id/start`）、`answerDecision`、`openStream`（AG-UI SSE，按 run domain seq）。身份 `facet/identity.js` 的 `resolveUser` = proxy token → session，且 `withAppBearer` 只认 `kind="app"` token；`facet/pairing.js` 逐字复用壹座 device-pairing 门。
- 谦面**无 push**（`grep` 证实）；设备记录目前只在 pairing 的 `bindings.json`。
- 壹座 cell 的 WS 是单会话广播，手机不经它。
- 研究基线：Happy（slopus/happy）。裁定见 `split-mobile-chat-and-work-modes` 的 design「研究基线」节——中继=谦面（抄）、不建 machine daemon（cell 已是常驻服务）、不新建 session-protocol（用两端既有事件词）、v1 不做 E2E、必建 push。

## Goals / Non-Goals

**Goals:**
- 一个手机可调的薄 dispatch 面（架在 run-bridge 上），不重造执行。
- 执行流回手机（转发既有 SSE），断线可回补。
- push（完成/待批），推不动降级轮询。
- 口径与 web 一致（owner-only）。

**Non-Goals:**
- 不建 machine daemon（cell 即执行体，mesh/edge 解决连通）。
- 不引入三作用域房间层（手机走 facet SSE，桌面走 cell WS）。
- 不新建 session-protocol（复用两端既有事件词）。
- v1 不做端到端加密（自托管中继即自有机器；字段留 opaque 供将来 hosted 加）。
- 不改壹座 cell 广播（桌面/web 不变）。

## Decisions

### D1. dispatch 面 = run-bridge 的薄封装，不新增执行语义

新 `POST /api/facet/mobile/dispatch`：`resolveUser` 取身份 → 参数 `{packId, params?, version?}` → `castFromTemplate({ownerEmail, packId, params, version})` → 若 `linked` 且有 `start` 意图则 `setState(start)` → 返回 `{fleetId, streamUrl}`。**不写新执行逻辑**，全走既有 client。`not-deployed`/`unreachable` 原样透传。

**备选**：让手机直接调 run domain 的 `/api/fleets/from-template`——否决：手机不该持有 `FACET_INTERNAL_TOKEN`/直连执行体；控制面必须在中继。

### D2. 执行流：转发既有 AG-UI SSE，加 seq 回补

`openStream` 已是按 seq 的 SSE。手机端点 `GET /api/facet/mobile/stream?fleetId=…` 用 `resolveUser` 身份鉴权后**代理**该 SSE（不当代理也行——直接把 run domain 的 stream URL 和人签发给手机，但要求手机能到 run domain；自托管多半能，hosted 未必）。首版选**服务端代理 SS**（手机只认谦面），断线重连带 `Last-Event-ID`/seq 回补。

### D3. Push：Expo Push（首选）或 FCM/APNs

App 是 Expo → **Expo Push Service** 是零额外原生集成的最短路径（`expo-notifications` 拿 token → `POST /v1/push/send`）。token 存进设备记录（`bindings.json` 扩一层或独立 `push-tokens.json`，0600）。触发点：run 结束 → `setState`/事件回调里查 fleet 状态→推；待批 → `answerDecision` 未决项产生时推。推不动 → 客户端轮询收件面（`GET /api/facet/mobile/inbox`，复用 owner-only 计数）。

**备选**：FCM/APNs 直连（要原生配置 + 证书）；Expo Push 在自托管里可配置，首版更省。design 允许后续换成自建 push server（对齐 Happy 的 happy-push-server 思路，但不必现在造）。

### D4. 身份与设备：复用 pairing，不新建

手机 dispatch 用 pairing 拿到的 app token（`withAppBearer` 已认 `kind="app"`）。设备记录已有；push token 作为设备记录的一个字段。不发新身份系统。

### D5. 口径与诚实边界

待批计数复用 run domain 的 `countOwnerOpenDecisions`（与 `align-owner-decision-badge-caliber` 同一口径——那条修好前，本 change 读的是修好后的值）。dispatch 不可用（pack 未装等）透传 `not-deployed`，手机如实呈现。

## Risks / Trade-offs

- **RPC 路由的四个坑（Happy 实锤）**：TTL 静默过期、重连竞态、in-flight 超时、流增长。本设计**不引入 Redis 房间**（我们用 run domain 的 fleetId 直接寻址，无 socket 房间注册），但**断线回补**与**in-flight**仍要处理：SSE 代理要能感知上游断开并快速失败（不是等满超时）；回补用 seq。在 tasks 里钉"in-flight 超时快速失败"的负例。
- **SSE 代理的连接数**：每手机一个长连到谦面。谦面已是控制面（run-bridge 已在），量级可控；若多机多会话，后续可上 Redis adapter（Happy 同款）——但 v1 单副本足够。
- **Push 供应商锁定**：Expo Push 依赖 Expo 云；若要全自托管，换自建 push server（后续）。v1 接受 Expo Push，因 App 本就是 Expo。
- **信任边界（转发身份）**：`resolveUser` 已有"forwarded identity 无 token 即忽略"（`facet/identity.js`），本 change 不得放宽；push token 属敏感，0600。
- **依赖顺序**：本 change 依赖 `split-mobile-chat-and-work-modes`（手机侧）；且待批口径依赖 `align-owner-decision-badge-caliber` 修好。tasks 标注。
