---
lane: fix
stories:
  - us-jc-prompt-reproduce
---

# Change: video-creation-prompt-reproduce-evidence

## Why

`video-creation` 蓝图的 `us-jc-prompt-reproduce`（提示词与产物成对，可复现同一镜头）是 draft，
没有 `links.changes`，openspec 下也没有承载它的 change 与 `acceptance.yaml`——Goal Loop 因而
把它列为 story gap，两条 Given/When/Then 场景没有可复跑的判据。

已有上游证据只到 `us-jc-asset-verifiable`（产物带 `asset_id` 与 `file_path` 可核，
`web/public/domains.json` 的 `demo.media` 锚定真实成片 asset `c4c3c226…` /
`/domain-demo/video-creation/clip-i2v.mp4` 960×960）：仓内没有把「当时的提示词与关键参数
（车道、尺寸）」与产物成对落账的生成记录账本，也没有从记录原样重跑、产出新 asset 且参数
一致的重跑口径器，更没有车道下线时明确说明的负例。

## Stories

- `us-jc-prompt-reproduce` — 提示词与产物成对，可复现同一镜头（ac-jc-pr-1 回读生成记录返回当时提示词与关键参数；ac-jc-pr-2 原样重跑产出新 asset 且参数一致，车道下线明确说明）。

## What Changes

1. 新增 `lib/video-creation-prompt-record.js`（`video-creation-generation-record/1`）：
   - `GenerationRecordLedger`：生成记录账本——`recordGeneration` 要求产物（`asset_id` +
     `file_path`）、提示词 `prompt` 与关键参数 `params{lane, width, height}` 同时齐全才落账
     （缺任一具名报错：`MISSING_ASSET_ID` / `MISSING_FILE_PATH` / `MISSING_PROMPT` /
     `MISSING_LANE` / `INVALID_SIZE` / `INVALID_PARAMS`；同 asset 同内容幂等、异内容
     `ASSET_RECORD_CONFLICT` 不覆盖既有配对）；`readGenerationRecord(assetId)` 原样回读
     （未知产物 `GENERATION_RECORD_NOT_FOUND`，不返回空记录）；`listGenerationRecords` 列表。
   - 车道登记：`setLaneStatus(lane, "online"|"offline", { reason })` / `laneState(lane)`；
     未登记车道 fail-closed 视为不可用（`status=unregistered`）。
   - `reproduceGeneration(assetId)`：先查车道可用性——已下线/未登记抛 `LANE_UNAVAILABLE`
     （带 `lane`/`lane_status`/`reason`，message 含「已下线/不可用」与原因），不调用执行器、
     不产新 asset、不落记录；可用时把记录里的 `prompt` 与 `params` 原样交给注入的生成执行器
     `producer({prompt, params, source_asset_id, original})`，校验返回新产物（`asset_id` 必须
     不同于原产物、`file_path` 非空、不覆盖已有记录），成功落一条新记录：提示词/参数与原始
     逐字段一致、`source_asset_id` 回链原产物，返回 `{ok, original, record, asset,
     params_identical:true}`；执行器未接入报 `REPRODUCE_UNAVAILABLE`、抛普通错误报
     `REPRODUCE_FAILED`、执行器报 `lane_down` 归类为 `LANE_UNAVAILABLE`。
   - 边界：剧创产品本体在 `juchuang.finddatatech.cloud` / fd-juchuang，本模块是仓内故事判据
     用的生成记录账本与重跑口径器，不接真实生成服务、不伪造线上实测与假产物。
2. 新增 `lib/video-creation-prompt-record.test.mjs`（8 条单测）：成对回读与副本隔离、缺字段
   拒绝、同内容幂等/异内容冲突、原样重跑参数逐字段一致与 `source_asset_id` 回链、车道下线
   `LANE_UNAVAILABLE`（不调用执行器/不落记录，重新上线可再跑）、未登记车道 fail-closed、
   执行器失败/lane_down/缺产物/复用原 asset_id/未接 producer 具名拒绝、非法车道状态。
