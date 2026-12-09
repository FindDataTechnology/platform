# Tasks

> 依赖：①本 change 是 `split-mobile-chat-and-work-modes`（手机侧）的服务端；②待批口径依赖 `align-owner-decision-badge-caliber` 先修好；③不新建执行语义，全走 `facet/run-bridge-client.js`。

## 1. dispatch 面（谦面）

- [ ] 1.1 新增 `POST /api/facet/mobile/dispatch`：`resolveUser`（app token）→ `castFromTemplate({ownerEmail, packId, params, version})` → 可选 `start` → 返回 `{fleetId, streamUrl}`。
- [ ] 1.2 `not-deployed`/`pack_missing`/`unauthorized`/`unreachable` 原样透传，不假成功。
- [ ] 1.3 幂等：同 (owner,pack) 重复派活返回同一 fleetId（依赖 run domain `/from-template` 去重）。

## 2. 执行流回手机

- [ ] 2.1 `GET /api/facet/mobile/stream?fleetId=…`：鉴权后**代理** run-bridge `openStream`（SSE），手机只认谦面。
- [ ] 2.2 断线重连带 `Last-Event-ID`/seq 回补；上游断开快速失败（不等满超时）。
- [ ] 2.3 负例：上游中途断，代理在 ~1s 内报错而非挂 30s。

## 3. 待批回流

- [ ] 3.1 `GET /api/facet/mobile/inbox`：复用 run domain 的 owner-only 计数与未决项（`countOwnerOpenDecisions` 口径）。
- [ ] 3.2 拍板走既有 `answerDecision`（approve/reject/reopen/amend）。
- [ ] 3.3 计数断言 = web 角标（route=owner 的 open），非全量。

## 4. Push（新）

- [ ] 4.1 设备 push token 登记：`expo-notifications` 拿 token → 存设备记录（0600，不落日志）。
- [ ] 4.2 触发点：run 结束、产生待批未决项时经 Expo Push 推送。
- [ ] 4.3 推不动降级：客户端可轮询收件面；推送失败不阻塞、不丢结果。

## 5. 信任边界与安全

- [ ] 5.1 不放宽 `facet/identity.js` 的 forwarded-identity 纪律；dispatch/inbox/stream 全部走 `resolveUser`。
- [ ] 5.2 push token 与设备记录敏感处理（0600、不进日志）。

## 6. 验证链

- [ ] 6.1 `openspec validate facet-mobile-dispatch --strict` 通过。
- [ ] 6.2 GitHub 公开仓 CI 绿；真机：派活→看流→收推送→拍板全链；pack 未装时如实 `not-deployed`。
