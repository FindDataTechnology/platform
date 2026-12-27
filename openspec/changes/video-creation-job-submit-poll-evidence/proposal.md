---
stories:
  - us-jc-job-submit-poll
---

# video-creation 生成任务提交/轮询/取回故事证据：提交可轮询、完成可取回、查询不烧额度

## Stories

- us-jc-job-submit-poll

## Why

`us-jc-job-submit-poll`（提交生成任务后能轮询进度，完成时取回产物；长任务不用守在页面，脚本化批量也能跑）是 draft、没有挂任何 change，也没有活跃/已归档的载体 change——蓝图无法把它判成 verified。

仓内已有 `web/public/domains.json` 的 video-creation 目录声明（solves[0] 记录 `fd-juchuang-api` 的 `POST /api/v1/pipeline/generate` 实测出图、`POST /api/v1/pipeline/video` 出片、capabilities 只读探测）与 `scripts/test-video-creation-stories.mjs` 的既有场景判据（含 `us-jc-asset-list` 的产物批次账本），但没有生成任务生命周期载体：

- 没有任务提交入口：`POST /api/v1/pipeline/generate` 受理时建任务、按车道计费并扣额度，缺 prompt / 车道不可用 / 额度不足 / 重复任务号必须具名拒绝且不留半截任务；
- 没有轮询与状态转移：`poll` 读到的 `status` 应从 `running`（进行中）迁到 `completed`（已完成）/ `failed`（失败），完成前取产物明确 409；
- 没有产物取回：完成后按任务号取回 `asset_id` + `file_path` 成对的 asset，失败或未完成不得返回占位产物；
- 没有把「查询不烧额度」钉成判据：同一任务未完成期间反复轮询、能力探测与未完成取产物都必须只读——不追加计费流水、不改额度、不改任务快照；
- `scripts/test-video-creation-stories.mjs` 没有 `us-jc-job-submit-poll.acc-jc-6` / `.acc-jc-7`。

## What Changes

1. 新增 `lib/video-creation-job-queue.js`：
   - `VideoGenerationJobQueue`：生成任务账本/口径器——`submit` 校验 prompt/车道/额度/任务号（具名 `VideoJobError`：`MISSING_PROMPT` / `INVALID_PROMPT` / `MISSING_LANE` / `LANE_UNAVAILABLE` / `INSUFFICIENT_QUOTA` / `DUPLICATE_JOB_ID` / `INVALID_TS` / `INVALID_JOB_ID`），受理时写且只写一条 `GENERATE` 计费流水并扣一次额度，建 `running`/进行中任务；`poll(jobId)` 只读返回快照；`complete(jobId, { asset })` 要求 asset 含 `asset_id` 与 `file_path`（缺失 `INVALID_ASSET`）并转 `completed`/已完成（progress=100）；`fail(jobId, { reason })` 转 `failed`/失败并明确记录原因、无占位 asset；`retrieveAsset(jobId)` 仅 completed 可取（进行中 `JOB_NOT_COMPLETED`、失败 `JOB_FAILED`、不存在 `JOB_NOT_FOUND`）；`capabilities()` 只读探测；`billing()` / `quota()` 账本与额度快照；`jobs({ status })` 支持状态过滤（非法 `INVALID_STATUS`）。
   - 纪律：`poll` / `retrieveAsset` / `capabilities` 不写流水、不改额度、不改任务 `updated_at`；终态不可再 complete/fail（`JOB_NOT_OPEN`）。
   - 默认车道 `generate`（cost 1）与 `i2v`（cost 2），可配置 `lanes` 与 `startingQuota`；`defaultVideoGenerationJobQueue` 为宿主默认实例。
