# 任务：fix-ci-ci-20261220

- [x] 1.1 复现并定位 `CI` 失败根因，最小改动修复（验证：`gh run view 50568332819 -R FindDataTechnology/platform --log-failed >/dev/null` rc=0；根因 = 快照 `4faee48f`（base `gitee/main 90e669aea`）含 area 分档热补 `4780df11a7` 但不含测试同步 `cf76c77046`，`lib/ci-path-tier.test.mjs:48` 仍期望 `code+all` 而 `server/tide-gate.js` 已是 `area+gates`；本卡把 `scripts/unit-shard.mjs::isTideFacetAreaFile` 收敛为 `lib/ci-path-tier.js::isAreaPath` 的别名（单一真源）并补两条真实清单对拍断言——旧副本下 20/21（红），单源下 21/21 绿；`node --test scripts/test-ci-tiered-plan.mjs` 13/13、`node --test scripts/test-unit-shard-coverage.mjs scripts/test-unit-shard-safety.mjs` 12/12、`node scripts/unit-shard.mjs --check-split 8 --area tide-facet` 150 文件严格划分）
- [ ] 2.1 审核
- [ ] 3.1 验证：`CI` 在公开仓跑绿
