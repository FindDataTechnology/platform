# 全 cell「声明 vs 实际挂载」量面（2026-12-08 17:0x CST，只读）

片 `platform:sha-743d34c`。方法沿用已定死的读面：**先认 cell 端口，再走 loopback 桥身份**；
`3100` 是 `node gateway/index.js`，不是 app。路径必须是 `/api/debug/tool-registry`（连字符）——
驼峰 `/api/debug/toolRegistry` 不在 `INTERNAL_BRIDGES` 的 match 表里（`/app/server/auth.js:252-256`），
即使来自 loopback 也回 `{"error":"Authentication required"}`。

## 1. 结论

**受影响的 cell 数：4/4（本次能读到 registry 的每一个 app 实例都有缺口）。**
三台真 cell（`platform` pod pid 60/68/92）全部 `PLATFORM_MCP_HOTSWAP=0`，即全部走「无热插、全量压 boot」路径。

- 缺口最大（绝对数）：`1da519` 缺 20、`3fdc` 缺 17、`demo` 缺 4（但它声明只有 4，等于 0 挂载）。
- 缺口最大（比例）：`demo` 100% > `3fdc` 63% > `1da519` 50% > `2b043` 25%。
- 包声明必需的 5 个 server 里：`3fdc` 缺 4 个（`fd-commitment-registry` / `capability-catalog` /
  `fd-find-data-business-mcp` / `fd-legal-search-mcp`），`1da519` 缺 2 个（后两个），
  `wire-build-mcp` **在所有 cell 的 patch 里都没有出现过**——这是另一种缺口：包声明了但从未写进 patch。

## 2. 表

| cell | app 实例 | HOTSWAP | wake（declared / unreachable / timeout / budget / tiered / deferred） | 已挂 server | total tools | 缺口 | 缺的是哪些 |
|---|---|---|---|---|---|---|---|
| `1da519d4c1c0bf89` | pid 60 / :33691 | **0** | 40 / 1 / 0 / 1500 / 0 / 0 | 20 | 215 | **20** | fd-erp-ledger-mcp, library, trade, board-read, chatwoot, facet-ops-mcp, fd-cn-report, fd-daas-mcp, fd-find-data-business-mcp, fd-info, fd-legal-search-mcp, fd-open-data-mcp, fd-sentiment, fd-text-core, flow, handoff, input-request, notify, steward, zhiyu-manager |
| `3fdc7b8e8ac03b68` | pid 92 / :46201 | **0** | 27 / 0 / 0 / 1500 / 0 / 0 | 10 | 144 | **17** | actions, bench-proposal, blueprint-author, board-read, capability-catalog, **fd-commitment-registry**, fd-find-data-business-mcp, fd-legal-search-mcp, flow, handoff, notify, pack-author, persona-evolution, skill-evolution, steward, websearch, zhiyu-manager |
| `2b043ce050ca134c` | pid 68 / :46873 | **0** | 12 / 0 / 0 / 1500 / 0 / 0 | 9 | 107 | **3** | fd-erp-ledger-mcp, actions, bench-proposal |
| `demo`（`platform-demo` pod） | pid 19 / :3000 | **unset** | 无 wake 行（该 app 是 `scripts/start.js` 起的 local-services，不算 wake 指标） | 0 | 35 | **4**（4/4） | actions, fleet-architect, input-request, playwright |

`PLATFORM_MCP_HOTSWAP` 实证（`/proc/<pid>/environ`，见 `cm15-allcells-env-hotswap-2026-12-08.txt`）：
platform pod 的 gateway(pid 7) 与三个 cell(60/68/92) **全为 `0`**；`platform-demo` 与两个
`agent-runner-*` pod **没有这个键**（unset ⇒ 走 tiering/hot-swap 路径，与 platform 的 0 是两种姿态）。
两个 agent-runner pod 不是 cell app（`:3000` 无 `/api/debug/tool-registry`，连接被拒），不计入表。

