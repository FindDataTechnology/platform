# Tasks: wanxing-sla-readout-evidence

## 1. 故事证据载体与双侧登记

- [x] 1.1 [implement / tide-implementer] 新增 `scripts/wanxing-sla-readout-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的 fleet-observer 与 wanxing-facade 公开目录路由（真实 Express 应用 + 真实 SQLite 账本 + 真实回环 HTTP 上游，不触网、不读本机凭据），真跑两条场景：`acc-wx-sla-1` 上架服务（`sla_target=0.99`）经稳定入口产生 2 ok + 1 failed（20/30/60ms）与 1 笔 401 拒绝调用 → 公开目录列表/详情 `sla_window` 与默认 `/sla` 一致（24h 窗口 calls=3/ok=2/failed=1/availability=0.6667、P50/P95/max=30/60/60ms）、显式 1h 窗口起点移动且只计窗口内 2 笔、3h/168h 可用、非法窗口 400 `INVALID_QUERY`、目录页 `CatalogView.jsx` 渲染面含 SLA 读数与「暂无数据」分支；`acc-wx-sla-2` 刚上架零调用服务在目录列表/详情、workload 视图与 `/sla`（24h/1h/168h）均 calls=0、availability=null、latency 全 null、target=null（不编造 100%/0ms），401 被拒调用不触达上游且读数仍 null
- [x] 1.2 [implement / tide-implementer] 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wx-sla-readout.acc-wx-sla-1` / `us-wx-sla-readout.acc-wx-sla-2` 判据；`resolveFdWanxingRoot` 支持 `feature: "sla-readout"` 校验检出确含 SLA 实现（`function slaFor(` 与 `workloads/:id/sla` 路由）并定位兄弟仓 `fd-wanxing` 检出（支持 `FD_WANXING_ROOT` 覆盖并扫描 `git worktree list`），缺失或断言失败时具名报红（不 skip、不静态锚）
- [x] 1.3 [implement / tide-implementer] 新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 场景声明，目标为 `scripts/test-wanxing-runtime-stories.mjs --story us-wx-sla-readout --scenario acc-wx-sla-1/2`）与 `specs/wanxing-sla-readout-evidence/spec.md` 规格增量，并补齐 `proposal.md` / `tasks.yaml` / `.openspec.yaml`
- [x] 1.4 [implement / tide-implementer] 在 `product-blueprints/wanxing.yaml` 的 `us-wx-sla-readout` 登记 `links.changes: [wanxing-sla-readout-evidence]`，version 31→32、追加 history v32（2026-12-29）；故事正文、`status: ready` 与验收场景不变（不手改 verified）

## 2. 验证

- [x] 2.1 [verify / tide-verifier] `node scripts/check-story-acceptance-decl.mjs wanxing-sla-readout-evidence` → `wanxing-sla-readout-evidence: 2 scenario declaration(s) valid`（exit 0）
- [x] 2.2 [verify / tide-verifier] `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-sla-readout --scenario acc-wx-sla-1` → `pass us-wx-sla-readout.acc-wx-sla-1`（exit 0；fd-wanxing 检出含 SLA 实现与依赖，24h 窗口 calls=3/ok=2/failed=1/availability=0.6667、P50=30/P95=60/max=60ms，显式 1h 窗口只计 2 笔且起点移动，3h 回到 3 笔，168h 可用，非法窗口 400 `INVALID_QUERY`）
- [x] 2.3 [verify / tide-verifier] `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-sla-readout --scenario acc-wx-sla-2` → `pass us-wx-sla-readout.acc-wx-sla-2`（exit 0；零调用服务各窗口 calls=0、availability=null、latency_ms 全 null，不编造 100%/0ms；401 被拒不触达上游且读数仍 null；目录页「暂无数据」分支存在）
- [x] 2.4 [verify / tide-verifier] `node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing.yaml` → `product-blueprints/wanxing.yaml: OK — 62 story(ies), version 32`，✔ strict 通过（exit 0）
- [x] 2.5 [verify / tide-verifier] `openspec validate wanxing-sla-readout-evidence --strict` → `Change 'wanxing-sla-readout-evidence' is valid`（exit 0）

## 3. 收尾归档（pkt-051）

- [x] 3.1 补齐 `tasks.md` 可核对勾选清单（此前只有 `tasks.yaml`，`openspec list` 显示 No tasks）；给 delta spec 补 `## Purpose`（避免 openspec archive 给新建主规格落占位 Purpose），Requirement / Scenario 正文不变；`openspec validate wanxing-sla-readout-evidence --strict` 复核 valid
- [x] 3.2 执行 `openspec archive wanxing-sla-readout-evidence --yes --json`：活跃 change 整体迁入 `openspec/changes/archive/2026-12-29-wanxing-sla-readout-evidence/`，规格增量（4 条 Requirement / 4 个 Scenario）合并进新建主规格 `openspec/specs/wanxing-sla-readout-evidence/spec.md`；归档后复跑 acc-wx-sla-1 / acc-wx-sla-2、声明校验、蓝图 strict、主规格 strict 校验与归档卫生检查

## 4. 诚实边界 / 未做

- [x] 4.1 不改兄弟仓 `fd-wanxing` 的代码或测试；探针真跑依赖其含 SLA 实现（`function slaFor(` 与 `workloads/:id/sla` 路由）且依赖已安装的检出（支持 `FD_WANXING_ROOT` 覆盖），找不到实现/依赖时具名报红而非 skip
- [x] 4.2 不改 `product-blueprints/wanxing.yaml` 的故事正文、验收文本与 `status: ready`（不手改 verified，由 Tide 证据链判定）；不改 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js` 等并发冲突文件
- [x] 4.3 不执行生产写入或读取本机生产凭据；探针只在 127.0.0.1 起真实 observer/facade/上游实例与临时 SQLite 数据根，不触网

## Workflow follow-up

- 故事 `us-wx-sla-readout` 的 `status` 保持 `ready`，由 Tide gate/verdict 按 `acceptance.yaml` 与场景证据结算 verified。
- 归档后主规格位于 `openspec/specs/wanxing-sla-readout-evidence/spec.md`，归档 change 保留在 `openspec/changes/archive/2026-12-29-wanxing-sla-readout-evidence/`。