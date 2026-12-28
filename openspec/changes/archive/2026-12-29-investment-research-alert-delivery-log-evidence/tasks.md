# Tasks: investment-research-alert-delivery-log-evidence

## 1. 故事证据载体与双侧登记

- [x] 1.1 新增 `scripts/capture-investment-research-alert-delivery-log.mjs`：起真实 loopback HTTP 路由（真实 `registerInvestmentAlertDeliveryLogRoutes` + 真实 `createAlertDeliveryLog`，JSON 文件真实落盘）并连真实 loopback webhook sink（真实 `lib/notification-channels` 投递）：触发两条订阅告警 → 查投递日志逐条核对 `triggeredAt` / `deliveredAt` / `receipt.status=delivered`（acc-inv-ad-1）；webhook 指向无监听端口（渠道不可达）触发告警 → 失败记录含原因且 `deliveredAt=null` → 同端口恢复真实 sink 后重试成功追加 `kind=redelivery` 补投记录且原失败记录保留 → 再次重试 409 `NO_FAILED_DELIVERY`（acc-inv-ad-2）；写出带日期回执 `openspec/changes/investment-research-alert-delivery-log-evidence/receipts/alert-delivery-log-2026-12-29.json`
- [x] 1.2 增强 `scripts/test-investment-research-stories.mjs` 的 `us-inv-alert-delivery-log.acc-inv-ad-1` / `.acc-inv-ad-2`：读取带日期回执做结构断言 + 负例自证（去日期/改日期、投递时间置空、回执状态改 failed、触发时间改错、删条目、webhook 数改 0；失败带投递时间、抹掉原因、查日志改 delivered、补投 kind 改 initial、`redeliveryOf` 改错、补投丢时间、原失败被覆盖、再次重试改 200 均判红），并用回执里的真实输入经真实 loopback HTTP 路由复跑真实 `lib/alert-delivery-log.js` + 路由 + 真实 webhook sink；回执路径同时兼容 active 与 archive
- [x] 1.3 新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`specs/investment-research-alert-delivery-log-evidence/spec.md` 规格增量，以及 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）
- [x] 1.4 在 `product-blueprints/investment-research.yaml` 为 `us-inv-alert-delivery-log` 登记 `links.changes: [investment-research-alert-delivery-log-evidence]` 并追加 history v13（version 12 → 13，updated 2026-12-29；故事正文、acceptance 与 `status: draft` 保持不变，不手改 verified）

## 2. 验证

- [x] 2.1 `node scripts/capture-investment-research-alert-delivery-log.mjs` → 回执生成（date=2026-12-29，delivered_entries=2，failed_reason=network_error: fetch failed (ECONNREFUSED)，redelivery_of=原失败 deliveryId，退出码 0）
- [x] 2.2 `node scripts/check-story-acceptance-decl.mjs investment-research-alert-delivery-log-evidence` → `investment-research-alert-delivery-log-evidence: 2 scenario declaration(s) valid`（退出码 0）
- [x] 2.3 `node scripts/test-investment-research-stories.mjs --story us-inv-alert-delivery-log --scenario acc-inv-ad-1` 与 `--scenario acc-inv-ad-2` 均 `pass`（退出码 0；回执结构断言 + 负例自证 + 真实 loopback HTTP 复跑）
- [x] 2.4 `node --test test/investment-alert-delivery-log.test.mjs` → tests 3 / pass 3 / fail 0
- [x] 2.5 `node scripts/test-investment-research-stories.mjs --all` → investment-research 全部场景判据 pass（退出码 0）
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/investment-research.yaml` → `product-blueprints/investment-research.yaml: OK — 10 story(ies), version 13`，✔ strict 通过
- [x] 2.7 `openspec validate investment-research-alert-delivery-log-evidence --strict` → `Change 'investment-research-alert-delivery-log-evidence' is valid`（退出码 0）
- [x] 2.8 `node --check scripts/capture-investment-research-alert-delivery-log.mjs && node --check scripts/test-investment-research-stories.mjs && git diff --check` → 语法通过、无空白错误（退出码 0）

## Workflow follow-up

- 归档时用 `openspec archive investment-research-alert-delivery-log-evidence --yes` 把 change 移入
  `openspec/changes/archive/2026-12-29-investment-research-alert-delivery-log-evidence/`，并将
  `specs/investment-research-alert-delivery-log-evidence/spec.md` 合并进
  `openspec/specs/investment-research-alert-delivery-log-evidence/spec.md`；故事 `status` 保持 `draft`，
  由 Tide gate/证据链判定 verified。
- 归档后 `scripts/test-investment-research-stories.mjs` 自动解析 archive 下的回执路径。
