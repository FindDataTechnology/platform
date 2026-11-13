# 任务：滞后水位改到「最后一次成功拉取」

## 1. 先让缺陷可复现（红）

- [x] 1.1 新增 `scripts/test-archive-lag-watermark.mjs`，第一个用例就钉住现状缺陷：
      第 1 天 1 条消息 → 之后 6 天每轮成功、上游回 0 条 → 断言 `lag.level !== "lost"`
      且 `listLosses()` 长度 0。**先在未改代码上跑，确认它是红的**（否则这条测试什么也没证明）。
- [x] 1.2 同一文件加"别修过头"的反例：连续 6 天**拉取失败** → 必须判 `lost` 且账本有记录。

## 2. 水位字段

- [x] 2.1 `server/archive/store.js`：`archive_cursor` 增列 `last_success_at`；
      `ensureArchiveSchema` 用 `PRAGMA table_info` 判断后再 `ALTER TABLE ... ADD COLUMN`（幂等，不裸 ALTER）。
- [x] 2.2 `server/archive/kf/store.js`：`kf_cursor` 同样增列，同一套幂等迁移。
- [x] 2.3 两边的 `advanceCursor` 增一个显式的 `success` 参数：只有成功的周期才推进 `last_success_at`；
      失败时 `last_checked_at` 照旧推进（"我们试过"仍要留痕）。

## 3. 判定口径

- [x] 3.1 `server/archive/window.js`：`evaluateLag` 新增 `lastSuccessAt`；`warn`/`lost` 只依据它。
      `lastSuccessAt` 缺失时返回 `never_checked` 并说明「尚未记录成功拉取」，**不判 lost**。
- [x] 3.2 `server/archive/ingest.js`：把 `success`（本周期无 pull 异常）传给 `advanceCursor`；
      `lag`/`lagBeforePull` 用 `lastSuccessAt` 计算。
- [x] 3.3 `server/archive/kf/ingest.js`：同 3.2。
- [x] 3.4 `doctor.js`（archive + kf）、`patrol.js`、`acceptance.js`：把 `lastSuccessAt` 传进去，
      滞后曲线口径随之统一。
- [x] 3.5 覆盖报告（`store.coverageReport` / `kfCoverageReport`）暴露 `lastSuccessAt`，便于事后核对。

## 4. 验证

- [x] 4.1 `node --test scripts/test-archive-lag-watermark.mjs`：1.1/1.2 两个方向都绿。
- [x] 4.2 **先证明新判据能红**：临时把 `evaluateLag` 的水位换回 `lastMessageAt`，
      1.1 必须红、1.2 仍绿（说明这条守卫抓的正是安静通道）。
- [x] 4.3 `scripts/rehearse-archive-outage.mjs` 全过：4 天只告警、6 天入账、重启即成功仍入账、
      后续成功不洗白（这条演练用的是**失败**拉取，水位不该推进）。
- [x] 4.4 `scripts/rehearse-archive-acceptance.mjs` 全过：滞后曲线 7 个点、逐日之和等于总消息数。
- [x] 4.5 全量 `scripts/test-archive-*.mjs` + `scripts/test-kf-*.mjs`（基线 365）。
- [x] 4.6 `biome check` 改动的文件；`openspec validate fix-lag-watermark-on-success --strict`。

## 5. 收尾

- [x] 5.1 归档本变更，`wecom-archive` / `wecom-kf` 两条 MODIFIED 需求合入主规格。
- [x] 5.2 归档后 `openspec validate` 两个能力（`--type spec --strict`）。
- [x] 5.3 在生产线上说明：这一笔要下一次出片才进镜像（当前线上 `sha-240c595` 是旧口径）。
