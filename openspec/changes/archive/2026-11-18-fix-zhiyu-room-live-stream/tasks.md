## 1. 先把门装上并证明它会红

- [x] 1.1 在 `scripts/test-zhiyu-clients-share-the-machine.mjs` 增加正向断言：每个房间页必须引用一个驱动（web=`PollDriver`，移动端已有）且必须调用其 `start()`；保留现有 `createPollingTransport`/手写流的反向断言。验证：`node --test scripts/test-zhiyu-clients-share-the-machine.mjs` 在**未改页面**的当前代码上失败，失败文案点名 `web/src/pages/ZhiyuRoomPage.tsx` 没有驱动（把这条失败输出贴进本任务完成说明作为红证）。
- [x] 1.2 在门里补一条「反向红证」用例（照现有 hand-rolled 假页的写法）：一个只 `import` 了客户端却从不驱动的假页面必须被判失败，证明断言真的能区分「接了」与「没接」。验证：该用例绿，且把断言临时删掉时它变红。

## 2. 房间页接上驱动

- [x] 2.1 `web/src/pages/ZhiyuRoomPage.tsx` 在既有 transport/client 装配处创建 `PollDriver({ client, holdMs: 0, onState })`，用 `driver.start()` 取代裸 `void client.start()`，cleanup 里先 `driver.stop()` 再 `transport.close()`。验证：`node --test scripts/test-zhiyu-clients-share-the-machine.mjs` 转绿，且 `npx tsc -b web`（或仓库既有 typecheck 命令）通过。
- [x] 2.2 用浏览器/SDK 级证据证明流真的开了：本地起服务后打开一个房间，在 DevTools Network 里确认 `/api/zhiyu/rooms/<id>/events` 处于 pending（`EventSource` 长连接），且在另一处 `POST /messages` 后无需刷新即看到新行。验证：把「发送前/发送后 DOM 行数差 1」记入完成说明。
- [x] 2.3 卸载与重挂不泄漏：进出房间三次后确认只存在一条 `/events` 连接（旧连接已 close），页面无重复行。验证：Network 面板计数 + 无重复 seq 的一次快照断言。

## 3. 连接状态如实呈现

- [x] 3.1 房间处于 active 且 `streamOpen === false` 时呈现一行内联提示（不遮挡消息流，不弹窗）。验证：手工 `EventSource` 断开模拟（DevTools offline / 停网关）后提示出现，恢复后消失。
- [x] 3.2 词条五语补齐（zh-CN/en/ja/fr/es）并过 `npm run check:locales`（或仓库既有 locale 门）。验证：门绿；缺任一语即失败。

## 4. 回归与出片

- [x] 4.1 跑完整 zhiyu 套件：`node --test scripts/test-zhiyu-*.mjs`，并把房间相关的时间线测试（`test-zhiyu-room-lifecycle`、`test-zhiyu-router`、`test-zhiyu-web-transport`、`test-zhiyu-poll-ladder`、`test-zhiyu-clients-share-the-machine`）逐个列出结果。验证：全绿，失败项必须解释或修。
- [x] 4.2 `npm run web:build` + `npm run check:locales` + biome 通过；确认产物里 `ZhiyuRoomPage-*.js` 含 `PollDriver` 且不再有「只 start 不 poll」的形状。验证：`grep -o "PollDriver" web/dist/assets/ZhiyuRoomPage-*.js | wc -l` ≥ 1。
- [x] 4.3 出片：先跑 `fd-build-channel pick platform` 按打印的真实脚本发版（四份同片），滚 tag，ArgoCD 同步后**另查** `kubectl get deploy platform -o jsonpath='{.spec.template.spec.containers[0].image}'` 确认 tag 真换了。验证：生产 pod 里的 `web/dist/assets/ZhiyuRoomPage-*.js` 含新代码。
- [x] 4.4 生产验收：在 aloadtree 的常驻房间发一条消息，确认无需刷新即出现；agent 回复同样无需刷新；断开网络 10 秒再恢复，期间落库的行恢复后各出现一次。验证：把三次实测结果（时间戳/行数）记入完成说明。
