# Tasks

## 1. 服务端：跨服务工具检索端点

- [x] 1.1 在 `facet/mcp-catalog.js` 增加 `GET /api/mcp-catalog/tools?q=&locale=`：读 `entriesFn()`，按 `visibleTo(entry, viewer)` 过滤，在每台的 `toolDetails` 上做四路 substring（raw name / 注释名 / 注释摘要 / 原文描述，大小写不敏感），注释按请求 locale 投影；返回 `{results: [{server, tool, name, summary}]}`。空 `q` 返回空数组。验证：`node --test scripts/test-facet-mcp-catalog-toolsearch.mjs`（新文件，用注入的 `entriesFn` 夹具断言：命中跨服务器的工具、不可见条目的工具不出现、空 q 返回空、locale=en 时返回 en 注释）。
- [x] 1.2 在 `facet/web/src/mcpDepthTools.ts` 抽出去重前的匹配谓词导出（`matchesQuery(tool, needle)`），让服务端测试与客户端 `filterTools` 断言同一语义。验证：`node --test scripts/test-mcp-depth-tools.mjs` 原有分组/过滤用例仍绿，且新增一条「同一 needle 在 filterTools 与端点夹具上命中同一集合」。

## 2. 卡片：可判断性

- [x] 2.1 `facet/web/src/catalog-model.ts` 的 `mcp` 分支把 `toolCount` 与 `annotation.whenToUse` 带进 `CatalogItem`（新增可选字段 `toolCount?: number | null`、`whenToUse?: string`；缺失为 `null`/不设，不补默认值）。验证：`node --test scripts/test-catalog-model.mjs`（若无则新建）断言三种输入：有 count+whenToUse、只有 count、都没有 → 卡片字段如实为 null/缺省。
- [x] 2.2 `CatalogView.tsx` 的 `Card` 渲染这两项：工具总数作角标（`共 N 个工具`），`whenToUse` 作一行引导语；两者缺失时整项不渲染。验证：e2e `facet-shell.spec.js` 新增用例——同一页两张卡（1 个工具 / 100+ 个工具）读出的角标不同；无 `whenToUse` 的卡不出现该行。

## 3. 深度视图：组级跳转

- [x] 3.1 `ServerDepth` 由过滤后的分组结果派生跳转条（组名 + 成员数），点击滚动到该组 `section`；多于一组才渲染。验证：`scripts/test-mcp-depth-tools.mjs` 新增纯函数用例（派生跳转条输入 = 分组结果；单组时不产出），e2e 断言多组服务器上跳转条可见、点击后目标组进入视口。
- [x] 3.2 `ServerDepth` 接受外部传入的初始过滤词（供检索结果落地时预填）。验证：e2e——从检索结果进入深度视图后，过滤框的 value 等于该工具名，且列表只剩该工具。

## 4. 技能深度：目录内详情

- [x] 4.1 `CatalogView.tsx` 的 skill 分支把「请到生态技能页签查看」替换为技能详情面板（描述全文 / 来源仓库 / 作者 / 版本 / 标签 / 许可），数据取自列表载荷，无新请求。验证：e2e 断言点击技能卡后面板出现且含该技能描述；缺 author/license 时渲染「未标注」。

## 5. 清理：删除悬空浏览面

- [x] 5.1 把 `ServerDepth` 迁到 `facet/web/src/ServerDepth.tsx`，`CatalogView.tsx` 改 import；删除 `McpCatalog()` / `ServersSection` / `SkillsSection` 与仅它们使用的 `CardsSkeleton` 列表态。验证：`grep -r "McpCatalog" facet/web/src` 只剩零命中或仅注释；`node scripts/check-locales.js` 全绿（它同时检查代码侧悬空键引用）。
- [x] 5.2 五语同步删除不再被引用的文案键（`mcp.narrative.*`、`mcp.tabs.*`、`mcp.intro`、`mcp.empty`、`mcp.unavailable`、`mcp.requiresGroup`、`mcp.skills.*`），保留 `ServerDepth` 仍在用的 `mcp.depth.*`。验证：`node scripts/check-locales.js` 报「all 5 locales OK」，且五语键数相等。

## 6. 文案与闸

- [x] 6.1 在五个 `web/src/locales/*/common.json` 的 `mcp` 命名空间补新增文案（卡片工具数、跳转条标题、检索占位与结果标签、技能详情字段标签），五语齐全无空值。验证：`node scripts/check-locales.js` 全绿。
- [x] 6.2 更新 `openspec/specs` 之外的说明处：`facet/web/src/CatalogView.tsx` 头部注释与 `e2e/facet-shell.spec.js` 里「深度视图已退役」的旧注释改成当前事实。验证：`grep -rn "不再被任何路由挂载" e2e facet/web/src` 零命中。

## 7. 集成验收（真环境）

- [x] 7.1 跑 facet e2e 全套：`npx playwright test e2e/facet-shell.spec.js e2e/facet-shell-overflow.spec.js`（CI 或具备条件的机器；本机 8 GB 不做本地 build）。验证：全绿，且新增用例在其中。**已实跑（platform@3bac8124，run 45377977347 shard 2/4）：facet-shell.spec.js 32/32 expected，三条新用例全在。**
- [x] 7.2 部署后真机走查（`facet.finddatatech.cloud`，「全部」→ MCP 页签）：卡片显示工具数与 whenToUse；打开 `fd-daas-mcp` 跳转条 8 组可跳；搜「告警」出 `alerts_*` 结果并一键落到过滤后的深度视图；技能卡开详情。验证：四条逐条截图/记录，缺失项如实显示「未标注」而非编造。**已实跑（prod facet sha-3bac812，2026-11-24 真机 ego-browser + 线上 API）：①卡片 30/30 带工具数、23/30 带 whenToUse（161 vs 1 可辨），无注释的两台如实省略该行；②fd-daas-mcp 深度视图 8 组跳转条，点 workflow 后滚到 4959px、目标组 425px 在视口内；③搜「告警」出 4 条 fd-daas-mcp 的 alerts_* 结果（服务器卡片文案无此词），点第一条落深度视图、过滤框预填 alerts_create_alert_rule、只剩 3 个工具；④技能卡开详情：描述 + gitee 真实仓库链接 + 作者/版本/许可三项如实「未标注」。空 q 返回 []、30 台可见性无越界。**

## Workflow follow-up

- 变更完成后归档，并由 `facet-platform` 的主 spec 承接 delta（`openspec archive polish-facet-mcp-surface`）。
- 内容面的欠账（7 台无注释、695 工具无 whenToUse、28 台无 license）另开 `supply-annotations` 侧工作，不在本变更内。
