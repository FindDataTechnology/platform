# 实施记录 · 第七十二轮（2026-12-24）

- 波次：`backlog-1798049761083-20ijdp`
- 基线：`b4e9c5f88bc208fd8bfd59976508eaede837ae99`（worktree HEAD == 基线，分支 `drive/blueprint-authoring-skills`）
- 判据树：`fleet-packs` 共享工作树当时脏（`README.md` / `marketing/**` 有并行会话未提交改动），**不用它判**；改用它 `git archive HEAD`（`f7d0b81`）的干净副本 `/tmp/fp-clean-r72`，manifest sha256 前 12 位 `90065df2b165`
- 未提交（本轮规则：由 Tide 门结算白名单文件）；3.2 仍 `BLOCKED(needs-environment)`，3.3 归主理人，均不勾

## 开工复核（复跑本身不留账）

| 命令 | 结果 |
|---|---|
| `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid` / `RC=0` |
| `FP_PACKS_ROOT=/tmp/fp-clean-r72 node --test server/tide-topology.test.js` | `tests 53 / pass 53 / fail 0 / skipped 0` |
| 探针 `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `scenarios=21 pass=21 fail=0`、`14/14 + 6/6 covered`、`coverage=OK` / `RC=0` |
| `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |

全绿，于是本轮去找「判官看不见的那半句」。

## 缺口（measured，改前）

形状扫描（`/tmp/r72/sweep.mjs`，活 pack 干净副本，10 个形状）里两个读绿：

| 形状 | 改前判词 | 归属判定 |
|---|---|---|
| `tide-proposer.resources.toolFace = 42` | `ok=true codes=[]` | **本轮缺口**（见下） |
| pack `mcpServers` 推入 `null` | `ok=true codes=[]` | 观察项：不投放任何叶、shape 属 pack schema，登记不越界改 |
| reviewer 收窄 home 读叶两次 / home `allowTools` 重复读叶 / reviewer 只留 `fd-memory` | `ok=true` | 良性绿对照（不得误伤） |

其余七形状（把叶收窄到未声明 server、`mcpServers` 是字符串、`mcpTools['blueprint-author'] = []`、提案岗把读叶塞进 `fd-memory`、重复提案岗 agent 载写面…）改前即各自判红。

## 处置（tasks 2.44）

`proposerFaceViolations` 的内置面守卫原文是 `if (typeof toolFace === "string" && toolFace.length > 0)`——**非字符串的声明被读成「根本没声明内置面」**，整份判词回 `ok=true`。而 delta 的 Scenario 写的是「`resources.toolFace` 不在六面枚举内」，没有把它限制在字符串上（`verification-chain-must-reach-the-judge`：判官必须对交给它的输入出判词，不能把判不了的面读成干净）。

- `server/tide-topology.js`：守卫改为「声明了（非 `undefined`/`null`）就必须可解析到六面之一」，否则记 `TIDE_ROLE_TOOL_FACE_UNKNOWN`（错误文本按值原样点名：字符串用 `'x'`，其它用 JSON 形状）。`undefined` / `null` 仍读作「不声明内置面」，属另一条轴，不连坐。
- `server/tide-topology.test.js`：新增 `red: a declared built-in tool face that is not a string is booked, never read as absent`——四形状（`42` / `{name:"docs"}` / `["docs"]` / `""`）各自 `doesNotThrow` + `ok=false` + 行名点 `tide-proposer` 与合法枚举 + MCP 面不被连坐；**负例对照**：删掉 `resources.toolFace` 必须保持干净（防止守卫把「没声明」也判红）。
- `openspec/changes/blueprint-authoring-skills/specs/tide-proposer-recon/spec.md`：Scenario「内置工具面不可解析时判红，不得抛异常」的 WHEN 补非字符串声明、THEN 补「声明成非字符串 ≠ 未声明」与「pack schema 虽同判，但校验器不得因别处会挡而读绿」。
- `notes/probe-scenarios.mjs`：`RECON1e` 扩到三个非字符串形状 + 空串，并加「删掉该字段必须干净」的负例；块名与 `COVERS` 不变（仍 `tide-proposer-recon=6/6`）。

## 判据（改后）

| 命令 | 结果 |
|---|---|
| `FP_PACKS_ROOT=/tmp/fp-clean-r72 node --test --test-name-pattern="not a string is booked" server/tide-topology.test.js` | `tests 1 / pass 1 / fail 0` |
| `FP_PACKS_ROOT=/tmp/fp-clean-r72 node --test server/tide-topology.test.js` | `tests 54 / pass 54 / fail 0 / skipped 0` |
| 聚焦判据（`proposal.md:38` 的 pattern + `not a string is booked`） | `tests 20 / pass 20 / fail 0` |
| 探针（`/tmp/fp-clean-r72`） | `scenarios=21 pass=21 fail=0`、`14/14 + 6/6 covered`、`coverage=OK` / `RC=0`；`[RECON1e]` 六形状全 `ok=false codes=["TIDE_ROLE_TOOL_FACE_UNKNOWN"]`，`absent face stays clean: ok=true codes=[]` |
| `openspec validate blueprint-authoring-skills --strict` | valid / `RC=0` |
| `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js` | `tests 54 / pass 10 / fail 16 / skipped 28`（红数 16 与上轮同，新用例按 `PACK_SKIP` 跳过） |
| `node --check` 三文件 / `biome check` 两文件 | 通过 / `Checked 2 files … No fixes applied` |

**红对照（守卫承重）**：把守卫改回 `if (typeof toolFace === "string" && toolFace.length > 0)` → 新用例 `pass 0 / fail 1`，失败点是 `server/tide-topology.test.js:2101` 的 `assert.equal(res.ok, false, "42: an unreadable built-in face must not read green")`（`actual: true / expected: false`）；`cp` 还原后 `cmp` → `RESTORED_IDENTICAL`，同命令回 `pass 1`。

## 同轮登记（不越界改）

- **`resources.toolFace` 非字符串已被 pack schema 判红**：`lib/pack-manifest.js:2724-2726`（`typeof !== "string" || !RESOURCE_TOOL_FACES.includes(...)`）。本轮不是加一道重复闸，而是让**校验器自己的 Scenario** 对它出判词——两者判的是不同输入（发布闸 vs staged/原始 manifest），且校验器此前的读法是「绿」。
- **pack `mcpServers` 条目为 `null` / 裸字符串仍按形状静默跳过**（`mcpEntries` 过滤 `m && typeof m === "object"`）：不投放任何叶，shape 校验属 pack schema 所有者，沿用第七十一轮的观察项，不自行扩面。
- **非提案岗的 `resources.toolFace` 不在本判官面上**：`proposerFaceViolations` 只判提案岗（`tide-proposer-recon` 的主语），别岗内置面归 pack schema；不扩面。
