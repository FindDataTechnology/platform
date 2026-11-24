# Design

## Context

See `proposal.md` — Why. Constraints that shape the approach:

- **数据已全在，只是没排出来。** `/api/mcp-catalog` 的卡片载荷已经带 `toolCount`、`annotation`（`name` / `summary` / `whenToUse`）；`/api/mcp-catalog/:name` 已带 `toolDetails`（`{name, description, annotation?}`）、`license`、`providerOrganization`、`deployment`、`tags`。服务端在进程内持有全部 30 条 server 与 705 条工具快照（`registry-bridge` / `spine.catalogMcpEntries`，同一份数据两条来源口径）。本变更不新增抓取、不写 spine。
- **spec 已钉死「卡片载荷不含工具面」。** 这是 `facet-platform` 的既有要求（`The tool surface is loaded on demand`），本变更不得违反；任何需要全量工具面的能力必须走独立端点。
- **前端无组件测试框架。** 纯函数在 `scripts/test-*.mjs` 用 `node --test` 直接跑 `.ts`；组件行为只能靠源码契约断言 + e2e（`e2e/facet-shell.spec.js`）与真机走查。
- **本机 8 GB，禁止本地 vite build。** 所有构建/出片走 CI（公开仓 `platform`），验收在部署后真机或 e2e。
- **五语 locale 对账闸存在。** `scripts/check-locales.js` 要求五个 locale 键集完全一致、无空值、代码侧无悬空键引用；改文案必须五语同改。
- **两条生产数据路径都要覆盖。** `SUPPLY_STORE_CATALOG=1` 时读 spine（`gateway/supply-store.js` 的 `catalogMcpEntries`），否则读 registry bridge（`registry-bridge.js` 的 `mapServer`）。两者都产出 `toolDetails` / `toolCount` / `annotations`，新端点必须在两处都能工作。

## Goals / Non-Goals

**Goals:**

- 卡片在**不打开深度视图**的前提下可判断：规模（工具总数）、用途（whenToUse）、结构（组数）。
- 大工具面（>1 组）内可直接跳到任一组，不必滚动寻找；既有过滤与折叠不变。
- 跨服务按名/义找到工具，一次点击落到该工具的深度上下文。
- 技能卡在目录内打开自己的详情，不再出现「请到别处看」的死胡同。
- 删除无人挂载的 `McpCatalog` 外壳与其专属文案，避免第二个浏览面复活。

**Non-Goals:**

- 不做二级分组（`daas_*` 再按动词拆）。实测对 `wire_*` 有效、对 `fd-daas-mcp` 反而更差——见 Decisions D3。
- 不在卡片上堆工具组 chips（需要把工具面塞进列表载荷，违反既有要求）。
- 不改数据面：不新增/不修注释、不补 license、不改 spine 写入路径。
- 不改壹座的 MCP 面（`web/src/components/extensions/*`）；本次只做谦面。
- 不复活 `#/mcp` 独立路由；旧地址仍重定向到目录页 MCP 页签。

## Decisions

**D1. 新端点是 `/api/mcp-catalog/tools` 独立路由，不进卡片载荷。**

数据源是进程内已缓存的同一份 server 条目（`entriesFn()`），服务端用 `toolDetails` + 注释投影做匹配，返回 `{server, tool, name, summary}`。理由：既有 spec 要求卡片载荷不含工具面；若把工具面塞进列表，30 台服务器的首页载荷会从 ~10 KB 涨到 ~380 KB（实测全部深度载荷合计 379,900 字节），且违反 `The depth data SHALL load on demand`。

替代方案：客户端扇出 30 个 `/api/mcp-catalog/:name` 再本地搜 —— 一次搜索 30 个请求、380 KB，放弃。服务端已在内存里持有同一份快照，没有理由把它推给浏览器。

**D2. 可见性在服务端过滤，与卡片列表同一函数。**

新路由复用 `visibleTo(entry, viewer)`（`facet/mcp-catalog.js` 导出的唯一判定），与 `/api/mcp-catalog` 逐字一致。不可见的服务其工具不出现在结果里，也不出现在计数里——「结果 0 条」不能泄露「有 8 条你没权限看」。

**D3. 分组仍是「第一段前缀」，但加组级跳转而不是二级分组。**

实测（2026-11-24 生产快照）：

| server | 一级组 | 二级前缀的可用性 |
|---|---|---|
| `fd-daas-mcp` | 8 组（alerts 10 / cron 13 / composite 16 / daas 87 / dashboard 11 / gateway 7 / research 9 / workflow 8） | `daas_*` 内部二级是 `list/get/create/delete` — 语义上是**动词**，作为第二层分组对「找实体工具」更差 |
| `wire-ops-mcp` | 1 组（`wire_*` 33） | 二级 `subject/dataset/action/market/object/self/content/demand` 确实可用 |
| `fd-cn-report` | 3 组 + 7 落「其他」 | 二级 `hk/sse/szse/csrc/bse` 可用，但一级的 `get_*`(22) / `list_*`(12) 本身就是动词切分 |

