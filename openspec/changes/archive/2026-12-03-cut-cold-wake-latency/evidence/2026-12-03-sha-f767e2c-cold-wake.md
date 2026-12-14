# 9.3 prod ego 验收 — 2026-12-03, 镜像 `sha-f767e2c`

镜像 `ccr.ccs.tencentyun.com/law-bench/platform:sha-f767e2c`（含 `977e8ce88` persona-skills 分段与 `45eb9f7ce` MCP tiering 解耦）。冷态由 `kubectl --context cheap -n fd-prod rollout restart deploy/platform` 制造。公开 `https://platform.finddatatech.cloud/healthz` = 200。

两次冷启（pod `platform-6765cd6974-thln7`、`platform-b7c79b549-7z7k2`，均 3/3 Ready）。身份 aloadtree@gmail.com，真实 ego 登录态，`/api/auth/me` 返回 `groups` 含 `platform-admin`。

aloadtree cell `1da519d4c1c0bf89` 原始唤醒行：

```
[wake] total=38617ms profile=21153ms spawn+handshake=17465ms mcp_ready_ms=17465ms mcp_declared=40 mcp_unreachable=19 mcp_timeout_count=0 mcp_budget_ms=1500 tiered=1 deferred=33
[wake] total=36389ms profile=19853ms spawn+handshake=16536ms mcp_ready_ms=16536ms mcp_declared=40 mcp_unreachable=1 mcp_timeout_count=0 mcp_budget_ms=1500 tiered=1 deferred=33
```

`[wake-sub]`（第二样本 / 第一样本）：

| 段 | 第二 | 第一 |
|---|---|---|
| llm-profile | 23ms | 31ms |
| credentials-store | 6ms | 8ms |
| llm-guard | 5010ms | 5041ms |
| boot-workspace | 4717ms | 4928ms |
| mcp-compose | 443ms | 484ms |
| satellite-host | 311ms | 333ms |
| mcp-write | 217ms | 279ms |
| skills-materialize | 207ms | 334ms |
| skills-patch | 93ms | 100ms |
| **persona-skills** | **779ms** | **579ms** |
| presets-patch | 164ms | 128ms |
| permissions-patch | 2ms | 3ms |

ready 后异步 `mcp-tier-restart 13821ms`（deferred 33 个补挂，不计入 total）。

`/api/monitoring/health` 的 `wake` 块与 `[wake]` 逐字段一致：

```
totalMs=36389 profileMs=19853 spawnHandshakeMs=16536 mcpReadyMs=16536
mcpDeclared=40 mcpUnreachable=1 mcpTimeoutCount=0 mcpBudgetMs=1500
tiered=true deferred=33 firstTokenMs=null
```

## 三条判据

1. **冷态首句即时反馈 ✓** — 全新冷 pod 上真实发送后 **253ms** 同时出现用户气泡与「正在唤醒工作区/工作区准备中」状态条。
2. **`[wake]` 分段可读 ✓** — 行内含 total/profile/spawn+handshake/mcp_ready_ms/mcp_declared/mcp_unreachable/mcp_timeout_count/mcp_budget_ms/tiered/deferred；`[wake-sub]` 覆盖全部 named 阶段，`persona-skills` 已单列；健康面同值。
3. **`mcp_timeout_count` 真实 ✓** — `0` 由 `dsh-bridge` 在握手窗口解析子进程 stderr 的 `mcp-client(<name>)` 失败行得到（`lib/wake-metrics.js::parseStartupTimeoutLine`），与 `mcp_unreachable` 的 preflight 探活是不同来源。

## 对比与剩余

- 今日 total：**36.4–38.6s**（此前 `sha-606675b` 为 42.4s）。
- 提案 aspiration：**~21s**（不在 9.3 三条判据内；9.3 按自身判据关账）。
- 最大剩余项：`spawn+handshake` **16.5–17.5s**（23 个核心 server 的 initialize 握手约 16.3s，`mcp_budget_ms=1500`/server）。
- 次项：profile 内 `llm-profile` 之前约 **12.6s 无分段静默窗口**（cell 进程起到首个 named 段之间）。
- 另有 ready 后 deferred 补挂 `mcp-tier-restart` 13.8s（不计入 total，但决定全部工具何时可用）。
