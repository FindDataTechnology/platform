# Tasks — crawl-capability-portable

- [x] 1.1 渲染一致性探针 + 本地运行手册骨架（交付：probe-crawl-render-parity.mjs + 其测试 + runbook 首版）
- [x] 1.2 本地 交付包（compose.yaml + install.sh + .env.local.example + runbook 完稿）
- [ ] 2.1 验证岗：真实源 ≥3 个在本地形态跑通、落库 rows>0、加源不触 runner（judgment 卡）
  说明：真实源（carbon-monitor）经 scheduler 落库 rows=100 已实测；空机器 docker 三步因本机无 docker 记 BLOCKED(needs-environment)，解除条件见 notes/local-run-evidence.md。
