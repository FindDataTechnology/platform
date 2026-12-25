# 实施记录 · 第六十六轮 · 2026-12-23

- 基线：`1a6ee44837`（worktree HEAD == 基线）
- 分支：`drive/blueprint-authoring-skills`
- pack：`../fleet-packs` HEAD `f7d0b81`，`tide-coding-roles/manifest.json` sha256 前 12 位 `e57562dab337`

## 本轮结论

补掉 R2 的最后一类声明形状：`blueprint-author` 自身未 pin（`fullSurface: true` 或无
`allowTools`）。交付提交 `bde58b8b82` 新增的
`red: an unpinned blueprint-author entry (fullSurface or no allowTools) is the same face`
在 HEAD 上本来真实红：`server/tide-topology.js` 没有 `unpinned` 判官，`fullSurface` 形状
只报 `TIDE_ROLE_MCP_TOOLS_REQUIRED`（说提案岗缺 duty 工具），服务器层 `FORBIDDEN` 零行。

## 缺口实测（改前，活 pack 只读克隆）

| 形状 | `effectiveMcpTools` | validator |
|---|---|---|
| `blueprint-author` 改 `fullSurface` / 删 `allowTools`，提案岗不保留该 server | 无蓝图叶 | `ok=false codes=["TIDE_ROLE_MCP_TOOLS_REQUIRED"]`，`FORBIDDEN` 零行 |
| 同一未 pin 条目，提案岗收窄到 `["blueprint_drafts_list","blueprint_save","memory_query"]` | 三叶全部下发 | 写面与中性叶都没有判词 |

## 修法

- `server/tide-topology.js`：
  - home server 层扫描遇到非数组 `allowTools`（未 pin）时判 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`
    并点名 `unpinned`，随后 `continue`（不按叶重复记账）。
  - 角色层 home server 分支补「中性叶」半边：`blueprintFaceViolation()` 只认 `blueprint_`
    前缀，因此未 pin 条目下提案岗收窄到 `memory_query` 时按等值另判 `FORBIDDEN`。
- `specs/blueprint-authoring-skills/spec.md`：R2 新增 Scenario「home server 未 pin（整面声明）
  同样判红」，含无角色引用、被覆盖条目、写面与中性叶各自可达三面。
- `notes/probe-scenarios.mjs`：新增 `R2S6` 并登记 `COVERS`；内部对角色层中性叶再加一条
  自证形状（`["blueprint_drafts_list","memory_query"]`），保证那条分支不是被服务器层兜住。
- `tasks.md`：新增 2.38，含改前 / 改后 / 红对照 / strict 证据。

## 验证（全部真跑）

```
openspec validate blueprint-authoring-skills --strict                        → valid / RC=0
node --test server/tide-topology.test.js                                     → tests 47 / pass 47 / fail 0 / skipped 0 / RC=0
node --test --test-name-pattern="unpinned blueprint-author" server/tide-topology.test.js → tests 1 / pass 1 / fail 0
node openspec/changes/.../notes/probe-scenarios.mjs                          → scenarios=16 pass=16 fail=0
                                                                               blueprint-authoring-skills=12/12 + tide-proposer-recon=4/4
                                                                               coverage=OK / RC=0
node --test scripts/test-unit-shard-coverage.mjs                             → tests 8 / pass 8 / fail 0 / RC=0
FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js → tests 47 / pass 9 / fail 16 / skipped 22（红数 16 不增）
node --check（tide-topology.js / probe-scenarios.mjs）                        → CHECK_OK
node_modules/.bin/biome check server/tide-topology.js server/tide-topology.test.js → Checked 2 files … No fixes applied / RC=0
```

## 红对照（新分支承重）

- 服务器层：`cp` 备份后把 `if (!Array.isArray(entry.allowTools)) {` 改 `if (false) {`
  → 聚焦套件 `pass 0 / fail 1`（`fullSurface: no server-layer FORBIDDEN naming the unpinned
  home entry`）、探针 `FAIL R2S6` / `scenarios=16 pass=15 fail=1` / `RC=1`。
- 角色层中性叶：把 `} else if (tool !== TIDE_BLUEPRINT_LEAF) {` 改 `} else if (false) {`
  → 聚焦 `unpinned blueprint-author` 用例 `tests 1 / pass 0 / fail 1`
  （`fullSurface: the neutral leaf was not booked FORBIDDEN`，`server/tide-topology.test.js:1458`），
  探针 `FAIL R2S6` / `scenarios=16 pass=15 fail=1` / `RC=1`；证明该分支不是装饰。
- 两次 `cp` 还原后 `cmp` → `RESTORED_IDENTICAL`。

## 边界说明

- 不新增错误码，不改 `effectiveMcpTools` 运行时语义；只把「未 pin = 整面声明」交给同一条
  `TIDE_ROLE_MCP_TOOLS_FORBIDDEN` 判官判。
- 3.2 仍 `BLOCKED(needs-environment)`（需活舰队运行时），3.3 归主理人，均不勾。
- 未提交（本轮规则，由 Tide 门结算）。
