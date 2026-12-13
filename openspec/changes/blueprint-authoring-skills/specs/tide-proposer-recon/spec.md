# tide-proposer-recon delta（blueprint-authoring-skills）

## MODIFIED Requirements

### Requirement: 职责与工具面的边界

本能力 MUST NOT 把以下能力配给 proposer：浏览器自动化（playwright/ego 类）、需 registry 新注册的搜索 API（Tavily/Brave 等）、蓝图写面（blueprint-author 的 save/validate）。这些属于其他岗位或后续独立变更。

提案岗的 blueprint-author 面 SHALL 恰为一条只读叶 `blueprint_drafts_list`（openspec change `blueprint-authoring-skills`）：让已立账的变更能引用主人「在写」的蓝图草案。写面 `blueprint_save` / `blueprint_validate` MUST NOT 出现在 proposer 的任何工具面（duty face、pack 声明、序列化后的生效工具面）。

`eco-mcp-fetch` 的 `fetch` 自 `b3fb81cf6` 起已不在 proposer 工具面，属历史回退，不在本条判定面；该漂移的处置见 `openspec/changes/blueprint-authoring-skills/tasks.md`「残余」R2，本变更不越界修它。

#### Scenario: 工具面不超范围

- **WHEN** 检查变更后 proposer 的完整工具面（内置 + mcp）
- **THEN** 无浏览器类工具、无 blueprint-author 写工具（`blueprint_save` / `blueprint_validate` 在序列化后的生效工具面里零命中）；blueprint-author 面恰为 `["blueprint_drafts_list"]`

#### Scenario: 蓝图只读叶是唯一授权，写面仍关闭

- **WHEN** 读 `TIDE_ROLE_TOOLS["tide-proposer"]` 与 pack 的 `mcpTools["blueprint-author"]`
- **THEN** 两者都恰为 `["blueprint_drafts_list"]`；`JSON.stringify(effectiveMcpTools(roles, proposer))` 不含 `blueprint_save` / `blueprint_validate`
