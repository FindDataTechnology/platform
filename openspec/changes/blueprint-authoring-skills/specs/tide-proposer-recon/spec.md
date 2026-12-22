# tide-proposer-recon delta（blueprint-authoring-skills）

## MODIFIED Requirements

### Requirement: 职责与工具面的边界

本能力 MUST NOT 把以下能力配给 proposer：浏览器自动化（playwright/ego 类）、需 registry 新注册的搜索 API（Tavily/Brave 等）、蓝图写面（blueprint-author 的 save/validate）。这些属于其他岗位或后续独立变更。

提案岗的 blueprint-author 面 SHALL 恰为一条只读叶 `blueprint_drafts_list`（openspec change `blueprint-authoring-skills`）：让已立账的变更能引用主人「在写」的蓝图草案。写面 `blueprint_save` / `blueprint_validate` MUST NOT 出现在 proposer 的任何工具面（duty face、pack 声明、序列化后的生效工具面）。

`eco-mcp-fetch` 的 `fetch` 自 `b3fb81cf6` 起已不在 proposer 工具面，属历史回退，不在本条判定面；该漂移的处置见 `openspec/changes/blueprint-authoring-skills/tasks.md`「残余」R2，本变更不越界修它。

#### Scenario: 工具面不超范围

- **WHEN** 检查变更后 proposer 的完整工具面（内置 + mcp）
- **THEN** 无浏览器类工具；无 registry 需新注册的搜索 API（`tavily` / `brave` / `serper` / `serpapi` / `perplexity` / `exa` 族：server 名或族前缀叶任一命中即判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`，平台自带的 `websearch` server 及其 `web_search` 叶不在该族）；无 blueprint-author 写工具（`blueprint_save` / `blueprint_validate` 在序列化后的生效工具面里零命中）；blueprint-author 面恰为 `["blueprint_drafts_list"]`

#### Scenario: 蓝图只读叶是唯一授权，写面仍关闭

- **WHEN** 读 `TIDE_ROLE_TOOLS["tide-proposer"]` 与 pack 的 `mcpTools["blueprint-author"]`
- **THEN** 两者都恰为 `["blueprint_drafts_list"]`；`JSON.stringify(effectiveMcpTools(roles, proposer))` 不含 `blueprint_save` / `blueprint_validate`。**反向对照**：把 home server 的 `allowTools` 与提案岗 `mcpTools` 同时放宽到 `blueprint_save` / `blueprint_validate` 时，该写叶真的物化，`validateTideTopology` SHALL 判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`（不许「写面只在序列化扫描里查一遍」而声明判官读绿）

#### Scenario: 搜索族四账一致判红且四面各自可达

- **WHEN** proposer 的注入 duty face、pack server allowlist、角色 `mcpServers` / `mcpTools`、物化面同时放宽到 `brave-search` 的 `web_search`（叶名中性，只有 server 族能识别）；或只放宽注入 duty face 的 `tavily_search`；或只放宽声明 server / 声明叶 / 物化 server / 物化叶中的任一面
- **THEN** `validateTideTopology` 判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`，点名 `tide-proposer`、server/叶名、族名与该行来自哪一个面（删掉任一面分支后，对应的单面形状各自转红）；**反向对照**：把平台自带的 `websearch` server（叶 `web_search` / `web_read`）按同样四账形状加给 proposer 时，搜索禁令零命中，活 pack 上同样零命中
