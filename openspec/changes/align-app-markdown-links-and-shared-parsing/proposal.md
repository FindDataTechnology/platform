# Proposal: align-app-markdown-links-and-shared-parsing

## Why

移动 App 的 Markdown 渲染器比小程序/网页端落后，而 spec 要求三端一致：

- **链接原样显示成字面**：`app/src/components/Markdown.tsx` 的段落 inline 只按反引号切分（`line.split(/`([^`]+)`/)`），**不解析 `[text](url)`**——所以一条带链接的助手消息在 App 里显示成 `[标题](https://…)` 原文字，不可点。
- **与 spec 冲突**：`mobile-app` 的 markdown parity 场景要求标题/列表/代码块都渲染（部分已做），而 `miniprogram-client`（app 明写 parity 目标）要求「Markdown links SHALL be tappable：工作区文件链接渲染成 file chip（预览 + 存入资源），外部链接保持复制到剪贴板」。小程序（`miniapp/src/components/Markdown.tsx`）已完整实现这条（`fileLinkRef` → `FileChip`，否则 `setClipboardData`）；`app` 的 `FileChip` 只在 `TurnView` 的 artifact strip 里对文本做过一次正则抽取，**正文里的链接完全没处理**。
- **共享解析被复制不共享**：core 导出了 `parseChartOption`（web/miniapp 用），但 `app` 复制了一份等价的 `chartOptionFromFence`（`app/src/lib/markdown-fences.ts`）；core 也导出 `safeHref`（web 用），app/miniapp 都没走它。三端 fence 解析器各自独立，随 core 演进会漂移——`judge-domain-must-not-narrow-beneath-its-name` 与「共享契约被某端旁路」的形态。

## What Changes

- **App markdown 渲染链接**：段落内解析 `[text](url)`；目标指向工作区文件的渲染为 `FileChip`（复用既有 `FileChip`），外部链接渲染为可点文本，点击走复制到剪贴板（与小程序同语义；App 同样不宜直接打开任意外链）。
- **收敛到共享解析**：app 的 chart-option 解析改走 core `parseChartOption`（删本地副本）；fence 分词要么收敛到 core（若适合），要么在注释里说明为何保留本地 tokenizer（流式 open/closed 状态）。链接 URL 安全过滤走 core `safeHref`。
- **补测试**：`app/test/markdown-fences.test.mjs`（或新文件）断言 `[x](url)` 被解析、工作区文件成 chip、外部链接走复制、非法/流式不炸。

## Capabilities

### Modified Capabilities

- `mobile-app`: markdown 渲染 requirement 从「标题/列表/代码块」补全为「链接可点、工作区文件成 chip、外链复制」——与小程序 parity 的明确契约。

## Impact

- `app/src/components/Markdown.tsx`：inline 解析器加链接分支。
- `app/src/lib/markdown-fences.ts`：删本地 `chartOptionFromFence`（改 import core `parseChartOption`）；fence tokenizer 是否收敛到 core 视 core 是否提供等价物而定。
- `app/test/`：markdown 链接/chip 测试。
- 依赖：无新依赖；复用 `@platform/core` 既有导出。
