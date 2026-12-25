# Design

## Context

见 proposal.md — Why。决定实现形状的事实：

- 平台侧实现已在 `77c69f5b3` 落盘：`server/tide-topology.js:44` 新增 `TIDE_MEMORY_SERVER`；`:48` proposer 的 duty face 多一条 `blueprint_drafts_list`；`:297-303` 记忆义务只对 `TIDE_MEMORY_SERVER` 施加。测试同提交新增（按用例名点名，行号随插入漂移）：`red: a pack widened into blueprint_drafts_list…` / `red: the topology granting blueprint_drafts_list…`（双书两负例）、`pack: the proposer's blueprint face is one read-only leaf, and only the proposer has it`（只读一叶 + 写面零 + 其余岗位不变）。
- 该提交信息自引 `blueprint-authoring-skills 5.1`，即根 openspec 的同一 change；本仓从未登记过该 change 的 proposal/spec delta。
- pack 侧在另一个仓：`fleet-packs` main `1cc4847`（Merge `tide/blueprint-authoring`），`tide/tide-coding-roles/manifest.json:152,160-161,278-281` 声明 `blueprint-author` 与 `blueprint_drafts_list`。
- 本仓测试读共享 `../fleet-packs`（`server/tide-topology.test.js:23`，`FP_PACKS_ROOT` 可覆盖），所以「双书一致」在本仓可被判：manifest 与 topology 缺一处必红。
- 本机 8GB 约束：不跑全量，只跑受影响单文件（`node --test server/tide-topology.test.js`，2026-12-24 第七十八轮实测 60 条 / 约 2.5s；2026-12-23 是 40 条、首轮登记时是 27 条，后续各轮补判官使条数增长）。**单仓 CI 形状**（`FP_PACKS_ROOT` 指向不存在的目录）同文件读数为 `tests 60 / pass 15 / fail 0 / skipped 45`（跳过的每一条都点名缺 `fleet-packs checkout`）。第七十七轮把这块读数从「只有两条合成夹具用例真跑」推到覆盖表：对 `server/tide-topology.js` 的 17 条蓝图 / 记忆 / 提案岗分支逐个静默化，补齐前 10 条在单仓 CI 形状下恒绿，补齐后 **17/17 全杀**（判据见 `server/tide-topology.test.js` 的合成夹具用例）。第七十八轮对同一文件做第二轮 30 条分支扫表：上一轮 17 条仍全杀，新表在单仓 CI 形状下补齐前 **10 条恒绿**（浏览器族工具名、浏览器 server 声明/物化两面、搜索族四面、`toolFace` 不可解析、名册外蓝图叶、省略 `mcpTools` 的 post-level、`mcpTools` 单边声明的死通道），补齐后 **29/30 杀**；唯一活口是 `role keeps undeclared MCP server`（不属两份 delta 的任何 Scenario，登记不补），读数与变异表见 `notes/implement-20261224-round78.md`。

## Goals / Non-Goals

**Goals:**
- 本仓 openspec 里存在一条 `validate --strict` 全绿的 change，其 delta 描述平台侧只读叶契约
- 每条 Requirement 的 Scenario 都能指向 `server/tide-topology.test.js` 里**可判红**的用例；原本无套件判官的 R3 S2 由本变更补一条（判据指向 `server-scoped` 分支独有的 `must keep` 措辞）
- 任务台账只勾「本轮真跑过」的项；需要舰队运行时的端到端演练明确 BLOCKED

**Non-Goals:**
- 不复制 `assembler-discipline` / `blueprint-brainstorm` 正文到本仓（单一真源在 fleet-packs 与宿主目录）
- 不重写 `server/tide-topology.js` 的既有实现；本轮只补一处缺失判官（`resources.mcpServers` × `mcpTools` 同面，tasks 2.11，见 D8），测试面按 review 补判官（tasks 2.4 / 2.7 / 2.8 / 2.9）
- 不归档（归档属主理人，且要先备份正式规格目录）

## Decisions

### D1 只登记平台侧 delta，另两段给指针

**选择**：本仓 change 只有一条新能力 `blueprint-authoring-skills`，Requirement 全部围绕 proposer 只读叶；另两段（装配岗技能、对话共创技能）在 proposal 的 Why/Impact 里写落点与状态，spec delta 不写。