补充观察：`1da519` 的 wake 里 `mcp_unreachable=1`（它是唯一非 0 的），且它的 registry 现读数 20 个 server
比 `3fdc`(10)/`2b043`(9) 都多——同一个 pod、同一套 patch 机制，缺口大小随「声明多少条」几乎线性放大，
这与「全量压 boot 就绪窗口」的模型一致，与「某一条 server 参数不对」的模型不一致。

## 3. 一条必须纠正的口径（重要，影响 harness lane 的修复方向）

上一轮我说 `unregistered_mcp` 打 27 是「声明名带 `-mcp` 后缀、注册表键不带」造成的噪声。**这条是错的**，
本轮四个 cell 的读数直接否掉了它：

- 三个 cell 的 `unregistered_mcp` 恰好等于**声明全量**：12/12、27/27、40/40 —— 一个不漏，全中。
- 而同时已经挂上的 server 名，和声明名**逐字相同**：`fleet`、`fleet-architect`、`library`、`cron`、
  `trade`、`delegation`、`input-request`、`playwright`、`fd-memory`、`fd-erp-ledger-mcp`。
  这 10 个既在 27 条声明里，也在 `3fdc` 的 byServer 里，却被判成 unregistered。

⇒ 原因不是命名，是**读取时机**：`server.js:2001-2008` 在 wake 那一刻调 `ctx.dshBridge.toolRegistry()`，
此时子进程的 `byServer` 还是空对象（`spawn+handshake=12890ms` 刚结束，MCP 尚未注册工具），
`Object.keys({})` = `[]`，于是每一条声明都被判"未注册"。

所以「名字归一化后再计数」**修不好它**，归一化之后仍然是 40/40。
正确的修法是把"读不到"和"没有"分开：

1. `byServer` 为空（或 RPC 失败）时，记 `known:false` / `unknown`，**不要**退化成"全部 missing"；
2. 比对时机后移到 roster 可读之后——`server.js:1621-1633` 已经有一个后置重读
   `[wake] unregistered_after_tier=`（走 `full.entries` + 重启后的 `toolRegistry()`），
   那条才是可用的样本；wake 内联的那次应当降级为"不计"。

建议把这条转给 harness lane 前先对齐，否则它会按错误的方向改。

## 4. 给第四片排优先级的建议

1. **`3fdc` 最高**：唯一装了承诺市场需求方包的 cell，包必需 4/5 缺失，且 1.5 就卡在它上面。
2. **`1da519` 次高**：缺口绝对值最大（20）、`unreachable=1` 唯一非零、且代际持锁另案也在它身上（4 个世代）。
3. **`demo` 第三**：它声明只有 4 条却 0 挂载，且 `HOTSWAP` unset（走 tiering），
   是验证「deferred 挂载」修法在**非 0 姿态**下是否生效的唯一现成样本。
4. `2b043` 缺口最小，可作为「修完之后应归零」的对照组。

## 5. 证据件

- `cm15-allcells-wake-2026-12-08.txt`（三 cell wake 原文，含 `unregistered_mcp` 列表）
- `cm15-allcells-registry-{1da519…,2b043…,3fdc…,demo}.json`（`/api/debug/tool-registry` 原始响应；四份 `connectState` 均为 `{}`，符合 `fix-roster-connectstate-producer` 的定性）
- `cm15-allcells-env-hotswap-2026-12-08.txt`（逐进程 env 实证）

## 6. 读面备注（避免下次再踩）

- 端口：`/proc/<pid>/environ` 的 `PORT` + `CELL_ID`，不要用 `ps`（镜像里没有 `ps`）。
- 路径：`/api/debug/tool-registry`（连字符）。驼峰写法 401，且**不是**权限问题。
- 头：不带任何 `x-forwarded-*`；带了会被 `isInternalChild` 判成非内部（`auth.js:212-213`）。
- 计数口径：`servers` 含 `(builtin)`，算 MCP 数时要减 1。