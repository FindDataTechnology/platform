# Tasks: investment-research-alert-backtest-evidence

## 1. 故事证据载体与双侧登记

- [x] 1.1 新增 `scripts/capture-investment-research-alert-backtest.mjs`：起真实 loopback HTTP 路由（真实 `registerInvestmentAlertBacktestRoutes` + 真实 `AlertHistoryArchive`），经 REST 写入 2026-01-01..2026-01-10 固定日观测（10,11,12,15,13,9,12,16,18,11）→ 回放 `gt 13`（触发 3 次：01-04=15、01-08=16、01-09=18）→ `remove-range` 删除 2026-01-05..2026-01-07（3 天）→ 覆盖检查与再次回放（缺失区间 +「基于不完整数据」标注）→ 写出带日期回执 `openspec/changes/investment-research-alert-backtest-evidence/receipts/alert-backtest-2026-12-29.json`；全程 `notifications_sent=0`、notify/deliver 回调 0 次、回放库无 import 且不引用通知/投递模块
- [x] 1.2 增强 `scripts/test-investment-research-stories.mjs` 的 `us-inv-alert-backtest.acc-inv-bt-1` / `.acc-inv-bt-2`：读取带日期回执做结构断言 + 负例自证（去日期/改日期、改时点、清空摘要、通知数/回调/import 数篡改、complete 改 true、去掉不完整标注、抹掉缺失区间、缺口 removed 改 0 均判红），并用回执的真实输入经真实 loopback HTTP 路由复跑真实 `lib/investment-alert-backtest.js` + 路由；回执路径同时兼容 active 与 archive
- [x] 1.3 新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`specs/investment-research-alert-backtest-evidence/spec.md` 规格增量，以及 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）
- [x] 1.4 在 `product-blueprints/investment-research.yaml` 为 `us-inv-alert-backtest` 登记 `links.changes: [investment-research-alert-backtest-evidence]` 并追加 history v10（version 9 → 10，updated 2026-12-29；故事正文、acceptance 与 `status: draft` 保持不变，不手改 verified）

## 2. 验证

- [x] 2.1 `node scripts/capture-investment-research-alert-backtest.mjs` → 回执生成（date=2026-12-29，complete_triggers=3，incomplete_triggers=3（基于不完整数据），missing_days=3，notifications_sent=0，退出码 0）
- [x] 2.2 `node scripts/check-story-acceptance-decl.mjs investment-research-alert-backtest-evidence` → `investment-research-alert-backtest-evidence: 2 scenario declaration(s) valid`（退出码 0）
- [x] 2.3 `node scripts/test-investment-research-stories.mjs --story us-inv-alert-backtest --scenario acc-inv-bt-1` 与 `--scenario acc-inv-bt-2` 均 `pass`（退出码 0；回执结构断言 + 负例自证 + 真实 loopback HTTP 复跑）
- [x] 2.4 `node --test lib/investment-alert-backtest.test.mjs server/routes/investment-alert-backtest.test.js` → tests 12 / pass 12 / fail 0
- [x] 2.5 `node scripts/test-investment-research-stories.mjs --all` → investment-research 全部 14 条场景判据 pass（退出码 0）
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/investment-research.yaml` → `product-blueprints/investment-research.yaml: OK — 10 story(ies), version 10`，✔ strict 通过
- [x] 2.7 `openspec validate investment-research-alert-backtest-evidence --strict` → `Change 'investment-research-alert-backtest-evidence' is valid`（退出码 0）
- [x] 2.8 `node --check scripts/capture-investment-research-alert-backtest.mjs && node --check scripts/test-investment-research-stories.mjs && git diff --check` → 语法通过、无空白错误（退出码 0）

## Workflow follow-up

- 归档时用 `openspec archive investment-research-alert-backtest-evidence --yes` 把 change 移入
  `openspec/changes/archive/2026-12-29-investment-research-alert-backtest-evidence/`，并将
  `specs/investment-research-alert-backtest-evidence/spec.md` 合并进
  `openspec/specs/investment-research-alert-backtest-evidence/spec.md`；故事 `status` 保持 `draft`，
  由 Tide gate/证据链判定 verified。
- 归档后 `scripts/test-investment-research-stories.mjs` 自动解析 archive 下的回执路径。