**理由**：spec 是判据不是文档。另两段的判据在 fleet-packs 仓与宿主技能目录，本仓没有读者能执行它们；写进来只会变成永远无法判红的装饰条款。

**备选**：整份复制根 change 的四个 Requirement——被否（本仓没有对应可判点，等于把「验证链走不到判官」制度化）。

### D2 判据优先用「已有用例」，只给缺判官的那一条补断言

**选择**：三条 Requirement 的 Scenario 逐条对拍 `server/tide-topology.test.js` 的既有用例，**按用例名点名**（行号会随每次插入漂移，名字不会）：`red: a pack widened into blueprint_drafts_list before the topology grants it is a widen`（pack 先扩 → WIDEN）、`red: the topology granting blueprint_drafts_list without a pack declaration is a dead channel`（topology 先授 → REQUIRED）、`pack: the proposer's blueprint face is one read-only leaf, and only the proposer has it`（只读一叶 + 写面零 + 其余岗位不变）。R3 S2 原本无判官，由 D7 补一条（不让 duty-face floor 兜底）。

**理由**：`criterion-must-fire-on-real-data` 的直接应用——判据必须已经在真实 pack 上能红过一次（前两条就是红过的负例），而不是为这次写一条只能绿的断言。

### D3 记忆义务按 server 收窄，而不是按 role 收窄

**选择**：`memory_query` / `memory_read_page` 的必备义务只对 `server === TIDE_MEMORY_SERVER` 施加（`server/tide-topology.js` 的 `if (server === TIDE_MEMORY_SERVER)` 分支）。

**理由**：收窄前「每个被引用的 server 都必须带记忆工具」——proposer 一旦引用第二个 server（`blueprint-author`），它的叶 `blueprint_drafts_list` 会被误判成「缺 memory_query」。这个收窄是只读叶能存在的前置条件，不是顺手的重构，所以进 spec。

**备选**：把记忆义务挂到 role 上——被否（同一 role 的第二个 server 仍会被要求带记忆工具，问题原地不动）。

### D4 写面关闭用「序列化后零命中」证明

**选择**：断言 `JSON.stringify(effectiveMcpTools(roles, proposer))` 不含 `blueprint_save` / `blueprint_validate`（`server/tide-topology.test.js` 的 `pack: the proposer's blueprint face…` 用例里 `const serialized = JSON.stringify(effective)` 一段）。

**理由**：只断言「当前数组里没有」会漏掉嵌套结构；序列化扫描是「整个边界面零出现」，负例形状与真实读面（授权表被序列化下发）一致。

### D5 端到端演练不在本仓判，标 BLOCKED 而不是勾掉

**选择**：根 change 的 6.1（brainstorm → 构造师 → 技能作者 → 装配岗 → proposer 引用五步真机链）在本仓记为 BLOCKED(needs-environment)，解除条件写清。

**理由**：本机没有舰队运行时（无 `fleet_draft` / `propose_action` / owner 批准面），任何「演练通过」的写法都是伪造证据。缺读者/缺探针就只报未闭环。

### D6 已被授予的能力必须改掉与之矛盾的旧契约（MODIFIED，不是「不动」）

**选择**：为 `tide-proposer-recon` 增加一条 `## MODIFIED Requirements` delta，整块替换 `职责与工具面的边界`：保留 `工具面不超范围` 场景原名，THEN 改为「blueprint-author 面恰为只读叶 `["blueprint_drafts_list"]`；写面零命中」。

**理由**：旧 THEN 写死「MCP 新增仅有 eco-mcp-fetch 的 fetch」。本变更授予只读叶之后，同一问题（proposer 能否持有 `blueprint_drafts_list`）会得到两个相反答案；不改它，下一次 spec 一致性巡检会按旧条记一条假违规，甚至有人据此删掉 `server/tide-topology.js:48`。原 proposal 写「既有契约不动」是事实错误，已改。

**备选**：只在新 delta 里写「以新条为准」——被否（`openspec/specs` 是判据面，两个相反 THEN 并存时读者无法判）。

### D7 R3 S2 的判据必须指向自己的分支

**选择**：新测试删 `fd-memory` 的 `memory_query`，断言错误里出现 `must keep 'memory_query'`。

