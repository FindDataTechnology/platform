## 1. 分享链接：生成即替换，替换要交代

- [x] 1.1 `POST /api/zhiyu/rooms/:id/share-link` 响应增加 `replaced: boolean`（同房间此前是否存在现行 link 令牌）。验证：`scripts/test-zhiyu-widget.mjs` 增两例——首次生成 `replaced=false`，再次生成 `replaced=true` 且旧 token 立即 404（红证：把 `replaced` 恒置 false 时第二例失败）。
- [x] 1.2 `web/src/pages/ZhiyuRoomPage.tsx` 渲染 `widgetStatus.linkToken`（指纹 + 生成时间），空态显示「尚无进房链接」；生成后按 `replaced` 显示「上一条链接已作废」。验证：面板关掉再打开仍显示链接状态；首次生成与二次生成两种文案各见一次。
- [x] 1.3 生成位置明示「令牌只存哈希、旧链接无法找回，复制收好」。验证：文案存在于五语词条且页面可见。

## 2. 分享链接：失效页面说人话

- [x] 2.1 `GET /zhiyu/join/:token` 的失效分支（令牌不存在 / 已作废 / kind 不符）改为 404 + `text/html` 小页，含「链接已失效或被收回，请向邀请你的人索取新链接」；不回显令牌、不泄露令牌是否曾存在。验证：`scripts/test-zhiyu-guest-mobile.mjs` 增一例断言 `content-type` 为 html 且三种成因响应逐字节相同（红证：改回 JSON 即刻红）。
- [x] 2.2 该页沿用 `frame-ancestors 'self'`，且不依赖 `web/dist`（webDist 缺失时仍应给出这页，而不是 502）。验证：把 `webDist` 置空跑一次，页面仍然出现。

## 3. IM 绑定：悬空要如实

- [x] 3.1 `GET /api/zhiyu-im-bridge/bots/:botId/room` 增加 `roomLive: true | false | "unknown"`，走既有 loopback 房间查询；网络/5xx 记 `"unknown"`。验证：`scripts/test-zhiyu-im-bridge.mjs` 三例（房间在 / 房间不在 / 网关不可达）分别得到三值；红证：把 unknown 收敛成 false 时第三例失败。
- [x] 3.2 `server/zhiyu-im-bridge.js` 的悬空降级日志加稳定标记 `[zhiyu-im-bridge][binding-stale]`，携带 `botId` 与 `zhiRoomId`；仅悬空这一种成因打此标记。验证：测试断言该标记只在 404 分支出现（gate-off / unreachable 两分支不得出现）。
- [x] 3.3 `web/src/pages/BotsPage.tsx` 的挂接区按三态渲染：失效时标注「绑定房间已不存在」并同时给出解绑与重新绑定；`unknown` 时显示「无法确认」而非失效。验证：直接改 sqlite 造一个悬空绑定后，面板显示失效态而不是正常绑定。

## 4. 词条与门

- [x] 4.1 五语词条补齐（zh-CN/en/ja/fr/es）：失效页、替换提示、链接状态行、绑定三态。验证：`npm run check:locales` 绿，缺任一语即失败。
- [x] 4.2 跑既有 zhiyu 套件（`node --test scripts/test-zhiyu-*.mjs`），逐项列出结果，尤其 `test-zhiyu-widget`、`test-zhiyu-im-bridge`、`test-zhiyu-guest-mobile`。验证：全绿或差异有解释。

## 5. 出片与生产验收

- [x] 5.1 `npm run web:build`、biome、`check:locales` 通过；按 `fd-build-channel pick platform` 打印的真实脚本发四份同片镜像并滚 tag。验证：ArgoCD 同步后另查 `kubectl get deploy platform -o jsonpath='{.spec.template.spec.containers[0].image}'` 确认 tag 变更。
- [x] 5.2 生产验收三条：①打开一条已作废的 `/zhiyu/join/...` → 人话 HTML；②设置面板 → 显示现行链接状态（有或「尚无」）；③打开 `智语·WeCom` 的挂接区 → 显示「绑定房间已不存在」，并在日志里找到同一次降级的 `[binding-stale]` 行。验证：三条各留一句实测记录（时间 + 看到的内容）。
- [x] 5.3 数据处置（手工，非代码）：把 `智语·WeCom` 的悬空绑定解绑或重绑到现存房间（`zy_0abf5f80d114d07a42`「我的幕僚团（常驻）」），并确认下一条群消息确实落房。验证：房间内新增一条 guest 行，`zhi_room_id` 指向现存房间。

## 6. 实施中发现（超出原任务清单）

- [x] 6.1 `GET /api/bots` 的公开投影从不携带 `zhiRoomId`，而编辑面板读的正是它——**已绑定的 bot 渲染成「未绑定」**，三态 roomLive 因此永远问不到。修复：投影补上 `zhiRoomId`（非秘密，房间 id 产品别处到处可见）+ `test-bots` 的掩码断言。红证：删掉该行变红。

### 生产验收记录（2026-11-18，sha-604641e 四份同片，ArgoCD 746392b）

- ① 失效链接：`curl /zhiyu/join/wtr_deadbeef…` → `http=404 ct=text/html`，正文含
  「进房链接已失效」「请向邀请你的人索取一条新的链接」；另一种成因（不可解析令牌）
  与它 sha256 相同 ⇒ 不泄露令牌是否曾存在。
- ② 链接状态与替换：`POST share-link` 两次，`replaced` 均为 `true`（房间本就有旧链接），
  `GET widget` 的 `linkToken` 返回指纹 `ec93a06eed` + 生成时间；面板 `zy-link-status` 行渲染。
- ③ 悬空绑定：`智语·WeCom` 面板出现「绑定房间已不存在——消息会退回旧的机器人会话路径」
  + 重新绑定入口（`bot-room-binding-stale` / `bot-room-binding-rebind` 均命中）。
- 5.3 处置（用户拍板「重绑到我的幕僚团」）：`PUT …/room {zhiRoomId: zy_0abf5f80d114d07a42}`
  → 200，回读 `roomLive: true`。悬空绑定已消除。
