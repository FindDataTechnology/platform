# video-creation-job-submit-poll-evidence Specification

## Purpose

us-jc-job-submit-poll（提交生成任务后能轮询进度，完成时取回产物；长任务不用守在页面，脚本化批量也能跑）是 draft、没有挂任何 change，也没有活跃/已归档的载体 change——蓝图无法把它判成 verified。

## ADDED Requirements

### Requirement: us-jc-job-submit-poll 的验收以生成任务账本、REST 面与真实轮询判据为证据源

video-creation 蓝图的 `us-jc-job-submit-poll` SHALL 以 `lib/video-creation-job-queue.js`（`VideoGenerationJobQueue`）、`server/routes/video-creation-pipeline.js` 的 REST 面（含真实 loopback HTTP）以及 `scripts/test-video-creation-stories.mjs` 两条场景判据为验收对象；轮询不返回进行中→完成状态转移、完成后取不回 asset、未完成提前取产物不报错、轮询追加计费流水或扣减额度时 MUST 具名报红。

#### Scenario: 提交生成任务后轮询到完成并可取回 asset

- **WHEN** 运行 `node scripts/test-video-creation-stories.mjs --story us-jc-job-submit-poll --scenario acc-jc-6`
- **THEN** 退出 0：`POST /api/v1/pipeline/generate` 提交 `job-jc-6` 返回 200、`job.status=running`/`status_label=进行中`/`asset=null` 且只扣一次额度（remaining=4）；`GET /api/v1/pipeline/generate/jobs/job-jc-6` 首轮轮询仍为 `running`，未完成时 `GET .../asset` 返回 409 `JOB_NOT_COMPLETED`；`POST .../complete` 带 solves[0] 实测形态的 `asset_id` + `file_path`（对应仓内真实产物在盘）后再次轮询返回 `completed`/`已完成`/progress=100（状态转移 `running->completed`），`GET .../asset` 取回同一 `asset_id` 与 `file_path`；未知任务号返回 404 `JOB_NOT_FOUND`

#### Scenario: 任务未完成期间反复轮询不触发重复计费

- **WHEN** 运行 `node scripts/test-video-creation-stories.mjs --story us-jc-job-submit-poll --scenario acc-jc-7`
- **THEN** 退出 0：提交后账单恰 1 条 `GENERATE` 流水（units=1）、额度 spent=1/remaining=2；未完成期间连续轮询 5 次、调用 `GET /api/v1/pipeline/generate/capabilities` 只读探测、未完成取产物返回 409——每一步账单仍为同 1 条流水、额度不变、任务快照（含 `updated_at`）不变；完成后轮询与取回 3 次仍只有 1 条流水、额度不变

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs video-creation-job-submit-poll-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-jc-job-submit-poll.acc-jc-6`、`us-jc-job-submit-poll.acc-jc-7`）valid；`product-blueprints/video-creation.yaml` 的 `us-jc-job-submit-poll` 的 `links.changes` 含 `video-creation-job-submit-poll-evidence`，且 status 仍为 draft