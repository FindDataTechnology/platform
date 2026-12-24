# implement-20261224-round78 — 单仓 CI 形状第二轮分支扫表（30 臂 / 补齐前 10 活 → 补齐后 29 杀）

- 日期：2026-12-24（第七十八轮）
- 分支：`drive/blueprint-authoring-skills`
- 基线：`7505b1190f`（merge origin/main into drive/blueprint-authoring-skills）
- 本簇白名单内改动：`server/tide-topology.test.js`（+1 条用例 + 删除一条未用局部变量）、
  `design.md`（读数行）、`tasks.md`（本条 2.50 + 执行记录）、本文件。
  **`server/tide-topology.js` 与两份 spec delta 零改动**。

## 0. 开工恢复（上一轮产物在 autosync stash）

上一轮（2.48 / 2.49）的未提交改动被 lane autosync 在 reset 前存进 `stash@{0}`
（`On drive/blueprint-authoring-skills: lane-autosync-my0wfz09`）。本轮开头从该 stash 取回
白名单内的三个文件：`openspec/changes/blueprint-authoring-skills/{tasks.md,design.md}` 与
`server/tide-topology.test.js`（`git checkout stash@{0} -- <paths>`，不 drop stash、不改 stash）。
恢复后 tasks 勾选 `47` 条（增 2.48 / 2.49）；`.facet-acp-sessions.json` 不属本簇、未取。
`notes/implement-20261224-round76.md` / `round77.md` 在两轮里未落盘（stash 只有四个文件），
tasks.md 里对它们的引用仍指向不存在的文件——本轮**不伪造**，登记在此。

## 1. 开工复核（恢复后）

| 判据 | 命令 | 读数 |
|---|---|---|
| strict | `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid` / `RC=0` |
| 套件（活 pack 形状） | `FP_PACKS_ROOT=/tmp/fp-clean-r76 node --test server/tide-topology.test.js` | `tests 59 / pass 59 / fail 0 / skipped 0` |
| 探针 | `FP_PACKS_ROOT=/tmp/fp-clean-r76 node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `scenarios=21 pass=21 fail=0 skip=0`、`14/14 + 6/6 covered`、`coverage=OK`、`probe-exit=0 (GREEN)` |
| 车道闸 | `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |

干净的 pack 副本 `/tmp/fp-clean-r76`：`fleet-packs` HEAD `f7d0b81`（共享工作树是脏的，不用它判），
`tide/tide-coding-roles/manifest.json` sha256 前 12 位 `90065df2b165`。

## 2. 单仓 CI 形状与变异表

单仓 CI 形状：`/tmp/ci-sim-r78/repo` = `git archive HEAD` 解出 + 本轮 `server/tide-topology.test.js`，
`FP_PACKS_ROOT=/tmp/definitely-no-packs`（无 `fleet-packs` 检出，45 条活 pack 用例按 `PACK_SKIP`
点名跳过，15 条纯逻辑 / 合成夹具用例真跑）。

脚本 `/tmp/ci-sim-r78/sweep.mjs`：对 `server/tide-topology.js` 的 **30 条**蓝图 / 记忆 / 提案岗
分支逐条静默化（改恒假 / 删调用 / 清循环），每次跑同一份 `node --test server/tide-topology.test.js`，
跑完 `cp` 还原并 `cmp` 校验（`RESTORED_IDENTICAL`）。

### 补齐前（本轮新表，单仓 CI 形状）

基线：`tests 59 / pass 14 / fail 0 / skipped 45`。**10 条 SURVIVED**：

