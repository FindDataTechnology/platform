# mcp-local

本地 MCP 目录源插件（openspec: `local-plugin-set`，蓝图 ac-lzd-1 的本地插件清单之一）。

## 它做什么

装上去，facet 就多一面 `/mcp-local/*`，核心的 `/api/mcp-catalog` 也由它供目录：

- `GET /mcp-local/catalog` → `{ plugin, surface, entries, sources }`
- `GET /mcp-local/catalog/sources` → `{ plugin, surface, sources }`

卸掉，`/mcp-local/*` 404（命名空间墓碑，不掉进 SPA 软 200），核心目录面**诚实为空**，
启动日志明示「未装 mcp-local」。

## 装

```bash
facet plugin add packs/mcp-local     # 目录即声明：manifest 的 facetPlugin 段就是全部
facet plugin enable mcp-local
```

插件 id 与包名同为 `mcp-local`（`facet plugin remove mcp-local` 卸的就是它）。

## 为什么它 import 核心的库

目录投影（species 字段表、快照归一、已装 pack 的 mcpServers 聚合）住在
`facet/mcp-catalog-local.js`，**只有一份**。本插件不复制它——entry 按
`FACET_CORE_DIR`（核心启动时发布）解析到那份库，取数环境（DB 读数、快照路径、
mcp.json）也由核心发布。库解析不到 = 激活失败 = 目录面为空且理由是「装载失败」，
不是一个假成功的空目录。
