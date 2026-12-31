# Verify Evidence Bundle — 迭代验证证据 ci-52673391903

- bundle: `tide-iteration-ci-52673391903`
- change: `tide-iteration-ci-52673391903`
- verdict: **pass**
- commit: `9ea3b04e8b06ff5a84baa2f334271e3a7f3c1b39`
- environment: GitHub Actions ubuntu-latest (ci)
- executedAt: 2026-12-30T04:23:07.821Z
- verifier: tide-verification

## Summary

6/6 个蓝图场景绑定通过；commit 9ea3b04e8b06；CI run 52673391903

## Checks

| check | status | command | detail |
| --- | --- | --- | --- |
| evidence-bundle-validation (us-tide-verify-evidence-bundle.A1) | pass | `` |  |
| evidence-bundle-customer-board-api (us-tide-verify-evidence-bundle.A2) | pass | `` |  |
| sprint-central-verify-ci-lease (us-tide-fast-sprint-central-verify.A2) | pass | `` |  |
| verification-loop-core (us-tide-verification-evidence-loop.A1) | pass | `` |  |
| verification-loop-route (us-tide-verification-evidence-loop.A2) | pass | `` |  |
| verification-loop-browser (us-tide-verification-evidence-loop.A3) | pass | `` |  |

## Scenarios

### evidence-bundle-validation — us-tide-verify-evidence-bundle.A1 — 验证证据以可校验、可脱敏的客户证据包交付并在看板可见

- result: **pass**
- evidenceMode: **mock** — 单元测试使用进程内夹具构造验证证据包与 gate 检查，不依赖外部服务。
- acceptance: us-tide-verify-evidence-bundle.A1
- expected: 任意一张 verify 卡（kind=verify 或 taskId 以 --review-verify 结尾）；运行 node scripts/tide-regate.mjs <taskId> --dry-run --json；gate.checks 追加 verify-evidence-bundle 项；缺少/结构非法/篡改/changeId 不符/commit 不在候选链/customerView 不安全/UI 改动未带客户可见截图或视频时 verdict=block 且 missing 含 verify-evidence-bundle；其余四个必选检查 id 不变
- actual: 17 个测试选择器通过，1 个证据附件
- steps:
  1. 运行绑定测试：node:lib/verify-evidence-bundle.test.mjs
  1. 断言场景 A1：任意一张 verify 卡（kind=verify 或 taskId 以 --review-verify 结尾） → 运行 node scripts/tide-regate.mjs <taskId> --dry-run --json
  1. 固化测试结果与附件（sha256/bytes）并写入迭代记录
- artifacts:
  - `artifacts/evidence-bundle-validation/01-lib-verify-evidence-bundle.test.tap` (log, 4281 bytes, sha256 `9d7b39319957…`, internal) — 验证证据包结构与 gate 校验 — lib-verify-evidence-bundle.test.tap

### evidence-bundle-customer-board-api — us-tide-verify-evidence-bundle.A2 — 验证证据以可校验、可脱敏的客户证据包交付并在看板可见

- result: **pass**
- evidenceMode: **mock** — 路由测试使用临时证据根与进程内 Express 服务，验证客户投影与读取链路。
- acceptance: us-tide-verify-evidence-bundle.A2
- expected: 一个已通过 verify-evidence-bundle 校验并提交在 notes/verify-evidence 的 bundle；在运行中的 Facet 看板打开；列表只返回 customerView.visible=true 且脱敏通过的 bundle（其他计入 skipped 且不泄露路径/原因）；点开后连续展示客户标题/结论、场景预期与实测、客户可见截图或视频（经 /api/tide/evidence 200 且图片可加载）；计数只统计客户可见 artifact；刷新与深链均能重现
- actual: 7 个测试选择器通过，1 个证据附件
- steps:
  1. 运行绑定测试：node:facet/verify-evidence-bundle-route.test.mjs
  1. 断言场景 A2：一个已通过 verify-evidence-bundle 校验并提交在 notes/verify-evidence 的 bundle → 在运行中的 Facet 看板打开
  1. 固化测试结果与附件（sha256/bytes）并写入迭代记录
