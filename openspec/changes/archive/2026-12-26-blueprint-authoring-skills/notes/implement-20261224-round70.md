# 第七十轮 · 变异扫描（mutation sweep）找到一真缺陷 + 一个零测试判官

- 日期：2026-12-24
- 分支：`drive/blueprint-authoring-skills`，基线 `c8df2c1772`
- 卡片：`bl-blueprint-authoring-skills`，波次 `backlog-1798044425310-ramsn6`
- 作业树：`/Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt`（lane worktree，HEAD == 基线）
- 判据用 pack：`git -C ../fleet-packs archive HEAD tide` → `/tmp/fp-clean-r70`（共享 `fleet-packs` 工作树当时有并行会话的未提交改动，按仓库纪律 ③ 不用它判），`tide/tide-coding-roles/manifest.json` sha256 前 12 位 `90065df2b165`

## 为什么不再「抽几个形状」

前几轮的做法是「在只读 pack 副本上手工抽几个 pack 形状，看判官认不认」。本轮改成**变异扫描**：直接把 `server/tide-topology.js` 的每条判官分支静默化（改恒假 / 删调用），看现有测试能不能抓到。抓不到的分支 = 没有判据绑在它身上（`verification-chain-must-reach-the-judge`），这比「再抽几个形状」更能回答「哪一条判官其实是装饰」。

22 条变异，20 条被现有用例杀掉，**2 条存活**，两条都落成改动（tasks 2.42）。

## 存活者 ①：内置工具面解析把校验器打成异常

- 位置：`server/tide-topology.js` 的 `proposerFaceViolations()` 里
  `faces.push(["built-in allow rules", toolFaceRules(toolFace).allow])`。
- `toolFaceRules()` 对枚举外名字**故意抛错**（`TOOL_FACE_UNKNOWN`）——那是发布闸语义（`lib/pack-manifest.js:2725` 的 enum 校验）。但校验器拿到的是 staged 副本 / 原始 manifest，不是过闸后的包。
- 改前实测（`/tmp/r70/shape-check.mjs`，活 pack 干净副本）：
  ```
  O web-browser -> THREW TOOL_FACE_UNKNOWN: unknown toolFace 'web-browser' (known: orchestrate|docs|code|review|verify|merge)
  O playwright  -> THREW TOOL_FACE_UNKNOWN: unknown toolFace 'playwright' (…)
  ```
  异常把**整份判词**（含所有 MCP 行）一起带走：调用方 catch 之后记的是「没法判」，不是「红」。
- 改后：
  ```
  O web-browser -> ok=false codes=["TIDE_ROLE_TOOL_FACE_UNKNOWN"]
  O playwright  -> ok=false codes=["TIDE_ROLE_TOOL_FACE_UNKNOWN"]
  ```
- 实现：
  - 新增导出 `resolveToolFace(toolFace)`（try/catch，解析不到返回 `null`），保留物化器 `toolFaceRules` 的抛错语义；
  - `proposerFaceViolations` 对不可解析的内置面记一条 `{code: "TIDE_ROLE_TOOL_FACE_UNKNOWN"}` 行，文本点名角色、面名与合法六面；
  - 两处调用点从 `fail(errors, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", row.error)` 改成 `fail(errors, row.code ?? "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", row.error)`（同一份 rows，不分叉语义）。

## 存活者 ②：声明面浏览器禁令零测试

- 位置：`proposerFaceViolations()` 的 `for (const server of Object.keys(declaration)) bookServer("pack declaration server", server)`。
- 现有用例覆盖了「四账一致」（声明 + 保留 + 物化）和「只物化（省略 mcpServers）」两半，**没有**覆盖「只在 `mcpTools` 点名、`resources.mcpServers` 不保留」的死通道半。删掉这条分支，套件仍 `50/50` 绿。
- 该形状运行时**不投放**任何叶（`effectiveMcpTools` 的 keep-set 过滤），所以它只能由声明面自己点名，不能被物化面或 WIDEN 行代判。
- 补用例：`red: a browser server named only by the proposer's declaration is still booked`——先证 `effectiveMcpTools(...)["playwright-mcp"] === undefined`，再证 `pack declaration server` 行点名，并断言**不得**伪造 `delivered face server` 行。

