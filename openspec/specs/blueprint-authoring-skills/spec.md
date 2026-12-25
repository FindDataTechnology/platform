# blueprint-authoring-skills Specification

## Purpose
定义 `blueprint-authoring-skills` 在本仓（平台侧）的契约：提案岗（`tide-proposer`）持有对主人「在写蓝图草案」的**只读**引用——一条 `blueprint_drafts_list` 叶；pack 声明与 topology 白名单必须双书一致（缺一处即红）；记忆义务只钉在记忆 server 上，第二个 server 的叶不得被记忆工具义务误判。装配岗技能化与对话共创技能属 fleet-packs 仓与宿主技能目录，不在本 delta 的判定面内。

## Requirements

### Requirement: 提案岗只持一条蓝图只读叶

`server/tide-topology.js` 的 `TIDE_ROLE_TOOLS["tide-proposer"]` SHALL 含 `blueprint_drafts_list`，且该岗的蓝图面 MUST 恰为这一条工具。写面工具 `blueprint_save` 与 `blueprint_validate` MUST NOT 出现在提案岗的任何工具面（duty face、pack 声明、序列化后的授权表）中。除提案岗外的全部岗位（dispatch / implementer / reviewer / verifier / steward / operator）MUST NOT 获得任何 blueprint 工具，其 duty face 仍为 `memory_query` / `memory_read_page` / `memory_write_page` 三件；该禁令 MUST 在**生效面**（`effectiveMcpTools` 物化结果）上成立，而不只是声明面。

#### Scenario: 只读叶在案、写面零命中

- **WHEN** 读 `TIDE_ROLE_TOOLS["tide-proposer"]`
- **THEN** 含 `blueprint_drafts_list`；`blueprint_save` 与 `blueprint_validate` 均不出现，且蓝图子集恰为该一条；对提案岗生效工具面做序列化扫描（`JSON.stringify(effectiveMcpTools(...))`）同样零命中。**反向对照**：把 home server 的 `allowTools` 与提案岗 `mcpTools` 同时放宽到 `blueprint_save` 或第三枚 `blueprint_*` 叶（如 `blueprint_export`）时，该叶真的物化，`validateTideTopology` SHALL 判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`（server 面与角色面各自可达）

#### Scenario: 蓝图面只开给提案岗

- **WHEN** 读除提案岗外**每一个** pack 角色的 duty face 与 `effectiveMcpTools`——编制内的六个岗位，以及任何不在 `TIDE_PERMISSION_ROLES` 的 pack 角色
- **THEN** 编制内岗位只含 `fd-memory` 的三件记忆工具；任何角色（编制内外）都不得在生效面上出现 `blueprint-author` 的任何叶。非提案岗即使把 `blueprint_drafts_list` 收窄到 home server、duty table 与 pack 四处账一致，也必须被 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN` 点名（该叶只有提案岗持有）。不在编制的角色按名册另判 `TIDE_ROLE_MISSING`，但「不得持蓝图叶」这一条 MUST 由本 Scenario 自己判，不得因它不在名册而被跳过；判据落在 `effectiveMcpTools` 的**下发结果**上（声明了却未物化的叶是死通道，不按授予判）。**反向对照**：把 `tide-verifier` 改名 `tide-ghost` 并收窄到 `blueprint-author: ["blueprint_drafts_list"]`，或把 `tide-proposer` 改名，验证器 MUST 在 `TIDE_ROLE_MISSING` 之外另发一条 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN` 点名该角色与叶

#### Scenario: 省略 server 清单不得按整包默认放行

- **WHEN** 角色按 pack schema 省去 `resources.mcpServers`（该维度缺失），而 pack 已声明第二个 server `blueprint-author`，该角色未在 `mcpTools` 收窄它
- **THEN** `effectiveMcpTools` 会把 `blueprint_drafts_list` 物化给该角色，`validateTideTopology` SHALL 判 `TIDE_ROLE_MCP_TOOLS_WIDEN` 并点名角色与 `blueprint-author`；不能因为「清单字段不存在」就静默放行。若该角色在 `mcpTools` 里列出了每个 server，则运行时不放宽（求交），不算 widen

#### Scenario: 省略 mcpTools 收窄同样按生效面判红

- **WHEN** 非提案岗省去 `resources.mcpTools`（该维度缺失）——无论 `resources.mcpServers` 是同样缺省（整包生效）还是保留了 `blueprint-author`（该 server 整份 allowlist 生效）
- **THEN** `effectiveMcpTools` 会把 `blueprint_drafts_list` 物化给该角色（判据须先证明这一点，否则断言是空的），`validateTideTopology` SHALL 在 `TIDE_ROLE_MCP_TOOLS_REQUIRED`（缺声明）之外另判一条 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`，点名角色、server 与叶；只报「缺声明」不构成对 R1「除提案岗外 MUST NOT 获得」的判定。活 pack 上该判据零命中

