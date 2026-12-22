# blueprint-authoring-skills — 第六十一轮（基线 `f308f1a5d7`，分支 `drive/blueprint-authoring-skills`）

## 结论：零功能 diff

代码任务 1.1–2.32、3.1 全部已在前期轮次落盘并勾选。本轮重派复跑：四条收口命令在当前基线全绿，另在活 pack 只读副本上抽六个形状（四个新角度），**未发现「契约有名、判官看不见」的新缺口**，`server/tide-topology.js` / `server/tide-topology.test.js` 零改动。

3.2 仍 BLOCKED(needs-environment)，3.3 归主理人，均不勾。

活 pack：`fleet-packs` HEAD `f7d0b81`，`tide/tide-coding-roles/manifest.json` sha256 前 12 位 `e57562dab337`。

## 复跑（基线 `f308f1a5d7`）

| 判据 | 命令 | 输出 |
|------|------|------|
| strict | `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid`，RC=0 |
| full 单文件 | `node --test server/tide-topology.test.js` | `tests 37 / pass 37 / fail 0 / skipped 0` |
| 聚焦判据 | `node --test --test-name-pattern="real tide packs validate\|proposer's blueprint face\|blueprint_drafts_list\|server-scoped duty\|memory duty is pinned\|server list and mcpTools\|absent resources.mcpServers\|browser-class tool\|registry-search\|blueprint leaf on any server" server/tide-topology.test.js` | `tests 11 / pass 11 / fail 0` |
| 探针 | `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `scenarios=14 pass=14 fail=0`；`blueprint-authoring-skills=10/10 covered, tide-proposer-recon=4/4 covered`；`coverage=OK`，RC=0 |
| 车道闸 | `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| 无 pack 形状 | `FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js` | `tests 37 / pass 7 / fail 16 / skipped 14`（红数与第六十轮一致，不增） |

## 判官面抽样（第六十轮未抽的六个角度）

脚本 `/tmp/audit61.mjs`：读活 pack 只读副本，`validateTideTopology({rolesManifest, fleetManifest})`，只改一个维度。

| 形状 | 断言应为 | 实测 |
|------|----------|------|
| baseline（活 pack 原样） | 绿 | `ok=true codes=[]` |
| S6 提案岗保留 `blueprint-author` 在 `mcpServers`、删掉 `mcpTools` 该键（叶仍被整包默认下发） | 红 WIDEN | `codes=["TIDE_ROLE_MCP_TOOLS_WIDEN","TIDE_ROLE_MCP_TOOLS_REQUIRED"]`，物化面实测 `blueprint-author: ["blueprint_drafts_list"]` —— 判官读的是「省掉收窄」这条真通道，不是凭声明 |
| S7 home server `allowTools` 清空、提案岗仍收窄到该叶 | 红 WIDEN | `codes=["TIDE_ROLE_MCP_TOOLS_WIDEN"]` |
| S8 同 `registryName` 出现两次、后者 `allowTools` 为空（Map 取后者 → 叶丢失） | 红（叶丢了） | `codes=["TIDE_ROLE_MCP_TOOLS_WIDEN"]`，物化面 `blueprint-author: []` |
| S9 同 `registryName` 出现两次、后者带 `["blueprint_drafts_list","blueprint_save"]` | 红 FORBIDDEN | `codes=["TIDE_ROLE_MCP_TOOLS_FORBIDDEN"]` |
| S10 reviewer 把 `blueprint-author` 加进 `mcpServers`、`mcpTools` 不加收窄（R2 S3 ②的清单层同形） | 红 WIDEN | `codes=["TIDE_ROLE_MCP_TOOLS_WIDEN"]` |
| S11 注入的 duty table 里删掉提案岗的 `blueprint_drafts_list`（topology 先退、pack 仍声明） | 红 WIDEN | `codes=["TIDE_ROLE_MCP_TOOLS_WIDEN"]` |

六红一绿，两个是第六十轮已判形状的清单层复证（S10 对应 R2 S3 ②、S11 对应 R2 S1 的 topology 侧），四个是本轮新角度（S6/S7/S8/S9）。所有 shape 的判红都不是靠「声明面文本匹配」兜住的：S6/S8 同时打印了 `effectiveMcpTools` 的下发结果，证明判官读的是真通道。

## 一处观察（只登记，不改代码）

`lib/pack-manifest.js` 的 `effectiveMcpTools` 与 `server/tide-topology.js:412` 的 `mcpByName` 都用「后写覆盖前者」把 `mcpServers` 折叠成 Map：当 pack 里同一个 `registryName` 出现两次时（S8/S9），前一条被静默丢弃，**没有一条错误点名「server 声明重复」**（S8 报的是 `WIDEN`，说的是角色收窄越界，不是根因）。

- 该形状不在本 delta 的判定面内（R2 S5 的「重复声明」指同一个叶挂在两个 server 上，已判 `WRONG_SERVER`），新增错误码属契约变更；
- 按 `subproject-task` 不自行改 delta：报回调度岗/提案岗，由提案决定是否把「pack server 声明重复」升格为 REQUIRED；
- 现状**不构成放行**：重复会让叶丢失或带出写叶，两条都已各自判红（S8 → WIDEN，S9 → FORBIDDEN），只是码名不指向根因。

## 残余（与第六十轮一致，无变化）

- **R4 双书 gate 无生产调用方**：`grep -rn "tide-topology" --include=*.js --include=*.mjs .`（排除测试）零 importer；`validateTideTopology` 只被 `server/tide-topology.test.js` 调用。按 `closed-loop-must-have-probe-and-reader`：探针在、**公开 CI 侧读者为零** → 仍报「未闭环」，不升级措辞。
- **R3**：`server/tide-topology.test.js:23` 声明 workspace-only，`scripts/unit-shard.mjs` 在 workspace 缺失时整条摘掉——该文件的判据只有 workspace 车道有读者。
- **3.2 BLOCKED(needs-environment)**：五步真机链要活的舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` + owner 批准面），本机 8GB 无。解除条件：在有舰队运行时的机器上按五步跑一遍，产物落 `notes/`。本轮不伪造。
- **3.3 归主理人**：归档走 `openspec archive` 通道，本岗不归档、不手改正式规格目录。
