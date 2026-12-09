# Tasks

> 依赖：①本 change 是 `split-mobile-chat-and-work-modes`（手机侧）的服务端；②待批口径依赖 `align-owner-decision-badge-caliber` 先修好；③不新建执行语义，全走 `facet/run-bridge-client.js`。

## 1. dispatch 面（谦面）

- [x] 1.1 新增 `POST /api/facet/mobile/dispatch`：`resolveUser`（app token）→ `castFromTemplate({ownerEmail, packId, params, version})` → 可选 `start` → 返回 `{fleetId, streamUrl}`。
- [x] 1.2 `not-deployed`/`pack_missing`/`unauthorized`/`unreachable` 原样透传，不假成功。
- [x] 1.3 幂等：同 (owner,pack) 重复派活返回同一 fleetId（依赖 run domain `/from-template` 去重）。

## 2. 执行流回手机

- [x] 2.1 `GET /api/facet/mobile/stream?fleetId=…`：鉴权后**代理** run-bridge `openStream`（SSE），手机只认谦面。
- [x] 2.2 断线重连带 `Last-Event-ID`/seq 回补；上游断开快速失败（不等满超时）。
- [x] 2.3 负例：上游中途断，代理在 ~1s 内报错而非挂 30s。

## 3. 待批回流

- [x] 3.1 `GET /api/facet/mobile/inbox`：复用 run domain 的 owner-only 计数与未决项（`countOwnerOpenDecisions` 口径）。
- [x] 3.2 拍板走既有 `answerDecision`（approve/reject/reopen/amend）。
- [x] 3.3 计数断言 = web 角标（route=owner 的 open），非全量。

## 4. 推送（自建，不引外部推送云）

- [x] 4.1 在线即时：run 结束 / 产生待批时，经手机与谦面**已有的长连接（SSE/WS）**推事件到手机（复用 stream/inbox 通道，不新建推送基础设施）。
- [x] 4.2 离线降级：App 不在线/被杀 → 下次打开轮询收件面 `GET /api/facet/mobile/inbox`；不假装已推送。
- [x] 4.3 iOS 系统级推送（可选，账号到位后）：走 APNs（不经 FCM），device token 存设备记录（0600）；未配置时如实标注未启用。
- [x] 4.4 明确否决并在代码/文档注明：不接 Expo Push / FCM / ntfy / 聚合服务（中国均断档或需第三方资质）。

## 5. 信任边界与安全

- [x] 5.1 不放宽 `facet/identity.js` 的 forwarded-identity 纪律；dispatch/inbox/stream 全部走 `resolveUser`。
- [x] 5.2 设备记录敏感处理（0600、不进日志）；(将来) APNs device token 同。

## 6. 验证链

- [x] 6.1 `openspec validate facet-mobile-dispatch --strict` 通过。
- [ ] 6.2 GitHub 公开仓 CI 绿；真机：派活→看流→收推送→拍板全链；pack 未装时如实 `not-deployed`。

> 2026-12-09 落地（impl/mdispatch，未提交）：
> `facet/mobile-dispatch-routes.js`（dispatch / stream / inbox / answer）、`facet/mobile-dispatch-logic.js`（幂等键 / 回补游标 / 口径选择）、`facet/run-bridge-client.js` 增 `ownerInbox`、`server/routes/fleet-bridge.js` 增 `GET /api/fleet-bridge/inbox`（`countOwnerOpenDecisions` 口径，复用 `owner-inbox.js` 的 `fleetItem` 后果文本）、`server/auth.js` + `gateway/fleet-service-door.js` 放行该 GET、`gateway/mp-bindings.js` 设备记录写 0600。
> 验证：`node --test scripts/test-facet-mobile-dispatch.mjs` 28/28 绿；`openspec validate facet-mobile-dispatch --strict` 通过。4.3 只落地"未配置如实标注"（inbox `notifications.apns="not-configured"`），APNs 传输本身待 Apple Developer 账号；6.2（CI + 真机）留在发布链。
