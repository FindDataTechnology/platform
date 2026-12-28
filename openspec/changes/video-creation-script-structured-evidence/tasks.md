# Tasks

## 1. 故事证据载体

- [x] 1.1 修正 `lib/video-creation-script-breakdown.js` 的 `submitShotRender`：把调用方的 `options.user` 透传给 `VideoGenerationJobQueue.submit(payload, { user })`（缺登录态由队列按 `LOGIN_REQUIRED` 具名拒绝，不建任务不计费），`shot.prompt` 仍逐字透传
- [x] 1.2 更新 `lib/video-creation-script-breakdown.test.mjs`（提交渲染用例传已登录 `user`，新增「缺 user 报 LOGIN_REQUIRED 不建任务不计费」用例）与 `scripts/test-video-creation-stories.mjs` 的 acc-jc-12 / acc-jc-13 场景探针（传已登录 `user`，acc-jc-12 增加缺登录态负例）
- [x] 1.3 新增 `openspec/changes/video-creation-script-structured-evidence/acceptance.yaml`，以 `command-succeeds` 绑定 `us-jc-script-structured.acc-jc-12` / `.acc-jc-13` 到 `node scripts/test-video-creation-stories.mjs --story us-jc-script-structured --scenario <id>`
- [x] 1.4 新增 `specs/video-creation-script-structured-evidence/spec.md` 规格增量并同步 `openspec/specs/video-creation-script-structured-evidence/spec.md`（三段分镜结构与逐镜渲染链路口径 + 声明与蓝图双侧登记）
- [x] 1.5 `product-blueprints/video-creation.yaml` 为 `us-jc-script-structured` 登记 `links.changes: [video-creation-script-structured-evidence]`（`status: draft` 保持不改），version 8 → 9，updated 2026-12-29，追加 history v9
- [x] 1.6 补全 `docs/tide/sprints/sprint-20261229-000715/pkt-051-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node scripts/test-video-creation-stories.mjs --story us-jc-script-structured --scenario acc-jc-12` → `pass`（一句剧本「赛博夜航；航拍者穿行霓虹夜色中的城市上空」拆 2 镜，每镜含镜号/镜头描述/提示词三段，JSON 往返可再喂，缺登录态 LOGIN_REQUIRED 不建任务，逐镜带 user 提交 2 个任务提示词逐字一致）
- [x] 2.2 `node scripts/test-video-creation-stories.mjs --story us-jc-script-structured --scenario acc-jc-13` → `pass`（第 0 镜提示词原样 POST /api/v1/pipeline/generate 受理 → 完成回调产出 asset fda63304 / shot0.png 真实 PNG；第 1 镜经 submitShotRender 原样受理 → asset a6eabf44 / shot1.png 在盘；未知镜号报 SHOT_NOT_FOUND 不建任务）
- [x] 2.3 `node --test lib/video-creation-script-breakdown.test.mjs` → `tests 11 / pass 11 / fail 0 / skipped 0`（含新增「submitShotRender 透传登录态：缺 user 时按 LOGIN_REQUIRED 拒绝，不建任务不计费」）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs video-creation-script-structured-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/video-creation.yaml`、`openspec validate video-creation-script-structured-evidence --strict`（change 与 spec）与 `git diff --check` 通过
- [x] 2.6 实时缺口扫描确认 `us-jc-script-structured` 的 no-carrier story hit 归零（links.changes 指向本 change）

## Workflow follow-up

- 故事保持 draft，由 Tide gate/verdict 按本 change 的 acceptance.yaml 与实测证据判定是否 verified；归档时把 `specs/video-creation-script-structured-evidence/spec.md` 合并进 `openspec/specs/video-creation-script-structured-evidence/spec.md`（已同步落盘）。
- 后续改动 `lib/video-creation-job-queue.js`（`submit` 的登录态/提示词口径）或 `lib/video-creation-script-breakdown.js`（`submitShotRender` 的 user 透传）后，重跑两条场景判据与 11 条单测确认口径未漂移。