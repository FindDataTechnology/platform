---
stories:
  - us-jc-quota-honest
---

# video-creation 缺登录或缺额度明确拒绝故事证据：缺什么说清楚，拒绝不产生计费

## Stories

- us-jc-quota-honest

## Why

`us-jc-quota-honest`（缺登录或缺额度时明确拒绝，不产出半成品；未登录或额度不足时入口明确告知原因，不会等到渲染到一半才发现出不了片）是 draft、没有挂任何 change，也没有活跃/已归档的载体 change——实时缺口扫描（`lib/goal-loop-scanner.js` 的 no-carrier 判定）持续把该故事列为 story gap，蓝图无法把它判成 verified。

仓内已有实现载体与可复跑判据（2026-12-28 `video-creation-job-submit-poll-evidence` 落地时一并补入）：

- `lib/video-creation-job-queue.js`：`VideoGenerationJobQueue.submit(payload, { user })` 先校验登录态（缺 `user` 抛 `LOGIN_REQUIRED`，`missing=login` / `missing_label=登录态`，message 说明「生成需要登录态」）、再校验 prompt/车道/额度/任务号/时间——车道不可用抛 `LANE_UNAVAILABLE`（`missing=lane` / `missing_label=车道`，message 指明车道名与「车道不可用」）、额度不足抛 `INSUFFICIENT_QUOTA`（`missing=quota` / `missing_label=额度`，message 含「需要 N，剩余 M」）；任何拒绝都发生在建任务/写流水/扣额度之前。
- `server/routes/video-creation-pipeline.js` + `server.js` 注册：`POST /api/v1/pipeline/generate` 从会话解析用户（不读请求体），`LOGIN_REQUIRED` → 401，`LANE_UNAVAILABLE`/`INSUFFICIENT_QUOTA` → 422，均返回 `{ ok:false, error: { code, message, missing, missing_label } }`；`GET /api/v1/pipeline/generate/billing` 与 `GET .../jobs` 可对照账单与任务列表。
- 测试：`lib/video-creation-job-queue.test.mjs`（9 条，含「拒绝路径不建任务不扣额度」「未登录拒绝」「任一拒绝形态都不产生计费记录」）与 `server/routes/video-creation-pipeline.test.js`（6 条，含真实 loopback HTTP 的 401/422 与账单只记受理单）；`scripts/test-video-creation-stories.mjs` 已有 `us-jc-quota-honest.acc-jc-10` 与 `.acc-jc-11` 两条场景判据。真跑通过：两条探针 `pass`，15 条单测 15/15 pass。

缺的是走完 Tide 证据链：`openspec/changes/video-creation-quota-honest-evidence/` 没有载体 change 与 `acceptance.yaml` 场景声明，`product-blueprints/video-creation.yaml` 的 `us-jc-quota-honest` 没有 `links.changes`。本 change 只做验收收口：对照验收场景核验当前行为、声明可复跑判据、建立 story-evidence change 并登记 `links.changes`，不改生成队列/路由行为，不手改故事 `status: verified`。

## What Changes

1. 新增 `openspec/changes/video-creation-quota-honest-evidence/acceptance.yaml`：2 条 dotted 场景声明（`us-jc-quota-honest.acc-jc-10` / `.acc-jc-11`），以 `command-succeeds` 绑定到 `node scripts/test-video-creation-stories.mjs --story us-jc-quota-honest --scenario <id>`。
2. 新增 `specs/video-creation-quota-honest-evidence/spec.md` 规格增量并同步 `openspec/specs/video-creation-quota-honest-evidence/spec.md`：锁住两条场景的可执行判据口径（未登录 401 缺登录态、车道不可用 422 缺车道、额度不足 422 缺额度且不建任务；任一拒绝形态对比账单逐字节不变、不产生计费记录）。
3. 在 `product-blueprints/video-creation.yaml`：
   - 为 `us-jc-quota-honest` 登记 `links.changes: [video-creation-quota-honest-evidence]`（`status: draft` 保持不改，verified 由 Tide gate/verdict 按证据判定）；
   - 蓝图 `version: 7 → 8`，`updated: 2026-12-29`，追加 `history` v8。
4. 补全工作包文档交付物 `docs/tide/sprints/sprint-20261229-000715/pkt-028-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）。

## 判据口径

- `acc-jc-10`：Given boundaries「生成需要登录与额度，不是所有车道都常开」（`web/public/domains.json` video-creation boundaries），When 在 auth 开启的 `VideoGenerationJobQueue`（起始额度 1，车道 `generate` 可用、`lane-down` 不可用）上分别以未登录、已登录但车道不可用、已登录但额度不足的请求调用 `POST /api/v1/pipeline/generate`，Then 拒绝形态逐条具名：未登录 401 `LOGIN_REQUIRED`（`missing=login`/`missing_label=登录态`，message 含「登录态」）；车道不可用 422 `LANE_UNAVAILABLE`（`missing=lane`/`missing_label=车道`，message 含「车道不可用」与车道名 `lane-down`）；额度不足 422 `INSUFFICIENT_QUOTA`（`missing=quota`/`missing_label=额度`，message 含「额度不足」「需要 1」「剩余 0」）。三次拒绝均不创建任务、不写流水、不扣额度：任务列表只有成功受理的 `jc-10-ok`，账单只有该单 1 条 `GENERATE`。
- `acc-jc-11`：Given 任一拒绝形态（未登录 / 缺 prompt / 车道不可用 / 非法时间戳 / 额度不足 / 重复任务号），When 每次拒绝前后调用 `GET /api/v1/pipeline/generate/billing` 与 `GET .../jobs` 对比账单、额度与任务列表，Then 序列化结果逐字节不变：拒绝前账单 0 条流水、0 个任务；成功受理 `jc-11-ok` 后恰有 1 条 `GENERATE`（`units=1`）流水；后续 5 种拒绝（额度不足 422、重复任务号 409 等）均不追加计费记录、不改额度、不改任务列表，最终账单仅有 `jc-11-ok` 一条。

## 非目标与证据边界

- 不改 `lib/video-creation-job-queue.js`、`server/routes/video-creation-pipeline.js`、`server.js` 的运行时代码；复用 2026-12-28 已落地的实现与测试（`lib/video-creation-job-queue.test.mjs`、`server/routes/video-creation-pipeline.test.js`、`scripts/test-video-creation-stories.mjs`）。
- 不接真实 VAAS / 剧创生成服务，不伪造线上实测；鉴权用测试 harness 的 `authEnabled: true` 与 `req.user` 注入模拟会话，真实登录网关不在本仓验证范围。
- 不改 `product-blueprints/video-creation.yaml` 的故事正文、acceptance 文本与 `status: draft`；不改历史归档；故事是否 verified 由 Tide gate/verdict 按本 change 的 `acceptance.yaml` 与实测证据判定。