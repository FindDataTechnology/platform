# Proposal

## Why

小程序聊天页两处主链路缺陷：

1. **指挥台/委派卡片深链 `?id=` 被聊天页完全忽略。** `pages/command/index.tsx:110` 与 `components/DelegationCard.tsx:35` 都跳 `/pages/chat/index?id=<sessionId>`（注释明写「问询→对应会话」），但 `pages/chat/index.tsx` 全文无 `useRouter`、不读任何 query，跳转后只显示 store 里「当前会话」。用户停在会话 A、后台有会话 B 的问询，点卡片进聊天页仍显示 A，问题上下文不在——「远程指挥」点了等于没点。对照 web `InboxPage` 走 `/chat/:sessionId` 落对会话。
2. **附件上传中发送，文件静默丢失。** `pages/chat/index.tsx:418` 的 `sendDisabled = isStreaming || pendingConfig || pendingQuestion` 不含 uploading；`:442` 只取 `state==="attached"` 的附件、`:453` 无条件 `setAttachments([])`。上传未完成时按发送，提示词先出去、文件消失，上传回调落在已清空列表。web 明确「发送在上传在途时必须被阻止」。
3. （次要）`Taro.uploadFile` 两处（chat 附件、zhiyu 房间附件）无 401→refresh 重试，与 `taro-http`/`file-transfer` 的「静默重登一次」不一致；12h token 过期时附件上传直接 401。

## What Changes

- 聊天页 `useRouter()` 读 `id`，mount/`useDidShow` 时若 `id !== currentSessionId` 则 `switch_session` 并 `markSessionSeen`，随后清参避免重复触发。
- `sendDisabled` 加 `attachments.some(a => a.state === "uploading")`；`handleSend` 开头同判并提示「文件上传中」，不清空仍在上传的 chip。
- 上传调用补 401→refresh→重试一次（照抄 `file-transfer`）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复 miniapp 聊天深链/附件语义，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `miniapp/src/pages/chat/index.tsx`、`miniapp/src/lib/zhiyu-api.ts`（上传重试）。
- 影响人群：小程序用户（指挥台点入错会话、附件丢失）。

**Non-goals**：不改 web/App；不改 WsClient 状态机。