3. `scripts/test-video-creation-stories.mjs` 新增两条场景判据（输入锚取自 `web/public/domains.json`
   `video-creation.demo.media` 与 `demo.sample.body` 生成提示词段，车道 `vaas-i2v`）：
   - `us-jc-prompt-reproduce.acc-jc-pr-1`：以上游成片 asset `c4c3c226…` / file_path / 960×960
     与 sample 提示词落账，回读返回同一提示词、车道 `vaas-i2v`、960×960 与 file_path；
     缺提示词报 `MISSING_PROMPT` 不落账；未知产物报 `GENERATION_RECORD_NOT_FOUND`。
   - `us-jc-prompt-reproduce.acc-jc-pr-2`：注入生成执行器原样重跑——执行器收到与回读一致
     的提示词与 `{lane:"vaas-i2v",width:960,height:960}`，产出新 asset
     `replay-c4c3c226-new-asset` 且新记录参数/提示词与原始一致、`source_asset_id` 回链原产物、
     账本 2 条记录；随后把 `vaas-i2v` 标为下线（原因含「维护」），再次重跑报
     `LANE_UNAVAILABLE`（message 含车道/下线/原因），执行器调用次数不变、记录仍 2 条。
4. `acceptance.yaml` 声明 2 条 dotted 场景（`us-jc-prompt-reproduce.acc-jc-pr-1` /
   `us-jc-prompt-reproduce.acc-jc-pr-2`）；`specs/video-creation-prompt-reproduce-evidence/spec.md`
   锁住验收口径；`tasks.yaml` 给出实现/验证计划。
5. `product-blueprints/video-creation.yaml` 的 `us-jc-prompt-reproduce` 双侧登记
   `links.changes: [video-creation-prompt-reproduce-evidence]`，版本 6→7 并追加 history；
   `status: draft` 保持，verified 由 Tide 证据链判定。

## 判据口径

- `acc-jc-pr-1`：Given 上游已有产物（domains.json `demo.media.asset_id`
  `c4c3c226-62c0-4232-8b8b-eb48716fcb6e`、`src=/domain-demo/video-creation/clip-i2v.mp4`、
  960×960，对应 `demo.sample.body` 的 shot 0 生成提示词），When 调用 `readGenerationRecord`，
  Then 返回当时提示词原文与关键参数（车道 `vaas-i2v`、尺寸 960×960）及 file_path；
  缺提示词的产物不落账（`MISSING_PROMPT`），读未知产物明确 `GENERATION_RECORD_NOT_FOUND`。
- `acc-jc-pr-2`：Given 回读出的提示词与参数，When 调用 `reproduceGeneration` 原样重跑，Then
  执行器收到同一 `prompt` 与 `params`，产出新 asset（新 `asset_id` + `file_path`）并落新记录，
  新记录提示词/参数与原始逐字段一致且 `source_asset_id` 回链原产物；当车道被标为下线时，
  Then 抛 `LANE_UNAVAILABLE` 并明确说明车道与原因（message 含「已下线」+ 原因），不调用
  执行器、不产新 asset、不落假记录。

## 非目标与证据边界

- 不接真实 VAAS / 剧创生成服务，不伪造线上实测：生成执行器由调用方注入，本模块只保证
  记录成对与重跑口径；真实出片仍以 `us-jc-shot-to-video` / `us-jc-asset-verifiable` 的
  2026-12-01 实测锚为准。
- 不改 `product-blueprints/video-creation.yaml` 的故事正文与 `status: draft`；不改历史归档
  change；不把故事状态手改成 verified（由 Tide gate/verdict 按证据判定）。
- 不改 `scripts/test-video-creation-stories.mjs` 既有 9 条场景判据的语义与 `domains.json` 数据。

## Impact

- 代码：`lib/video-creation-prompt-record.js`、`lib/video-creation-prompt-record.test.mjs`。
- 文档：`product-blueprints/video-creation.yaml`、`openspec/changes/video-creation-prompt-reproduce-evidence/*`。
- 测试/探针：`scripts/test-video-creation-stories.mjs`（新增 2 条场景判据）。