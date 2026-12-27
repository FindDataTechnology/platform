# Tasks: video-creation-job-submit-poll-evidence

## 1. 故事证据载体

- [x] 1.1 新增 `lib/video-creation-job-queue.js`（`VideoGenerationJobQueue` / `VideoJobError`）：`submit` 校验 prompt/车道/额度/任务号并具名拒绝（`MISSING_PROMPT` / `INVALID_PROMPT` / `MISSING_LANE` / `LANE_UNAVAILABLE` / `INSUFFICIENT_QUOTA` / `DUPLICATE_JOB_ID` / `INVALID_TS` / `INVALID_JOB_ID`），受理时只写一条 `GENERATE` 流水并扣一次额度；`poll` / `capabilities` / `billing` / `quota` 只读；`complete` 要求 `asset_id` + `file_path`（缺失 `INVALID_ASSET`）并转 `completed`（progress=100）；`fail` 转 `failed` 记录原因、无占位 asset；`retrieveAsset` 仅 completed 可取（`JOB_NOT_COMPLETED` / `JOB_FAILED` / `JOB_NOT_FOUND`）；终态不可再改（`JOB_NOT_OPEN`）
- [x] 1.2 新增 `server/routes/video-creation-pipeline.js` 并在 `server.js` 注册：`POST /api/v1/pipeline/generate`、`GET .../capabilities`、`GET .../billing`、`GET .../jobs`、`GET .../jobs/:jobId`、`GET .../jobs/:jobId/asset`、`POST .../jobs/:jobId/complete`、`POST .../jobs/:jobId/fail`；错误映射 404/422/409/400；`lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json` 重新生成收编新路由
- [x] 1.3 新增 `acceptance.yaml`（`acc-jc-6` / `acc-jc-7` 两条 `command-succeeds` 声明）与 `specs/video-creation-job-submit-poll-evidence/spec.md`；在 `product-blueprints/video-creation.yaml` 为 `us-jc-job-submit-poll` 登记 `links.changes: [video-creation-job-submit-poll-evidence]` 并追加 history v6（status 保持 draft，不手改 verified）
- [x] 1.4 在 `scripts/test-video-creation-stories.mjs` 新增 `us-jc-job-submit-poll.acc-jc-6` / `.acc-jc-7` 两条场景判据（真实调用队列与路由，不是静态锚），并补 `lib/video-creation-job-queue.test.mjs`（7 条）与 `server/routes/video-creation-pipeline.test.js`（4 条，含真实 loopback HTTP）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-video-creation-stories.mjs --story us-jc-job-submit-poll --scenario acc-jc-6` 与 `--scenario acc-jc-7`，两条均 `pass`
- [x] 2.2 复跑 `node --test lib/video-creation-job-queue.test.mjs server/routes/video-creation-pipeline.test.js`，11/11 全绿
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs video-creation-job-submit-poll-evidence`（2 条场景声明 valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/video-creation.yaml` 与 `openspec validate video-creation-job-submit-poll-evidence --strict`

## Workflow follow-up

- 已用 `openspec archive video-creation-job-submit-poll-evidence --yes` 归档到 `openspec/changes/archive/2026-12-28-video-creation-job-submit-poll-evidence/`，并把 `specs/video-creation-job-submit-poll-evidence/spec.md` 合并进 `openspec/specs/video-creation-job-submit-poll-evidence/spec.md`；故事 status 保持 draft，由 Tide gate/证据链判定 verified。