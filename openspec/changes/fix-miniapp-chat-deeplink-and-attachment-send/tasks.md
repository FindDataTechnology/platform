# Tasks

## 1. 深链切换会话

- [ ] 1.1 `miniapp/src/pages/chat/index.tsx`：`useRouter()` 读 `id`；mount/`useDidShow` 若 `id !== currentSessionId` 则切到该会话（`switch_session`）并 `markSessionSeen`，随后清参防重复。验证：从指挥台点会话 B 的卡片，聊天页显示 B。
- [ ] 1.2 与 web `InboxPage` 深链行为一致。

## 2. 上传中禁止发送

- [ ] 2.1 `sendDisabled` 加 `attachments.some(a => a.state === "uploading")`；`handleSend` 开头同判并提示「文件上传中」，不清空仍在上传的 chip。验证：上传中按发送被拦，文件不丢。

## 3. 上传 401 重试（次要）

- [ ] 3.1 chat 附件与 zhiyu 房间附件的 `Taro.uploadFile`：401 → refreshOnce → 重试一次（照抄 `file-transfer`）。验证：token 过期时附件上传自动恢复。

## 4. 验收

- [ ] 4.1 红绿对照：点深链落错会话、上传中发送丢文件——先红后绿。
- [ ] 4.2 真机/沙箱：指挥台点入落对会话；上传中发送被拦；过期 token 上传恢复。附证据。
