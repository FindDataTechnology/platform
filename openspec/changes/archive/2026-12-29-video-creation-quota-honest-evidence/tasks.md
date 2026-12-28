# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `openspec/changes/video-creation-quota-honest-evidence/acceptance.yaml`，以 `command-succeeds` 绑定 `us-jc-quota-honest.acc-jc-10` / `.acc-jc-11` 到 `node scripts/test-video-creation-stories.mjs --story us-jc-quota-honest --scenario <id>`
- [x] 1.2 新增 `specs/video-creation-quota-honest-evidence/spec.md` 规格增量并同步 `openspec/specs/video-creation-quota-honest-evidence/spec.md`（未登录/车道不可用/额度不足具名拒绝且不建任务口径 + 任一拒绝形态对比账单不产生计费记录口径 + 声明与蓝图双侧登记）
- [x] 1.3 `product-blueprints/video-creation.yaml` 为 `us-jc-quota-honest` 登记 `links.changes: [video-creation-quota-honest-evidence]`（`status: draft` 保持不改），version 7 → 8，updated 2026-12-29，追加 history v8
- [x] 1.4 补全 `docs/tide/sprints/sprint-20261229-000715/pkt-028-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node scripts/test-video-creation-stories.mjs --story us-jc-quota-honest --scenario acc-jc-10` → `pass`（未登录 401 `LOGIN_REQUIRED` missing=login/登录态、车道不可用 422 `LANE_UNAVAILABLE` missing=lane/车道、额度不足 422 `INSUFFICIENT_QUOTA` missing=quota/额度（需要 1 剩余 0），均不建任务不写流水；任务列表只有已受理 `jc-10-ok`，账单只有 1 条 `GENERATE`）
- [x] 2.2 `node scripts/test-video-creation-stories.mjs --story us-jc-quota-honest --scenario acc-jc-11` → `pass`（6 种拒绝形态未登录/缺 prompt/车道不可用/非法时间/额度不足/重复任务号对比账单逐字节不变；受理 `jc-11-ok` 后始终只有 1 条 `GENERATE` units=1 流水，被拒绝请求均不产生计费记录）
- [x] 2.3 `node --test lib/video-creation-job-queue.test.mjs server/routes/video-creation-pipeline.test.js` → `tests 15 / pass 15 / fail 0 / skipped 0`（含拒绝路径不建任务不扣额度、未登录拒绝、任一拒绝形态不产生计费记录与真实 loopback HTTP 401/422 账单对照）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs video-creation-quota-honest-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/video-creation.yaml`、`openspec validate video-creation-quota-honest-evidence --strict` 与 `git diff --check` 通过
- [x] 2.6 实时缺口扫描确认 `us-jc-quota-honest` 的 no-carrier hit 归零（links.changes 指向本 change）

## Workflow follow-up

- 故事保持 draft，由 Tide gate/verdict 按本 change 的 acceptance.yaml 与实测证据判定是否 verified；归档时把 `specs/video-creation-quota-honest-evidence/spec.md` 合并进 `openspec/specs/video-creation-quota-honest-evidence/spec.md`（已同步落盘）。
- 后续改动 `lib/video-creation-job-queue.js`（`submit` 的 `LOGIN_REQUIRED`/`LANE_UNAVAILABLE`/`INSUFFICIENT_QUOTA` 拒绝口径）或 `server/routes/video-creation-pipeline.js` 后，重跑两条场景判据与 15 条单测确认口径未漂移。