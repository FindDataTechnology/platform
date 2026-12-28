---
stories:
  - us-jc-script-structured
---

# video-creation 剧本拆解结构化故事证据：拆解产物三段齐全、可再喂、可逐镜直接渲染

## Stories

- us-jc-script-structured

## Why

`us-jc-script-structured`（一句剧本拆出的分镜与提示词是结构化数据，可直接作为下一步输入）是 draft、没有挂任何 change，也没有活跃/已归档的载体 change——实时缺口扫描（`lib/goal-loop-scanner.js` 的 no-carrier 判定）持续把该故事列为 story gap，蓝图无法把它判成 verified。

仓内已有实现与场景判据（sprint-20261228-073803 pkt-028 落地）：

- `lib/video-creation-script-breakdown.js`：`breakdownScript` 把一句剧本确定性地拆成 `{ shot_no, shot_label, description, prompt }` 分镜结构（`schema=video-creation-script-breakdown/1`），`validateBreakdown` 校验每镜三段齐全与镜号连续、纯 JSON 往返可再喂，`reviseShot` 在同一结构上改写，`toRenderRequest` / `submitShotRender` 把 `shot.prompt` 逐字提交渲染队列；
- `lib/video-creation-script-breakdown.test.mjs`：11 条单测覆盖拆解/校验/改写/渲染提交；
- `scripts/test-video-creation-stories.mjs`：`us-jc-script-structured.acc-jc-12` 与 `.acc-jc-13` 两条场景判据已写好。

缺的是走完 Tide 证据链，且存在一处真实漂移：

- `openspec/changes/` 下没有载体 change 与 `acceptance.yaml` 场景声明；
- `product-blueprints/video-creation.yaml` 的 `us-jc-script-structured` 没有 `links.changes`；
- 2026-12-28 后续落地的 `us-jc-quota-honest` 让 `VideoGenerationJobQueue.submit` 要求已登录调用者（第二参数 `{ user }`，缺登录态报 `LOGIN_REQUIRED`），而 `submitShotRender` 当时没有透传 `options.user`，导致基线上 `lib/video-creation-script-breakdown.test.mjs` 2 条提交渲染用例与 acc-jc-12 / acc-jc-13 探针均报 `LOGIN_REQUIRED`——本 change 一并修正登录态透传，让验收场景真实可跑通。

## What Changes

1. 修正 `lib/video-creation-script-breakdown.js` 的 `submitShotRender`：把调用方传入的 `options.user`（会话身份，不写进拆解产物）透传给 `VideoGenerationJobQueue.submit(payload, { user })`；缺登录态仍由队列按 `LOGIN_REQUIRED` 具名拒绝，不建任务不计费；`shot.prompt` 原样逐字透传不变。
2. 更新 `lib/video-creation-script-breakdown.test.mjs`（提交渲染用例传已登录 `user`，新增「缺 user → LOGIN_REQUIRED 不建任务不计费」用例）与 `scripts/test-video-creation-stories.mjs` 的 acc-jc-12 / acc-jc-13 场景探针（传已登录 `user`；acc-jc-12 增加缺登录态负例）。
3. 新增 `openspec/changes/video-creation-script-structured-evidence/` 载体 change：`acceptance.yaml` 2 条 dotted 场景声明（`us-jc-script-structured.acc-jc-12` / `.acc-jc-13`，`command-succeeds` 绑定到 `node scripts/test-video-creation-stories.mjs --story us-jc-script-structured --scenario <id>`）、`specs/video-creation-script-structured-evidence/spec.md` 规格增量、`tasks.md` / `tasks.yaml`；同步 `openspec/specs/video-creation-script-structured-evidence/spec.md`。
4. 在 `product-blueprints/video-creation.yaml` 为 `us-jc-script-structured` 登记 `links.changes: [video-creation-script-structured-evidence]`（`status: draft` 保持不改），蓝图 `version: 8 → 9`，`updated: 2026-12-29`，追加 `history` v9。
5. 补全工作包文档交付物 `docs/tide/sprints/sprint-20261229-000715/pkt-051-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）。

## 判据口径

- `acc-jc-12`：Given 一句剧本（`web/public/domains.json` video-creation 条目 `demo.sample.body` 的「<风格>｜<一句剧本>」锚，`demo.expected.zh` 声明「分镜 2 镜」、`dossier.quickstart` 声明拆分镜与生成提示词），When `breakdownScript` 拆成分镜与生成提示词，Then 得 2 镜且每镜含镜号（`shot_no`/`shot_label`）、镜头描述（`description`）、提示词（`prompt`）三段齐全（第 0 镜=赛博夜航、第 1 镜=航拍者穿行霓虹夜色中的城市上空，提示词含风格前缀与镜头描述）；纯 JSON 往返经 `validateBreakdown` 逐字段一致（可再喂），空剧本报 `MISSING_SCRIPT`、缺提示词报 `SHOT_MISSING_PROMPT`；逐镜用已登录 `user` 调用 `submitShotRender` 提交 2 个渲染任务，`job.prompt` 与拆解产物逐字一致、各记 1 条 `GENERATE` 计费；缺 `user` 时按 `LOGIN_REQUIRED`（`missing=login`）拒绝且不建任务、不写流水。
- `acc-jc-13`：Given 拆解产物，When 取其中第 0 镜的 `prompt` 一字不改经 `POST /api/v1/pipeline/generate` 直接提交渲染（第 1 镜经 `submitShotRender` 提交，均带已登录会话），Then 受理返回 200 且 `job.prompt` 逐字一致、状态 `running`/进度 0，完成回调产出 `fda63304` / `/domain-demo/video-creation/shot0.png`（1024×1024，仓内真实 PNG 字节）并可经 `GET /api/v1/pipeline/generate/jobs/:jobId/asset` 取回，第 1 镜产出 `a6eabf44` / `/domain-demo/video-creation/shot1.png` 在盘，无需人工改写格式；未知镜号报 `SHOT_NOT_FOUND` 且不建任务，两次提交后恰有 2 个任务 2 条计费。

## 非目标与证据边界

- 不接真实外部 LLM / fd-juchuang-api 线上生成，不伪造线上实测；资产锚用 `web/public/domains.json` 的 `solves[0]` / `demo.expected` 形态与仓内真实在盘 `/domain-demo/video-creation/shot0.png`、`shot1.png`，渲染队列为仓内 `VideoGenerationJobQueue` 账本口径器。
- 鉴权用 harness 注入已登录 `user` 模拟会话（`authEnabled` 关闭时 REST 层以 cell 主人为默认调用者，探针显式传 `user` 更贴近生成需登录的契约）；真实登录网关不在本仓验证范围。
- 不改 `product-blueprints/video-creation.yaml` 的故事正文、两条 Given/When/Then 验收文本与 `status: draft`；不改历史归档；故事是否 verified 由 Tide gate/verdict 按本 change 的 `acceptance.yaml` 与实测证据判定。