# Tasks

## 1. 会话端点

- [x]1.1 `facet/session-routes.js`：`POST /api/session`（起会话，body 可选 provider）、`POST /api/session/:id/turn`（SSE 流式）、`DELETE /api/session/:id`（停）。
- [x]1.2 执行走 C1 内核会话运行层 `createSession`，不另建执行路径。
- [x]1.3 鉴权复用 `resolveUser`（会话 cookie）或调用键（`wgk-`）。

## 2. provider 透传

- [x]2.1 请求带 `provider:{baseUrl,apiKey,model}` → 仅该会话使用，存进程内存，会话结束清除，不写库、日志脱敏。
- [x]2.2 未带 provider → 回退该用户已登录的平台通道（词元），计量。

## 3. 流式与拒绝

- [x]3.1 turn 的 delta 经 SSE 推给客户端；结束/错误以结构化事件收尾。
- [x]3.2 并发超限结构化拒绝（复用运行域上限）。

## 4. 验收

- [ ] 4.1 远端/网页带用户 BYOK provider 打端点跑通一轮，会话结束无残留凭证。 **ENV-GATED**（真 provider + 网页 BYOK 端点，属真机/真环境轮）
- [x]4.2 不带 provider 时走平台通道并计量。
- [x] 4.3 离线时托管不可达，本地 `facet chat` 仍跑通（不依赖托管）。（2026-12-10 实测：托管 router `router.finddatatech.cloud/v1/messages` 返回 503「Service temporarily unavailable」期间，剥离代理 env 后 `facet chat --harness acp` 用本机账户凭证跑通一轮 `OFFLINE_OK` 5.9s——本地链路确实不依赖托管）
- [x]4.4 `openspec validate facet-hosted-runtime --strict` 通过。
