# Tasks — crawl-capability-portable

- [x] 1.1 渲染一致性探针 + 本地运行手册骨架（交付：probe-crawl-render-parity.mjs + 其测试 + runbook 首版）
- [x] 1.2 本地 交付包（compose.yaml + install.sh + .env.local.example + runbook 完稿）
- [x] 2.1 验证岗：真实源 ≥3 个在本地形态跑通、落库 rows>0、加源不触 runner（judgment 卡）
  说明：已在 cheap9（Docker 29.9.3 + Compose v5.7.1）按 runbook 三步实测：carbon-monitor / chinabond-monthly / agri-casde 三个真实源经 compose runner 均落库 success/ok/rows=100；scheduler 到期触发 carbon-monitor 成功；运行中新增 agri-live-add 仅写 sources 目录、未改 compose/runner，下一 tick 自动发现并 success/ok/rows=100；最终 6 条 run 全部 success、crawl_items=600。完整证据见 notes/local-run-evidence.md。
