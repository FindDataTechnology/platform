---
story: none
story_exempt_reason: 纯可观测性/运维工具：会话收尾总结采样 + 业务迭代指标日桶 + 定时报告，不改产品用户面行为
---

# Proposal: add-tide-retro-observability

## Why

用户 2026-12-22：「希望能有一个机制，观测会话的最后总结，并且定时的查看对应的业务完成指标率、返工率等，有助于业务持续迭代的数据，需要持续搜集，并且让系统持续迭代」。

现状：`task.settled.evidenceRef.text` 已经保存了每张卡的会话最后总结，但没人持续读它；`tide metrics` 只有既有 13 个指标（done_cards/timeout/forced_redo 等），没有「业务完成率/一次通过率/返工率/gate 通过率」这类按日累积的迭代读数，也没有季度对比与自动建议。

## What Changes

1. `lib/tide-retro.js`（纯函数）：收尾总结分类 `classifyClosing`、阻塞原因归一化 `blockReasonKey`、业务指标聚合 `aggregateBusiness`、环比 `compareWithPrevious`、迭代建议 `suggestionsFrom`、Markdown 报告 `renderRetroReport`。
2. `scripts/tide-retro.mjs`：`run|collect|snapshot|report` 四命令；写两张只增不改新表
   - `tide_session_closings(task_id, settled_at, change_id, wave_id, kind, reason, tags, digest, summary)`
   - `tide_retro_snapshots(bucket PK, taken_at, schema, payload)`
   `run` 一次完成：采集新 settle 的收尾总结（幂等，批量多行 INSERT）→ 写当日业务指标快照 → 渲染 markdown（含本期 vs 上期、近期收尾摘录、按数据派生的迭代建议）。
3. `scripts/test-tide-retro.mjs`：5 个测试（纯函数 + 临时 SQLite 端到端）。
4. 定时器：`~/Library/LaunchAgents/cloud.finddata.tide-retro.plist`（每小时，`StartInterval=3600`，`run --out ~/.facet/tide-retro-report.md`，走 15432 tide 库）。

## 不在本 change

- 不动 `lib/eval-baseline.js` 的 13 个既有指标口径与 `tide_metric_snapshots` 表。
- 不改 tide drive/pump 主循环。
