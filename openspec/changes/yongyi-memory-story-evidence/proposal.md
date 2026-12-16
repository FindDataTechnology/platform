---
stories: [us-ym-cross-session, us-ym-handoff]
---

# Proposal: yongyi-memory-story-evidence — 永忆 2 条 ready 故事的真调用证据闭环

## Why

yongyi-memory 蓝图 10 条故事，2 条 ready（新会话接回上次结论 / 会话收尾留结构化
交接）的验收对象是**活着的服务**（本地 49375 与云端 memory.finddatatech.cloud
均实测 401=鉴权门在），且本仓的 agent 会话里 mcp__fd-memory__* 工具可直接真调。
2026-12-16 实测取证：memory_query("stale-index") 真召回本会话写的 L1 笔记
（default/notes/f045b9a7.md，含来源路径与层），中文查询返回 0——召回语言偏置
是**已发现的真实质量缺口**，本 change 把它变成判据（负例锚）。

## What Changes

- links.changes: us-ym-cross-session / us-ym-handoff → 本 change；
- acceptance.yaml 4 场景：
  - cross-session: 召回带来源与层（L1 note 路径可见）——用 fd-memory 的
    真实 MCP 探针（curl 匿名 401 + 授权 JSON-RPC 必验，无 token 时判 unknown
    不冒充 pass）；
  - handoff: handoff_begin/accept 工具在册 + 交接含四字段（工具 schema 断言）。
- 判据脚本 scripts/test-yongyi-stories.mjs：对 market-catalog 的 fd-memory
  条目与服务 401 门断言；授权面不可得时**诚实 unknown**（退出 2），不伪造 pass。

## 不做

- 不修召回语言偏置本身（那是 fd-memory 仓的 FTS 分词问题，另立 change）；
- 其余 8 条 draft 不动。
