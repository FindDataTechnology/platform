# Tasks: wanxing-listing-review-evidence

## 1. 故事证据载体与双侧登记

- [x] 1.1 新增 `scripts/wanxing-listing-review-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的 fleet-observer 与 wanxing-facade 公开目录路由（真实 Express 应用 + 真实 SQLite 账本 + 回环 HTTP 上游，不触网、不读本机凭据），真跑两条场景——`acc-wx-lr-1`：声明带 `unit_price_usd=0.015` 定价与 `calling_method` 调用方式的服务 `wx-listing-review` → 提交上架 `pending`（observer 与匿名公开目录均不可见）→ 审核驳回 `rejected` + `rejection_reason` → 公开目录列表无该服务、目录详情 404 `CATALOG_WORKLOAD_NOT_FOUND`（observer 与匿名公开面同判），提供者侧 workload 视图与 `listings?status=rejected` 可见未过审原因且 `listed=false`；`acc-wx-lr-2`：同一服务驳回后重新提交并审核通过 `approved` → observer 与匿名公开目录列表/详情均出现 `wx-listing-review`，`pricing`/`calling_method`/`description`/`category`/`display_name`/`kind`/`owner` 与提交一致，`entry.stable_path=/api/fleet/v1/workloads/wx-listing-review/entry`
- [x] 1.2 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wx-listing-review.acc-wx-lr-1` / `acc-wx-lr-2` 判据；复用 `resolveFdWanxingRoot` 定位兄弟仓 `fd-wanxing` 检出（支持 `FD_WANXING_ROOT` 覆盖并扫描 `git worktree list`，无可运行检出时在临时目录检出钉住提交 `d88d9f9` 复用 `node_modules`，跑完清理），并校验检出确含上架审核闸实现（`function submitListing(`/`function rejectListing(`/`CATALOG_WORKLOAD_NOT_FOUND` 与 `workloads/:id/listing/submit`、`/catalog/workloads`、`/api/wanxing/v1/catalog/workloads`）；缺失或断言失败具名报红（不 skip、不静态锚）
- [x] 1.3 新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`specs/wanxing-listing-review-evidence/spec.md` 规格增量，以及 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）
- [x] 1.4 在 `product-blueprints/wanxing.yaml` 为 `us-wx-listing-review` 登记 `links.changes: [wanxing-listing-review-evidence]` 并追加 history v34（version 33 → 34，updated 2026-12-29；故事正文、acceptance 与 status 保持 ready，不手改 verified）；不触碰 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js` 等并发冲突文件

## 2. 验证

- [x] 2.1 运行 `node scripts/check-story-acceptance-decl.mjs wanxing-listing-review-evidence` → `wanxing-listing-review-evidence: 2 scenario declaration(s) valid`（exit 0）
- [x] 2.2 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-listing-review --scenario acc-wx-lr-1` → `pass us-wx-listing-review.acc-wx-lr-1`（exit 0；真跑 fd-wanxing Runtime Plane + 公开目录面：pending 与 rejected 两阶段 observer 与匿名公开目录均不可见、详情 404 `CATALOG_WORKLOAD_NOT_FOUND`，提供者侧 `rejection_reason` 可见且 `listed=false`）
- [x] 2.3 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-listing-review --scenario acc-wx-lr-2` → `pass us-wx-listing-review.acc-wx-lr-2`（exit 0；同一服务驳回后重新提交并审核通过，observer 与匿名公开目录列表/详情均出现且字段与提交一致）
- [x] 2.4 运行 `node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing.yaml` → `product-blueprints/wanxing.yaml: OK — 62 story(ies), version 34`，✔ strict 通过（exit 0）
- [x] 2.5 运行 `openspec validate wanxing-listing-review-evidence --strict` → `Change 'wanxing-listing-review-evidence' is valid`（exit 0）
- [x] 2.6 运行 `node --test lib/story-evidence-decl.test.js lib/story-acceptance-audit.test.js` → tests 13 / pass 13 / fail 0（exit 0）
- [x] 2.7 运行 `node_modules/.bin/biome check scripts/wanxing-listing-review-probe.mjs scripts/test-wanxing-runtime-stories.mjs` 与 `git diff --check` → 均 exit 0

## 3. 诚实边界 / 未做

- [x] 3.1 不改兄弟仓 `fd-wanxing` 的代码或测试；探针真跑依赖其含上架审核闸实现（Runtime Plane v6+）且依赖已安装的检出（支持 `FD_WANXING_ROOT` 覆盖），找不到实现/依赖时具名报红而非 skip
- [x] 3.2 不改 `product-blueprints/wanxing.yaml` 的故事正文、验收文本与 `status: ready`（不手改 verified，由 Tide 证据链判定）
- [x] 3.3 不执行生产写入或读取本机生产凭据；探针只在 127.0.0.1 起真实 observer/facade/上游实例与临时 SQLite 数据根，不触网

## Workflow follow-up

- 归档时用 `openspec archive wanxing-listing-review-evidence --yes` 把 change 移入
  `openspec/changes/archive/2026-12-29-wanxing-listing-review-evidence/`，并将
  `specs/wanxing-listing-review-evidence/spec.md` 合并进
  `openspec/specs/wanxing-listing-review-evidence/spec.md`；故事 status 保持 ready，
  由 Tide gate/证据链判定 verified。