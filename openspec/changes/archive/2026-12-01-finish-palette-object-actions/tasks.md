# Tasks

## 1. 最近访问

- [x] 1.1 `recents` 本机存储：`localStorage` 键（按用户邮箱），记录 `{type,id,label,at}`，cap ~12 / 保留 ~30 天
- [x] 1.2 打开对象时写入 recents；面板打开时并入并新起「最近」组置顶
- [x] 1.3 失效对象（已删/不可见）不进最近组

## 2. 文档定位

- [x] 2.1 文档对象项 `navigate("/knowledge?doc=<id>")`
- [x] 2.2 `DocumentsPage` 读 `?doc=`：滚动到该文档并短暂高亮，且不覆盖既有 query

## 3. 对象级次动作

- [x] 3.1 `⌘↵`/`Ctrl-↵` 在新标签打开当前对象（房间 `/zhiyu/<id>`、舰队 `/fleets/<id>`、文档 `/knowledge?doc=<id>`）
- [x] 3.2 列表保持单行，不塞内联按钮堆

## 4. 验证

- [x] 4.1 `tsc`/`biome` 通过；ego 真机：搜文档定位高亮、最近项置顶、⌘↵ 新标签
- [x] 4.2 e2e：文档项落到具体文档、最近项读取、次动作 — `e2e/command-palette-objects.spec.js`（CI 待确认）
