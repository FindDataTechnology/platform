---
stories:
  - us-wx-playground-before-buy
---

# Change: wanxing-playground-before-buy-evidence

## Why

`product-blueprints/wanxing.yaml` 的 `us-wx-playground-before-buy`（目录里直接试调一次再决定买不买）已是 ready，但 `links.changes` 为空，也没有承载它的 change 与 `acceptance.yaml`，两条验收场景 `acc-wx-play-1` / `acc-wx-play-2` 没有可复跑的 proven producer。

Runtime Plane v6 的购买前试调实现已经落在兄弟仓 `fd-wanxing`（`services/fleet-observer/workload-plane.js` / `observer.js`，公开目录面在 `services/wanxing-facade/console.js`）：

- 公开目录 `GET /api/wanxing/v1/catalog/workloads*` 只列 `listing=approved && status=online` 的服务，带 `pricing` / `calling_method` / `playground{enabled,path,method}`；
- `POST /api/wanxing/v1/catalog/workloads/:id/playground`（匿名公开面，facade 转发 observer `POST /api/fleet/v1/workloads/:id/playground`）对在架且开启试调的服务做一次真实上游调用，返回 `trial=true`、`upstream_status`、真实 `body`、`latency_ms`；`billing` 明示 `charged=false` / `amount_usd=0` / `quota_deducted=false` / `unit_price_usd` 与「试调不扣额度」说明，不写 invocation / lease / settlement；
- 未过审（`missing=["listing"]`）、提供方未开启试调（`missing=["playground"]`）返回 `409 PLAYGROUND_NOT_OPEN`；运行时凭据缺失返回 `409 PLAYGROUND_CREDENTIAL_MISSING` + `credential_names`，均不触达上游、不返回伪造成功。

本 change 只补故事证据载体与真跑判据，不改已经生效的试调/目录行为，不改故事正文与 ready 状态（不把故事标成 verified）。本轮基于当前 main 重新落地，不触碰 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js` 等并发冲突文件。

## What Changes

1. 新增 `scripts/wanxing-playground-before-buy-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的 fleet-observer 与 wanxing-facade 公开目录路由（真实 Express 应用 + 真实 SQLite 账本 + 真实回环 HTTP 上游，不触网、不读本机凭据），真跑两条场景：
   - `acc-wx-play-1`：声明并审核上架一个带定价（`unit_price_usd=0.003`）、开启试调（`POST /echo`）的在架服务 → 匿名经公开目录列表/详情可见 → 匿名发起试调 → 返回 200 与上游真实响应体（回显 payload、`x-wanxing-playground=1`）；`billing` 明示 `charged=false`/`amount_usd=0`/`quota_deducted=false`/`unit_price_usd`/「试调不扣额度」；试调后 `calls_total=0`、`active_leases=0`、结算 `400 NO_BILLABLE_CALLS`、事件 `playground_called`（actor=`public-playground`）；另验 GET `/health` 覆盖路径同样返回真实响应。
   - `acc-wx-play-2`：未过审 → `409 PLAYGROUND_NOT_OPEN` `missing=["listing"]`；提供方关闭试调（目录 `playground.enabled=false`）→ `409 PLAYGROUND_NOT_OPEN` `missing=["playground"]`；运行时凭据缺失 → `409 PLAYGROUND_CREDENTIAL_MISSING` `missing=["credentials:<NAME>"]`/`credential_names=["<NAME>"]`；三例上游命中恒为 0 且响应无伪造成功体，拒绝记入 `playground_refused` 事件。
2. 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wx-playground-before-buy.acc-wx-play-1` / `acc-wx-play-2` 判据；复用现有 `resolveFdWanxingRoot` 定位兄弟仓 `fd-wanxing` 含 Runtime Plane 实现的检出（支持 `FD_WANXING_ROOT` 覆盖并扫描 `git worktree list`，无可运行检出时在临时目录检出钉住提交回执的 `d88d9f9` 复用 `node_modules`，跑完清理），缺失或断言失败时具名报红（不 skip）。
3. 新增 change 级 `acceptance.yaml`，以 2 条 dotted 场景声明覆盖 `us-wx-playground-before-buy` 的两条 Given/When/Then。
4. 在 `product-blueprints/wanxing.yaml` 的 `us-wx-playground-before-buy` 登记 `links.changes: [wanxing-playground-before-buy-evidence]`，追加蓝图 history v30（version 29 → 30，updated 2026-12-29）；故事正文、`status: ready` 与验收场景不变（不标 verified）。

## Stories

- `us-wx-playground-before-buy` — 目录里直接试调一次再决定买不买：选型中的开发者在服务目录里对任一服务发起一次带真实返回的试调（不扣额度或明示扣减），先看实际输出再决定是否接入。

## 判据口径

- `acc-wx-play-1`：Given「目录里任一在架服务」= 声明+审核通过的 `wx-play-trial`（`unit_price_usd=0.003`、`playground={enabled:true,path:"/echo",method:"POST"}`）经公开目录接口可见；When「从目录发起一次试调」= 匿名 `POST /api/wanxing/v1/catalog/workloads/wx-play-trial/playground {payload}`；Then「返回真实响应体；若试调计费，事先明示额度扣减数」= 200、`trial=true`、`body` 等于上游回显、`billing.charged=false/amount_usd=0/quota_deducted=false/unit_price_usd=0.003` 且含「试调不扣额度」，用量/租约/结算无变化。
- `acc-wx-play-2`：Given「服务未开通或凭据缺失」= 未过审 pending / `playground_enabled=false` / 运行时凭据环境变量缺失三种状态；When「发起试调」= 匿名公开目录 playground 调用；Then「明确报缺什么（开户/凭据/额度），不返回伪造的成功响应」= 409 且 `error.missing` 分别为 `["listing"]` / `["playground"]` / `["credentials:<NAME>"]`，`credential_names=[NAME]`，响应无 `trial`/`body`/`upstream_status`，上游命中数为 0。

## Non-goals

- 不在本仓重复实现试调或公开目录逻辑，不改兄弟仓 `fd-wanxing` 的代码或测试；
- 不改 `product-blueprints/wanxing.yaml` 的故事正文、acceptance 文本与 ready 状态（不手改 verified）；
- 不执行生产写入或读取本机生产凭据（探针只在 127.0.0.1 起真实 observer/facade/上游实例与临时 SQLite 数据根）。

## Impact

- 文档：`product-blueprints/wanxing.yaml`（仅 links.changes + history v30）、`openspec/changes/wanxing-playground-before-buy-evidence/*`。
- 测试：`scripts/wanxing-playground-before-buy-probe.mjs`、`scripts/test-wanxing-runtime-stories.mjs`（依赖兄弟仓 `fd-wanxing` 含 Runtime Plane 实现的检出与已安装依赖，缺失时探针报红）。