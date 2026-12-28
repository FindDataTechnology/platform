---
stories:
  - us-wx-version-pin
---

# Change: wanxing-version-pin-evidence

## Why

`product-blueprints/wanxing.yaml` 的 `us-wx-version-pin`（服务版本可锁定，调用方不被静默升级）已是 ready，但 `links.changes` 为空，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap（no-carrier），两条验收场景 `acc-wx-vp-1` / `acc-wx-vp-2` 没有可复跑的证据生产者。

Runtime Plane v4（版本锁定 + 调用方凭据）的实现已经落在兄弟仓 `fd-wanxing` 并已生产实测（蓝图 history v7：`fd-wanxing@7ecfda2`）：workload 发布不可变版本（`POST /api/fleet/v1/workloads/:id/versions {version, entry_url}`，active_version 默认 v1），调用方凭据可绑定 `pinned_version`，入口鉴权同时接受平台 token 与 `wxk_` 调用方凭据，仍被 active 锁定凭据钉住的版本下线被拒 `409 VERSION_IN_USE` 并返回 `pinned_by`。本 change 只补故事证据载体与可复跑真实判据，不改已经生效的版本行为，不改故事正文与 ready 状态（不把故事标成 verified）。

## Stories

- `us-wx-version-pin` — 调用某服务时可锁定版本，提供者发新版不改变已锁调用的行为，依赖服务的行为稳定、不被静默升级打破。

## What Changes

- 新增 `scripts/wanxing-version-pin-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的 fleet-observer（真实 Express 应用 + 真实 SQLite 账本 + 两个真实回环 HTTP 上游分别代表 v1 / v2，不触网、不读本机凭据）：
  - `acc-wx-vp-1`：声明 workload（v1 上游）→ 签发 `pinned_version=v1` 的调用方凭据 → 提供者发布 v2（active_version=v2；同 tag 改入口返回 409 `VERSION_ALREADY_PUBLISHED`）→ 已锁凭据调用仍落到 v1 上游（响应头 `X-Wanxing-Version=v1`、响应体 `from=v1`、上游收到 `X-Wanxing-Version=v1`），未锁平台调用走 v2 上游；回查 `GET /api/fleet/v1/workloads/:id/invocations`，锁定调用记录 `version=v1`、`caller_kind=workload-key`、`key_id` 可回查、`http_status=200`、`cost.usd=0.003`；`?caller=` 过滤与版本列表 `pinned_keys=1` 吻合。
  - `acc-wx-vp-2`：发布 v2 后仍有 active 的 v1 锁定凭据时，下线 v1 返回 `409 VERSION_IN_USE` 且 `pinned_by` 列出 `{key_id,label,key_prefix}`，v1 仍在线且锁定调用仍成功（不静默切断）；吊销凭据后下线 v1 才返回 200 且版本 `status=retired`；之后显式请求 v1 返回 `410 VERSION_RETIRED` 并记为 `outcome=rejected`（无租约、不计费），已吊销凭据调用返回 `401 INVALID_CALLER_KEY`，active v2 下线仍被拒 `409 VERSION_ACTIVE`。
- 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wx-version-pin.acc-wx-vp-1` / `acc-wx-vp-2` 判据，复用 `resolveFdWanxingRoot()` 定位兄弟仓 `fd-wanxing` 检出（支持 `FD_WANXING_ROOT` 覆盖，缺失实现或依赖时具名报红，不 skip）。
- 新增 change 级 `acceptance.yaml`，以 2 条 dotted 场景声明覆盖 `us-wx-version-pin` 的两条 Given/When/Then。
- 在 `product-blueprints/wanxing.yaml` 的 `us-wx-version-pin` 登记 `links.changes: [wanxing-version-pin-evidence]`，追加蓝图 history v28（version 27 → 28）；故事正文、`status: ready` 与验收场景不变（不标 verified）。

## Non-goals

- 不在 `paas-tide` 重复实现版本锁定或凭据逻辑，不改 `fd-wanxing` 实现；
- 不改 `product-blueprints/wanxing.yaml` 的故事正文、acceptance 文本与 ready 状态（不手改 verified）；
- 不执行生产写入或读取本机生产凭据（探针只在 127.0.0.1 起真实观察者与两个上游实例）。

## Impact

- 文档：`product-blueprints/wanxing.yaml`（仅 links.changes + history v28）、`openspec/changes/wanxing-version-pin-evidence/*`。
- 测试：`scripts/wanxing-version-pin-probe.mjs`、`scripts/test-wanxing-runtime-stories.mjs`（依赖兄弟仓 `fd-wanxing` 检出与已安装依赖，缺失时探针报红）。