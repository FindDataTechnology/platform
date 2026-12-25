# tide-proposer-recon delta（blueprint-authoring-skills）

## Purpose

blueprint-authoring-skills 这个 change 在**根 openspec（finddata 仓）**里是完整的三段变更：①hc-assembler 纪律技能化、②对话式蓝图共创技能 blueprint-brainstorm、③提案岗只读引用在写蓝图草案。其中**只有第 ③ 段的代码面落在本仓**（server/tide-topology.js 的 proposer 工具面），且已由 77c69f5b3 落盘。

## MODIFIED Requirements

### Requirement: 职责与工具面的边界

本能力 MUST NOT 把以下能力配给 proposer：浏览器自动化（驱动无头浏览器的 server 或其叶）、需 registry 新注册的搜索 API（Tavily/Brave 等）、蓝图写面（blueprint-author 的 save/validate）。这些属于其他岗位或后续独立变更。

浏览器族的成员 MUST 以平台自己的 starter 注册表（本仓 `market-starters.json` 的 `category: "Browser"` 条目）为锚：注册表点名的驱动产品与主流 playwright / puppeteer / selenium / webdriver / chromium / chrome / browser / ego 族同名同判。理由是可测的——2026-12-23 实测该注册表里的 `puppeteer` 不被最初三前缀表（playwright/browser/ego）命中，四账一致的提案岗面返回 `ok=true codes=[]` 而 `effectiveMcpTools` 真的下发 `{"puppeteer": ["snapshot"]}`（`criterion-must-fire-on-real-data`：禁令在真实数据上触发不了）。手写家族表每加一个真实产品就必须同时加判据，否则下一次注册表进一个没写进表的驱动产品，判据会再次读绿。

提案岗的 blueprint-author 面 SHALL 恰为一条只读叶 `blueprint_drafts_list`（openspec change `blueprint-authoring-skills`）：让已立账的变更能引用主人「在写」的蓝图草案。写面 `blueprint_save` / `blueprint_validate` MUST NOT 出现在 proposer 的任何工具面（duty face、pack 声明、序列化后的生效工具面）。

`eco-mcp-fetch` 的 `fetch` 自 `b3fb81cf6` 起已不在 proposer 工具面，属历史回退，不在本条判定面；该漂移的处置见 `openspec/changes/blueprint-authoring-skills/tasks.md`「残余」R2，本变更不越界修它。

#### Scenario: 工具面不超范围