**理由**：duty-face floor（`server/tide-topology.js` 的 `must declare duty tool` 分支）对同一输入也会报 `TIDE_ROLE_MCP_TOOLS_REQUIRED`，只断言 code 时，把收窄分支整段删掉测试仍绿——判据不能证明它想证明的那一环。`must keep` 只由收窄分支发出，用作判别词。已用变异对照验证：把收窄分支改成恒假，该测试转红（见 tasks.md 2.4）。

### D8 双书的第三面：`resources.mcpServers` 清单与 `mcpTools` 键集合同面

**选择**：`validateTideTopology` 在逐岗校验中同时核对角色 `resources.mcpServers` 清单与 `mcpTools` 键集合：`mcpTools` 声明了但清单未保留该 server → `TIDE_ROLE_MCP_TOOLS_REQUIRED`（叶声明了、物化时整条被丢 = 死通道）；清单保留了但 `mcpTools` 无该 server 的收窄 → `TIDE_ROLE_MCP_TOOLS_WIDEN`（整份 pack allowlist 生效，非提案岗可凭空获得 `blueprint_drafts_list`）。

**理由**：`effectiveMcpTools`（`lib/pack-manifest.js`）物化时按角色 `resources.mcpServers` 做 keep-set 过滤——这一面才是运行时真正下发的授权面。R2 正文写「两处同时声明」，但 2026-12-12 实测两个单边形状 `validateTideTopology` 都返回 `ok=true errors=[]`：判据在真实 pack 形状上触发不了（`criterion-must-fire-on-real-data`），且 R1 的「除提案岗外全部岗位 MUST NOT 获得蓝图工具」在清单这一面没有判官。补的是判官，不是新能力；产品语义不变（活 pack 上 `ok=true`）。

**备选**：把 R2 正文收窄成「pack 与 topology 两书」、不判清单面——被否。清单面决定物化结果，不判它等于允许一条声明了却永远不到的死通道，与本 Requirement 的目的（防死通道/防单边扩面）相反。

### D9 蓝图读面只骑一个 server（`TIDE_BLUEPRINT_SERVER` 必须被读）

**选择**：`validateTideTopology` 对每个角色的每条声明叶判一次「`blueprint_*` 叶的 server 必须是 `blueprint-author`」，否则记 `TIDE_ROLE_MCP_TOOLS_WRONG_SERVER`；对全部角色生效，不只提案岗。

**理由**：`effectiveMcpTools` 只做「角色叶 ∩ server allowlist」，不检查 server 是否真的提供该工具。把 `blueprint_drafts_list` 移到 `fd-memory`（或两处重复声明）时，只要把目标 server 的 allowlist 放宽，运行时照常下发，而此前的 declaration 检查全部读绿——实测两个真实 pack 副本 `ok=true errors=[]`。`server/blueprint-author-mcp.js` 只声明 `blueprint_drafts_list` / `blueprint_validate` / `blueprint_save`；`fd-memory` 不提供该叶，所以这是一条运行期必死的通道。第四十六轮导出的 `TIDE_BLUEPRINT_SERVER` 及其注释承诺的正是这条不变量，此前却无判官（`criterion-must-fire-on-real-data`：常量存在但判据触发不了）。

**备选**：把不变量写进 pack schema 的 server 白名单——被否。`blueprint-author` 同时提供写面，server 级白名单会连写面一起放行，挡住的是叶位置而不是 server 归属；判叶所在 server 才是这条契约的判定对象。

### D10 编制外角色的排他判据落在「下发面」，不落在声明面

**选择**：`validateTideTopology` 遇到 `!TIDE_PERMISSION_ROLES.includes(role)` 时，先按 `effectiveMcpTools` 的下发结果判一次「任何 `blueprint_*` 叶 → `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`」，随后才 `continue`。

**理由**：R1 S2 明写这个排他规则 MUST NOT 因角色不在名册而被跳过；但改编前实测（2026-12-23）：把 `tide-verifier` 改名 `tide-ghost` 并收窄到 `blueprint-author: ["blueprint_drafts_list"]`，叶真的下发，验证器只回一条 `TIDE_ROLE_MISSING`（说的是 verifier 不见了，不是谁拿到了叶），`FORBIDDEN` 零行——契约在这半边上没有读者（`verification-chain-must-reach-the-judge`）。判「下发面」而不是「声明面」：声明了却未保留 server、物化为空的形状是死通道，不构成授予；生效面才是运行时会真正拿到的能力。

