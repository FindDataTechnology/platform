# video-creation-script-structured-evidence Specification

## Purpose

锁定 `us-jc-script-structured` 故事的场景判据与双侧登记：一句剧本（quickstart 形态）拆成分镜与生成提示词，每镜含镜号、镜头描述与提示词三段且纯 JSON 可再喂、可逐镜提交渲染（acc-jc-12）；把拆解产物里一镜的提示词直接提交渲染，渲染任务原样接受并产出对应 asset，无需人工改写格式（acc-jc-13）。

## Requirements

### Requirement: us-jc-script-structured 的验收以一句剧本拆出的三段分镜结构与逐镜渲染链路为证据源

video-creation 蓝图的 `us-jc-script-structured` SHALL 以 `lib/video-creation-script-breakdown.js`（`breakdownScript` / `validateBreakdown` / `submitShotRender`）、`lib/video-creation-job-queue.js` 与 `server/routes/video-creation-pipeline.js` 的提示词原样受理/登录态校验链路以及 `scripts/test-video-creation-stories.mjs` 的两条场景判据为验收对象；拆解缺三段、JSON 往返漂移、渲染改写提示词或未产出对应 asset 时 MUST 具名报红。

#### Scenario: 一句剧本拆成三段齐全的可再喂分镜结构并可逐镜提交渲染

- **WHEN** 运行 `node scripts/test-video-creation-stories.mjs --story us-jc-script-structured --scenario acc-jc-12`
- **THEN** 退出 0：以 `web/public/domains.json` video-creation 条目 `demo.sample.body` 的「<风格>｜<一句剧本>」为输入锚（`demo.expected.zh` 声明「分镜 2 镜」、`dossier.quickstart` 声明拆分镜与生成提示词），`breakdownScript` 拆成 2 镜且每镜含 `shot_no`/`shot_label`/`description`/`prompt` 三段（第 0 镜=赛博夜航、第 1 镜=航拍者穿行霓虹夜色中的城市上空，提示词含风格前缀与镜头描述）；纯 JSON 往返经 `validateBreakdown` 逐字段一致，空剧本报 `MISSING_SCRIPT`、缺提示词报 `SHOT_MISSING_PROMPT`；逐镜调用 `submitShotRender` 以已登录 `user` 提交 2 个任务，`job.prompt` 与拆解产物逐字一致、各记 1 条计费；缺 `user` 时队列报 `LOGIN_REQUIRED`（`missing=login`）且不建任务不写流水

#### Scenario: 拆解产物里一镜的提示词直接提交渲染受理并产出对应 asset

- **WHEN** 运行 `node scripts/test-video-creation-stories.mjs --story us-jc-script-structured --scenario acc-jc-13`
- **THEN** 退出 0：取拆解产物第 0 镜的 `prompt` 一字不改经 `POST /api/v1/pipeline/generate` 直接提交，返回 200 且 `job.prompt` 逐字一致、状态 `running`/进度 0；完成回调产出 `fda63304` / `/domain-demo/video-creation/shot0.png`（1024×1024，仓内真实 PNG 字节）并可经 `GET .../jobs/:jobId/asset` 取回；第 1 镜经 `submitShotRender`（传已登录 `user`）原样受理并产出 `a6eabf44` / `/domain-demo/video-creation/shot1.png` 在盘；未知镜号报 `SHOT_NOT_FOUND`，两次提交后恰有 2 个任务 2 条计费

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs video-creation-script-structured-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-jc-script-structured.acc-jc-12`、`us-jc-script-structured.acc-jc-13`）valid；`product-blueprints/video-creation.yaml` 的 `us-jc-script-structured` 的 `links.changes` 含 `video-creation-script-structured-evidence`，且 status 仍为 draft