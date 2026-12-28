# Tasks: wanxing-version-pin-evidence

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/wanxing-version-pin-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的 fleet-observer（真实 Express 应用 + 真实 SQLite 账本 + 两个回环 HTTP 上游分别代表 v1 / v2，不触网、不读本机凭据）——`acc-wx-vp-1` 校验 workload 声明（v1 上游）→ 签发 `pinned_version=v1` 的调用方凭据 → 提供者发布 v2（`active_version=v2`，同 tag 改入口 409 `VERSION_ALREADY_PUBLISHED`）→ 已锁凭据调用仍落到 v1 上游（响应头 `X-Wanxing-Version=v1`、响应体 `from=v1`）、未锁平台调用走 v2 上游；回查 `GET /api/fleet/v1/workloads/:id/invocations` 锁定调用 `version=v1`、`caller_kind=workload-key`、`key_id` 可回查、`http_status=200`、`cost.usd=0.003`，`?caller=` 过滤与版本列表 `pinned_keys=1` 吻合；`acc-wx-vp-2` 校验仍有 active 的 v1 锁定凭据时下线 v1 返回 `409 VERSION_IN_USE` 且 `pinned_by` 列出 `{key_id,label,key_prefix}`、v1 仍在线且锁定调用仍成功（不静默切断）；吊销凭据后下线 v1 返回 200 且版本 `status=retired`，之后显式请求 v1 返回 `410 VERSION_RETIRED` 并记为 `outcome=rejected`（无租约 `lease_id=null`、`cost.usd=null` 不计费），已吊销凭据调用返回 `401 INVALID_CALLER_KEY`，active v2 下线仍被拒 `409 VERSION_ACTIVE`；扩展 `scripts/test-wanxing-runtime-stories.mjs` 增加 `us-wx-version-pin.acc-wx-vp-1` / `.acc-wx-vp-2` 判据（复用 `resolveFdWanxingRoot()` 定位兄弟仓检出、支持 `FD_WANXING_ROOT` 覆盖，缺实现或依赖时具名报红不 skip）；新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）与 `specs/wanxing-version-pin-evidence/spec.md`；在 `product-blueprints/wanxing.yaml` 为 `us-wx-version-pin` 登记 `links.changes: [wanxing-version-pin-evidence]` 并追加 history v28（故事正文、status 保持 ready，不手改 verified）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-version-pin --scenario acc-wx-vp-1` 与 `--scenario acc-wx-vp-2`，两条均 `pass`（真跑 fd-wanxing Runtime Plane：acc-wx-vp-1 锁定调用走 v1 上游、未锁调用走 v2、轨迹 `version=v1`/`caller_kind=workload-key`/`key_id` 可回查、`pinned_keys=1`；acc-wx-vp-2 有锁定凭据时 retire v1=409 `VERSION_IN_USE`（`pinned_by` 含 `key_id`/`label`/`key_prefix`）且锁定调用仍走 v1，吊销后 retire v1=200，v1 调用 410 `VERSION_RETIRED` 入拒绝轨迹，active v2 retire=409 `VERSION_ACTIVE`）
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs wanxing-version-pin-evidence`（2 条场景声明 valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing.yaml`（OK — 62 story(ies), version 28）与 `openspec validate wanxing-version-pin-evidence --strict`（Change 'wanxing-version-pin-evidence' is valid）

## Workflow follow-up

- 已用 `openspec archive wanxing-version-pin-evidence --yes` 归档到 `openspec/changes/archive/2026-12-28-wanxing-version-pin-evidence/`，并把 `specs/wanxing-version-pin-evidence/spec.md` 合并进 `openspec/specs/wanxing-version-pin-evidence/spec.md`；故事保持 ready，由 Tide gate/verdict 按证据判定是否 verified。