# Proposal: facet-mobile-dispatch

## Why

移动端的"工作模式"要让手机把任务派给团队、并看到执行回执——但今天手机到谦面**没有任何连接**（`grep facet app/src` 空），而谦面本身是"只管不跑"的控制面（`organization only — no dispatch, no runner, no turn`）。手机若要派活，缺三件：①一个面向手机的派活入口（把"我是谁 + 要哪支队干活"转成对 run domain 的指令），②把执行流实时送回手机，③任务完成/待你拍板时推送到手机。

这三件都不必从零造：谦面已有 **run-bridge**（`castFromTemplate`/`start`/`orchestration`/`answerDecision`/`openStream`），已有 **device-pairing 身份**（`facet/pairing.js` 逐字复用壹座网关，"手机配对一次即得 app token"），已有 **AG-UI SSE** 运行流。真正缺的只是：a) 把这些拼成一个手机可调的薄 dispatch 面；b) 一条 **push 通道**（谦面零 push，是补齐 Claude Code "任务要你批时推手机"那半的唯一硬缺口）。

（本 change 依赖 `split-mobile-chat-and-work-modes` 定义的手机侧入口与契约；那条做手机，本条件做谦面。）

## What Changes

- **谦面 dispatch 面**：新增 `POST /api/facet/mobile/dispatch`（复用既有 `resolveUser` + app token）——输入「目标 pack / 团队 + 任务参数」，经 run-bridge `castFromTemplate`（幂等 by owner+pack）建/取舰队、`start` 开跑；返回 `fleetId` 与可订阅的 stream 地址。**手机不直连 cell**，只调谦面。
- **回执 stream**：把 run-bridge 的 `openStream`（AG-UI SSE）以手机可消费的形态暴露（一次性流地址或 WS 转发），手机据此渲染执行实况；断线可重连、可回补（沿用 run domain 的 seq）。
- **待批回流**：`answerDecision` 已存在；补一条「未决项列出 + 拍板」的手机入口，复用 inbox 的 owner-only 口径。
- **推送（自建，不引外部推送云）**：任务完成、需要拍板时，经手机与谦面**已有的长连接（SSE/WS）**即时送达在线手机；离线/进程被杀时诚实降级为"下次打开轮询收件面"。**不接 Expo Push / FCM / ntfy / 聚合服务**（中国大陆这些要么被墙、要么需第三方资质）。iOS 系统级后台推送走 APNs（账号到权威前提），未启用时如实标注。
- **诚实边界**：手机派活只在 pack 已安装、fleet 可铸时可用；否则如实报 `not-deployed`/`pack_missing`，不假装已跑。

## Capabilities

### New Capabilities

- `facet-mobile-dispatch`: 手机经谦面派活到壹座执行的控制面契约——派活入口、执行流回执、待批回流、push 通知，及"手机不直连执行体"的边界。

### Modified Capabilities

- `mobile-chat-and-work-modes`: 工作模式的"前提未就绪"占位由本 change 落实为可用（手机侧入口在 `split-...` 已定义，本 change 提供其服务端）。

## Impact

- 谦面服务端：新增 `facet/mobile-dispatch-routes.js`（或并入 `fleets-routes.js` 的 dispatch 子集），复用 `run-bridge-client.js` 与 `pairing.js` 身份。
- 推送复用手机↔谦面已有的长连接（SSE/WS）+ 轮询收件面，**零新外部依赖**；(可选) iOS APNs 的 device token 存设备记录。
- 手机侧：`split-mobile-chat-and-work-modes` 的工作模式客户端接到这些端点。
- 无新数据库表（复用 fleet/decision 既有表 + 设备记录上的 push token 字段）。
- 不触碰壹座 cell 的 WS 广播（桌面/web 不变）。
