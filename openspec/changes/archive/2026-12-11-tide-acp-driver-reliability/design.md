# Design

## Context

三个实锤（记忆+代码取证）：
1. 4s/10次注销：MCP client 侧硬编码预算，冷启动并发时必踩
2. 卡死无兜底：`acp-drive.mjs` 用 `bash -lc` 丢 PATH、无 heartbeat、卡死不自愈
3. resume 绑 cwd：ACP adapter 只在同 cwd 下找 transcript，换目录即失联

## Goals / Non-Goals

**Goals**
- 启动超时/失败阈值可配，不注销工具
- 卡死分级兜底自愈
- resume 解耦 cwd（全局索引）
- 技能补豆包 flag 提示（调豆包不要传 --expect-json）

**Non-Goals**
- 不改 ACP 协议本身（JSON-RPC over stdio）
- 不改豆包/claude 等 ACP server 行为（只改驱动侧）

## Decisions

**D1：env 可配 + 退避重试不注销。** `ACP_STARTUP_TIMEOUT_MS=30000` `ACP_MAX_STARTUP_FAILURES=3`，失败标记 degraded、保留工具、指数退避重试。避免冷启动并发时的误杀。

**D2：heartbeat + 双级 kill + 显式 PATH。** 子进程每 10s heartbeat，30s 无响应 SIGTERM，再 10s SIGKILL，重启 worker。显式继承 PATH（`env: {...process.env, PATH: process.env.PATH}`），彻底杜绝 `bash -lc` 丢 PATH。

**D3：全局 transcript 索引。** `~/.facet/acp-transcripts.json` 记录 `sessionId → {cwd, jsonlPath, at}`，ACP adapter resume 先查索引再落 cwd，彻底解耦。配合 `tide-chat-session-continuity` 的 runCwd 落位，跨目录 resume 闭环。

**D4：技能补豆包 flag 提示。** 技能明确标注「调豆包不要传 --expect-json（那是豆包原生 flag，facet 不认）」。

## Risks / Trade-offs

- [全局索引文件并发写] → 单进程单线程写（JS 单线程），读多写少，直接 `writeFileSync` 幂等即可
- [重启 worker 改变 sessionId] → 旧 sessionId 标记废弃，新 sessionId 写索引，`tide ask` 读任务记录的 sessionId 会失效 → 需在任务记录上也更新 sessionId（pair-repair 逻辑复用）
- [心跳增加 stdout 噪音] → heartbeat 用单行 JSON `{type:"heartbeat"}`，上层解析忽略

## Migration Plan

1. `acp-drive.mjs`：PATH 显式、heartbeat、双级 kill、重启逻辑
2. `facet/cli/facet.js` ACP adapter：env 可配超时/失败、degraded 标记、retry、全局索引 resume
3. `~/.facet/acp-transcripts.json` 索引读写
4. 技能：facet-chat / tide-dispatch 补参数与豆包 flag 提示
5. 收口：validate → archive

## Open Questions

无。