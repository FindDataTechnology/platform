# tide-proposer-recon Specification

## Purpose
定义提案岗（tide-proposer）的外部侦察能力面：三件内联技能（web 搜索纪律 / GitHub 侦察口径 / 蓝图读法）的内容契约、eco-mcp-fetch 引用、与 topology 白名单的双处一致、「外部证据被引用」的可观测判据，以及职责与工具面的对应边界（浏览器/真搜索 API/蓝图写面明确不在本岗）。

## Requirements

### Requirement: 提案岗拥有三件侦察技能

tide-coding-roles pack SHALL 内联声明三件技能并令 proposer 的 `resources.skills` 引用：`tide-recon-web`（外部事实侦察纪律）、`tide-recon-github`（GitHub 侦察口径）、`tide-blueprint-map`（蓝图读法）。

#### Scenario: 三件技能内联且被引用

- **WHEN** 检查 `packs/tide/tide-coding-roles/manifest.json`
- **THEN** `skills[]` 含三件新技能且各有非空 `content`；`agents[tide-proposer].resources.skills` 含全部三件

### Requirement: 技能正文的内容与安全契约

每件技能的 `content` SHALL 以 YAML frontmatter（name/description）开头，正文 MUST NOT 包含端点/凭据/内部地址（pack 校验的 `MCP_FORBIDDEN_KEYS` 同类纪律适用于技能正文）。`tide-recon-web` 正文 SHALL 规定「每条外部断言带出处 URL、禁止单一二手源立项、按 harness 分落地方式」；`tide-recon-github` SHALL 给出 gh/git 的选用命令矩阵；`tide-blueprint-map` SHALL 引用真实存在的蓝图路径。

#### Scenario: 技能正文无敏感面

- **WHEN** 对三件技能正文跑 pack 校验的敏感键扫描
- **THEN** 零命中（无 url/command/token 形态字面量）

### Requirement: proposer 引用 eco-mcp-fetch 且 topology 同步

pack SHALL 在 `mcpServers[]` 增 `{registryName: "eco-mcp-fetch", allowTools: ["fetch"]}`；`agents[tide-proposer].resources.mcpTools` SHALL 增 `eco-mcp-fetch: ["fetch"]`；`server/tide-topology.js` 的 `TIDE_ROLE_TOOLS["tide-proposer"]` SHALL 同步含 `fetch`。

两处必须同改（topology 白名单是 duty-level 上限，manifest 是 pack 声明；缺一处 `validateTideTopology` 即红）。

#### Scenario: 双处一致才绿

- **WHEN** manifest 声明 fetch 且 topology 白名单同步
- **THEN** `validateTideTopology` 全绿

#### Scenario: 只改一处必红

- **WHEN** 测试夹具仅改 manifest（topology 未同步）或反之
- **THEN** validate 返回 `TIDE_ROLE_MCP_TOOLS_WIDEN`（或等价），点名超面的工具

#### Scenario: 其他岗位不受影响

- **WHEN** 检查其余五岗的 mcpTools
- **THEN** 与变更前逐字段一致（fetch 只进 proposer）

### Requirement: cadence 指向新技能与证据纪律

proposer 的 cadence `promptTemplate` SHALL 把「读蓝图」指向 `tide-blueprint-map` 技能，并新增一句外部证据纪律（外部断言须带出处；无出处的断言按不可用处理）。

#### Scenario: prompt 可追溯

- **WHEN** 检查 `tide-coding-fleet/template.json` 的 proposer 成员 `cadence.promptTemplate`
- **THEN** 文本含 `tide-blueprint-map` 与「出处」字样

### Requirement: 外部证据引用可观测

proposer 成员的 KPI 槽位 SHALL 新增 `external_evidence_cited`（单位：条；口径：本回合所立 change 的 proposal 中引用了外部证据的条数）。该槽位 MUST 由 proposer 在 `report_status` 时如实报告（0 是合法值，错报即违纪律）。

#### Scenario: 槽位存在于模板

- **WHEN** 检查 `tide-coding-fleet/template.json` 的 proposer 成员 `kpiSlots[]`
- **THEN** 含 `key: "external_evidence_cited"`

#### Scenario: 零值合法但须如实

- **WHEN** 某回合立账未引用任何外部证据
- **THEN** 槽位报告 0（MUST NOT 编造非零）

### Requirement: 真机验收须看到工具真被用上

本变更的验收 SHALL 包含一轮真实 proposer 运行：其产出（新立或更新的 change）中至少一条 proposal 引用外部证据（URL / GitHub 引用 / 蓝图条目路径，任一即可），并在 change notes 留档命令与输出摘录。

#### Scenario: 真跑引用了外部证据

- **WHEN** 按 tasks 跑一轮真 proposer（绑定新 manifest）
- **THEN** 产出里存在 proposal 含出处（可直接 grep URL / `gh` 输出 / blueprint 路径）

#### Scenario: 没用上视同未配

- **WHEN** 真跑产出零外部引用
- **THEN** 验收判红；MUST NOT 以「技能已声明」代替使用证明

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
