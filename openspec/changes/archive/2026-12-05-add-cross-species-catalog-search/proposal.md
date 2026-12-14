# Proposal

## Why

供给域的发现面缺「一个框搜全部」。真机与代码核实：

- 目录（`facet/web/src/CatalogView.tsx:133-137`）的**「全部」tab 明确不请求任何列表**（`if (tab === "all") setState({kind:"idle"})`）——它是物种导航页，不是聚合结果页。
- 搜索是**单物种、本地字符串匹配**：`filtered`（`:160-167`）只对当前 tab 的 `title + summary + badges` 做 `includes`。所以在「全部」tab 输入关键词**什么都不搜**。
- 仅 mcp tab 且 server 卡零命中时，才追加一次跨 server 的**工具级**搜索（`/api/mcp-catalog/tools?q=`，`:170-195`）。
- 对比：`/api/packs?search=` 服务端搜索健康（`模拟交易`→2、`回测`→8、无匹配→0 诚实）、工具级搜索健康（`create_strategy`→1、`law_read`→3）；`skills-catalog` 无搜索参数。

后果：用户从门厅进目录，只有一个框，但它按 tab 分裂——想「找所有跟合规有关的东西」必须逐个 tab 点+重输。五物种（pack/skill/mcp/facade/data-anchor）该有统一入口，这是蓝图「AI-native 目录」与「挑得准」的直接缺口。

## What Changes

- 目录「全部」tab 支持统一搜索：一次查询并发扇出到可用搜索面（packs 服务端 search、mcp 工具级 q、skills/facade/anchor 各自的匹配），按物种分组返回结果（每组可折叠、计数可见），单物种 tab 行为不变。
- 搜索**诚实边界**：某物种搜索不可用/失败，该组显式标「不可读/不支持搜索」，不得静默当空。
- 服务端补 `/api/supply-catalog/search?q=`（或复用现有各端点）做扇出与分组，避免前端 N 次发散请求。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。补供给域统一发现面，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `facet/web/src/CatalogView.tsx`（全部 tab 搜索）、服务端 `facet/supply-catalog.js`/`mcp-catalog.js`（扇出端点）。
- 影响人群：从门厅/目录找素材的用户与 AI 读者（跨物种发现）。

**Non-goals**：不改各物种自身搜索语义（pack search / 工具 q 保持）；不做语义向量搜索；不改「全部」tab 的导航职能（只补搜索）。