# 任务：fix-ci-ci-20261215-4

- [x] 1.1 复现并定位 `CI` 失败根因，最小改动修复
  验证：`gh run view 49508400227 -R FindDataTechnology/platform --log-failed`（rc=0，实捕 shard5/6 三 FAIL 文件）；本地复现 `node --test fd-payments/test/credential-boundary.test.mjs` 修前 7/8 红（「市场资金口径被改动」11 钉全缺——测试读 gateway/market.js 旧 shim，实现已搬 packages/facet-market/src/market.js），改读真身后 8/8 绿；同族 scripts/test-market-revenue-share.mjs + test-market-unlined.mjs 已由基线 f2b120f05 修复（17/17 绿复跑确认）。根因=判据读源文本的路径没跟搬家走，最小 diff=fd-payments/test/credential-boundary.test.mjs 一处路径+注释。
- [ ] 2.1 审核
- [ ] 3.1 验证：`CI` 在公开仓跑绿