#### Scenario: mcpTools 对象里缺单个 server 键同样按生效面判红

- **WHEN** 非提案岗的 `resources.mcpTools` 是合法对象，但省去某个未收窄 server 的键——①`resources.mcpServers` 保留 `blueprint-author` 而 `mcpTools` 无该键；②`resources.mcpServers` 缺省且 `mcpTools` 为空对象（或不含 `blueprint-author` 键）
- **THEN** `effectiveMcpTools` 会把 `blueprint_drafts_list` 物化给该角色（判据须先证明这一点），`validateTideTopology` SHALL 在 `TIDE_ROLE_MCP_TOOLS_WIDEN`（未收窄）之外另判一条 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`，点名角色、server 与叶；只报「未收窄」不构成对 R1「除提案岗外 MUST NOT 获得」的判定。活 pack 上该判据零命中

#### Scenario: 收窄数组里出现非工具名时按形状判红，不得抛出

- **WHEN** 任一角色的 `resources.mcpTools['blueprint-author']` 是合法数组，但其中出现**非字符串**条目（如 `null`、`42`、`{ name: … }`）——提案岗与其它岗位都算
- **THEN** `validateTideTopology` SHALL 返回判词而**不得抛异常**：判一条 `TIDE_ROLE_MCP_TOOLS_REQUIRED`，点名角色、`mcpTools['blueprint-author']` 与该条目，说明收窄必须是工具名字符串列表。判据须先证明 `effectiveMcpTools` 对该角色**不投放**任何叶（非字符串不是工具，物化面为空），因此该形状属声明缺陷、不额外要求 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`；活 pack 上该判据零命中。**反向对照**：把该守卫改恒假，套件与探针 SHALL 因 `validateTideTopology` 抛 `TypeError` 而转红（抛异常等于整份判词消失，见 `verification-chain-must-reach-the-judge`）

### Requirement: pack 声明与 topology 白名单双书一致

提案岗蓝图面 MUST 两处同时声明：pack 的 `resources.mcpServers` + `mcpTools["blueprint-author"]`（恰 `["blueprint_drafts_list"]`）与 topology 的 `TIDE_ROLE_TOOLS["tide-proposer"]`。`mcpServers` 清单与 `mcpTools` 键集合 MUST 同面：单边编辑、或省略清单留下未收窄的 server，均判红。

蓝图读面 MUST 只骑 `blueprint-author`：任何 `blueprint_*` 叶出现在其它 server 上（移动、重复声明，或只写进该 server 的 `allowTools` 而尚无角色声明）均判 `TIDE_ROLE_MCP_TOOLS_WRONG_SERVER`。该禁令 MUST 对全部角色与 pack 的 server 清单本身生效，不只提案岗。

#### Scenario: pack 先扩、topology 未跟上判红

- **WHEN** 用未含 `blueprint_drafts_list` 的旧 duty face 校验已声明该叶的 pack
- **THEN** 返回 `TIDE_ROLE_MCP_TOOLS_WIDEN`，错误文本同时点名 `tide-proposer` 与 `blueprint_drafts_list`

#### Scenario: topology 先授、pack 未声明判红

- **WHEN** 从 pack 副本删除 `blueprint-author` 声明，而 topology 仍授权该叶
- **THEN** 返回 `TIDE_ROLE_MCP_TOOLS_REQUIRED`，错误文本点名 `tide-proposer` 与 `blueprint_drafts_list`

#### Scenario: server 清单与 mcpTools 同面，两个单边各自判红

- **WHEN** 单边编辑角色声明：①从 `resources.mcpServers` 删掉 `blueprint-author` 而 `mcpTools` 仍声明该 server（`effectiveMcpTools` 物化时整条 server 被丢，叶永远不到）；②给非提案岗（`tide-reviewer`）的 `resources.mcpServers` 追加 `blueprint-author` 而 `mcpTools` 不加收窄（整份 pack allowlist 生效，该岗凭空获得 `blueprint_drafts_list`）
- **THEN** ①判 `TIDE_ROLE_MCP_TOOLS_REQUIRED`、②判 `TIDE_ROLE_MCP_TOOLS_WIDEN`，错误文本均点名角色与 `server` 名

#### Scenario: 缺整张清单按整包放行同样判红

- **WHEN** 任意非提案岗省去 `resources.mcpServers`（对该维度缺省），而它没有在 `mcpTools` 收窄 `blueprint-author`
- **THEN** 判 `TIDE_ROLE_MCP_TOOLS_WIDEN`，点名的 server 是 `blueprint-author`；**反向对照**：清单同样缺省、但每个 server 都在 `mcpTools` 里出现时，`effectiveMcpTools` 仍按角色收窄（与 `mcpTools` 求交），不得被这条误判成 widen

#### Scenario: 蓝图叶挂错 server 判红（含重复声明与 allowlist 停放）

