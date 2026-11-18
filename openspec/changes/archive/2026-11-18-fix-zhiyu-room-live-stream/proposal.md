## Why

站内房间页（`/zhiyu/:roomId`）从 2026-11-17 那批镜像起就**不再实时**：给自己发消息、agent 回复，
都要手动刷新才出现。生产实测（`zy_0abf5f80d114d07a42`，aloadtree@gmail.com「我的幕僚团（常驻）」）
消息 seq 44–49 在库里齐备、时间戳连续，页面上却看不到——用户第一反应是「发送没到」。

根因是一次重构丢了驱动循环，不是环境问题：`d624848f9` 把页面从手写 `EventSource` 循环迁到共享
状态机 `ZhiyuRoomClient`，页面只保留了 `void client.start()`。而 `start()` 的语义是「读一次尾部窗口
（cursor>0 时补读一次）」，真正打开流的 `transport.increment()` 只被 `poll()`/`catchUp()` 调用，
这两个方法在 web 页面上**没有任何调用方**。于是 EventSource 从未被创建，页面只在挂载时拍一张快照。

三个客户端里只有 web 断了：miniapp 与 app 都接了 `PollDriver`，访客页（`/zhiyu/join/*`、
`/zhiyu/embed/*`）仍是手写循环所以是活的。这正是「访客链接能用、成员页不动」这个反直觉现象的由来。

现有的接线门（`scripts/test-zhiyu-clients-share-the-machine.mjs`）没能拦住：它断言的是「web 不许
手写流」，甚至明文 `assert.equal(/createPollingTransport/.test(src.web), false)`。它证明了「没用错的东西」，
从未证明「对的那条路还在跑」——门开着，只是门后没有东西。

## What Changes

- **站内房间页接上驱动**：web 端用共享的 `PollDriver` 驱动 `ZhiyuRoomClient`，页面生命周期
  （挂载/卸载/切后台/回前台）与移动端同一套语义。SSE 仍是唯一数据源，`increment()` 从缓冲区立即返回，
  所以 web 用的是 `holdMs: 0` 的 tick，不引入第二套退避。
- **接线门补上「正向断言」**：新增一条会真红的检查——房间页必须驱动了 `poll()`/`PollDriver`
  （而不是只断言它没手写流）。先在旧代码上跑红，再修，红证留档。
- **消息可见性对账**（配套的可观测性）：房间页在流断开时 SHALL 如实呈现「未连接」，不得让读者
  把「没推送」误读成「没人说话」。

非目标：不改回合协议、不改 SSE 服务端路由、不动访客页（它是活的，且不在本次回归里）、不碰移动端。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `zhiyu-room`: 「站内空间界面」新增一条实时性要求——站内房间视图 SHALL 订阅房间消息流并在
  新行落库后无人工刷新地呈现；流未建立/断开时 SHALL 有可见状态，不得静默。

## Impact

- `web/src/pages/ZhiyuRoomPage.tsx` — 接 `PollDriver`（`@platform/core`）+ 卸载时 `stop()`
- `packages/core/src/zhiyu-poll.ts` — 只读使用；若 web 端确有短轮询需求则复用既有 `holdMs` 参数，不改 API
- `scripts/test-zhiyu-clients-share-the-machine.mjs` — 补正向断言（并同步 miniapp/app 现有断言不回归）
- 出片：一次四份同片的常规发布（platform / platform-demo / agent-runner-c / agent-runner-serving），
  本改只动 `web/`，但发布门要求同片
- 无数据库迁移、无对外 API 变化
