# Design: steward-team-memory-wiring

## 现状证据（2026-12-24）

- `packs/facet-steward-team/manifest.json`：五岗 `resources.mcpServers: []`，manifest 无 `memory` 键、无顶层 `mcpServers`。
- `facet/cli/acp-obligations.mjs`：只有带岗位令牌（`YONGYI_TOKEN_<HARNESS>` / `FACET_MEMORY_TOKEN` / `YONGYI_TOKEN_CLAUDE_CODE` / `YONGYI_TOKEN`）的 ACP 会话才会追加 fd-memory(http)+library(stdio) 两条平台义务 MCP；否则 `skipped: no-role-token`。
- `scripts/steward-duty-run.mjs`：`spawnSync facet chat --pack ... --agent ...` 时未注入上述令牌，因此上一轮报告只落本地 JSON。

## 声明形状

pack manifest / seed 顶层追加（与 `packs/memory`、`packs/knowledge`、`packs/tide-guide` 既有形状一致）：

```json
"memory": {
  "store": { "home": "fleet" },
  "read": { "scope": "own+shared", "budget": 1200 },
  "write": { "authority": "private" },
  "process": { "distill": "on", "promote_after": 3, "cold_after_days": 90 }
},
"mcpServers": [
  { "registryName": "fd-memory", "allowTools": ["memory_query","memory_recent","memory_read_page","memory_overview","memory_handoff_list","memory_write_page","memory_handoff_begin"], "form": "cloud" },
  { "registryName": "fd-knowledge", "allowTools": ["search","get","list"], "form": "cloud" }
]
```

五岗 `resources.mcpServers`：steward/planner/strategist/scribe = `["fd-memory","fd-knowledge"]`，scout = `["fd-knowledge"]`。不新增岗位、不改 cadence（全被动）。

## 岗位令牌与 scope

- 文件 `~/.facet/steward-duty/role-tokens.json`（0600，`STEWARD_ROLE_TOKENS_PATH` 覆盖）：
  `{ "pack": "facet-steward-team", "roles": { "planner": { "project": "d/facet-steward-team/planner", "token": "..." } ... } }`
- 令牌铸造沿用 `yongyi token mint --kind deployment --namespace d/facet-steward-team/<agent>`（文档给出命令，不在 change 自动铸真令牌）。
- 解析顺序：`STEWARD_ROLE_TOKEN_<ROLE_UPPER>` env → `FACET_MEMORY_TOKEN`/`YONGYI_TOKEN*`（仅当显式标注非租户共享）→ `role-tokens.json[role].token`；都没有则 `wired:false`。

## recall / record 桥

`lib/steward-memory-bridge.js` 暴露：

- `resolveStewardRoleToken({ role, env, tokenFile, fs }) -> {token, project, source} | null`
- `recallDutyContext({ duty, role, token, memoryUrl, fetchImpl, budget }) -> { memories:[], knowledge:[], skipped:[] }`
  - fd-memory 走 streamable HTTP MCP JSON-RPC `tools/call`：`memory_query`（query=duty + role 历史）与 `memory_recent`（scope=`agent:<role>`）；失败记 skipped，不抛出。
  - 知库走 `fd-knowledge` 的检索入口（HTTP 或 library MCP 可注入 client）；不可用时记 skipped。
- `formatMemoryContext({memories, knowledge}, maxChars)`：有界纯函数，无内容返回空串（不产生空块）。
- `recordDutyReport({ duty, role, token, memoryUrl, fetchImpl, report }) -> { written:boolean, pageId?, skipped? }`
  - 仅当 `report.validated === true && (status === "healthy" || status === "issue")` 才写；调用 `memory_write_page`（scope=`agent:<role>`，title 含 duty/stamp，正文附 reportPath/summary/changes 摘要与 evidence 索引），失败返回 skipped 不抛出。

## 运行器 / round 接线

`runStewardDutyRound` 新增可选 `memory` 依赖（`bridge` 可注入，测试不联网）：

1. 选岗得到 role 后解析令牌；有令牌则 recall 并拼进 prompt 的“已有记忆与知识（轮前检索）”段（放在只读硬约束之后、输出契约之前）。
2. ACP 会话 env 注入：`YONGYI_TOKEN_<HARNESS_UPPER>`、`FACET_MEMORY_TOKEN`（与所选 harness 匹配的令牌名），并透传 `PLATFORM_DATA_DIR` 等库环境，保证 `acp-obligations` 能挂 fd-memory+library。
3. 报告落盘后、返回前 record 永忆页；报告 JSON 增加 `memory: { wired, role, project?, recalled:{memories,knowledge,skipped}, written, skipped? }`（schema `steward-duty-report/1` 向后兼容：新增可选字段，不删旧字段）。
4. `--no-memory` → 跳过 1~3，报告 `memory:{wired:false,reason:"disabled-by-flag"}`。

## 失败语义

- 令牌缺失、服务不可达、MCP 返回错误：全部降级为 `skipped` 并留痕，round 的 status/退出码仍由原契约判词决定。
- 轮前无记忆不伪造空记忆块；轮后写失败不改判词；`unknown` 永不写入永忆。