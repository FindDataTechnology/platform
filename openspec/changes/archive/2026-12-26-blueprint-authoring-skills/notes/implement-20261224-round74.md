# 实施记录 · 第七十四轮（2026-12-24）

- 波次：`backlog-1798064505877-xu204a`
- 基线：`ab3f8485e8`（worktree HEAD == 基线，分支 `drive/blueprint-authoring-skills`）
- 判据树：`fleet-packs` HEAD `f7d0b81` 的 `git archive` 干净副本 `/tmp/fp-clean-r74`，`tide/tide-coding-roles/manifest.json` sha256 前 12 位 `90065df2b165`；共享工作树有并行会话未提交改动，不用它判
- 未提交（本轮规则：由 Tide 门结算白名单文件）；3.2 仍 `BLOCKED(needs-environment)`，3.3 归主理人，均不勾
- 改动面：`server/tide-topology.test.js`、`openspec/changes/blueprint-authoring-skills/{tasks.md,proposal.md}`、本文件。**`server/tide-topology.js` 与两份 delta 零改动**

## 开工复核（先证上一轮是绿的）

| 命令 | 结果 |
|---|---|
| `openspec validate blueprint-authoring-skills --strict` | valid / `RC=0` |
| `node --test server/tide-topology.test.js` | `tests 55 / pass 55 / fail 0` |
| 探针 | `scenarios=21 pass=21 fail=0`、`14/14 + 6/6 covered`、`coverage=OK` / `RC=0` |
| `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |

## 缺口（measured，改前）

第七十三轮登记：**公开 CI 侧读者为零**。本轮把它量化成可复跑的两个读数：

| 读数 | 改前 | 含义 |
|---|---|---|
| `node -e "…declaresWorkspaceOnly(repo,'server/tide-topology.test.js')"` | `true` | `scripts/unit-shard.mjs:205` 的 `// workspace-only:` 标记让 CI 把**整文件**摘除 |
| `FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js` | `tests 55 / pass 10 / fail 16 / skipped 29` | 去掉标记也不行：16 条活 pack 用例在没有兄弟仓时只能抛错 |

两项合起来的后果：本变更的全部判词（duty face / 双书一致 / 记忆义务 / 写面关闭 / 浏览器与搜索族）**在 CI 一次都没跑**。`closed-loop-must-have-probe-and-reader`：判据存在、读者不存在（读者只有本机 workspace 车道）。

## 处置（tasks 2.46）

按「按用例切，不按文件切」处置，不动判词口径：

1. **`PACK_SKIP` 提到文件顶部**（原在 `:137`，只有其后一半用例能用），语义不变：`fs.existsSync(ROLES)` 为假时 skip 并点名缺哪棵目录。
2. **16 条活 pack 用例补 `{ skip: PACK_SKIP }`**：`real tide packs validate` / handoff / workflow skill / widen outside allowlist / duty tool / pack-widen-blueprint / topology-silent-blueprint / pipeline+harness / flotilla ×2 / runtime preset 双映射 / `readTidePackInputs` 真包 / cli verbs ×4。每条的理由是同一句：「判的是兄弟仓那棵树，树不在就只是缺目录」。
3. **去掉 `// workspace-only:` 标记**，改成文件头一段说明（为什么改按用例切、CI 读哪些），使该文件重新进 `unit-shard` 车道。
4. **补一段内存夹具**（`syntheticTidePack()` / `syntheticFleet()`）：7 编制岗、`fd-memory` 三件 + `blueprint-author` 恰一条只读叶、两个 skill（含运维 playbook）、fleet supervisor 零 handoff —— 在内存里搭出来的**完整 pack**，`validateTideTopology` 对它 `ok=true errors=[]`（实测），因此不需要任何兄弟仓。
   - `synthetic pack: the fixture is clean…`：负对照。断言 `ok=true`、提案岗真的收到 `blueprint-author: ["blueprint_drafts_list"]`、reviewer 生效面零蓝图命中。夹具漂移先在这里断，红的用例才不会变成「怎么都会红」。
   - `red: on a synthetic pack the blueprint and memory contracts fire…`：四个形状各判一次，且**每个形状先证运行时真的物化**（否则断言是空的）——①非提案岗收窄到只读叶 → `FORBIDDEN`（点名角色 + server）；②只读叶搬到 `fd-memory` → `WRONG_SERVER`，**server 层与角色层两行各自断言**；③home allowlist 混进 `blueprint_save` → `FORBIDDEN`；④记忆义务只钉 `fd-memory`（第二 server 不被要记忆工具）。

## 判据（改后）

| 命令 | 结果 |
|---|---|
| `node --test server/tide-topology.test.js`（活 pack） | `tests 57 / pass 57 / fail 0 / skipped 0` |
| `FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js`（**CI 形状**） | `tests 57 / pass 12 / fail 0 / skipped 45`（改前 `pass 10 / fail 16 / skipped 29`；skip 逐条点名 `fleet-packs checkout not found at …`） |
| `node -e "…declaresWorkspaceOnly(…)"` | `false`；`runnableFiles()` 含该文件（改前两条都不成立） |
| `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `openspec validate blueprint-authoring-skills --strict` | valid / `RC=0` |
| 探针 | `scenarios=21 pass=21 fail=0`、`14/14 + 6/6 covered`、`coverage=OK` / `RC=0` |
| `node --check server/tide-topology.test.js` | 通过 |
| `biome check server/tide-topology.test.js` | `Checked 1 file … No fixes applied` / `RC=0` |

**红对照（新判据在 CI 形状上承重，四次变异各自 `cp` 还原后 `cmp` → `RESTORED_IDENTICAL`）**：全部在 `FP_PACKS_ROOT=/tmp/definitely-no-packs` 下跑 `--test-name-pattern="on a synthetic pack"`，即 CI 的那一份输入：

| 变异（`server/tide-topology.js`） | 改后读数 |
|---|---|
| `else if (role !== "tide-proposer")` → `else if (false)`（独占性） | `pass 0 / fail 1` |
| `if (server === TIDE_MEMORY_SERVER)` → `if (true)`（记忆义务不钉 server） | `pass 0 / fail 1` |
| home allowlist 扫描的 `if (tool === TIDE_BLUEPRINT_LEAF) continue;` → `if (true) continue;` | `pass 0 / fail 1` |
| 角色层 WRONG_SERVER 分支 → `if (false)` | `pass 0 / fail 1`（**第一次实测 `pass 1 / fail 0`**：只断言「有一条 WRONG_SERVER」时 server 层的同一行替角色层答话，已把两行拆开各自断言） |

即：这四条分支在**没有兄弟仓的 CI 输入**上也各有一个会红的读者——改前它们在本机只有 workspace 车道、CI 侧为零。

## 同轮登记（不越界改）

- **探针 `notes/probe-scenarios.mjs` 仍要 `fleet-packs`**：本轮没有把它搬进 CI（它要在活 pack 上真跑 21 个场景，没有兄弟仓就没有被评估的对象）。因此 `closed-loop-must-have-probe-and-reader` 只闭了「校验器判词有 CI 读者」这一半，**探针的定时读者仍是零**，仍记残余 R4（未宣称闭环）。
- **活 pack 那 45 条 skip 是本机 workspace 里也 skip 的那批吗？不是**：本机有兄弟仓时它们全跑（57/57）；只有 CI 形状（单仓检出）才 skip，且每一条都打印缺哪棵目录。
- **不动 `server/tide-topology.js` 与 delta**：本轮不是加闸、也不是改契约口径，是给既有判词补一个 CI 侧读者。
