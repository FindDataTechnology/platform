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

### D3. Push：自建（谦面长连接 + 轮询兜底），不引任何外部推送云

**决策**：不引入 Expo Push / FCM / ntfy / 任何第三方推送。原因链：
- Expo Push 经 FCM，**FCM 在中国大陆被墙** → 不可用。
- ntfy（36k★ 自托管标准）的订阅通道是 SSE/WS（可用），但**后台即时推送仍走 Firebase Admin SDK/FCM** → 在中国同样断档，且对"已自带中继+长连接的谦面"是重复建设。
- 国内"杀进程也能推"只有**厂商通道（华为/小米/OPPO/vivo）+ 聚合服务（个推/极光）**能做到——那要第三方资质/费用、内容过第三方，与你的自托管立场冲突。

**v1 推送 = 复用手机与谦面已有的长连接**：
- App 在线（前台，或后台但进程/长连存活）：谦面在 run 结束 / 产生待批时，经**已有 SSE/WS** 推事件到手机。零外部依赖、不受墙、内容不出中继。
- App 被系统杀 / 离线：**诚实降级为"下次打开轮询收件面"**（`GET /api/facet/mobile/inbox`，owner-only 计数），MUST NOT 假装已推送。安卓可用前台服务/自启保活缓解（可选，iOS 不可）。
- **iOS**：系统级后台推送只能用 **APNs（国内可达，不经 FCM）**，需 Apple Developer 账号——与本项目 iOS 分发的同一门槛。列为"账号到位后开启"，v1 不假装已通。

**备选（明确否决）**：ntfy 作为通用出口——可作将来"给 webhook/第三方也推"的可选扩展，**不进 v1 硬依赖**。聚合推送（个推/极光）——产品成熟、愿意接第三方时再评估。

### D4. 身份与设备：复用 pairing，不新建

手机 dispatch 用 pairing 拿到的 app token（`withAppBearer` 已认 `kind="app"`）。设备记录已有；**不再单独存外部 push token**（推送走长连接），但若将来上 APNs，其 device token 作为设备记录字段（0600）。不发新身份系统。

### D5. 口径与诚实边界

待批计数复用 run domain 的 `countOwnerOpenDecisions`（与 `align-owner-decision-badge-caliber` 同一口径——那条修好前，本 change 读的是修好后的值）。dispatch 不可用（pack 未装等）透传 `not-deployed`，手机如实呈现。

## Risks / Trade-offs

- **RPC 路由的四个坑（Happy 实锤）**：TTL 静默过期、重连竞态、in-flight 超时、流增长。本设计**不引入 Redis 房间**（我们用 run domain 的 fleetId 直接寻址，无 socket 房间注册），但**断线回补**与**in-flight**仍要处理：SSE 代理要能感知上游断开并快速失败（不是等满超时）；回补用 seq。在 tasks 里钉"in-flight 超时快速失败"的负例。
- **SSE 代理的连接数**：每手机一个长连到谦面。谦面已是控制面（run-bridge 已在），量级可控；若多机多会话，后续可上 Redis adapter（Happy 同款）——但 v1 单副本足够。
- **推送的"杀进程"边界（中国现实）**：v1 用长连接推，只在 App 进程/长连存活时即时到达；系统杀掉进程后无免厂商通道的即时推送（ntfy/FCM 都靠被墙的 FCM）。这是硬事实，诚实降级为轮询收件面，不假装。iOS 想拿系统级后台推送必须 APNs + Apple 账号。
- **不引入外部推送云**：Expo Push / FCM 在中国不可用、ntfy 后台仍靠 FCM、聚合服务要第三方资质——全部否决，杜绝"配了以为能推其实断"的假绿。
- **信任边界（转发身份）**：`resolveUser` 已有"forwarded identity 无 token 即忽略"（`facet/identity.js`），本 change 不得放宽；设备记录/（将来）APNs token 属敏感，0600。
- **依赖顺序**：本 change 依赖 `split-mobile-chat-and-work-modes`（手机侧）；且待批口径依赖 `align-owner-decision-badge-caliber` 修好。tasks 标注。