- **WHEN** 检查变更后 proposer 的完整工具面（内置 + mcp）
- **THEN** 无浏览器类工具；**浏览器族 server 名同样算命中**（`playwright` / `puppeteer` / `selenium` / `webdriver` / `chromium` / `chrome` / `browser` / `ego` 前缀的 server，即使其叶名中性如 `snapshot`，也判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`）；**声明面单独算命中**：提案岗 `mcpTools` 里点名的浏览器族 server，即使 `resources.mcpServers` 未保留它、物化面不投放（死通道），也判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN` 并点名 `pack declaration server`——该判据 MUST 由声明面自己判，不得由物化面或 WIDEN 行代判；无 registry 需新注册的搜索 API（`tavily` / `brave` / `serper` / `serpapi` / `perplexity` / `exa` 族：server 名或族前缀叶任一命中即判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`，平台自带的 `websearch` server 及其 `web_search` 叶不在该族）；无 blueprint-author 写工具（`blueprint_save` / `blueprint_validate` 在序列化后的生效工具面里零命中）；blueprint-author 面恰为 `["blueprint_drafts_list"]`

#### Scenario: 内置工具面不可解析时判红，不得抛异常

- **WHEN** 提案岗的 `resources.toolFace` 不在六面枚举（`orchestrate` / `docs` / `code` / `review` / `verify` / `merge`）内——例如 `web-browser` / `playwright`；**或该字段被声明成非字符串**（`42` / `{ name: "docs" }` / `["docs"]` / 空串），staged 副本或尚未过发布闸的原始 manifest 就是这两种输入
- **THEN** `validateTideTopology` MUST NOT 抛异常，SHALL 返回 `ok=false` 并至少一条 `TIDE_ROLE_TOOL_FACE_UNKNOWN`，错误文本点名 `tide-proposer`、该值（原样，非字符串按 JSON 形状）与合法枚举；同一次判词里的其余行（MCP 面）不得被异常或该行吞掉。判官读内置面时 MUST 把「解析不到」读成红，而不是直接调材质化器 `toolFaceRules`（后者对未知名字仍须抛错——那是发布闸的语义，不是校验器的）。**非字符串那半边**：声明成非字符串与「未声明」MUST 分开判——前者是本条的红，后者（`undefined` / `null`）不声明内置面，属另一条轴，MUST NOT 被本判据连坐；pack schema（`lib/pack-manifest.js` 的 `resources.toolFace` 枚举）虽同样判该形状，但校验器拿到的常是 staged/原始 manifest，不得因「别处会挡」而把不可解析的面读绿。活 pack 上该判据零命中

#### Scenario: 浏览器族 server + 中性叶

- **WHEN** pack 声明 `playwright-mcp`（allowlist 为 `["snapshot"]`）、提案岗的 `mcpServers` / `mcpTools` 收窄到它、注入的 duty table 也含 `snapshot`（叶名不含任何浏览器前缀）
- **THEN** `effectiveMcpTools` 真的物化该 server 的 `snapshot`（证明这是活通道，不是声明噪声），`validateTideTopology` SHALL 判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN` 并点名 `tide-proposer`、server 名与族名；判官 MUST 读 server 名，不能只读叶名前缀。**另一半边**：提案岗省略整张 `resources.mcpServers`、pack 默认把该浏览器族 server 整包物化时，`mcpTools` 里没有任何键可点名它，判官 MUST 在**物化面**上再扫一次 server 名并判同码（错误文本点名 `delivered face server`）。**第三半**：只省略 `resources.mcpTools`、仍保留 server 于 `mcpServers` 时，缺声明分支 MUST NOT 吞掉 post-level 禁令——先 `TIDE_ROLE_MCP_TOOLS_REQUIRED` 再照判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`，且 `effectiveMcpTools` 必须真下发该叶。三面各自可达，活 pack 上该判据零命中

#### Scenario: 平台 starter 注册表里的 Browser 类 server 一律命中

- **WHEN** 读本仓 tracked 的 `market-starters.json`，取 `mcpServers[].category === "Browser"` 的全部条目（当前为 `puppeteer`）
- **THEN** 每个条目名 SHALL 被浏览器族判官命中（`proposerForbiddenServer` / `proposerForbiddenTool` 至少一个返回非 null）；注册表里出现一个判官认不出的 Browser 类 server 即判红，不许以「表里没写」为由放行。**红对照**：把该注册表条目名按四账一致形状（pack server allowlist、角色 `mcpServers` / `mcpTools`、注入 duty table）加给提案岗时，`effectiveMcpTools` 必须真下发该叶，且 `validateTideTopology` 判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN` 点名 `tide-proposer` 与该 server 名；活 pack 上该判据零命中

#### Scenario: 蓝图只读叶是唯一授权，写面仍关闭

- **WHEN** 读 `TIDE_ROLE_TOOLS["tide-proposer"]` 与 pack 的 `mcpTools["blueprint-author"]`
- **THEN** 两者都恰为 `["blueprint_drafts_list"]`；`JSON.stringify(effectiveMcpTools(roles, proposer))` 不含 `blueprint_save` / `blueprint_validate`。**反向对照**：把 home server 的 `allowTools` 与提案岗 `mcpTools` 同时放宽到 `blueprint_save` / `blueprint_validate` 时，该写叶真的物化，`validateTideTopology` SHALL 判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`（不许「写面只在序列化扫描里查一遍」而声明判官读绿）

#### Scenario: 搜索族四账一致判红且四面各自可达

- **WHEN** proposer 的注入 duty face、pack server allowlist、角色 `mcpServers` / `mcpTools`、物化面同时放宽到 `brave-search` 的 `web_search`（叶名中性，只有 server 族能识别）；或只放宽注入 duty face 的 `tavily_search`；或只放宽声明 server / 声明叶 / 物化 server / 物化叶中的任一面
- **THEN** `validateTideTopology` 判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`，点名 `tide-proposer`、server/叶名、族名与该行来自哪一个面（删掉任一面分支后，对应的单面形状各自转红）；**反向对照**：把平台自带的 `websearch` server（叶 `web_search` / `web_read`）按同样四账形状加给 proposer 时，搜索禁令零命中，活 pack 上同样零命中