- artifacts:
  - `artifacts/evidence-bundle-customer-board-api/01-facet-verify-evidence-bundle-route.test.tap` (log, 1788 bytes, sha256 `b74017c41036…`, internal) — 看板客户证据 API 与脱敏投影 — facet-verify-evidence-bundle-route.test.tap

### sprint-central-verify-ci-lease — us-tide-fast-sprint-central-verify.A2 — 快捷开发批次集中验证——整批合并后统一跑 GitHub CI 并落证据再进 main

- result: **pass**
- evidenceMode: **mock** — 集中验证测试 mock GitHub CLI 与 CI 运行结果，检验失败不回退、不重复与证据落盘语义。
- acceptance: us-tide-fast-sprint-central-verify.A2
- expected: 集成分支已合并到基于最新远端 main 的 landing 工作树；批次集中验证通过（GitHub Actions ci.yml run 结论 success；显式 --workflow tide-sprint-verify.yml 时为旧专用闸 success；或可注入 verifier 返回真实 ok=true）；先写 schema=tide-sprint-central-verification-record/1 的证据 JSON 到 docs/tide/sprints/<sprintId>/central-verification-<batchId>.json（含 verifiedCommit、packets、verification.verifier 的 runId/runUrl/conclusion/jobs）并独立 commit（evidenceCommit），随后才 push 到 remote main；该批 packet 的 integration 门禁置 passed 且 detail 含 runUrl，只给本批 packet 写 landedAt/landedSha，sprint.integration.verifications 记录完整证据链
- actual: 5 个测试选择器通过，1 个证据附件
- steps:
  1. 运行绑定测试：node:test/sprint-central-verify.test.mjs
  1. 断言场景 A2：集成分支已合并到基于最新远端 main 的 landing 工作树 → 批次集中验证通过（GitHub Actions ci.yml run 结论 success；显式 --workflow tide-sprint-verify.yml 时为旧专用闸 success；或可注入 verifier 返回真实 ok=
  1. 固化测试结果与附件（sha256/bytes）并写入迭代记录
- artifacts:
  - `artifacts/sprint-central-verify-ci-lease/01-test-sprint-central-verify.test.tap` (log, 1348 bytes, sha256 `d517d102fa60…`, internal) — fast-sprint 批次集中 CI 验证与失败不前进 main — test-sprint-central-verify.test.tap

### verification-loop-core — us-tide-verification-evidence-loop.A1 — 测试与蓝图故事固定绑定，CI 验证证据按迭代回写并可追溯

- result: **pass**
- evidenceMode: **mock** — 使用临时工作区、合成蓝图与测试结果夹具检验清单校验、同步、哈希与篡改检出。
- acceptance: us-tide-verification-evidence-loop.A1
- expected: verification/verification.yaml 登记了 blueprint/story/scenario 到测试文件/用例的绑定与证据模式；运行 node scripts/tide-verification.mjs validate 与 node --test lib/tide-verification.test.mjs；未知蓝图/故事/场景、缺失测试文件、重复场景绑定、mock/mixed 缺 note 一律 fail-closed；合法清单可列出映射测试并同步生成带 storyId/scenarioId、测试结果、sha256/bytes 证据附件的 iteration 记录；visual 绑定缺截图或录屏时不得判通过，篡改附件会被 verify 检出
- actual: 10 个测试选择器通过，1 个证据附件
- steps:
  1. 运行绑定测试：node:lib/tide-verification.test.mjs
  1. 断言场景 A1：verification/verification.yaml 登记了 blueprint/story/scenario 到测试文件/用例的绑定与证据模式 → 运行 node scripts/tide-verification.mjs validate 与 node --test lib/tide-verification.test.mjs
  1. 固化测试结果与附件（sha256/bytes）并写入迭代记录
- artifacts:
  - `artifacts/verification-loop-core/01-lib-tide-verification.test.tap` (log, 2204 bytes, sha256 `42dcfda1892a…`, internal) — 验证绑定与迭代记录 fail-closed 核心 — lib-tide-verification.test.tap

