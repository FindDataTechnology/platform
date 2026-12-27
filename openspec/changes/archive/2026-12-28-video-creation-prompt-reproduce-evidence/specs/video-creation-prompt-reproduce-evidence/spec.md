# video-creation-prompt-reproduce-evidence Specification

## Purpose

锁定 `us-jc-prompt-reproduce`（提示词与产物成对，可复现同一镜头）的两条验收场景判据：从已有产物回读当时的提示词与关键参数（车道、尺寸），缺提示词不落账、未知产物具名报错（acc-jc-pr-1）；用回读出的提示词与参数原样重跑产出新 asset 且新记录逐字段一致并回链原产物，车道下线时明确报 `LANE_UNAVAILABLE` 不调用执行器不落假记录（acc-jc-pr-2），作为 `video-creation-prompt-reproduce-evidence` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: us-jc-prompt-reproduce 的验收以提示词与产物成对账本、原样重跑与车道不可用具名拒绝为证据源

video-creation 蓝图的 `us-jc-prompt-reproduce` SHALL 以 `lib/video-creation-prompt-record.js`
（`GenerationRecordLedger` / `normalizeParams` / `VideoCreationRecordError`）与
`scripts/test-video-creation-stories.mjs` 两条场景判据为验收对象；产物缺提示词或关键参数
（车道、尺寸）却落账、回读不出当时提示词/车道/尺寸、原样重跑参数漂移或复用原 asset、
车道下线时静默重试或返回假产物时 MUST 具名报红。

#### Scenario: 回读生成记录返回当时提示词与关键参数（车道、尺寸）

- **WHEN** 运行 `node scripts/test-video-creation-stories.mjs --story us-jc-prompt-reproduce --scenario acc-jc-pr-1`
- **THEN** 退出 0：以上游已有产物（`web/public/domains.json` `video-creation.demo.media` 的
  asset `c4c3c226-62c0-4232-8b8b-eb48716fcb6e` / file_path
  `/domain-demo/video-creation/clip-i2v.mp4` / 960×960）与 `demo.sample.body` 的 shot 0 生成
  提示词落账后，`readGenerationRecord` 原样返回该提示词、车道 `vaas-i2v`、尺寸 960×960 与
  file_path；缺提示词的记录报 `MISSING_PROMPT` 且不落账；读未知产物报
  `GENERATION_RECORD_NOT_FOUND`（不返回空记录冒充）

#### Scenario: 原样重跑产出新 asset 且参数一致；车道下线明确说明

- **WHEN** 运行 `node scripts/test-video-creation-stories.mjs --story us-jc-prompt-reproduce --scenario acc-jc-pr-2`
- **THEN** 退出 0：`reproduceGeneration` 把回读出的提示词与 `{lane:"vaas-i2v",width:960,height:960}`
  原样交给注入的生成执行器，产出新 asset `replay-c4c3c226-new-asset` /
  `/domain-demo/video-creation/clip-i2v-replay.mp4`，新记录提示词/参数与原始逐字段一致且
  `source_asset_id` 回链原产物，账本两条成对记录；把 `vaas-i2v` 标为下线（原因含「维护」）后
  重跑报 `LANE_UNAVAILABLE`（message 含车道「vaas-i2v」/「已下线」/原因，`lane_status=offline`），
  执行器调用次数不变、记录仍 2 条、不产假产物

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs video-creation-prompt-reproduce-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/video-creation.yaml` 的
  `us-jc-prompt-reproduce` 的 `links.changes` 含 `video-creation-prompt-reproduce-evidence`，
  且 status 仍为 draft