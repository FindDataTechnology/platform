---
stories:
  - us-wx-metering-console
---

# Change: wanxing-metering-console-evidence

## Why

`product-blueprints/wanxing.yaml` 的 `us-wx-metering-console`（控制台按角色展示用量与结算）已是 ready，但 `links.changes` 为空，也没有承载它的 change 与 `acceptance.yaml`，两条验收场景 `acc-wx-3` / `acc-wx-4` 没有可复跑的 proven producer。

实现已经落在兄弟仓 `fd-wanxing`（本次真跑覆盖 `fd-wanxing` main 提交 `51f893d` / 回执钉住提交 `d88d9f9`）：

- facade 控制台（`services/wanxing-facade/console.js` + `selfservice.js`）的控制台读面都由登录门保护（ops service credential 或验证过的 Logto 身份，未登录/无效凭据 401）；
  - 服务提供者（验证过的身份）只看到 `deployedBy` 属于自己的部署、调用记录、用量/结算汇总、资源账单与分成记录；读他人部署返回 403；
  - 平台运营（ops 凭据，无身份）看到全量部署、全量用量与待结算汇总，但 `my/earnings` 返回 403（无身份，角色范围不同）。
- Runtime Plane（`services/fleet-observer/workload-plane.js` + `observer.js`）的 workload 声明带 `unit_price_usd`，经稳定入口的每次调用写入一条 invocation 计量行（`started_at`、`caller`、`cost.unit_price_usd` / `cost.usd`），与 workload 的 `usage.calls_total` / `cost.usd` 对账一致；控制台 gate 后可读 workload 用量/单价/成本并生成/回读结算记录（`created_by` 记控制台身份，明细合计等于结算金额）；只读目录浏览（列表/详情）不产生计量行。

本 change 只补故事证据载体与真跑判据，不改已经生效的控制台、计量或结算行为，不改故事正文与 ready 状态（不把故事标成 verified）。本轮基于当前 main（含 `wanxing-playground-before-buy-evidence` / `wanxing-retire-service-evidence` / `wanxing-sla-readout-evidence` / `wanxing-deploy-serve-evidence` 等并行成果）重新落盘，不触碰 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js` 等并发冲突文件。

## What Changes

1. 新增 `scripts/wanxing-metering-console-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的真实实现（真实 Express 应用 + 真实 SQLite 账本 + 真实回环 HTTP 上游，不触网、不读本机凭据），真跑两条场景：
   - `acc-wx-3`：启动真实 facade 控制台（console.js + selfservice.js + 真实 SQLite store）并接入真实 observer：
     - 未登录 / 无效凭据访问 8 个控制台读面全部 401；
     - 服务提供者 A 登录：只见自己部署的调用记录（2 回合 / 3 分钟，记录含时间/调用方/用量）与结算汇总（`fleet/summary` `usd30d=1.5`、`resource-bill` 待结算 `$1.5` 且费率可见、`my/earnings` totals `0.75/0.25/2`）；读他人部署 403；同时经控制台读 Runtime Plane workload 用量 `calls_total=1`、计量单价 `unit_price_usd=0.0025`、成本 `0.0025`，经控制台生成结算 `created_by=提供者` 且 `reconciliation.matches_amount=true`；
     - 服务提供者 B 登录只看到自己的范围；平台运营（ops 凭据）看到全量部署/用量/待结算 `$2.5`，但 `my/earnings` 403（角色范围不同）。
   - `acc-wx-4`：声明并上架一个驻留服务（`unit_price_usd=0.0025`）；调用前后各只读浏览一次目录（列表 + 详情）不新增计量行（`summary.total` 恒 0 → 1，`usage.calls_total`/`cost.usd` 不变）；经稳定入口持 workload-key 真实调用一次后，计量行含 `started_at`（时间）、`caller=metering-caller`（调用方含 `caller_kind=workload-key`/`key_id`）、`cost.unit_price_usd=0.0025`（单价）与 `cost.usd=0.0025`，并与 workload 的 `usage.calls_total=1`、`cost.usd=0.0025` 对齐。
2. 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wx-metering-console.acc-wx-3` / `acc-wx-4` 判据，定位兄弟仓 `fd-wanxing` 检出（支持 `FD_WANXING_ROOT` 覆盖并扫描 `git worktree list`，要求实现文件与已安装依赖齐全；都没有时在临时目录克隆主仓并检出钉住提交 `d88d9f9` 复用其 `node_modules`，跑完清理），缺失或断言失败时具名报红（不 skip）。
3. 新增 change 级 `acceptance.yaml`，以 2 条 dotted 场景声明覆盖 `us-wx-metering-console` 的两条 Given/When/Then。
4. 在 `product-blueprints/wanxing.yaml` 的 `us-wx-metering-console` 登记 `links.changes: [wanxing-metering-console-evidence]`，追加蓝图 history v33（version 32 → 33，updated 2026-12-29）；故事正文、`status: ready` 与验收场景不变（不标 verified）。

## Stories

- `us-wx-metering-console` — 控制台按角色展示用量与结算：服务提供者/平台运营登录控制台后看到自己服务的调用量、计量单价与结算汇总，且不同角色看到的范围不同。

## 判据口径

- `acc-wx-3`：Given「控制台需登录」= facade 控制台所有读面在无凭据/无效凭据时返回 401；When「以服务提供者身份登录控制台」= 验证过的 Logto 身份读 deployment 列表、调用记录、`fleet/summary`、`resource-bill`、`my/earnings` 与 Runtime Plane 控制台 board/invocations/settlements；Then「看到本服务调用量与结算汇总；不同角色看到的范围不同」= 提供者只见自己的部署/调用/结算且读他人 403，ops 见全量但个人 `my/earnings` 403。
- `acc-wx-4`：Given「一个已部署驻留的服务」= 已声明并上架 online 的 workload；When「有调用发生」= 经稳定入口持 workload-key 真实调用一次；Then「计量行随调用产生（时间、调用方、单价）」= invocation 轨迹出现 1 行且 `started_at`/`caller`/`cost.unit_price_usd`/`cost.usd` 齐全，与 workload `usage`/`cost` 对齐；对照负例「只读目录浏览不产生计量」= 目录列表与详情读取前后 `summary.total` 不增加、`usage.calls_total`/`cost.usd` 不变。

## Non-goals

- 不在本仓重复实现控制台计量/结算逻辑，不改兄弟仓 `fd-wanxing` 的代码或测试；
- 不改 `product-blueprints/wanxing.yaml` 的故事正文、acceptance 文本与 ready 状态（不手改 verified）；
- 不执行生产写入或读取本机生产凭据（探针只在 127.0.0.1 起真实 observer/facade/上游实例与临时 SQLite 数据根）。

## Impact

- 文档：`product-blueprints/wanxing.yaml`（仅 links.changes + history v33）、`openspec/changes/wanxing-metering-console-evidence/*`。
- 测试：`scripts/wanxing-metering-console-probe.mjs`、`scripts/test-wanxing-runtime-stories.mjs`（依赖兄弟仓 `fd-wanxing` 检出与已安装依赖，缺失时探针报红）。