- **WHEN** 把 `blueprint_drafts_list` 从 `blueprint-author` 移到 `fd-memory`（同宽的那个 server allowlist 也放宽），或同时在两个 server 上各声明一份，或只把该叶加进 `fd-memory` 的 `allowTools` 而没有任何角色声明它，或把该条坏 allowlist 放在同名干净条目前的**被覆盖位置**（后写覆盖前写，物化面不投放它）
- **THEN** `TIDE_ROLE_MCP_TOOLS_WRONG_SERVER` 点名角色（存在角色声明时）、错误的 server 名与叶名；前两种形状另须由 `effectiveMcpTools` 的物化结果证明该叶真的会下发（判据不得凭空），第三种与第四种形状须证明物化面**不投放**该叶（这是清单层的半成品，不是活通道，判据仍须点名它）；活 pack 上该判据零命中

#### Scenario: home server 未 pin（整面声明）同样判红

- **WHEN** pack 把 `blueprint-author` 自身声明成「整面」——`fullSurface: true`（或无 `allowTools` 键），且即使没有任何角色保留该 server、物化面不投放任何叶；或该未 pin 条目被同名的干净条目**覆盖**（后写中标，物化面同样不投放）
- **THEN** `TIDE_ROLE_MCP_TOOLS_FORBIDDEN` 点名 `blueprint-author` 与 `unpinned`，说明该面必须被收窄到唯一读叶；未 pin 是 server 清单的最强形式，不得因为「没有角色引用」或「被覆盖」而读绿。**另一半边**：同一未 pin 条目下，提案岗把收窄放宽到 `blueprint_save` 或中性叶（如 `memory_query`）时，`effectiveMcpTools` 真的下发这些叶，`validateTideTopology` 对每个非唯一叶各判一条 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`（写面与中性叶各自可达，不许只按 `blueprint_` 前缀判）

### Requirement: 记忆义务按 server 施加

`memory_query` / `memory_read_page` 的必备义务 SHALL 只对 `TIDE_MEMORY_SERVER`（`fd-memory`）施加。一个角色引用的其它 server（如 `blueprint-author`）MUST 只按 duty face 收窄判定，MUST NOT 被要求携带记忆工具；同时，记忆 server 自身缺少 `memory_query` / `memory_read_page` 时仍 SHALL 判 `TIDE_ROLE_MCP_TOOLS_REQUIRED`（收窄不得削弱原义务）。

#### Scenario: 第二 server 的叶不被记忆义务误判

- **WHEN** 提案岗同时声明 `fd-memory` 与 `blueprint-author`，后者只含 `blueprint_drafts_list`
- **THEN** 没有任何 `TIDE_ROLE_MCP_TOOLS_REQUIRED` 错误点名记忆工具或 `blueprint-author`：记忆义务只核 `fd-memory`，`blueprint-author` 只按 duty face 判

> 判据收窄说明（2026-12-12，实施岗；同日复核已闭）：原 THEN 写「`validateTideTopology` 全绿」，该断言横跨本 Requirement 不拥有的维度——pack 在同一天新增了 `resources.cliVerbs`（`tide-dispatch` / `tide-proposer`），平台侧授予面属另一条变更，于是本 Scenario 在真实 pack 上被 `TIDE_ROLE_CLI_VERB_WIDEN` 判假。Requirement 正文（记忆义务只核 `fd-memory`）本身没有承诺其它维度为绿，收窄后的 THEN 与正文一致，且仍可判红。**复核（2026-12-12，基线 `cf8ea6a27`，台侧 `TIDE_ROLE_CLI_VERBS` 已含 dispatch/proposer 授予）**：该输入在活 pack（manifest sha256 `87cda3344e2f`）上已 `ok=true errors=0`；收窄仍然保留——cliVerbs 不是本 Requirement 的维度，「全绿」不得再回到 THEN。反向自证仍在：把 `server/tide-topology.js:302` 的 `if (server === TIDE_MEMORY_SERVER)` 改 `if (true)`，探针 R3S1 立刻 FAIL（`must keep 'memory_query'` / `'memory_read_page'` 打到 `blueprint-author`），套件 `memory duty is pinned` 同红，见 `tasks.md` 2.10。

#### Scenario: 记忆 server 掉工具仍判红

- **WHEN** pack 的 `fd-memory` 声明缺少 `memory_query` 或 `memory_read_page`——无论缺在**生效的那条**声明里，还是缺在一条**被后写覆盖**的重复声明里（`mcpServers` 逐名 last-wins，被覆盖条目不下发，但它仍是 pack 声明的一部分）
- **THEN** 判 `TIDE_ROLE_MCP_TOOLS_REQUIRED`，点名缺失的记忆工具。判据 MUST 读 pack 声明的**每一条** `fd-memory` 条目，不得只读 last-wins 之后存活的那条；只判存活条目的实现会在真实数据上让「被覆盖条目掉工具」读绿
