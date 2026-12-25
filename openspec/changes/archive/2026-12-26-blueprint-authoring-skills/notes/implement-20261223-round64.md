# 实施记录 · 第六十四轮 · 2026-12-23

- 基线：`2cb1cb5873`（worktree HEAD == 基线；`git status --short` 另有 `.facet-acp-sessions.json`，非本簇改动）
- 分支：`drive/blueprint-authoring-skills`
- pack：`../fleet-packs` HEAD `f7d0b81`，`tide-coding-roles/manifest.json` sha256 前 12 位 `e57562dab337`

## 本轮结论

补掉 R3 S2 的第三面：`validateTideTopology` 的 server 层扫描有两份读法——蓝图面（2.34 已改）
逐条读 `mcpEntries` 全量声明，记忆面仍只读 last-wins 的 `mcpByName`。于是「被后写覆盖的
`fd-memory` 条目掉了 `memory_query` / `memory_read_page`」这个形状读绿。

这是同一条契约 R3 S2（「pack 的 `fd-memory` 声明缺少记忆工具 → REQUIRED」）在真实数据上
的一个可达形状，不是新契约：被覆盖条目不下发，但它仍是 pack 的声明，和 2.34 判蓝图面
「pack 的 server 清单本身」的读法必须一致（`criterion-must-fire-on-real-data`）。

## 缺口实测（改前，活 pack 只读克隆，`/tmp/mem-shadow-probe.mjs`）

| 形状 | `effectiveMcpTools` | validator |
|---|---|---|
| shadowed `fd-memory` 掉 `memory_query`（坏条目前置、干净条目后写中标） | `memory_query` 仍下发（`true`） | `ok=true codes=[]` |
| shadowed `fd-memory` 掉 `memory_read_page` | 同上 | `ok=true codes=[]` |

对照：同形状改在**存活条目**上（2.22 起的用例）判红正确，说明缺的只是「逐条读」这一半。

## 修法

- `server/tide-topology.js`：记忆 server 层扫描从 `mcpByName.get(...)` 改为
  `mcpEntries.filter((m) => m.registryName === TIDE_MEMORY_SERVER)`，每条都判两件记忆工具；
  注释写清为什么要全量读（与蓝图面同一理由，且 2.34 已把 `mcpEntries` 留在树里）。
- `server/tide-topology.test.js`：新增
  `red: a SHADOWED fd-memory entry dropping a duty tool is still booked REQUIRED`。
  先断言被覆盖条目在运行时**不**中标（`effectiveMcpTools` 仍下发该叶）——证明这是声明层形状、
  不是上一条活通道用例的重复；再断言 validator 判 `TIDE_ROLE_MCP_TOOLS_REQUIRED` 且点名
  `server 'fd-memory' allowlist must keep '<tool>'`；最后活 pack 绿半边。
- `specs/blueprint-authoring-skills/spec.md`：R3 S2 的 WHEN/THEN 补「无论缺在生效声明还是被覆盖
  的重复声明；判据 MUST 读每一条 `fd-memory` 条目」。
- `notes/probe-scenarios.mjs`：`R3S2` 块在同一 Scenario 下加 shadowed 形状（先证运行时仍下发、
  再证判红并点名 server 层文案），不新增 Scenario、不改 `COVERS`。

## 验证（全部真跑）

```
openspec validate blueprint-authoring-skills --strict        → Change 'blueprint-authoring-skills' is valid / RC=0
node --test server/tide-topology.test.js                     → tests 40 / pass 40 / fail 0 / skipped 0 / RC=0
  └ 新用例 --test-name-pattern="SHADOWED fd-memory"          → tests 1 / pass 1 / fail 0
node openspec/.../notes/probe-scenarios.mjs                  → scenarios=15 pass=15 fail=0
                                                               blueprint-authoring-skills=11/11 + tide-proposer-recon=4/4
                                                               coverage=OK / RC=0
node --test scripts/test-unit-shard-coverage.mjs             → tests 8 / pass 8 / fail 0 / RC=0
FP_PACKS_ROOT=/tmp/definitely-no-packs node --test ...       → tests 40 / pass 7 / fail 16 / skipped 17（红数仍 16，只多一条 skip）
node --check（两文件）                                        → CHECK_OK
```

活 pack 只读复读：`validateTideTopology(活 pack)` → `ok=true errors=0`；manifest sha256 仍 `e57562dab337`。

探针 shadowed 形状输出（改后）：

```
[R3S2] shadow drop memory_query: runtime still delivers = true (want true)
[R3S2] shadow drop memory_query: ok=false codes=["TIDE_ROLE_MCP_TOOLS_REQUIRED"]
[R3S2] shadow drop memory_read_page: runtime still delivers = true (want true)
[R3S2] shadow drop memory_read_page: ok=false codes=["TIDE_ROLE_MCP_TOOLS_REQUIRED"]
```

## 红对照（新分支承重）

`cp` 备份后把记忆扫描改回 last-wins（`…filter(...).slice(-1)`，`git diff --numstat` → `1 1`）：

- 套件新用例 `tests 1 / pass 0 / fail 1`，
  `AssertionError: memory_query: a shadowed fd-memory drop must not pass`
- 探针 `[R3S2] shadow drop memory_query: ok=true codes=[]` → `FAIL R3S2`，
  `scenarios=15 pass=14 fail=1` / `RC=1`

`cp` 还原后 `cmp` → `RESTORED_IDENTICAL`；两条命令回 `40/40` 与 `15/15 + coverage=OK`。

## 边界说明

- 不新增错误码：仍用 `TIDE_ROLE_MCP_TOOLS_REQUIRED`，文案仍是 server 层那一句。
- 角色层与 `effectiveMcpTools` 的后写覆盖语义不变；被覆盖条目依旧不投放，本判据只判「声明是否
  齐全」。
- 3.2 端到端真机演练仍 `BLOCKED(needs-environment)`（需活舰队运行时），不勾；3.3 归档归主理人。
- 未提交（本轮规则，由 Tide 门结算）。
