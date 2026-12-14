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

本能力 MUST NOT 把以下能力配给 proposer：浏览器自动化（playwright/ego 类）、需 registry 新注册的搜索 API（Tavily/Brave 等）、蓝图写面（blueprint-author 的 save/validate）。这些属于其他岗位或后续独立变更。

#### Scenario: 工具面不超范围

- **WHEN** 检查变更后 proposer 的完整工具面（内置 + mcp）
- **THEN** 无浏览器类工具、无 bluepring-author 写工具；MCP 新增仅有 eco-mcp-fetch 的 fetch
