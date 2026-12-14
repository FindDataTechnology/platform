## Why

客服现在**只能回文本**。客户咨询完要一份报价单、清单、对账单（Excel/PDF），我们只能让他"自己去看"或另发邮件——真实业务流程在这里断掉。

代码现状（2026-11-13 查证）：

- 出站文本已经是完整链路：`server/archive/kf/api.js` 的 `sendText` → `/cgi-bin/kf/send_msg`，外层 `reply.js` 判 48 小时窗口，CLI 侧默认演练、`--confirm` 才真发。
- **上行媒体完全没有**：全仓 `grep -rn "media/upload\|upload_media" server/ gateway/` 零命中。企微发文件必须「先 `upload_media` 拿 `media_id` → 再 `send_msg` msgtype=file」，第一步没写，所以第二步不可能存在。
- **下行媒体是齐的**（客户发来的文件能落盘、能重试）：`kf/media.js` 的 `pullKfMedia` + `kf/api.js` 的 `getMedia`。这条只说明"同一套 media 概念已经在这条通道上跑通过"，出站可以照着长。

顺带一个今天做不了但相关的事：agent 读不到客户发来的 Excel（`filterForAgentInput` 只看 origin，file 行 `text` 为空）。本 change **不做**它，理由见 design「不做的事」——出站能独立验收，入站要先解决"文件内容怎么进回合"的形状问题，混在一起会让这片无法单独上线。

## What Changes

- **kf 客户端新增两级上行**：`uploadMedia({ mediaType, fileName, buffer })` 拿 `media_id`；`sendFile({ externalUserId, openKfId, mediaId })` 发出去。两步分开暴露——上传失败与发送失败是两种故障，混在一个方法里就分不清"要不要重传"。
- **回复面扩展**：`reply.js` 增加文件回复通道，**复用既有的 48 小时窗口判定与显式确认纪律**，不新开一条绕过窗口的路径。
- **CLI 增加入口**：`reply --file <路径> --confirm`，默认仍是演练（打印目标、文件名、字节数、窗口状态，不发请求）。演练模式 **MUST NOT 触发上传**——上传本身就是对外副作用（在腾讯侧产生对象并占配额）。
- **本地闸门**：体积上限、扩展名/MIME、路径必须在允许根内，超限在本地拒绝、不发起任何请求。官方上限与 `media_id` 时效在实现时按文档核对，写进常量的注释里（不凭记忆填数字）。
- **失败与去重**：发送成功后若拉取又取回同一条，仍按既有主键去重（不新增机制）；上传成功但发送失败时，重试**只重发不重传**。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `wecom-kf`：新增「文件回复必须先上传、上传与发送分离」的 requirement；并修改既有的「回复受 48 小时窗口约束，且必须显式触发」，把「正文」扩为「正文或文件」，明确上传同样受显式确认约束、演练模式不得上传。

## Impact

- 代码：`server/archive/kf/api.js`（+`uploadMedia`/`sendFile`）、`server/archive/kf/reply.js`（文件回复 + 窗口复用）、`server/archive/kf/cli.mjs`（`reply --file`）、新增 `scripts/test-kf-file-reply.mjs`。
- 数据：**无迁移**。上传结果不落库（`media_id` 有时效，落库只会制造"过期 id"这种假状态）；发送成功的消息仍由拉取回来入库，与文本回复同一条路径。
- 权限/网络：需要 kf 应用具备上传媒体权限；出口 IP 仍须在「企业可信IP」内（既有约束不变）。
- 只读面不变：`/api/archive/kf` 仍**只有 GET**，发文件不得挂到 HTTP 读面上（对外动作必须显式入口驱动）。
