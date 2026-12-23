# 实施记录 · 第六十五轮 · 2026-12-23

- 基线：`155b2612e3`（worktree HEAD == 基线；`git status --short` 另有 `.facet-acp-sessions.json`，非本簇改动）
- 分支：`drive/blueprint-authoring-skills`
- pack：`../fleet-packs` HEAD `f7d0b81`，`tide-coding-roles/manifest.json` sha256 前 12 位 `e57562dab337`

## 本轮结论

接续上一轮遗留的未提交改动并完成 2.37：提案岗两条 post-level 禁令（浏览器族 /
registry-search）此前只在角色循环末尾判，而「缺整张 `resources.mcpTools`」的分支先
`fail(TIDE_ROLE_MCP_TOOLS_REQUIRED)` 再 `continue` —— 缺省形状上两条禁令触发不了。

## 缺口（上一轮实测，记录在 2.37）

活 pack 副本上，提案岗保留 `playwright-mcp`（叶 `snapshot`）或 `brave-search`（叶
`web_search`）于 `mcpServers`、只删 `mcpTools`：

- `effectiveMcpTools` 真的下发该叶（活通道）；
- `validateTideTopology` 只报 `TIDE_ROLE_MCP_TOOLS_REQUIRED`，`FORBIDDEN` 零行。

`criterion-must-fire-on-real-data`：判据在真实形状上触发不了。

## 修法

- `server/tide-topology.js`：在缺 `mcpTools` 分支、`continue` 之前，对 `tide-proposer`
  调同一 `proposerFaceViolations()`（与循环末尾同源，不分叉语义）。
- `server/tide-topology.test.js`：新增
  `red: the proposer's post-level bans survive an omitted mcpTools narrowing`
  （浏览器 + 搜索两半，各先证 `effectiveMcpTools` 真下发、再证判红，活 pack 绿半边）。
- `specs/tide-proposer-recon/spec.md`：RECON1c 的 Scenario 补「第三半：只省略
  `resources.mcpTools`」。
- `notes/probe-scenarios.mjs`：`RECON1c` 加同形状（omit `mcpTools`，保留浏览器 server）。

## 验证（全部真跑，活 pack `f7d0b81` / sha256 `e57562dab337`）

```
openspec validate blueprint-authoring-skills --strict       → Change 'blueprint-authoring-skills' is valid / RC=0
node --test server/tide-topology.test.js                    → tests 41 / pass 41 / fail 0 / skipped 0 / RC=0
  └ 新用例 --test-name-pattern="omitted mcpTools narrowing" → tests 1 / pass 1 / fail 0
node openspec/changes/.../notes/probe-scenarios.mjs         → scenarios=15 pass=15 fail=0
                                                              blueprint-authoring-skills=11/11 + tide-proposer-recon=4/4
                                                              coverage=OK / RC=0
node --test scripts/test-unit-shard-coverage.mjs            → tests 8 / pass 8 / fail 0 / RC=0
FP_PACKS_ROOT=/tmp/definitely-no-packs node --test ...      → tests 41 / pass 7 / fail 16 / skipped 18（红数仍 16）
node --check（三文件） + biome check（两文件）               → CHECK_OK / No fixes applied / RC=0
```

活 pack 只读复读：`validateTideTopology(活 pack)` → `ok=true errors=0`；manifest sha256 仍
`e57562dab337`。

探针 omitted 形状输出：

```
[RECON1c] omitted narrowing, kept browser server: ok=false codes=["TIDE_ROLE_MCP_TOOLS_REQUIRED","TIDE_ROLE_MCP_TOOLS_FORBIDDEN"] (want false)
```

## 红对照（新分支承重）

`cp` 备份后把缺省分支内新增的 `if (role === "tide-proposer") {` 改成 `if (false) {`
（`git diff --numstat` → `1 1`）：

- 套件新用例 `tests 1 / pass 0 / fail 1`
- 上一轮探针同变异 `FAIL RECON1c` / `scenarios=15 pass=14 fail=1` / `RC=1`

`cp` 还原后 `cmp` → `RESTORED_IDENTICAL`，聚焦命令回 `pass 1`。

## 边界说明

- 不改错误码、不改 `effectiveMcpTools` 的运行时语义（缺省仍按整份 allowlist 生效），
  只把「生效了什么」交给同一条禁令判官判。
- 3.2 端到端真机演练仍 `BLOCKED(needs-environment)`（需活舰队运行时），不勾；
  3.3 归档归主理人。
- 未提交（本轮规则，由 Tide 门结算）。
