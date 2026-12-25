# 实施记录 · 第六十七轮 · 2026-12-23

- 基线：`bbc92799c2`（worktree HEAD == 基线）
- 分支：`drive/blueprint-authoring-skills`
- pack：`../fleet-packs` HEAD `f7d0b81`，`tide-coding-roles/manifest.json` sha256 前 12 位 `e57562dab337`

## 本轮结论

补掉 R1 S2 生效面禁令的最后一类缺省形状：**`mcpTools` 是合法对象、但省去某个未收窄
server 的键**（①角色 `resources.mcpServers` 保留 `blueprint-author`，`mcpTools` 对象里无
`blueprint-author` 键；②`resources.mcpServers` 缺省且 `mcpTools` 为空对象）。

`effectiveMcpTools` 把「键缺席」与「整个对象缺席 / 值非数组」读成同一种语义——该 server
不做收窄、整份 allowlist 生效，因此非提案岗真的收到 `blueprint_drafts_list`；而
`validateTideTopology` 此前只记 `TIDE_ROLE_MCP_TOOLS_WIDEN`（声明缺口），`FORBIDDEN`
零行。前几轮（2.14 / 2.23 / 2.26 / 2.32 / 2.38）已把「整张 `mcpServers` 缺省」「整张
`mcpTools` 缺省」「`mcpTools[server]` 值非法」「home server 未 pin」逐一接到生效面判官，
这一形状是同一语义的最后一格。

## 缺口实测（改前，活 pack 只读克隆）

| 形状 | `effectiveMcpTools`（reviewer） | validator |
|---|---|---|
| X：`mcpServers=["fd-memory","blueprint-author"]`，`mcpTools` 无 `blueprint-author` 键 | `blueprint-author: ["blueprint_drafts_list"]` | `ok=false codes=["TIDE_ROLE_MCP_TOOLS_WIDEN"]`，`FORBIDDEN` 零行 |
| Y：`mcpServers` 缺省，`mcpTools = {}` | `fd-memory: […5], blueprint-author: ["blueprint_drafts_list"]` | `ok=false codes=["TIDE_ROLE_MCP_TOOLS_WIDEN","TIDE_ROLE_MCP_TOOLS_REQUIRED"]`，`FORBIDDEN` 零行 |

## 修法

- `server/tide-topology.js`：`validateTideTopology` 的 `keptServers` 两个分支（缺省清单按整包
  保留 / 角色清单保留）在记 `TIDE_ROLE_MCP_TOOLS_WIDEN` 的同时，对非提案岗按
  `deliveredBlueprintRows` 真实下发结果另记 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`（消息含
  `without an mcpTools narrowing` 与 `receives blueprint tool`，点名角色 / server / 叶）。
  提案岗不受影响（它本就持有该叶）。
- `specs/blueprint-authoring-skills/spec.md`：R1 新增 Scenario「mcpTools 对象里缺单个 server
  键同样按生效面判红」，写清两个形状与 WIDEN 之外另判 FORBIDDEN 的口径。
- `notes/probe-scenarios.mjs`：新增 `R1S4` 并登记 `COVERS`（两形状各自先证物化再证判红 +
  活 pack 绿半边）。
- `server/tide-topology.test.js`：新增
  `red: an mcpTools object missing one server key is judged on the blueprint leaf it actually delivers`。
- `tasks.md`：新增 2.39，含改前 / 改后 / 红对照 / strict 证据。

## 验证（全部真跑）

```
openspec validate blueprint-authoring-skills --strict                        → valid / RC=0
node --test server/tide-topology.test.js                                     → tests 48 / pass 48 / fail 0 / skipped 0
node --test --test-name-pattern="missing one server key" server/tide-topology.test.js → tests 1 / pass 1 / fail 0
node openspec/changes/.../notes/probe-scenarios.mjs                          → scenarios=17 pass=17 fail=0
                                                                               blueprint-authoring-skills=13/13 + tide-proposer-recon=4/4
                                                                               coverage=OK / RC=0
node --test scripts/test-unit-shard-coverage.mjs                             → tests 8 / pass 8 / fail 0
FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js → tests 48 / pass 9 / fail 16 / skipped 23（红数 16 不增）
node --check（tide-topology.js / probe-scenarios.mjs）                        → CHECK_OK
node_modules/.bin/biome check server/tide-topology.js server/tide-topology.test.js → Checked 2 files … No fixes applied / RC=0
```

## 红对照（两条新分支各自承重）

- 角色清单分支：`cp` 备份后删 `bookDeliveredBlueprint(server, \`keeps '${server}' in
  resources.mcpServers\`)` → 聚焦套件 `tests 1 / pass 0 / fail 1`
  （`AssertionError: the delivered blueprint leaf must be booked FORBIDDEN, not only WIDEN`）；
  `cp` 还原后 `cmp` → `RESTORED_IDENTICAL`。
- 缺省清单分支：删 `bookDeliveredBlueprint(server, \`omits resources.mcpServers, so it keeps
  '${server}' by default\`)` → 聚焦套件 `pass 0 / fail 1`（`the omitted-keep-set sibling must
  book the delivered leaf FORBIDDEN too`）、探针 `FAIL R1S4` / `scenarios=17 pass=16 fail=1` /
  `RC=1`；`cp` 还原后 `cmp` → `RESTORED_IDENTICAL`，回 `48/48` 与 `17/17 + coverage=OK`。

## 边界说明

- 不新增错误码，不改 `effectiveMcpTools` 语义；只把「键缺席 = 未收窄」这一格的生效面
  禁令接到已有 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN` 判官。
- 3.2 仍 `BLOCKED(needs-environment)`（需活舰队运行时），3.3 归主理人，均不勾。
- 未提交（本轮规则，由 Tide 门结算）。