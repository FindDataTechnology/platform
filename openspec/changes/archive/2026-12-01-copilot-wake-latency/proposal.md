# Proposal

## Why

副驾（以及任何对话面）的第一句体验是「点发送后界面毫无反应」：2026-12-01 在 prod 实测，冷态发送到第一个可见反馈要 **21 秒**（cell 唤醒 + dsh 子进程 initialize + 模型首 token），期间聊天界面连用户自己那条消息都不显示——因为用户气泡只在服务器回 `user` 回声时才渲染。部署滚动后所有非销毁 cell 被置为 `suspended`，下一个用户流量才唤醒，同一 pod 上 `dsh-bridge ready ... in 11727ms`（pod 刚起时曾 `50967ms`），加上唤醒时重写 15 个 MCP/skills patch 约 6 秒。暖态则是好的（打开副驾 0.36s、首 token 2.7s），所以问题集中在**唤醒路径**与**唤醒期间的界面反馈**。

## What Changes

- **乐观对话**：发送即本地渲染用户气泡，并显示「正在唤醒工作区…（已等 Ns）」状态条；服务器回声到达后按内容/序号去重对齐，不产生重复气泡。
- **断连排队**：连接未就绪时发送不再被禁用吞掉——消息进入本地待发队列，连接建立后自动发出（含过期与失败处理）。
- **意图预热**：页面壳加载、打开副驾面板、聚焦输入框时，向网关发一个 fire-and-forget 的预热请求（`ensure` cell），把唤醒藏进用户阅读时间。
- **滚动后预热**：部署滚动完成后，对注册表里带 ownerEmail 的活跃 cell 异步预唤醒一轮，消灭「滚片后第一句必卡」。
- **唤醒成本下降**：`dsh-profile` 对 MCP/skills patch 做内容哈希缓存，输入未变时跳过重写；唤醒路径中互不依赖的 MCP 预检并行执行。
- **可观测**：每次唤醒记录 `wake_ms` 分段（profile / spawn / handshake / first-token），并在健康面暴露最近值与分位。

## Capabilities

### New Capabilities

- `cell-wake-latency`: 唤醒延迟的契约与手段——唤醒预算、意图预热、滚动后预热、未变 profile 复用、唤醒分段可观测。

### Modified Capabilities

- `web-chat-ui`: 新增「乐观用户气泡 + 唤醒中反馈 + 断连排队发送」的行为要求（现有「发送→等回声」不再是唯一路径）。

## Impact

- **web**：`packages/core/src/store/chat-store.ts`（乐观 turn、待发队列、回声去重）、`web/src/pages/ChatPage.tsx`、`web/src/components/chat-kit/Composer.tsx`、`web/src/components/CopilotDock.tsx`（打开即预热）
- **gateway/server**：`gateway/index.js`（预热端点）、`gateway/spawner.js` / `gateway/duty-ring.js`（滚动后预热）、`dsh-profile.js`（哈希缓存、并行预检）、`server.js`（wake 分段日志）
- **测试**：`scripts/` 单测（store 乐观与去重、profile 缓存）、e2e（发送即见气泡、唤醒中状态、断连排队）
- **兼容性**：不改变 WS 协议；回声仍是唯一权威，乐观气泡只是先行渲染
