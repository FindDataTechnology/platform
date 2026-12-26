# Tasks — facet-bdd-acceptance-gate

- [x] 1.1 纯函数 `lib/story-acceptance-audit.js`：场景 id、覆盖门禁（open error / archived warning）、全仓审计、看板汇总
- [x] 1.2 磁盘装配 `scripts/lib/story-acceptance-repo.js` 与审计 CLI `scripts/tide-audit-acceptance.mjs`
- [x] 2.1 补齐 O11 `openspec/changes/archive/2026-12-26-facet-collab-metrics-regression/acceptance.yaml` 并实跑两条场景命令
- [x] 3.1 门禁升级：`check-product-blueprint changes` 全场景覆盖 error、`tide-archive-sweep` 归档前覆盖校验、测试夹具与断言同步
- [x] 4.1 读面：`buildBoard` 读取声明、`boardDocument` 输出 `acceptance`/`scenarioCoverage`、`/api/tide/stories` 透传
- [x] 4.2 看板：`observability.html#bdd-acceptance` 覆盖率卡片与缺声明故事清单 + 静态测试
- [x] 5.1 文档：`docs/bdd-acceptance-coverage.md`、蓝图 v12 新故事、OpenSpec 提案与增量 spec
- [x] 6.1 真实运行面验证（broker/API/看板截图）、提交推送、归档与 Tide 台账收口