2. 新增 `server/routes/video-creation-pipeline.js` 并在 `server.js` 注册：
   - `POST /api/v1/pipeline/generate`（提交）、`GET /api/v1/pipeline/generate/capabilities`（只读探测）、`GET /api/v1/pipeline/generate/billing`（流水+额度）、`GET /api/v1/pipeline/generate/jobs`（列表）、`GET /api/v1/pipeline/generate/jobs/:jobId`（轮询）、`GET /api/v1/pipeline/generate/jobs/:jobId/asset`（取回产物）、`POST /api/v1/pipeline/generate/jobs/:jobId/complete`（完成回调）、`POST /api/v1/pipeline/generate/jobs/:jobId/fail`（失败回调）。
   - 错误映射：`JOB_NOT_FOUND` → 404（message 含「任务不存在」与任务号），`INSUFFICIENT_QUOTA`/`LANE_UNAVAILABLE` → 422，`DUPLICATE_JOB_ID`/`JOB_NOT_OPEN`/`JOB_NOT_COMPLETED`/`JOB_FAILED` → 409，其余参数错 → 400。
   - `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json` 由 `scripts/rbac-host-wire-gen.mjs` 重新生成收编新写路由（读路由随生成物纳入）。
3. 测试与场景证据：
   - `lib/video-creation-job-queue.test.mjs`（7 条）与 `server/routes/video-creation-pipeline.test.js`（4 条，含真实 loopback HTTP）。
   - `scripts/test-video-creation-stories.mjs` 新增 `us-jc-job-submit-poll.acc-jc-6` / `.acc-jc-7` 两条场景判据（真实调用队列与路由，不是静态锚）。
   - `acceptance.yaml` 声明 2 条场景；`product-blueprints/video-creation.yaml` 为 `us-jc-job-submit-poll` 登记 `links.changes: [video-creation-job-submit-poll-evidence]` 并追加 history v6（version 5→6，status 保持 draft，不手改 verified）。

## 判据口径

- `acc-jc-6`：`POST /api/v1/pipeline/generate` 提交 `job-jc-6` 返回 200 `job.status=running`/`status_label=进行中`/`asset=null` 且只扣 1 次额度（remaining 4）；`GET /jobs/job-jc-6` 首轮轮询仍 `running`，此时 `GET /jobs/job-jc-6/asset` 返回 409 `JOB_NOT_COMPLETED`；`POST /jobs/job-jc-6/complete` 带 solves[0] 实测形态的 `asset_id=fda63304` + `file_path=/domain-demo/video-creation/shot0.png` 后 `GET /jobs/job-jc-6` 返回 `completed`/`已完成`/progress 100（轮询状态转移 `running->completed`），`GET /jobs/job-jc-6/asset` 返回同一 `asset_id` 与 `file_path`（对应仓内真实产物在盘）；未知任务号 404 `JOB_NOT_FOUND`。
- `acc-jc-7`：提交后账单恰 1 条 `GENERATE`（units=1）、额度 spent=1/remaining=2；任务未完成期间连续轮询 5 次、`GET /api/v1/pipeline/generate/capabilities` 只读探测、未完成取产物 409——每一步账单仍逐字节相同 1 条、额度不变、任务快照（含 `updated_at`）不变；完成后轮询与取回 3 次仍只有 1 条流水、额度不变。
- 双侧登记：`acceptance.yaml` 2 条 dotted 场景有效；蓝图 `us-jc-job-submit-poll.links.changes` 含 `video-creation-job-submit-poll-evidence`，status 仍为 draft。

## 非目标与证据边界

- 不接真实 `fd-juchuang-api`、不伪造 `juchuang.finddatatech.cloud` 线上生成或计费：完成/失败回调由外部生成面显式驱动（`complete`/`fail`），本模块是仓内的生成任务账本/口径器，不把剧创本体搬进本仓。
- 不实现真实计费价格表：车道 cost 由队列配置显式给出（默认 generate=1、i2v=2），只验证「提交计费一次、查询不计费」的口径。
- 不改 `product-blueprints/*.yaml` 的故事正文、draft 状态或历史归档归档内容；不把故事状态手改成 verified（由 Tide gate/verdict 按证据判定）。
- 不把提示词复现（`us-jc-prompt-reproduce`）纳入本包。