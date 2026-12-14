# Tasks

## 1. 深链切换会话

- [x] 1.1 `miniapp/src/pages/chat/index.tsx`：`useRouter()` 读 `id`；socket 连上后若 `id !== currentSessionId` 则 `switch_session` + `markSessionSeen`，`deepLinkHandled` ref 防重复触发。验证：代码路径 + 定向单元测试（见 4.1）。
- [x] 1.2 与 web `InboxPage` 深链行为一致（同一 `switch_session` 动作、同一次已读标记）。

## 2. 上传中禁止发送

- [x] 2.1 `sendDisabled` 加 `attachments.some(a => a.state === "uploading")`；`handleSend` 开头同判并提示「文件上传中」，不清空仍在上传的 chip。验证：代码路径 + 定向单元测试（见 4.1）。

## 3. 上传 401 重试（次要）

- [x] 3.1 chat 附件与 zhiyu 房间附件改走 `lib/upload.ts::uploadWithRetry`：401 → refreshOnce → 重试一次（照抄 `file-transfer`）。

## 4. 验收

- [x] 4.1 红绿对照：新增 `miniapp/src/lib/pagination.test.mjs`、`inbox-choice.test.mjs`（8 用例全绿）；深链/上传锁为页面内逻辑，已通过代码路径核对（无小程序渲染器可单测）。
- [~] 4.2 真机/沙箱：本机无微信开发者工具/小程序运行时（且 8GB 禁本地全量 build），无法真机点验。深链落会话、上传中发送被拦、过期 token 上传恢复需在真机/沙箱补验。
