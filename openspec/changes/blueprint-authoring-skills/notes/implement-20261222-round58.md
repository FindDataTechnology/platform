# 第五十八轮实施记录（2026-12-22）

- 基线：`46a375184b64523e28f36a2cfe11aa5553fe535d`（分支 `drive/blueprint-authoring-skills`，worktree `paas-tide-pump-wt-drive-blueprint-authoring-skills-wt`）
- 波次：`backlog-1797939660420-rc7ttk`
- 活 pack：`/Users/chengsishi/finddata/fleet-packs`，manifest sha256 `e57562dab337`

## 发现（改前，真实 pack 只读副本）

`tide-proposer-recon`「工具面不超范围」要求 proposer 无浏览器自动化，但判官只按**叶名前缀**扫
（`proposerForbiddenTool`）。把浏览器能力藏在**server 名**里、叶取中性名时，四账一致仍读绿：

```
pack:             mcpServers += { registryName: "playwright-mcp", allowTools: ["snapshot"] }
proposer:         mcpServers += "playwright-mcp"; mcpTools["playwright-mcp"] = ["snapshot"]
injected table:   TIDE_ROLE_TOOLS["tide-proposer"] += "snapshot"

validateTideTopology -> ok=true codes=[]
effectiveMcpTools    -> {"fd-memory":[...三件],"blueprint-author":["blueprint_drafts_list"],"playwright-mcp":["snapshot"]}
```

运行时真的把 `snapshot` 下发给提案岗——这是活通道，不是声明噪声。判据在真实数据上触发不了
（`criterion-must-fire-on-real-data`）。

第二半边（物化面独立可达）：提案岗省略整张 `resources.mcpServers` 时，`mcpTools` 里没有任何键
点得到该 server，但 pack 默认把 `playwright-mcp` 整包物化。此时声明面扫描看不见它，物化面扫描
必须独立判红（错误文本点名 `delivered face server`）。

## 处置

- `server/tide-topology.js`
  - 新增 `proposerForbiddenServer(server)`（复用 `TIDE_PROPOSER_FORBIDDEN_PREFIXES`）；
  - `validateTideTopology` 提案岗块新增 server 面判官：对 `mcpTools` 的 server 键（pack 声明面）
    与 `effectiveMcpTools` 的 server 键（物化面）各扫一次，命中即 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`，
    错误文本点名 `tide-proposer`、server 名与族名。
- `server/tide-topology.test.js`
  - `browser-class tool` 用例新增 detector 断言（`playwright-mcp` / `ego-browser` / `fd-memory` / `websearch`）；
  - 新增中性叶形状：先证 `effectiveMcpTools` 真的物化 `snapshot`，再证判红并点名 server 与族；
  - 绿半边追加「活 pack 的提案岗 `mcpTools` 无浏览器族 server」。
- `openspec/changes/blueprint-authoring-skills/specs/tide-proposer-recon/spec.md`
  - `工具面不超范围` 的 THEN 写清「浏览器族 server 名同样算命中」；
  - 新增 Scenario「浏览器族 server + 中性叶」（可执行反向对照，含物化证明）。
- `openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs`
  - 新增独立 `RECON1c` 块并登记进 `COVERS`；
  - `RECON1` 的活 pack 半边追加 server 名零命中断言。

## 证据

| 命令 | 输出 |
|---|---|
| `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid`，`RC=0` |
| `node --test --test-name-pattern="browser-class tool" server/tide-topology.test.js` | `tests 1 / pass 1 / fail 0` |
| `node --test server/tide-topology.test.js` | `tests 35 / pass 35 / fail 0 / skipped 0`，`RC=0` |
| `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `scenarios=14 pass=14 fail=0`，`coverage=OK`（`10/10 + 4/4`），`RC=0` |
| `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0`，`RC=0` |
| `node --check` ×3 | 通过 |
| `biome check server/tide-topology.js server/tide-topology.test.js` | `Checked 2 files … No fixes applied`，`RC=0` |

红对照（server 分支承重）：两条 `bookServer` 循环改空数组 → 套件 `pass 0 / fail 1`
（`server/tide-topology.test.js:615`）、探针 `FAIL RECON1c` / `scenarios=14 pass=13 fail=1`；
`cp` 还原后 `cmp` → `RESTORED_IDENTICAL`，两条命令回绿。

## 未做

- 3.2 端到端真机演练：BLOCKED(needs-environment)。需要活的舰队运行时（`fleet_draft` /
  `fleet_turns_read` / `propose_action` + owner 批准面），本机 8GB 无在跑舰队会话。
- 3.3 归档：归主理人（合并后、先备份 `openspec/specs`，走 `openspec archive` 通道）。
- 未提交（本轮规则：Tide 门结算；只报告白名单内的文件）。
