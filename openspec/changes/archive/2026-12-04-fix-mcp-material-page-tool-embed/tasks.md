# Tasks

## 1. MCP 页嵌入工具面

- [x] 1.1 `scripts/plaza-export.mjs` 的 `contentsSection`（:764-779）/MCP 分支：把 `m.tools` 逐条渲染 `- <name> — <description>`，保留计数/license/provider。验证：`materials/mcp-capability-catalog.md` 含 4 个工具名与描述。
- [x] 1.2 llms.txt(:873)：保留「N public tools embedded per page」仅当工具面真嵌入；否则改措辞。
- [x] 1.3 lint/G3 加负例：MCP 页工具名数 < toolCount 即红。

## 2. 验收

- [x] 2.1 红绿对照：MCP 页缺工具名判红，修后绿。
- [x] 2.2 真机：随机 3 个 MCP 页含完整工具名/描述；llms.txt 声明与事实一致。附证据。
