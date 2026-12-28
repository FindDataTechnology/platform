# video-creation-quota-honest-evidence Specification

## Purpose

锁定 `us-jc-quota-honest` 故事的场景判据与双侧登记：生成需要登录与额度且不是所有车道都常开，未登录/车道不可用/额度不足时明确拒绝并说明缺什么（登录态/额度/车道），不创建任务（acc-jc-10）；任一拒绝形态对比账单不产生计费记录（acc-jc-11）。

## Requirements

### Requirement: us-jc-quota-honest 的验收以生成请求拒绝的具名缺项与账单对照为证据源

video-creation 蓝图的 `us-jc-quota-honest` SHALL 以 `lib/video-creation-job-queue.js`（`VideoGenerationJobQueue.submit` 的 `LOGIN_REQUIRED`/`LANE_UNAVAILABLE`/`INSUFFICIENT_QUOTA` 具名拒绝与 `missing`/`missing_label`）、`server/routes/video-creation-pipeline.js` 的 REST 面（401/422 错误映射与 `GET .../billing`、`GET .../jobs`）以及 `scripts/test-video-creation-stories.mjs` 的两条场景判据为验收对象；拒绝时不说明缺登录态/车道/额度、拒绝却创建任务或写流水/扣额度时 MUST 具名报红。

#### Scenario: 未登录、车道不可用、额度不足均明确拒绝且不创建任务

- **WHEN** 运行 `node scripts/test-video-creation-stories.mjs --story us-jc-quota-honest --scenario acc-jc-10`
- **THEN** 退出 0：auth 开启下未登录 `POST /api/v1/pipeline/generate` 返回 401 `LOGIN_REQUIRED`（`missing=login`、`missing_label=登录态`、message 含「登录态」）；已登录但车道 `lane-down` 不可用返回 422 `LANE_UNAVAILABLE`（`missing=lane`、`missing_label=车道`、message 含「车道不可用」与车道名）；已登录且额度 1 被 `jc-10-ok` 用完后再次提交返回 422 `INSUFFICIENT_QUOTA`（`missing=quota`、`missing_label=额度`、message 含「额度不足」「需要 1」「剩余 0」）；三次拒绝均不创建任务、不写流水、不扣额度，任务列表只有已受理的 `jc-10-ok`，账单只有该单 1 条 `GENERATE`

#### Scenario: 任一拒绝形态对比账单不产生计费记录

- **WHEN** 运行 `node scripts/test-video-creation-stories.mjs --story us-jc-quota-honest --scenario acc-jc-11`
- **THEN** 退出 0：未登录 401、缺 prompt 400、车道不可用 422、非法时间 400 四种拒绝前后账单流水 0 条、任务 0 个、额度不变（序列化逐字节一致）；受理 `jc-11-ok` 后恰有 1 条 `GENERATE`（units=1）流水；随后额度不足 422 与重复任务号 409 两次拒绝前后账单、额度与任务列表逐字节不变，最终账单仅有 `jc-11-ok` 一条、任务仅有一个

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs video-creation-quota-honest-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-jc-quota-honest.acc-jc-10`、`us-jc-quota-honest.acc-jc-11`）valid；`product-blueprints/video-creation.yaml` 的 `us-jc-quota-honest` 的 `links.changes` 含 `video-creation-quota-honest-evidence`，且 status 仍为 draft