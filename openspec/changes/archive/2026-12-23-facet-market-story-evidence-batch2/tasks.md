# 任务：facet-market-story-evidence-batch2

- [x] 1.1 facet-market 的 2 条 ready 故事 4 个场景写成真实断言探针
  - `scripts/test-facet-market-stories.mjs`：免登路由真请求、`loadListedPacks` 匿名准入、真 CLI `facet install --target` 落地 + `installed.json`、安装输出下一步与 NextStepsFooter 锚点
- [x] 1.2 场景证据声明与蓝图挂接
  - `openspec/changes/facet-market-story-evidence-batch2/acceptance.yaml`：4 条 `command-succeeds`
  - `product-blueprints/facet-market.yaml`：us-fm-anonymous-browse / us-fm-install-from-listing 的 links.changes 挂本 change

验证：4 条探针逐一实跑全绿；`check-story-acceptance-decl.mjs facet-market-story-evidence-batch2` 通过；`openspec validate facet-market-story-evidence-batch2 --strict` 通过。