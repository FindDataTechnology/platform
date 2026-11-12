# Tasks — add-kf-file-reply

> 只做出站。入站（客户发来的文件进回合）不在本 change，理由见 design 第一节。

## 1. 客户端两级上行

- [x] 1.1 `server/archive/kf/api.js` 加 `uploadMedia({ mediaType, fileName, buffer })`：multipart 上传，返回 `mediaId`；接口路径与字段在注释里写明官方文档出处
- [x] 1.2 加 `sendFile({ externalUserId, openKfId, mediaId })`：`send_msg` + `msgtype=file`；缺参在本地拒绝（与 `sendText` 同风格，`errcode` 为负的内部码）
- [x] 1.3 两者分别抛不同类型（`KfUploadError` / `KfSendError`），`classifyKfError` 扩到这两个 op；错误正文里不得出现 secret、`access_token`
- [x] 1.4 上传/发送都走既有 `callWithToken`（票失效自动重取一次），不另写重试

## 2. 回复面复用窗口与确认

- [x] 2.1 `reply.js` 加 `sendFileReply(...)`：**复用** `replyWindow({ lastCustomerAt })` 与 `lastCustomerMessageAt`，不复制窗口判定
- [x] 2.2 返回结果带 `uploaded` / `reuploaded` / `sent` 三态，调用方能区分"未发"与"发失败"
- [x] 2.3 进程内按 `sha256(内容)+mediaType+openKfId` 缓存 mediaId，TTL 为官方时效的一半；重启即失效
- [x] 2.4 复用命中但发送报"媒体失效"类错误时：重新上传 → 再发 → 结果标 `reuploaded: true`；MUST NOT 静默降级为文本

## 3. 本地闸门（全部在发请求之前）

- [x] 3.1 体积上限：常量 + 官方口径出处注释；超限本地拒绝
- [x] 3.2 扩展名白名单 + magic 嗅探双校验，不一致即拒绝
- [x] 3.3 路径必须是允许根（`KF_MEDIA_DIR`）内的常规文件；拒绝远程地址与不存在的路径
- [x] 3.4 三类拒绝都产出明确原因，且**零对外请求**（测试里以"stub 客户端零调用"为判据）

## 4. CLI

- [x] 4.1 `cli.mjs reply --file <路径>`：默认演练——打印目标、文件名、字节数、窗口状态，**不上传不发送**
- [x] 4.2 `--confirm` 才真跑；失败时退出码非 0，并区分上传失败/发送失败
- [x] 4.3 用法文本更新（`reply` 行补 `--file`）

## 5. 测试（每条先证明能红）

- [x] 5.1 窗口外：拒绝且**零请求**（stub 断言 upload 与 send 均未调用）
- [x] 5.2 演练：零请求（含零上传）
- [x] 5.3 上传成功→发送失败→重试只重发（upload 调用次数仍为 1）
- [x] 5.4 mediaId 过期 → 重新上传 → 发送成功，结果 `reuploaded: true`
- [x] 5.5 超限/坏扩展名/远程地址/不存在路径：四类本地拒绝、零请求
- [x] 5.6 发送成功后拉取回同一条：仍只一行（复用既有去重，回归断言）

## 6. 收口

- [x] 6.1 `openspec validate add-kf-file-reply --strict`
- [x] 6.2 全量 `node --test scripts/test-kf-*.mjs` + `biome` 干净
- [x] 6.3 文档：`docs/wecom-kf-activate.md` 补「发文件」一节（需要什么权限、上限、演练/确认用法、失败如何读）
- [ ] 6.4 推分支；出片与滚版另行确认（本 change 不自动上产）
