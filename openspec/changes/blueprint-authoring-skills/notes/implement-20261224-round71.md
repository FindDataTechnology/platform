# 第七十一轮 · 非字符串叶让整份判词消失（校验器抛异常）→ 按形状判红

- 日期：2026-12-24
- 分支：`drive/blueprint-authoring-skills`，基线 `2fb055a0f6`
- 卡片：`bl-blueprint-authoring-skills`，波次 `backlog-1798045376552-t9wbes`
- 作业树：`/Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt`（lane worktree，HEAD == 基线）
- 判据用 pack：`git -C ../fleet-packs archive HEAD` → `/tmp/fp-clean-r71`（共享 `fleet-packs` 工作树当时有并行会话的未提交改动，按仓库纪律 ③ 不用它判），`tide/tide-coding-roles/manifest.json` sha256 前 12 位 `90065df2b165`

## 为什么走「敌意形状」而不是再扫一遍分支

上一轮（2.42）用分支静默化扫出两处活口，其中一处是**校验器抛异常**（内置工具面不可解析）。那一条修的是「一个特定面解析不出来」。本轮顺着同一类沿往下问一句：**还有哪条输入能让 `validateTideTopology` 出不了判词？**——对活 pack 副本打 15 个结构变形，逐个看它是「红」还是「炸」。炸的那一个就是本轮缺口。

## 缺口：`mcpTools[server]` 是合法数组，元素不是字符串

- 位置：`server/tide-topology.js` 角色循环
  `for (const tool of list) { … if (tool.startsWith("blueprint_") && server !== TIDE_BLUEPRINT_SERVER) … }`（守卫前在 `declared.add(tool)` 之后）。
- `list` 来自 pack 的 `resources.mcpTools[server]`。容器已经由既有判官管住（非数组 / 空数组 → `TIDE_ROLE_MCP_TOOLS_REQUIRED`），但**元素**没人管：`[null]` / `[42]` / `[{ name: … }]` 都能过容器判官，然后在 `tool.startsWith` 上炸。
- 改前实测（`/tmp/r71/shape.mjs`，活 pack 干净副本）：
  ```
  A proposer leaf element null   -> THREW TypeError: Cannot read properties of null (reading 'startsWith')
  B reviewer leaf element number -> THREW TypeError: tool.startsWith is not a function
  C proposer leaf element object -> THREW TypeError: tool.startsWith is not a function
  ```
  异常把**整份判词**（蓝图行 + 记忆行 + 提案岗行）一起带走：调用方按包 `try/catch` 之后记的是「判不了」，不是「红」。这与 2.42 修掉的那处同属一条约束——`verification-chain-must-reach-the-judge`：校验器必须对它拿到的输入出判词，不能死在输入上。
- 改后（同一脚本、同一输入）：
  ```
  A -> ok=false codes=["TIDE_ROLE_MCP_TOOLS_REQUIRED","TIDE_ROLE_MCP_TOOLS_REQUIRED"]  delivered['blueprint-author'] = []
  B -> ok=false codes=["TIDE_ROLE_MCP_TOOLS_REQUIRED"]                                 delivered['blueprint-author'] = []
  C -> ok=false codes=["TIDE_ROLE_MCP_TOOLS_REQUIRED","TIDE_ROLE_MCP_TOOLS_REQUIRED"]  delivered['blueprint-author'] = []
  ```
  A / C 的第二条是 duty floor（提案岗少了 `blueprint_drafts_list`），属既有判官。

## 判成什么、为什么不判 `FORBIDDEN`

`effectiveMcpTools` 会丢掉非字符串叶，所以这三种形状的**下发面是空的**——它不是「偷到一个工具」，而是「声明了一条不是工具名的东西」。因此：

