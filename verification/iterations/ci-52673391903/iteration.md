# Tide 验证迭代记录 — ci-52673391903

- commit: `9ea3b04e8b06ff5a84baa2f334271e3a7f3c1b39`
- run: `52673391903` (https://github.com/FindDataTechnology/platform/actions/runs/52673391903)
- executedAt: 2026-12-30T04:23:07.821Z
- verdict: **pass**
- summary: 6/6 bindings passed; 3 stories / 6 scenarios

| Binding | Story.Scenario | Status | Tests | Artifacts | Note |
| --- | --- | --- | --- | --- | --- |
| evidence-bundle-validation | us-tide-verify-evidence-bundle.A1 | pass | 17 | log:artifacts/evidence-bundle-validation/01-lib-verify-evidence-bundle.test.tap | 单元测试使用进程内夹具构造验证证据包与 gate 检查，不依赖外部服务。 |
| evidence-bundle-customer-board-api | us-tide-verify-evidence-bundle.A2 | pass | 7 | log:artifacts/evidence-bundle-customer-board-api/01-facet-verify-evidence-bundle-route.test.tap | 路由测试使用临时证据根与进程内 Express 服务，验证客户投影与读取链路。 |
| sprint-central-verify-ci-lease | us-tide-fast-sprint-central-verify.A2 | pass | 5 | log:artifacts/sprint-central-verify-ci-lease/01-test-sprint-central-verify.test.tap | 集中验证测试 mock GitHub CLI 与 CI 运行结果，检验失败不回退、不重复与证据落盘语义。 |
| verification-loop-core | us-tide-verification-evidence-loop.A1 | pass | 10 | log:artifacts/verification-loop-core/01-lib-tide-verification.test.tap | 使用临时工作区、合成蓝图与测试结果夹具检验清单校验、同步、哈希与篡改检出。 |
| verification-loop-route | us-tide-verification-evidence-loop.A2 | pass | 1 | log:artifacts/verification-loop-route/01-facet-tide-verification-route.test.tap | 使用临时工作区同步真实文件证据并启动进程内证据路由验证 API。 |
| verification-loop-browser | us-tide-verification-evidence-loop.A3 | pass | 1 | screenshot:artifacts/verification-loop-browser/01-screenshot.png<br>video:artifacts/verification-loop-browser/02-video.webm | Playwright 用例在本地 facet shell 中通过路由 mock 提供迭代客户证据包，真实渲染看板客户证据页并录制测试录屏。 |

Customer bundle: `bundle.json` (customerVisible=true)
