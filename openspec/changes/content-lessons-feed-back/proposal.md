---
stories: [S-cp-lessons-feed-back]
---

# content-lessons-feed-back — 每轮复盘写回下一轮可读的 lessons；无表现数据就如实标缺失，不估算

## Stories

- `S-cp-lessons-feed-back` — 每轮表现写回 lessons 供下一轮选题使用：一轮内容已完成分发并有回执时，lessons 条目可被下一轮选题读取且每条带平台与作品标识；平台侧没有任何表现数据时如实标注数据缺失，不得以估计值代替（`product-blueprints/content-production.yaml`）

## 为什么

真实复盘（`tide-video-preproduction/output/content/DIST-OPS/03-复盘与迭代清单.md`）写明：「能复盘的只有状态与合规，不能复盘表现：首日数据基本未采集（只有 3 篇小红书图文和 1 条 EP02 小红书合规版的即时浏览数），暂无基线、无对照，不能得出『哪条标题/封面/平台更好』的结论」。复盘结论停在文档里，没有一份结构化的 lessons 供下一轮选题读取；更没有机制阻止有人拿估计值补空。

## 做什么

1. **回执抽取**：`collectWaveReceipts(statusJson)` 从 `wave-*-status.json` 的 `published[]` 抽出带作品标识（`bvid` / `workId` / `url` / `noteId`）的回执；缺平台或作品标识的进 `skipped`（不伪装成 lesson）。
2. **复盘产出**：`deriveLessons({round, receipts, metrics})` —— 每条回执产出一条 `content-lessons/1` lesson（`round/platform/work_id/title/usable_for_next_round/insight`）：
   - 平台侧有实测数据 → `metrics_status="observed"`，`metrics` 原样记录实测值（views/likes/comments/shares/saves/followers）；
   - 没有任何表现数据 → `metrics_status="data_missing"`，`metrics=null`，`insight` 写明「平台侧没有任何表现数据：如实标注数据缺失，不以估计值代替」。
3. **结构校验**：`validateLessons` —— 每条 lesson 必带 `round/platform/work_id/metrics_status`；`data_missing` 的 `metrics` 必须为 `null` 且 `insight` 必须写明缺失/不以估计值代替；`observed` 必须有非空实测 `metrics`；违者 `LESSONS_INVALID`。
4. **下一轮可读**：`readLessonsForNextRound(lessons)` 返回带平台与作品标识的条目视图。
5. **CLI**：`scripts/build-content-lessons.mjs --round <轮次> [--wave <wave-*-status.json>]... [--receipts <receipts.json>] [--metrics <metrics.json>] [--out <lessons.json>] [--json]`，成功 exit 0、校验/内容错 exit 1、用法/读盘错 exit 2。
6. **真实跑**：对 `wave-c-status.json` + `wave-d-status.json` 运行 `--round wave-cd-20261231` → `entries=9 observed=0 data_missing=9 skipped=0`（B 站 6 条 BV + 快手 3 条 workId，全部 `data_missing`、`metrics=null`），与复盘文档「首日数据基本未采集」一致。
