# 实施记录 · 第六十三轮 · 2026-12-23

- 基线：`b9c734fa50`（worktree HEAD == 基线；`git status --short` 另见 `.facet-acp-sessions.json`，非本簇改动）
- 分支：`drive/blueprint-authoring-skills`
- pack：`../fleet-packs` HEAD `f7d0b81`，`tide-coding-roles/manifest.json` sha256 前 12 位 `e57562dab337`

## 本轮结论

补掉 2.35：非提案岗**缺整张 `resources.mcpTools`**（且往往连 `resources.mcpServers` 一起缺）时，
蓝图叶真的从 `effectiveMcpTools` 下发，而 `validateTideTopology` 只报「缺声明」，不判「获得了什么」。

## 缺口实测（改前，真实 pack 只读副本）

| 形状 | `effectiveMcpTools` | validator |
|---|---|---|
| `tide-reviewer` 删 `mcpTools` + 删 `mcpServers` | `blueprint-author: ["blueprint_drafts_list"]`（加上 `fd-memory` 整包 5 件） | `ok=false codes=["TIDE_ROLE_MCP_TOOLS_REQUIRED"]`，`FORBIDDEN` 零行 |
| `tide-reviewer` 删 `mcpTools`、`mcpServers=["fd-memory","blueprint-author"]` | 同上下发该叶 | 同上，只有 REQUIRED |

原因：角色循环在 `mcpTools` 缺失时先 `fail(REQUIRED)` 再 `continue`，排他判官（只读角色声明）
在「声明不存在」的形状上不可达；`effectiveMcpTools`（`lib/pack-manifest.js:877`）对缺 `mcpTools`
的语义是「该 server 整份 allowlist 生效」，对缺 `mcpServers` 是「整包生效」。

## 修法

- `server/tide-topology.js`：把「下发面有哪些蓝图叶」提成 `deliveredBlueprintRows()`；
  编制外分支改读它（行为不变），编制内「缺整张 `mcpTools`」分支在 REQUIRED 之外对 **非提案岗**
  另判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`，点名角色 / server / 叶，然后 `continue`。
  提案岗本体保持原判（它缺的是自己的 duty face，REQUIRED 已点名；排他规则不是给 owner 用的）。
- `specs/blueprint-authoring-skills/spec.md`：R1 新增 Scenario「省略 mcpTools 收窄同样按生效面判红」
  （两个形状：两张清单都缺 / 只缺收窄但保留 keep-set）。
- `notes/probe-scenarios.mjs`：新增 `R1S3b` 块并登记 `COVERS`；R1S2 第四控制保留为同一形状的旁证。
- `design.md`：新增 D11（判据对缺省面成立的理由）；Context 的套件条数按实测改 39 条。

## 验证（全部真跑）

```
openspec validate blueprint-authoring-skills --strict      → Change 'blueprint-authoring-skills' is valid / RC=0
node --test server/tide-topology.test.js                   → tests 39 / pass 39 / fail 0 / skipped 0 / RC=0
  └ 新用例 --test-name-pattern="no mcpTools narrowing"     → tests 1 / pass 1 / fail 0
node openspec/.../notes/probe-scenarios.mjs                → scenarios=15 pass=15 fail=0
                                                             blueprint-authoring-skills=11/11 + tide-proposer-recon=4/4
                                                             coverage=OK / RC=0
node --test scripts/test-unit-shard-coverage.mjs           → tests 8 / pass 8 / fail 0 / RC=0
FP_PACKS_ROOT=/tmp/definitely-no-packs node --test ...     → tests 39 / pass 7 / fail 16 / skipped 16（红数仍 16，只多一条 skip）
node --check（三文件） + biome check（两文件）              → CHECK_OK / No fixes applied / RC=0
```

活 pack 只读复读：`validateTideTopology(活 pack)` → `ok=true errors=0`；manifest sha256 仍 `e57562dab337`。

## 红对照（新分支承重，`criterion-must-fire-on-real-data`）

`cp` 备份后把新分支 `if (role !== "tide-proposer") {` 改 `if (role !== "tide-proposer" && false) {`
（`git diff --numstat` → `1 1` 之外无其它改动）：

- 套件新用例 `tests 1 / pass 0 / fail 1`，`actual` = 只剩
  `TIDE_ROLE_MCP_TOOLS_REQUIRED | role 'tide-reviewer' must declare resources.mcpTools by evidence duty`
- 探针 `FAIL R1S3b`，`scenarios=15 pass=13 fail=2`（另一条是 R1S2 的同形状第四控制）

`cp` 还原后 `cmp` → `RESTORED_IDENTICAL`，两条命令回 `39/39` 与 `15/15 + coverage=OK`。

## 边界说明

- 同一形状的「提案岗自己缺 `mcpTools`」不判 FORBIDDEN：owner 缺的是自己的 duty face（REQUIRED 已点名），
  且无他人从它继承该叶。实测该形状 `codes=["TIDE_ROLE_MCP_TOOLS_REQUIRED"]`。
- 编制外角色（不在 `TIDE_PERMISSION_ROLES`）的同一形状已由 2.32 的分支覆盖，本轮把两处读同一个
  `deliveredBlueprintRows()`，没有新增第二份语义。
- 3.2 端到端真机演练仍 `BLOCKED(needs-environment)`（需活舰队运行时），不勾；3.3 归档归主理人。