## 红绿对照（每条改动都做了「关掉它就红」）

| 变异 | 结果 |
| --- | --- |
| `resolveToolFace` 改回 `return toolFaceRules(...)` | 套件 `✖ red: an unresolvable built-in tool face is booked…`，`tests 52 / pass 51 / fail 1` |
| 删掉 `bookServer("pack declaration server", …)` 循环 | 套件 `✖ red: a browser server named only by the proposer's declaration is still booked`，`pass 51 / fail 1` |
| `resolveToolFace` 改回抛错版本（探针面） | 探针 `FAIL RECON1e`、`scenarios=20 pass=19 fail=1`、`coverage=OK`（是场景红，不是覆盖红——块真在判） |

每次变异后 `cp` 还原并 `cmp` → `RESTORED_IDENTICAL`。

## 契约与探针同步

- delta `specs/tide-proposer-recon/spec.md`：
  - `工具面不超范围` 的 THEN 补「**声明面单独算命中**」——`mcpTools` 点名的浏览器族 server 即使不被 `mcpServers` 保留也判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`，且必须由声明面自己判；
  - 新增 Scenario「内置工具面不可解析时判红，不得抛异常」（`TIDE_ROLE_TOOL_FACE_UNKNOWN`、不得抛、不得吞掉其它行）。
- 探针 `notes/probe-scenarios.mjs`：
  - `RECON1f` = 声明面死通道形状（先证不投放、再证 `pack declaration server` 行、并断言无 `delivered face server` 行）；
  - `RECON1e` = 不可解析内置面（两个面名各自 `ok=false` + 该码 + MCP 面不被拖红 + 活 pack 零命中）；
  - `COVERS` 登记两条，`tide-proposer-recon` 从 5/5 变 6/6。

## 复跑读数

- `openspec validate blueprint-authoring-skills --strict` → `Change 'blueprint-authoring-skills' is valid` / `RC=0`
- `FP_PACKS_ROOT=/tmp/fp-clean-r70 node --test server/tide-topology.test.js` → `tests 52 / pass 52 / fail 0 / skipped 0`
- 探针 → `scenarios=20 pass=20 fail=0`、`blueprint-authoring-skills=13/13 covered, tide-proposer-recon=6/6 covered`、`coverage=OK`、`RC=0`
- `node --test scripts/test-unit-shard-coverage.mjs` → `fail 0`（车道未新增孤儿测试）
- 无 pack 形状：`FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js` → `tests 52 / pass 10 / fail 16 / skipped 26`（红数 16 与第六十九轮一致；新用例按 `PACK_SKIP` 跳过，不虚增红）
- `biome check server/tide-topology.js server/tide-topology.test.js` → `No fixes applied` / `RC=0`

## 环境门

- **3.2 端到端真机演练：BLOCKED(needs-environment)**。五步（brainstorm 产草稿 → 构造师分段落盘 → 技能作者补 `skills[]` → 装配岗三支柱与提审 → proposer 立账引用）要活的舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` 与 owner 批准面）。本机 8GB、无在跑舰队会话，**不伪造证据、不勾**。解除条件：在有舰队运行时的机器上按五步跑一遍，产物落 `notes/`。
- **3.3 归档：归主理人**（合并后先备份 `openspec/specs`，走 `openspec archive` 通道），本岗不归档、不手改正式规格目录。

## 改动面

```
server/tide-topology.js                              (resolveToolFace + TOOL_FACE_UNKNOWN 行 + 两处调用点)
server/tide-topology.test.js                         (两条新用例 + resolveToolFace 导入)
openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs   (RECON1e / RECON1f + COVERS)
openspec/changes/blueprint-authoring-skills/specs/tide-proposer-recon/spec.md  (THEN 补声明面 + 新 Scenario)
openspec/changes/blueprint-authoring-skills/tasks.md                     (2.42 + 执行记录)
openspec/changes/blueprint-authoring-skills/proposal.md                  (判据计数更新)
openspec/changes/blueprint-authoring-skills/notes/implement-20261224-round70.md (本文件)
```

未提交（本轮规则：由 Tide 门结算）。未触碰白名单外文件。