- 记 `TIDE_ROLE_MCP_TOOLS_REQUIRED`（沿用容器形状那一行同一个码，不新增错误码）：文本点名 `role 'x' mcpTools['blueprint-author']` 与该条目，并说明收窄必须是工具名字符串列表；
- `declared` **不记**这个条目（它不是工具名，不该满足 duty floor，也不该进 allowlist 比对）；
- 不额外判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`：物化面没有叶，判「授予」就是凭空。

## 改动（四件套 + 两处判官）

```
server/tide-topology.js                        (typeof tool !== "string" 守卫：记形状行 → continue，declared 不记)
server/tide-topology.test.js                   (新用例：三形状 × 先证不投放 → 再用 assert.doesNotThrow 包住校验器 → 再证判红 → 活 pack 零命中)
openspec/.../specs/blueprint-authoring-skills/spec.md  (R1 新 Scenario：收窄数组里出现非工具名时按形状判红，不得抛出)
openspec/.../notes/probe-scenarios.mjs         (R1S5 + COVERS 登记，导入 TIDE_BLUEPRINT_LEAF)
openspec/.../tasks.md                          (2.43 + 执行记录)
openspec/.../proposal.md                       (判据计数 52→53、20/20→21/21、13/13→14/14)
openspec/.../notes/implement-20261224-round71.md (本文件)
```

## 判据（复跑命令 + 真实读数）

| 命令 | 读数 |
|---|---|
| `FP_PACKS_ROOT=/tmp/fp-clean-r71 node --test server/tide-topology.test.js` | `tests 53 / pass 53 / fail 0 / skipped 0` |
| `FP_PACKS_ROOT=/tmp/fp-clean-r71 node --test --test-name-pattern="non-string narrowing entry" server/tide-topology.test.js` | `tests 1 / pass 1 / fail 0` |
| `FP_PACKS_ROOT=/tmp/fp-clean-r71 node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `scenarios=21 pass=21 fail=0`、`blueprint-authoring-skills=14/14 covered, tide-proposer-recon=6/6 covered`、`coverage=OK`、`RC=0` |
| `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid`、`RC=0` |
| `node --test scripts/test-unit-shard-coverage.mjs` | `fail 0`（新用例落在 `server/` 已登记目录与已登记谓词内） |

## 红对照（守卫承重，不是装饰）

把守卫改成恒假（`if (false) {`）：

- 套件：`✖ red: a non-string narrowing entry is booked as a shape defect, never thrown out of the validator`，`tests 1 / pass 0 / fail 1`，失败原文 `Got unwanted exception: … actual: TypeError: Cannot read properties of null (reading 'startsWith')`；
- 探针：`FAIL R1S5`、`scenarios=21 pass=20 fail=1`、`RC=1`（场景红而不是覆盖红 → 该块真在校验器上判，不是只在数 Scenario）；
- `cp` 还原后 `cmp` → `RESTORED_IDENTICAL`，套件回 53/53、探针回 21/21 / `RC=0`。

## 这一类是否已闭（15 个敌意形状，0 抛）

| 形状 | 读数 |
|---|---|
| 角色 `mcpServers` 含 `null` | `ok=false` / `MCP_UNKNOWN` |
| 角色 `mcpServers` 是字符串 | `ok=false` / `WIDEN + FORBIDDEN` |
| 角色 `mcpTools` 是数组 | `ok=false` / `REQUIRED` |
| pack `mcpServers` 推入 `null` | `ok=true`（观察项） |
| pack `mcpServers` 推入裸字符串 | `ok=true`（观察项） |
| home `allowTools` 含 `null` | `ok=false` / `FORBIDDEN + WIDEN` |
| home `allowTools` 是字符串 | `ok=false` / `FORBIDDEN + WIDEN` |
| `resources = null` | `ok=false` / `SKILL_MISSING + REQUIRED + FORBIDDEN` |
| `agents` 推入 `null` | `ok=false` / `ROLE_COUNT + FORBIDDEN` |
| 嵌套数组叶 `[[…]]` | `ok=false` / `REQUIRED`（本轮守卫覆盖） |
| `resources.toolFace = 42` | `ok=true`（观察项） |
| 非蓝图 key 的坏叶 | `ok=false` / `REQUIRED`（同上，同一守卫） |
| `skills` 含 `null` | `ok=false` / `SKILL_MISSING` |
| `cliVerbs` 含 `null` / 数字 | `ok=false` / `CLI_VERB_UNBOOKED` |

**观察项（不越界改，登记事实）**：pack `mcpServers` 条目为 `null` 或裸字符串、`resources.toolFace` 为数字，三种形状校验器读绿。理由：三者都不在蓝图面投放任何叶（`effectiveMcpTools` 对非对象条目 / 非字符串面按缺省读），且 pack 条目形状属 pack schema、`toolFace` 属 `tide-proposer-recon` 的内置面判官（2.42 已登记「不可解析」那一半，非字符串面是另一件事）。它们是「另一个所有者的静默放行」，不是本卡契约的缺口；本轮只留读数，供下一轮或对应 change 接手。

## 环境门

- **3.2 端到端真机演练：BLOCKED(needs-environment)**。五步（brainstorm 产草稿 → 构造师分段落盘 → 技能作者补 `skills[]` → 装配岗三支柱与提审 → proposer 立账引用）要活的舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` 与 owner 批准面）。本机 8GB、无在跑舰队会话，**不伪造证据、不勾**。解除条件：在有舰队运行时的机器上按五步跑一遍，产物落 `notes/`。
- **3.3 归档：归主理人**（合并后先备份 `openspec/specs`，走 `openspec archive` 通道），本岗不归档、不手改正式规格目录。

未提交（本轮规则：由 Tide 门结算）。未触碰白名单外文件；`shell` 的 `PATH` 在本环境未继承标准目录（`$PATH` 未被展开），本轮所有命令以显式 `export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin` 起头。
