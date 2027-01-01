# wanxing-playground-before-buy-evidence Specification

## Purpose
锁定 `us-wx-playground-before-buy` 故事的两条验收场景判据：在架服务经公开目录匿名试调时真实调用上游并返回真实响应体、明示零额度扣减且不写用量/租约/配额/结算（`acc-wx-play-1`）；服务未过审、提供方未开启试调或运行时凭据缺失时返回 409 明确报缺什么、不触达上游且不伪造成功响应（`acc-wx-play-2`），并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记，作为 `wanxing-playground-before-buy-evidence` 的声明与执行证据口径。

## Requirements

### Requirement: 在架服务经公开目录试调返回真实响应体且明示不扣额度
`us-wx-playground-before-buy.acc-wx-play-1` 的判据 SHALL 真跑兄弟仓 `fd-wanxing` Runtime Plane 与 wanxing-facade 公开目录面（真实 observer 应用 + SQLite 账本 + 回环 HTTP 上游）：在架服务经匿名公开目录可见，匿名试调 MUST 真实调用上游并返回 `200`，`body` 等于上游回显，`billing` 明示不扣额度，且试调 MUST NOT 写入用量、租约、配额或结算。

#### Scenario: 公开目录发起试调 → 返回上游真实响应体 + 明示零额度扣减
- **GIVEN** 目录里一个在架服务（`wx-play-trial`，`listing.status=approved`、`status=online`、`unit_price_usd=0.003`、`playground={enabled:true,path:"/echo",method:"POST"}`）
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-playground-before-buy --scenario acc-wx-play-1`
- **THEN** 退出 0：匿名试调 `200`、`trial=true`、`upstream_status=200`，`body` 与上游真实回显一致（含 `saw_playground=1`）；`billing.charged=false`/`amount_usd=0`/`quota_deducted=false`/`unit_price_usd=0.003` 且含「试调不扣额度」说明；试调后 `calls_total=0`、`active_leases=0`、结算 `NO_BILLABLE_CALLS`，并记入 `playground_called` 事件（actor=`public-playground`）

### Requirement: 服务未开通或凭据缺失时明确报缺什么且不伪造成功
判据 SHALL 覆盖三种拒绝路径且均不触达上游、不返回伪造成功响应（无 `trial`/`body`/`upstream_status`）：未过审返回 `409 PLAYGROUND_NOT_OPEN` `missing=["listing"]`；未开启试调返回 `409 PLAYGROUND_NOT_OPEN` `missing=["playground"]`；运行时凭据缺失返回 `409 PLAYGROUND_CREDENTIAL_MISSING` `missing=["credentials:<NAME>"]` 与 `credential_names=["<NAME>"]`；拒绝事件 MUST 记入账本。

#### Scenario: 未开通 / 关闭试调 / 缺凭据 → 明确报缺什么
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-playground-before-buy --scenario acc-wx-play-2`
- **THEN** 退出 0：未过审（仅提交上架 pending）返回 `409 PLAYGROUND_NOT_OPEN` `missing=["listing"]`；`playground_enabled=false`（目录 `playground.enabled=false`）返回 `409 PLAYGROUND_NOT_OPEN` `missing=["playground"]`；声明含运行凭据但运行时缺失返回 `409 PLAYGROUND_CREDENTIAL_MISSING` `missing=["credentials:<NAME>"]`；三例上游命中数恒为 0、响应无伪造成功体、拒绝记入 `playground_refused` 事件

### Requirement: 声明与蓝图双侧登记
`product-blueprints/wanxing.yaml` 的 `us-wx-playground-before-buy` 的 `links.changes` MUST 含 `wanxing-playground-before-buy-evidence`，且故事 status MUST 保持 ready（不手改 verified）。

#### Scenario: 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs wanxing-playground-before-buy-evidence`
- **THEN** 2 条 dotted 场景声明 valid
