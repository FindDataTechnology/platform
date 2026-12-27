# Tasks: wanxing-call-trace-evidence

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/wanxing-call-trace-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的 fleet-observer（真实 Express 应用 + 真实 SQLite 账本 + 回环 HTTP 上游，不触网、不读本机凭据），经统一稳定入口 `/api/fleet/v1/workloads/:id/entry/*` 发起调用后回查 `/api/fleet/v1/workloads/:id/invocations`——`acc-wx-trace-1` 校验 `since`/`until` 时间窗与 `?caller=` 过滤命中、记录含 `started_at`/`ended_at`/`duration_ms`/`caller`/`caller_kind=workload-key`/`key_id`/`http_status`/`outcome`/`cost.usd`、全量轨迹与 `usage.calls_total`/`cost.usd` 对账 `reconciliation.matches_usage=true`；`acc-wx-trace-2` 校验无凭据调用 401 `AUTH_REQUIRED` 后轨迹存在 `outcome=rejected`/`error_code=AUTH_REQUIRED`/`http_status=401` 记录（带调用方提示记 `caller`，无提示记 `unauthenticated`）、无租约 `cost.usd=null` 不静默丢弃也不计费、`?outcome=rejected` 过滤命中；扩展 `scripts/test-wanxing-runtime-stories.mjs` 增加 `us-wx-call-trace.acc-wx-trace-1` / `.acc-wx-trace-2` 判据（支持 `FD_WANXING_ROOT` 覆盖并扫描 `git worktree list` 检出，缺实现/依赖或断言失败具名报红不 skip）；新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）与 `specs/wanxing-call-trace-evidence/spec.md`；在 `product-blueprints/wanxing.yaml` 为 `us-wx-call-trace` 登记 `links.changes: [wanxing-call-trace-evidence]` 并追加 history v27（故事正文、status 保持 ready，不手改 verified）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-call-trace --scenario acc-wx-trace-1` 与 `--scenario acc-wx-trace-2`，两条均 `pass`（真跑 fd-wanxing Runtime Plane：时间窗/调用方回查命中、cost=0.0025 与 `usage.calls_total=2`/`cost.usd=0.005` 对账 `matches_usage=true`；401 拒绝记录 `total=3`（rejected=2/ok=1）、无租约不计费、`usage.calls_total=1`/`calls_rejected=2` 对账 `matches_usage=true`）
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs wanxing-call-trace-evidence`（2 条场景声明 valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing.yaml`、`node scripts/check-product-blueprint.mjs changes --strict` 与 `openspec validate wanxing-call-trace-evidence --strict`

## Workflow follow-up

- 已用 `openspec archive wanxing-call-trace-evidence --yes` 归档到 `openspec/changes/archive/2026-12-28-wanxing-call-trace-evidence/`，并把 `specs/wanxing-call-trace-evidence/spec.md` 合并进 `openspec/specs/wanxing-call-trace-evidence/spec.md`；故事保持 ready，由 Tide gate/verdict 按证据判定是否 verified。