### verification-loop-route — us-tide-verification-evidence-loop.A2 — 测试与蓝图故事固定绑定，CI 验证证据按迭代回写并可追溯

- result: **pass**
- evidenceMode: **mock** — 使用临时工作区同步真实文件证据并启动进程内证据路由验证 API。
- acceptance: us-tide-verification-evidence-loop.A2
- expected: CI 跑过映射的 node 测试与 Playwright 浏览器测试并上传 raw artifact；gates/e2e 生成原始结果，verification-evidence job 或 Tide 侧 ingest 执行 scripts/tide-verification.mjs sync/ingest；生成 verification/iterations/<id>/iteration.json、index.json、bundle.json 与 import-receipt.json；通过场景的 criteriaHash 写入蓝图 sidecar，失败或缺失场景在本次迭代中移除旧 tide-verification sidecar 证据，且 verify 重新校验附件哈希/证据包完整性/provenance/客户投影全部通过
- actual: 1 个测试选择器通过，1 个证据附件
- steps:
  1. 运行绑定测试：node:facet/tide-verification-route.test.mjs
  1. 断言场景 A2：CI 跑过映射的 node 测试与 Playwright 浏览器测试并上传 raw artifact → gates/e2e 生成原始结果，verification-evidence job 或 Tide 侧 ingest 执行 scripts/tide-verification.mjs sync/ingest
  1. 固化测试结果与附件（sha256/bytes）并写入迭代记录
- artifacts:
  - `artifacts/verification-loop-route/01-facet-tide-verification-route.test.tap` (log, 598 bytes, sha256 `610a5eddb0e3…`, internal) — 迭代同步与看板客户证据路由 — facet-tide-verification-route.test.tap

### verification-loop-browser — us-tide-verification-evidence-loop.A3 — 测试与蓝图故事固定绑定，CI 验证证据按迭代回写并可追溯

- result: **pass**
- evidenceMode: **mock** — Playwright 用例在本地 facet shell 中通过路由 mock 提供迭代客户证据包，真实渲染看板客户证据页并录制测试录屏。
- acceptance: us-tide-verification-evidence-loop.A3
- expected: 一次迭代已经生成带截图和录屏的客户可见证据包；打开看板客户证据页或迭代目录的 customer-view.html，并运行 node --test facet/tide-verification-route.test.mjs e2e/tide-verification-evidence.spec.js；/api/tide/evidence-bundles 与 /api/tide/evidence-bundle 返回该迭代包，页面展示蓝图故事场景标题、通过状态、截图与录屏入口；e2e 用例真实渲染证据页并留存截图与录屏附件
- actual: 1 个测试选择器通过，2 个证据附件
- steps:
  1. 运行绑定测试：playwright:e2e/tide-verification-evidence.spec.js
  1. 断言场景 A3：一次迭代已经生成带截图和录屏的客户可见证据包 → 打开看板客户证据页或迭代目录的 customer-view.html，并运行 node --test facet/tide-verification-route.test.mjs e2e/tide-verification-evidence
  1. 固化测试结果与附件（sha256/bytes）并写入迭代记录
- artifacts:
  - `artifacts/verification-loop-browser/01-screenshot.png` (screenshot, 121441 bytes, sha256 `07e89ca5b237…`, customer) — 看板客户证据页展示迭代截图与录屏入口 — screenshot
  - `artifacts/verification-loop-browser/02-video.webm` (video, 141585 bytes, sha256 `208bb4b12046…`, customer) — 看板客户证据页展示迭代截图与录屏入口 — video

## Customer view

- title: 迭代验证证据 ci-52673391903
- scenarios: evidence-bundle-validation, evidence-bundle-customer-board-api, sprint-central-verify-ci-lease, verification-loop-core, verification-loop-route, verification-loop-browser
- projection: `customer-view.json` / `customer-view.html`

## Reproduce

```sh
node scripts/tide-verification.mjs verify --iteration-dir verification/iterations/ci-52673391903
```