| 臂 | 分支 | 说明 |
|---|---|---|
| M02 | `proposerFaceViolations` 的 browser tool 循环 | 只测过 browser **server** 名，没测族前缀 **工具名** |
| M04 | `bookServer("pack declaration server", …)` | 声明面与物化面同时发同一族行，删掉任一面仍绿 |
| M05 | `bookServer("delivered face server", …)` | 同上 |
| M07 | `bookSearch("duty face tool", …)` | 搜索族四面在 CI 侧只有「四面全开」一个形状 |
| M08 | `bookSearch("pack declaration server"/"pack declaration tool", …)` | 同上 |
| M09 | `bookSearch("delivered face server"/"delivered face tool", …)` | 同上 |
| M10 | `if (toolFace !== undefined && toolFace !== null)` 整块 | `toolFace` 不可解析的两个 Scenario 用例全部 `{ skip: PACK_SKIP }` |
| M14 | 非名册分支里的 `deliveredBlueprintRows` 循环 | 名册外角色持蓝图叶的判据只在活 pack 用例里 |
| M15 | 缺 `mcpTools` 分支里的 `if (role === "tide-proposer")` | 省略收窄的 proposal 岗 post-level 面无 CI 形状 |
| M25 | `if (!keptServers.includes(server))` | 双书 Scenario ① 的单边编辑只在活 pack 用例里 |

同表在**活 pack 形状**（`FP_PACKS_ROOT=/tmp/fp-clean-r76`）是 **29/30 杀**，唯一活口
M26（`if (!mcpByName.has(server))` → `role keeps undeclared MCP server`）——它不属两份 delta
的任何 Scenario，**登记不补**。

### 补齐后（本轮处置）

在 `server/tide-topology.test.js` 末尾新增一条合成夹具用例
`red: the remaining face-layer branches answer on their own in the CI shape`，10 条活口各一个
arm：每条断言钉该分支自己的措辞（`pack declaration server` / `delivered face server` /
`duty face tool` / `outside TIDE_PERMISSION_ROLES` 等标签只由对应面发出），需要物化面的
形状先断言 `effectiveMcpTools` 真下发 / 真不下发，再判红；末尾保留夹具全绿负对照。

同一轮顺手删掉上一轮（2.47 块 `red: on a synthetic pack the declaration-layer branches fire…`）
里一个未使用的局部 `judge`（`biome check` `lint/correctness/noUnusedVariables` 唯一报错）。

## 3. 本轮最终读数

| 判据 | 命令 | 读数 |
|---|---|---|
| 套件（活 pack 形状） | `FP_PACKS_ROOT=/tmp/fp-clean-r76 node --test server/tide-topology.test.js` | `tests 60 / pass 60 / fail 0 / skipped 0` / `RC=0` |
| 套件（单仓 CI 形状） | `/tmp/ci-sim-r78/repo` 同文件 | `tests 60 / pass 15 / fail 0 / skipped 45` / `RC=0` |
| 变异表（单仓 CI 形状） | `node /tmp/ci-sim-r78/sweep.mjs` | **29/30 KILLED**；唯一 `SURVIVED` = M26（不属 delta，登记） |
| 变异表（活 pack 形状） | `sed` 替换 `FP_PACKS_ROOT` → `/tmp/fp-clean-r76` 后同脚本 | 29/30 KILLED（M26 唯一活口） |
| strict | `openspec validate blueprint-authoring-skills --strict` | `valid` / `RC=0` |
| 探针 | `FP_PACKS_ROOT=/tmp/fp-clean-r76 node …/probe-scenarios.mjs` | `scenarios=21 pass=21 fail=0 skip=0`、`coverage=OK`、`probe-exit=0 (GREEN)` / `RC=0` |
| 车道闸 | `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` / `RC=0` |
| 语法 / lint | `node --check server/tide-topology.test.js`；`npx --no-install biome check server/tide-topology.test.js` | 通过；`Checked 1 file … No fixes applied` |

## 4. 登记（不越界 / 不宣称闭环）

- **M26 未补**：`if (!mcpByName.has(server))`（角色保留未声明的 server）不在两份 delta 的任何
  Scenario 里；若提案岗要把「未知 server」升格为契约，走提案岗补 delta，本簇不自行扩契约。
- **`notes/implement-20261224-round76.md` / `round77.md` 缺席**：两轮未落盘（autosync stash 只有
  `tasks.md` / `design.md` / `server/tide-topology.test.js`）；本轮第 0 节与 `tasks.md` 2.50 已登记。
- **3.2 / 3.3 状态不变**：3.2 仍 `BLOCKED(needs-environment)`（需真机舰队运行时），3.3 归主理人。
- 本轮规则禁止 commit：以上改动留在工作树，由 Tide 门结算。