**备选**：让编制外角色走完整角色循环——被否。它们没有 duty face、没有 CLI-verb 授予，走完整循环会用「缺 duty tool」等无关错误淹没真正的排他判决；只判生效面就能指名道姓，且不会对无 pack 的公共 CI 形状误判。

### D11 「MUST NOT 获得」的判据对每一种缺省都成立，不只对清单存在时

**选择**：把「下发面有哪些蓝图叶」提成 `deliveredBlueprintRows()`，编制外分支与编制内「缺 `mcpTools`」分支都读它；编制内非提案岗缺整张 `mcpTools` 时，在 `TIDE_ROLE_MCP_TOOLS_REQUIRED` 之外另判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`。

**理由**：R1 S2 把排他规则写在**生效面**上，而不是写在「字段存在时」。`effectiveMcpTools` 对缺 `resources.mcpTools` 的解读是「该 server 整份 allowlist 生效」，对缺 `resources.mcpServers` 的解读是「整包生效」——两者叠加时非提案岗真的收到 `blueprint_drafts_list`。2026-12-23 实测（活 pack 只读副本）：`tide-reviewer` 同时省去两张清单 → `effectiveMcpTools = {fd-memory: […5], blueprint-author: ["blueprint_drafts_list"]}`，而验证器只有一条 `TIDE_ROLE_MCP_TOOLS_REQUIRED`（讲的是缺声明），`FORBIDDEN` 零行；此前四个判官（2.11 / 2.14 / 2.26 / 2.32）各自只覆盖「清单存在」或「整条 agent 不在名册」的形状。

**备选**：把「缺 `mcpTools`」当成 `mcpTools = []`（不收窄任何 server）来判——被否。`effectiveMcpTools` 的真实语义不是空收窄而是整包生效，改成空收窄会把判据和运行时拆成两套语义，下一次改 `effectiveMcpTools` 时二者静默分叉。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| 根 openspec 与本仓各一份同名 change，日后漂移 | 本仓只承载平台侧 delta；另两段只给指针；归档顺序写进 tasks（根先、本仓后） |
| 测试依赖共享 `../fleet-packs`，CI 树没有该目录 | **直跑该文件**（`FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js`）时只有带 `{skip: PACK_SKIP}` 的用例 skip，其余 pack 用例 `load()` 抛错 ✖（2026-12-23 第六十四轮实测 `tests 40 / pass 7 / fail 16 / skipped 17`；12-12 第七轮首次登记时是 `tests 30 / pass 7 / fail 16 / skipped 7`，条数随各轮补判官增长，红数未增）。**但公开 CI 不直跑该文件**：首行声明 `workspace-only` 的文件由 `scripts/unit-shard.mjs:180` 整个从分片摘掉并点名，即公开 CI 零执行，判官只有 workspace 车道（`workspacePresent` 要求同级 `docs/` + `openspec/` 同时存在）。已在 tasks 残余 R3 记录 |
| 有人把「只读叶」扩成写面 | Requirement 1 的负例 + `pack: the proposer's blueprint face…` 用例的序列化扫描双重挡 |
| 历史 change 的正式 spec `tide-proposer-recon:28` 仍要求 proposer 工具面含 `fetch`（自 `b3fb81cf6` 已无） | 本变更只改与只读叶直接冲突的「职责与工具面的边界」；`fetch` 回退属该 change 的后续提案，记 tasks 残余 R2，不越界修 |

## Migration Plan

1. 补 `.openspec.yaml` / proposal / design / specs delta / tasks（本轮）。
2. 按 review 补 `tide-proposer-recon` 的 MODIFIED delta 与 R3 S2 的套件判官（本轮，见 D6/D7）。
3. `openspec validate blueprint-authoring-skills --strict` → rc=0。
4. `node --test server/tide-topology.test.js` → 本变更的判据用例逐条绿；套件整体是否绿取决于 `../fleet-packs` 的 head（残余 R1 的过期 pending 判据今日剩 1 条红）。
5. 端到端真机演练：BLOCKED，解除条件 = 在有舰队运行时的机器上跑五步链，产物落 `notes/`。
6. 归档：主理人在合并后执行；先备份 `openspec/specs`，再走 `openspec archive` 通道。

## Open Questions

- 根 openspec 的同一 change 归档后，本仓这条记录是保留为「平台侧 delta 的归档件」还是合并进根——留给主理人裁；本 change 只保证平台侧契约在本仓可判。
