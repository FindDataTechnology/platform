# 实施记录 · 第六十轮 · 2026-12-23

- 基线：`978025b2fd`（worktree HEAD == 基线；`git status --short` 另见 `.facet-acp-sessions.json`，非本簇改动）
- 分支：`drive/blueprint-authoring-skills`
- pack：`../fleet-packs` 当前 HEAD，probe 头打印 manifest sha256

## 本轮结论

补掉 2.32：spec R1 S2 的「编制外角色持蓝图叶也要判」在 `validateTideTopology` 里没有判官。

## 缺口实测（改前，真实 pack 只读副本）

| 形状 | `effectiveMcpTools` | validator |
|---|---|---|
| `tide-verifier` 改名 `tide-ghost` + `blueprint-author: ["blueprint_drafts_list"]` | 真下发该叶 | `ok=false codes=["TIDE_ROLE_MISSING"]`、`FORBIDDEN` 零行 |
| `tide-proposer` 改名 `tide-ghost` | 真下发该叶 | 同上：只报缺 proposer |
| 编制外角色声明叶但 `mcpServers: []` | `{}`（死通道） | 不应判 FORBIDDEN |

原因为角色循环对 `!TIDE_PERMISSION_ROLES.includes(role)` 直接 `continue`，蓝图检查整段不执行。

## 修法

`server/tide-topology.js` 编制外分支改为先判**生效面**：`effectiveMcpTools` 下发结果中任何
`blueprint_*` 叶 → `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`，点名角色 / server / 叶；随后 `continue`。
声明了但没有物化的叶是死通道，不按授予判（与 spec 的「生效面才持有」一致）。

## 判官

- 套件：`red: a non-roster role carrying a blueprint leaf is booked, not skipped`（两违规形状 + 死通道反例 + 活 pack 绿半边）。
- 探针 R1S2：新增「validator 也必须红」断言与「改名 proposer」第三控制。

## 验证

```
openspec validate blueprint-authoring-skills --strict   → Change 'blueprint-authoring-skills' is valid / RC=0
node --test server/tide-topology.test.js                → tests 37 / pass 37 / fail 0 / skipped 0
node openspec/.../notes/probe-scenarios.mjs             → scenarios=14 pass=14 fail=0 / coverage=OK / RC=0
node --test scripts/test-unit-shard-coverage.mjs        → tests 8 / pass 8 / fail 0
FP_PACKS_ROOT=/tmp/definitely-no-packs node --test ...  → tests 37 / pass 7 / fail 16 / skipped 14（红数不增）
biome check server/tide-topology.js server/tide-topology.test.js → No fixes applied / RC=0
```

## 红对照（新分支承重）

`cp` 备份后把编制外分支的下发面扫描改成 `Object.entries({})`：

- 套件新用例 `pass 0 / fail 1`
- 探针 `FAIL R1S2` / `scenarios=14 pass=13 fail=1`

`cp` 还原后 `cmp` → `RESTORED_IDENTICAL`。

## 未做

- 3.2 端到端真机演练：**BLOCKED(needs-environment)**，需活舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` + owner 批准面）。
- 3.3 归档：归主理人。
- 未提交（本轮规则，由 Tide 门结算）。
