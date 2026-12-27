# Tasks

## 1. 生成记录账本与原样重跑口径器

- [x] 1.1 新增 `lib/video-creation-prompt-record.js`（`video-creation-generation-record/1`）：`GenerationRecordLedger.recordGeneration` 要求产物（`asset_id` + `file_path`）、提示词 `prompt` 与关键参数 `params{lane,width,height}` 齐全才落账（缺任一具名报错 `MISSING_ASSET_ID` / `MISSING_FILE_PATH` / `MISSING_PROMPT` / `MISSING_LANE` / `INVALID_SIZE` / `INVALID_PARAMS`；同 asset 同内容幂等、异内容 `ASSET_RECORD_CONFLICT` 不覆盖既有配对）；`readGenerationRecord(assetId)` 原样回读（未知产物 `GENERATION_RECORD_NOT_FOUND`，不返回空记录）；`listGenerationRecords` 列表
- [x] 1.2 车道登记 `setLaneStatus(lane, "online"|"offline", { reason })` / `laneState(lane)`：未登记车道 fail-closed 视为不可用（`status=unregistered`）
- [x] 1.3 `reproduceGeneration(assetId)`：车道已下线/未登记抛 `LANE_UNAVAILABLE`（带 `lane`/`lane_status`/`reason`，message 含「已下线」与原因），不调用执行器、不产新 asset、不落记录；车道可用时把记录里的 `prompt` 与 `params` 原样交给注入的生成执行器 `producer({prompt, params, source_asset_id, original})`，校验新产物（`asset_id` 不同于原产物、`file_path` 非空、不覆盖已有记录），成功落新记录（提示词/参数逐字段一致、`source_asset_id` 回链原产物，返回 `params_identical:true`）；未接 producer 报 `REPRODUCE_UNAVAILABLE`、执行器异常报 `REPRODUCE_FAILED`、执行器报 `lane_down` 归类为 `LANE_UNAVAILABLE`
- [x] 1.4 新增 `lib/video-creation-prompt-record.test.mjs`（8 条单测）：成对回读与副本隔离、缺字段拒绝、同内容幂等/异内容冲突、原样重跑参数逐字段一致与 `source_asset_id` 回链、车道下线 `LANE_UNAVAILABLE`（不调用执行器/不落记录，重新上线可再跑）、未登记车道 fail-closed、执行器异常/lane_down/缺产物/复用原 asset_id/未接 producer 具名拒绝、非法车道状态与错误 `toJSON`

## 2. 故事证据载体

- [x] 2.1 `scripts/test-video-creation-stories.mjs` 新增 `us-jc-prompt-reproduce.acc-jc-pr-1`（上游成片 asset `c4c3c226…` / `/domain-demo/video-creation/clip-i2v.mp4` / 960×960 与 `demo.sample.body` shot 0 提示词落账后回读提示词 + 车道 `vaas-i2v` + 960×960 + file_path；缺提示词报 `MISSING_PROMPT` 不落账；未知产物报 `GENERATION_RECORD_NOT_FOUND`）与 `us-jc-prompt-reproduce.acc-jc-pr-2`（注入执行器原样重跑产出新 asset `replay-c4c3c226-new-asset` / `/domain-demo/video-creation/clip-i2v-replay.mp4`，新记录提示词/参数与原始逐字段一致并回链 `source_asset_id`、账本 2 条；`vaas-i2v` 标为下线（原因含「维护」）后重跑报 `LANE_UNAVAILABLE` 含车道/下线/原因，执行器调用次数不变、记录仍 2 条）
- [x] 2.2 `acceptance.yaml` 以 `command-succeeds` 声明 2 条 dotted 场景；`specs/video-creation-prompt-reproduce-evidence/spec.md` 锁住验收口径；`tasks.yaml` 给出实现/验证计划
- [x] 2.3 `product-blueprints/video-creation.yaml` 的 `us-jc-prompt-reproduce` 登记 `links.changes: [video-creation-prompt-reproduce-evidence]`，蓝图版本 6→7 并追加 history（`status: draft` 保持，不手改 verified）

## 3. 验证

- [x] 3.1 `node scripts/test-video-creation-stories.mjs --story us-jc-prompt-reproduce --scenario acc-jc-pr-1` 与 `--scenario acc-jc-pr-2` 均 `pass`；`node --test lib/video-creation-prompt-record.test.mjs` 8/8 pass
- [x] 3.2 `node scripts/check-story-acceptance-decl.mjs video-creation-prompt-reproduce-evidence`（2 条声明 valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/video-creation.yaml`（strict 通过）、`openspec validate video-creation-prompt-reproduce-evidence --strict`（valid）

## Workflow follow-up

- 已用 `openspec archive video-creation-prompt-reproduce-evidence --yes` 归档到 `openspec/changes/archive/2026-12-28-video-creation-prompt-reproduce-evidence/`，并把 `specs/video-creation-prompt-reproduce-evidence/spec.md` 合并进 `openspec/specs/video-creation-prompt-reproduce-evidence/spec.md`；故事保持 draft，由 Tide gate/verdict 按证据判定是否 verified。