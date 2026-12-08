# Tasks

## 1. 链接渲染

- [ ] 1.1 `app/src/components/Markdown.tsx` 段落 inline：在反引号切分基础上，非代码段解析 `[text](url)`。
- [ ] 1.2 命中的链接：`fileLinkRef(url, currentWorkspace)` → `<FileChip>`；否则 `<Text onPress={() => Clipboard.setString(safeHref(url))}>`（`expo-clipboard`）。
- [ ] 1.3 URL 经 core `safeHref` 过一遍（拒 `javascript:`/`data:` 等）。

## 2. 收敛共享解析

- [ ] 2.1 `app/src/lib/markdown-fences.ts`：删本地 `chartOptionFromFence` 的 JSON 解析逻辑，改调 core `parseChartOption`。
- [ ] 2.2 注释说明 fence tokenizer 为何保留本地（流式 open/closed 状态是 tokenizer 职责）。

## 3. 测试

- [ ] 3.1 `app/test/markdown-fences.test.mjs`（或新增）：`[x](workspace-file)` → chip 判定；`[x](https://…)` → 复制分支；`javascript:` → 被拒。
- [ ] 3.2 流式未闭合 `[text](htt` 回退纯文本不炸，完成后 settle。
- [ ] 3.3 负例：把链接解析关掉，测试能红。

## 4. 验证链

- [ ] 4.1 `openspec validate align-app-markdown-links-and-shared-parsing --strict` 通过。
- [ ] 4.2 GitHub 公开仓：`app` typecheck + `test:unit` 绿（含新链接用例）；Maestro/真机上带链接的助手消息可点（外部复制 / 文件 chip）。