二级分组只在部分服务器上更好，需要一个「何时启用」的启发式——而启发式本身没有零数据信号可依。选择：**保持一级分组，补组级跳转条**。跳转条对两类形状都成立：`wire-ops-mcp` 一组时天然不显示（spec 写「多于一组才出现」）。

**D4. 卡片三要素都是「有则显示、无则省略」。**

`toolCount` 为 null → 不显示数字（不写 0）；`whenToUse` 缺失 → 不显示那行（不编一句话）；组数需要工具面才能算，卡片载荷**没有**工具面，所以**组数不上卡片**（原计划的三要素收为两要素：工具总数 + whenToUse）。这是写 spec 时才发现的口径修正：要么为组数把工具面塞进列表载荷（违反 D1），要么不上卡片。选不上卡片。

**D5. 技能深度用已加载的列表载荷，不做详情请求。**

`/api/skills-catalog` 的每条已带 `description`、`repositoryUrl`、`author`、`version`、`tags`、`license`、`annotation`。原实现让读者「去生态技能页签看」是因为当时没有技能深度；现在把这份现成数据就地展开即可。

不依赖 `/api/skills-catalog/:name/content`：生产实测该端点返回 `503 {"error":"skill content source not configured"}`（本部署未配置 `skillContentFn`）。技能全文（SKILL.md）不在本变更范围——详情面板只呈现目录已声明的元数据。若将来要全文，先修那个端点的部署配置，属于另一个变更。

**D6. 删除而非保留 `McpCatalog` 外壳。**

`McpCatalog()` / `ServersSection` / `SkillsSection` 不在任何路由的渲染路径上（实测生产 bundle 中 `mcp-card-`、`mcp-tabs.skills`、`mcp.narrative`、`mcp.intro` 均为 0 命中，只有 `ServerDepth` 被摇树保留）。保留它们等于留一个随时会被重新挂载的第二个浏览面。删除：

- `facet/web/src/McpCatalog.tsx` 中的 `McpCatalog`、`ServersSection`、`SkillsSection`、`CardsSkeleton` 的列表态；
- 对应文案键（`mcp.narrative.*`、`mcp.tabs.*`、`mcp.intro`、`mcp.empty`、`mcp.unavailable`、`mcp.requiresGroup`、`mcp.skills.*`）——但前提是 `check-locales.js` 的代码侧引用检查确认无人引用；五语同时删。

`ServerDepth` 移到 `facet/web/src/ServerDepth.tsx`（原文件只剩它一个导出，继续叫 `McpCatalog.tsx` 会让文件名指着一个已删除的组件），`CatalogView.tsx` 的 import 随之改。

**D7. 检索匹配面与既有 `filterTools` 一致。**

服务端复用「名字 + 注释名 + 注释摘要 + 原文描述」四路 substring（大小写不敏感），与客户端 `filterTools` 逐字同义——否则同一个词在深度视图能过滤到、在跨服务搜索却搜不到，这种不一致本身就是缺陷。

## Risks / Trade-offs

- **[新端点被当作全量工具面接口大量调用]** → 同一个 `entriesFn()` 快照，无 IO；但返回体随 `q` 收窄，空 `q` 直接返回空数组而不是 705 条（避免变成「拉全量」的后门）。
- **[两条数据源路径行为不一致]**（spine vs registry-bridge）→ 端点只读 `entriesFn()`，不关心来源；两路都产出同一形状。e2e 用 facet stub 覆盖；真机走查在生产（`SUPPLY_STORE_CATALOG` 实际取值）各验一次。
- **[删除文案键误删仍在用的键]** → 删除前跑 `check-locales.js`（它已有代码侧悬空引用检查）；五语同步删除后必须本地跑一次该脚本（纯 node，不需要 build）。
- **[跳转条与过滤框交互：过滤后组消失，锚点仍指向不存在的组]** → 跳转条由「过滤后的分组结果」派生，与列表同源；过滤后重新计算。
- **[技能详情面板与「卡片无嵌套点击目标」的既有约束冲突]** → 技能卡当前没有内嵌链接（`repositoryUrl` 只渲染成文本），改为整卡可点开面板；面板内的外链是独立点击目标，层级在面板里而非卡片里。若实现时发现卡片内仍需外链，改为「面板里才有外链」。

## Migration Plan

纯前端 + 一个只读 GET 端点，无数据迁移、无 schema 变更。部署即生效，回滚即回退镜像 tag（GitOps tag bump）。旧地址 `#/mcp` 行为不变。

## Open Questions

无。设计里曾有的「组数是否上卡片」已在 D4 收口（不上卡片），不留待答。
