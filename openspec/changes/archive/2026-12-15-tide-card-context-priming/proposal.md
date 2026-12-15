---
stories: [us-tide-cards-carry-prior-knowledge]
---

## Stories

- us-tide-cards-carry-prior-knowledge

# Proposal: tide-card-context-priming

## Why（用户 2026-12-15 指示）

用户原话：「前置事项的内容应该是和fd-memory和文档库之类的机制问题」。

现状：卡的 prompt 只由 proposal/tasks 的几十行构成——lane 从零冷启动，同一类教训
（判据锚点、环境变量、绝对路径）当晚在不同 lane 重犯 7 次，每次都是「发现→踩坑」
而不是「检索→知道」。而工作区已有权威事实树：`facts/`（970 个 markdown，含
memory/ 全量迁入；`rg` 全文检索就是官方召回方式）与 `docs/`（runbooks、adr、
各包 README/CONTEXT.md）。数据在，从未进过卡的 prompt。

lane 慢于人的结构性原因之一即是此：人脑带着全部先验，lane 每次从零。

## What Changes

1. `lib/context-priming.js` 纯函数 `primeContext({changeId, files, acceptance, libraries})`：
   从事实树与文档库检索相关条目（文件名/slug 匹配优先、正文命中次之；≤N 条、
   每条带来源路径），产出 prompt 前缀块。
2. runner 构造卡 prompt 时调用（开关 `TIDE_CONTEXT_PRIMING=0` 字节等价回滚）；
   库缺位时日志具名 `context_primer_library_missing` 不阻断。
3. 检索面只读；不写入事实树。

## 判据

见蓝图 us-tide-cards-carry-prior-knowledge A1/A2/A3。

## Out of Scope

- 不做 embedding/索引（facts/README 明文：数 MB 语料 rg 足够）；
- 不改 fd-memory MCP 自身；
- 不做跨设备同步（facts/ 的 devices 同步是 collab-dev-workspace 的事）。
