# Proposal: split-mobile-chat-and-work-modes

## Why

今天壹座移动端只有一种范式：**一切经 WS 打到你配对的壹座 cell**。`grep` 证实 App 五个 tab（对话/待办/定时/资源/智语）全部走配对的 cell，唯一的"本地"是离线打包的 echarts 图表——**没有任何本地/直连执行路径**。

这带来两个别扭：
- **小活也要吃一整个 cell**：问一句话、改写一段、翻译一下，为它启动/调用一个自托管实例的进程，是重箭射麻雀。
- **真正的"派活"没有位置**：要"派一支团队去干一类活、我 review"，得有人知道我是谁、有哪些 pack、哪支队——那是**谦面**的职责（`facet/run-bridge-client.js` 明写 "Facet owns the ORGANIZATION; the run domain owns whether it runs"，`no dispatch, no runner, no turn`）。而手机直连 cell 拿不到这层组织上下文。

主流（Claude Code 的 Remote Control、OpenClaw 的 Gateway+IM）都把「轻对话」和「重派活」分成不同面。我们缺的正是这个分层。

## What Changes

把移动端切成**两个模式**，各配一个执行位置（默认进聊天模式）：

- **聊天模式（轻，默认）**：手机**直接**持用户自己的萬星 `sk-` 词元，`POST <wanxing>/v1/chat/completions` 做单轮对话。**不启 cell、不经 WS、不需要配对**；未配对也能用。内容是单轮问答/改写/摘要这类"小活"。离线/无网络时如实报不可用（方案 A，不内置本地模型）。
- **工作模式（重）**：手机 → **谦面**（控制面：我是谁 / 哪些 pack / 哪支队）→ 谦面 run-bridge → 壹座 fleet 执行 → 完成/待批推回手机。
- **不设**「单聊自己的 cell」这一中间层：小活手机直接做，要动我的实例/要团队就走工作模式派给谦面。中间的半吊子层砍掉。
- UI：一个「聊天 / 工作」模式切换；聊天为默认态（秒开、无需实例）。

## Capabilities

### New Capabilities

- `mobile-chat-and-work-modes`: 移动端的双模式执行拓扑——聊天模式手机直连 LLM（不启 cell）、工作模式经谦面派给壹座执行，两模式边界清晰、互不冒充。

### Modified Capabilities

- `mobile-app`: 首屏从"必须配对 cell 才能用"改为"聊天模式无需配对即可用，工作/单聊能力才需连接与身份"。
- `mobile-distribution`（轻度）：聊天模式对网络/词元键的依赖属产品面，不属分发；此条不改，仅在设计里注明不触碰。

## Impact

- `app/src/app/(tabs)/_layout.tsx` 与顶层路由：模式切换；聊天模式在未配对时可达（现配对门会把它挡住）。
- 新增聊天模式的直连客户端（`POST /v1/chat/completions`，`x-api-key: sk-`），不进 `@platform/core` 的 WS 栈。
- 工作模式复用 facet dispatch（新 change 范畴：谦面 dispatch 端点 + run-bridge + push 回执），本 change 只定义"手机侧入口与边界"，谦面侧实现单独 change（见 design 的 split）。
- 词元键管理：手机端需安全存 `sk-`（`expo-secure-store` 已有）；provision 流程可复用 facet `key provision` 的域语义（sk- 与 wgk- 不互换）。
- 无新后端服务；聊天模式直接打现有萬星网关。
