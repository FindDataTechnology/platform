# 实施岗响应 — review.md round 3 的 must-fix（2026-12-12）

- task: `bl-blueprint-authoring-skills`（implementer）
- branch: `drive/blueprint-auth` @ 基线 `506e06a7f`（工作树未提交，由 Tide 门结算）
- 本文件只记「改了什么、判据怎么走」；判据本身仍以 `spec.md`、测试与 probe 为准

## 逐条处置

| review 条目 | 状态 | 落点 |
|---|---|---|
| #1 R3S1 的 THEN 在真实 pack 上为假（`validateTideTopology` 全绿横跨 cliVerbs 维度） | **已改（最小修法）** | `specs/blueprint-authoring-skills/spec.md` R3S1 的 THEN 收窄为「无任何 `TIDE_ROLE_MCP_TOOLS_REQUIRED` 点名记忆工具或 `blueprint-author`」；`notes/probe-scenarios.mjs` 的 `misfired`/`blueprintRequired` 断言与之逐字对应 |
| #2 新判官无 `PACK_SKIP` 守卫，无 pack 树多一条红 | **已改** | `server/tide-topology.test.js`：`PACK_SKIP` 常量提到用例前，新用例加 `{ skip: PACK_SKIP }` |
| #3 声明的 verify 命令是红 3/28，且无 CI | **已在记录里穿透**（本轮复核） | `tasks.md:18` 已写「套件 `pass 25 / fail 3`」并把 3 红归残余 R1；本轮又补提交级复核（`tasks.md` 残余 R1 的复核子条）与红绿锚点（钉住 pack 28/28 vs 活 pack 25/28）。**未伪造 CI 绿**：`gh run list --commit 506e06a7f` 为空，本轮不宣称 CI |
| #4（可选）给 proposer 补授予 `blueprint`、套件断言五岗 duty face、probe 打印 pack head | **部分已做** | probe 已打印 pack sha256（本轮）；五岗 duty face 断言在 `server/tide-topology.test.js:330-332`（既有）；**补授予 `blueprint` 未做**——需改 `scripts/tide.mjs` 的 `TIDE_COMMANDS`，不在本簇白名单，见残余 R1 |

## 复跑（原样可重放）

```bash
openspec validate blueprint-authoring-skills --strict
node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
FP_PACKS_ROOT=/tmp/fp-1cc4847-b node --test server/tide-topology.test.js
FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js
node --test scripts/test-unit-shard-coverage.mjs
```

真实输出（本轮）：

| 命令 | 输出 |
|---|---|
| strict | `Change 'blueprint-authoring-skills' is valid` · `RC=0` |
| probe（活 pack `0d9dfdb`，sha256 `a550d5b530e0`） | `scenarios=6 pass=6 fail=0` · `RC=0` |
| probe（钉住 pack `1cc4847`，sha256 `e5b47d85de03`） | `scenarios=6 pass=6 fail=0` |
| `--test` 钉住 pack | `tests 28 / pass 28 / fail 0 / skipped 0` |
| `--test` 活 pack | `tests 28 / pass 25 / fail 3`（3 红全为 `TIDE_ROLE_CLI_VERB_WIDEN`，残余 R1） |
| `--test` 无 pack 形状 | `tests 28 / pass 7 / fail 16 / skipped 5`（基线 `27/7/16/4` + 新用例 skip；改前 `fail 17 / skipped 4`） |
| shard coverage | `tests 8 / pass 8 / fail 0` |

## 红绿对照（本轮实跑，跑完即还原）

| 变异 | 命令 | 结果 |
|---|---|---|
| `server/tide-topology.js:297` → `if (false)` | `--test-name-pattern="server-scoped duty"` | `pass 0 / fail 1`（改前 `pass 1`） |
| `server/tide-topology.js:297` → `if (true)`（前置形态） | probe（钉住 pack） | `FAIL R3S1`（`must keep 'memory_query'`/`'memory_read_page'` 被捕获）→ 还原后 6/6 |

每次都 `git checkout -- server/tide-topology.js` 还原，`git status --short` 为空；本轮未改功能代码。

## 仍开着的（不装成已解）

1. **CI 绿**：`gh run list --commit 506e06a7f` 为空，承载本变更的提交尚不存在。解除条件 = 先提交 change 目录与测试文件、推快照，再取 `success` run。
2. **R1 跨仓 CLI-verb 漂移**：pack `0d9dfdb` 已声明 `drive`/`status`/`blueprint`，平台侧授予面属另一条变更；本簇白名单内无法补齐（需 `scripts/tide.mjs`）。见 `tasks.md` 残余 R1。
3. **3.2 端到端真机演练**：BLOCKED(needs-environment)，本机无舰队运行时，未伪造。
4. **R3 读者面更正**：本文件（`server/tide-topology.test.js`）首行声明 `workspace-only`，公开 CI 的 unit-shard 会整文件摘除（`scripts/unit-shard.mjs:180`），不是「跑出红」。原残余 R3 的「CI 不是 skip 而是失败」已按实测更正。
