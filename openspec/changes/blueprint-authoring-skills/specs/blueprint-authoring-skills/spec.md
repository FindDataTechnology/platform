# Spec Delta

## Purpose

定义 `blueprint-authoring-skills` 在本仓（平台侧）的契约：提案岗（`tide-proposer`）持有对主人「在写蓝图草案」的**只读**引用——一条 `blueprint_drafts_list` 叶；pack 声明与 topology 白名单必须双书一致（缺一处即红）；记忆义务只钉在记忆 server 上，第二个 server 的叶不得被记忆工具义务误判。装配岗技能化与对话共创技能属 fleet-packs 仓与宿主技能目录，不在本 delta 的判定面内。

## ADDED Requirements

### Requirement: 提案岗只持一条蓝图只读叶

`server/tide-topology.js` 的 `TIDE_ROLE_TOOLS["tide-proposer"]` SHALL 含 `blueprint_drafts_list`，且该岗的蓝图面 MUST 恰为这一条工具。写面工具 `blueprint_save` 与 `blueprint_validate` MUST NOT 出现在提案岗的任何工具面（duty face、pack 声明、序列化后的授权表）中。除提案岗外的全部岗位（dispatch / implementer / reviewer / verifier / steward / operator）MUST NOT 获得任何 blueprint 工具，其 duty face 仍为 `memory_query` / `memory_read_page` / `memory_write_page` 三件。

#### Scenario: 只读叶在案、写面零命中

- **WHEN** 读 `TIDE_ROLE_TOOLS["tide-proposer"]`
- **THEN** 含 `blueprint_drafts_list`；`blueprint_save` 与 `blueprint_validate` 均不出现；对提案岗生效工具面做序列化扫描（`JSON.stringify(effectiveMcpTools(...))`）同样零命中

#### Scenario: 蓝图面只开给提案岗

- **WHEN** 读除提案岗外全部岗位的 duty face 与 `effectiveMcpTools`
- **THEN** 只含 `fd-memory` 的三件记忆工具，不含 `blueprint-author` 的任何叶

### Requirement: pack 声明与 topology 白名单双书一致

提案岗的蓝图面 MUST 在两处同时声明：pack `agents[tide-proposer].resources.mcpServers` + `mcpTools` 里的 `blueprint-author: ["blueprint_drafts_list"]`，与 topology 的 `TIDE_ROLE_TOOLS["tide-proposer"]`。`resources.mcpServers` 的 server 清单与 `mcpTools` 的键集合 MUST 同面：单边只改其一同样判红（丢清单 = 叶声明了但物化被丢，死通道；只加清单 = 整份 pack allowlist 无收窄生效）。只改一处时 `validateTideTopology` SHALL 判红并点名角色与工具：pack 先扩、topology 未跟上 → `TIDE_ROLE_MCP_TOOLS_WIDEN`；topology 先授、pack 未声明 → `TIDE_ROLE_MCP_TOOLS_REQUIRED`。

#### Scenario: pack 先扩、topology 未跟上判红

- **WHEN** 用未含 `blueprint_drafts_list` 的旧 duty face 校验已声明该叶的 pack
- **THEN** 返回 `TIDE_ROLE_MCP_TOOLS_WIDEN`，错误文本同时点名 `tide-proposer` 与 `blueprint_drafts_list`

#### Scenario: topology 先授、pack 未声明判红

- **WHEN** 从 pack 副本删除 `blueprint-author` 声明，而 topology 仍授权该叶
- **THEN** 返回 `TIDE_ROLE_MCP_TOOLS_REQUIRED`，错误文本点名 `tide-proposer` 与 `blueprint_drafts_list`

#### Scenario: server 清单与 mcpTools 同面，两个单边各自判红

- **WHEN** 单边编辑角色声明：①从 `resources.mcpServers` 删掉 `blueprint-author` 而 `mcpTools` 仍声明该 server（`effectiveMcpTools` 物化时整条 server 被丢，叶永远不到）；②给非提案岗（`tide-reviewer`）的 `resources.mcpServers` 追加 `blueprint-author` 而 `mcpTools` 不加收窄（整份 pack allowlist 生效，该岗凭空获得 `blueprint_drafts_list`）
- **THEN** ①判 `TIDE_ROLE_MCP_TOOLS_REQUIRED`、②判 `TIDE_ROLE_MCP_TOOLS_WIDEN`，错误文本均点名角色与 `server` 名

### Requirement: 记忆义务按 server 施加

`memory_query` / `memory_read_page` 的必备义务 SHALL 只对 `TIDE_MEMORY_SERVER`（`fd-memory`）施加。一个角色引用的其它 server（如 `blueprint-author`）MUST 只按 duty face 收窄判定，MUST NOT 被要求携带记忆工具；同时，记忆 server 自身缺少 `memory_query` / `memory_read_page` 时仍 SHALL 判 `TIDE_ROLE_MCP_TOOLS_REQUIRED`（收窄不得削弱原义务）。

#### Scenario: 第二 server 的叶不被记忆义务误判

- **WHEN** 提案岗同时声明 `fd-memory` 与 `blueprint-author`，后者只含 `blueprint_drafts_list`
- **THEN** 没有任何 `TIDE_ROLE_MCP_TOOLS_REQUIRED` 错误点名记忆工具或 `blueprint-author`：记忆义务只核 `fd-memory`，`blueprint-author` 只按 duty face 判

> 判据收窄说明（2026-12-12，实施岗；同日复核已闭）：原 THEN 写「`validateTideTopology` 全绿」，该断言横跨本 Requirement 不拥有的维度——pack 在同一天新增了 `resources.cliVerbs`（`tide-dispatch` / `tide-proposer`），平台侧授予面属另一条变更，于是本 Scenario 在真实 pack 上被 `TIDE_ROLE_CLI_VERB_WIDEN` 判假。Requirement 正文（记忆义务只核 `fd-memory`）本身没有承诺其它维度为绿，收窄后的 THEN 与正文一致，且仍可判红。**复核（2026-12-12，基线 `cf8ea6a27`，台侧 `TIDE_ROLE_CLI_VERBS` 已含 dispatch/proposer 授予）**：该输入在活 pack（manifest sha256 `87cda3344e2f`）上已 `ok=true errors=0`；收窄仍然保留——cliVerbs 不是本 Requirement 的维度，「全绿」不得再回到 THEN。反向自证仍在：把 `server/tide-topology.js:302` 的 `if (server === TIDE_MEMORY_SERVER)` 改 `if (true)`，探针 R3S1 立刻 FAIL（`must keep 'memory_query'` / `'memory_read_page'` 打到 `blueprint-author`），套件 `memory duty is pinned` 同红，见 `tasks.md` 2.10。

#### Scenario: 记忆 server 掉工具仍判红

- **WHEN** pack 的 `fd-memory` 声明缺少 `memory_query` 或 `memory_read_page`
- **THEN** 判 `TIDE_ROLE_MCP_TOOLS_REQUIRED`，点名缺失的记忆工具
