# Design

## Context

- `app/src/components/Markdown.tsx`：段落 inline 只 `line.split(/`([^`]+)`/)`——只切反引号，不认 `[text](url)`；链接在 App 里显示为字面。
- `miniapp/src/components/Markdown.tsx`：完整——`fileLinkRef(p.href, workspace)` → `FileChip`，否则 `Taro.setClipboardData`（链接可点复制）。
- `app/src/components/TurnView.tsx` 的 `ArtifactStrip` 用正则从整段文本抽文件链接成 chip（只在 artifact strip，不在正文 inline）。
- core 导出 `parseChartOption`、`safeHref`（`chat-markdown-safety.ts`）、`fileLinkRef`；`app/src/lib/markdown-fences.ts` 有本地 `chartOptionFromFence`（与 `parseChartOption` 等价）。
- `app/test/markdown-fences.test.mjs` 已存在（测 tokenizer），可扩展。

## Goals / Non-Goals

**Goals:**
- App 正文链接：工作区文件 → file chip；外部 → 可点复制（与小程序语义一致）。
- chart-option 解析收敛到 core，删本地副本。
- 测试钉住链接三种情形 + 流式不炸。

**Non-Goals:**
- 不把 App 变成完整 markdown/HTML 渲染器（不做图片、不做 HTML）。
- 不追求直接打开外部浏览器（复制语义与小程序一致即可；App 上也可后续改 `Linking.openURL`，但首版对齐小程序复制语义）。
- 不强行收敛三端 fence tokenizer（除非 core 已有等价物；tokenizer 的流式 open/closed 是端级细节，允许各自实现，但要在注释说明）。

## Decisions

### D1. 段落 inline 增加链接解析（不引第三方面向 RN 的 markdown 库）

在 `app/src/components/Markdown.tsx` 的段落渲染里，把当前「按反引号切 → 奇数段等宽」扩展为「先按反引号切，再在非代码段里按 `[text](url)` 切」：匹配到链接时调 core `fileLinkRef(url, workspace)`，命中渲染 `<FileChip>`，否则渲染可点 `<Text onPress={() => Clipboard.setString(url)}>`（`expo-clipboard` 已在依赖里）。不引入第三方 markdown 库：与其重写端渲染，不如补一个 inline 分支（与 miniapp 的做法一致、共享 `fileLinkRef`）。

**备选**：引入 `react-native-markdown-display` 之类。否决——新依赖 + 重写整套渲染，与「最小完整改动」相悖，且会与现有 ChartView/FileChip 集成割裂。

### D2. chart-option 解析收敛到 core

`app/src/lib/markdown-fences.ts` 的 `chartOptionFromFence` 删除 `JSON.parse`+null 逻辑，改 `import { parseChartOption } from "@platform/core"` 后调用（保留 `token.lang === "echarts" && token.kind === "code"` 的路由条件，那是 tokenizer 层职责）。避免同一语义两份实现随 core 漂移。

### D3. URL 用 core `safeHref` 过一遍

复制前对 URL 调 core `safeHref`，拒 `javascript:`/`data:` 等（与 web 同一过滤）。这是 trust boundary（助手输出可能含恶意 scheme），必须做，不是可选。

## Risks / Trade-offs

- **流式未闭合链接**：`[text](htt` 流式中途——D1 的解析失败要回退为纯文本，完成后再 settle。测试覆盖。
- **file chip 的 workspace 来源**：`fileLinkRef` 需要 `currentWorkspace`；App 端从 `useChatStore.getState().currentWorkspace` 取（与 miniapp 同）。
- **复制 vs 打开**：对齐小程序复制语义；若要 App 直接 `Linking.openURL`，需在 spec 再决定，首版不做。
