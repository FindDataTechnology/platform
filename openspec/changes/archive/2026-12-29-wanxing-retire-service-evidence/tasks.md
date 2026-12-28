# Tasks: wanxing-retire-service-evidence

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/wanxing-retire-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的 fleet-observer（真实 Express 应用 + 真实 SQLite 账本 + 127.0.0.1 回环 HTTP 上游，不触网、不读本机凭据），覆盖 `acc-wx-retire-1`（声明→上架提交→审核通过→调用方凭据订阅并成功调用；空 `migration_advice` 400 `INVALID_RETIREMENT`；下架后公开目录为空、详情 404 `CATALOG_WORKLOAD_NOT_FOUND`、`retirement.subscribers_notified` 含存量订阅者、平台 token 与调用方凭据调用均 410 `WORKLOAD_RETIRED` 且 `error.migration_advice`/`error.migration{advice,reason,retired_at}` 完整、上游零触达）与 `acc-wx-retire-2`（下架前 2 笔计费调用 + 结算 `amount_usd=0.02`；下架后 `usage.calls_total=2`/`cost.usd=0.02`、轨迹保留原调用、结算列表/明细保留 2 条原始调用且 `reconciliation.matches_amount=true`、SLA calls=2）
- [x] 1.2 扩展 `scripts/test-wanxing-runtime-stories.mjs`：注册 `us-wx-retire-service.acc-wx-retire-1` / `us-wx-retire-service.acc-wx-retire-2` 判据，复用 `resolveFdWanxingRoot` 定位含依赖的 `fd-wanxing` 检出（`FD_WANXING_ROOT` 可覆盖、扫描兄弟仓与 `git worktree list` 检出，缺失时临时检出回执钉住提交 `d88d9f9` 并复用 `node_modules`），找不到实现/依赖或断言失败具名 `fail` 非零退出，不 skip
- [x] 1.3 新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 场景声明覆盖 `us-wx-retire-service.acc-wx-retire-1/acc-wx-retire-2`）、`specs/wanxing-retire-service-evidence/spec.md` 规格增量、`proposal.md`、`tasks.yaml`、`.openspec.yaml`
- [x] 1.4 `product-blueprints/wanxing.yaml` 为 `us-wx-retire-service` 登记 `links.changes: [wanxing-retire-service-evidence]`，追加 history v31（updated 2026-12-29）；故事正文、acceptance 文本与 `status: ready` 保持不变（不手改 verified）

## 2. 验证

- [x] 2.1 `node scripts/check-story-acceptance-decl.mjs wanxing-retire-service-evidence` → `wanxing-retire-service-evidence: 2 scenario declaration(s) valid`（exit 0）
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-retire-service --scenario acc-wx-retire-1` → `pass us-wx-retire-service.acc-wx-retire-1: ok acc-wx-retire-1 (fd-wanxing=/Users/chengsishi/finddata/fd-wanxing-wt-managed-health-20261229): 目录移除；存量订阅者在 subscribers_notified；平台 token 与调用方凭据调用均 410 WORKLOAD_RETIRED + error.migration_advice/error.migration（advice/reason/retired_at），上游零触达`（exit 0）
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-retire-service --scenario acc-wx-retire-2` → `pass us-wx-retire-service.acc-wx-retire-2: ok acc-wx-retire-2 (...): 下架后 usage.calls_total=2/cost.usd=0.02；结算列表与明细保留 2 条下架前调用、amount=0.02、reconciliation.matches_amount=true；SLA calls=2`（exit 0）
- [x] 2.4 `openspec validate wanxing-retire-service-evidence --strict` → `Change 'wanxing-retire-service-evidence' is valid`（exit 0）；`node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing.yaml` 通过

## Workflow follow-up

- 归档时把 `specs/wanxing-retire-service-evidence/spec.md` 合并到 `openspec/specs/wanxing-retire-service-evidence/spec.md`；故事 status 保持 ready，由 Tide gate/证据链判定 verified。
