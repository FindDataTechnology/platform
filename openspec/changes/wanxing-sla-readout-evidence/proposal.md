---
stories:
  - us-wx-sla-readout
---

# Change: wanxing-sla-readout-evidence

## Why

`product-blueprints/wanxing.yaml` 的 `us-wx-sla-readout`（每个服务的可用性读数公开可查）已是 ready，但 `links.changes` 为空，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap（no-carrier），两条验收场景 `acc-wx-sla-1` / `acc-wx-sla-2` 没有可复跑的证据生产者。

Runtime Plane v5 的 SLA 公开读数实现已经落在兄弟仓 `fd-wanxing` 并已生产实测（蓝图 history v8：`GET /api/fleet/v1/workloads/:id/sla?window_hours=1..168` 默认 24，返回 `{window_hours, window_start, window_end, calls, ok, failed, availability, latency_ms:{samples,p50_ms,p95_ms,max_ms}, target}`，nearest-rank 百分位、只计 ok/failed，无调用时 availability/latency 全为 null，目录页 `CatalogView.jsx` 显示成功率/P50/P95/窗口小时数与「暂无数据」）。本 change 只补故事证据载体与可复跑真实判据，不改已经生效的 SLA/目录行为，不改故事正文与 ready 状态（不把故事标成 verified）。本轮基于当前 main 重新落地（上轮自动落 main 因并发文件冲突失败），不触碰 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js` 等并发冲突文件。

## Stories

- `us-wx-sla-readout` — 在目录里看到每个服务近周期的成功率与延迟读数，选服务有据可依，不用试错。

## What Changes

1. 新增 `scripts/wanxing-sla-readout-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的 fleet-observer 与 wanxing-facade 公开目录路由（真实 Express 应用 + 真实 SQLite 账本 + 真实回环 HTTP 上游，不触网、不读本机凭据），真跑两条场景：
   - `acc-wx-sla-1`：声明并审核上架服务（`sla_target=0.99`）后，经稳定入口产生 3 笔真实调用（20/30/60ms 确定性上游延迟；2 ok + 1 failed）与 1 笔 401 `AUTH_REQUIRED` 拒绝调用（不触达上游、不计入 SLA）→ 查公开目录页/详情（匿名经 facade）与 `/sla`：`sla_window` 含 `window_hours=24`、`window_start=tNow-24h`、`window_end=tNow`、`calls=3/ok=2/failed=1`、`availability=0.6667`、`latency_ms={samples:3,p50_ms:30,p95_ms:60,max_ms:60}`、`target=0.99`；目录列表、详情、workload 视图与默认 `/sla` 同读数；显式 `window_hours=1` 窗口起点前移且只计 2h 内 2 笔（1 ok + 1 failed，availability=0.5），`window_hours=3` 回到 3 笔，`168h` 可用；非法窗口（0/169/abc）400 `INVALID_QUERY`；目录页 `CatalogView.jsx` 渲染面含 `sla_window`/`availability`/`p50_ms`/`p95_ms`/`window_hours`/「暂无数据」。
   - `acc-wx-sla-2`：刚上架无调用的服务（仅声明+提交+审核通过，零调用）→ 公开目录页/详情、列表、workload 视图与 `/sla`（默认 24h 及显式 1h/168h）均返回 `calls=0/ok=0/failed=0`、`availability=null`、`latency_ms={samples:0,p50_ms:null,p95_ms:null,max_ms:null}`、`target=null`，明确显示「暂无数据」，不显示编造的 100%/0ms；401 被拒调用不触达上游且读数仍为 null。
2. 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wx-sla-readout.acc-wx-sla-1` / `acc-wx-sla-2` 判据；`resolveFdWanxingRoot` 支持 `feature: "sla-readout"` 校验检出确含 SLA 实现（`function slaFor(` 与 `workloads/:id/sla"` 路由），定位兄弟仓 `fd-wanxing` 检出（支持 `FD_WANXING_ROOT` 覆盖并扫描 `git worktree list`），缺失或断言失败时具名报红（不 skip）。
3. 新增 change 级 `acceptance.yaml`，以 2 条 dotted 场景声明覆盖 `us-wx-sla-readout` 的两条 Given/When/Then。
4. 在 `product-blueprints/wanxing.yaml` 的 `us-wx-sla-readout` 登记 `links.changes: [wanxing-sla-readout-evidence]`，追加蓝图 history v32（version 31 → 32，updated 2026-12-29）；故事正文、`status: ready` 与验收场景不变（不标 verified）。

## 判据口径

- `acc-wx-sla-1`：Given「某服务已运行一段时间（us-wx-call-trace 的轨迹数据）」= 经稳定入口的 3 笔 ok/failed 真实调用（20/30/60ms）+ 1 笔 rejected 已落入 `/invocations` 轨迹；When「查该服务目录页」= 匿名 `GET /api/wanxing/v1/catalog/workloads/:id`（及列表）与 `GET /api/fleet/v1/workloads/:id/sla`；Then「显示近周期成功率与延迟读数及其统计窗口」= `window_hours/window_start/window_end` 为 24h 真实窗口，`availability=0.6667`，`latency_ms.p50_ms/p95_ms/max_ms` 等于轨迹 `duration_ms`（30/60/60ms），显式窗口起点随小时数移动且窗口外调用不计入，目录页渲染面存在 SLA 读数展示。
- `acc-wx-sla-2`：Given「某服务刚上架无调用」= 声明+提交上架+审核通过但零调用；When「查可用性读数」= 公开目录详情/列表、workload 视图与 `/sla`；Then「明确显示『暂无数据』，不显示编造的 100%」= `calls=0`、`availability=null`、`latency_ms` 全 null，目录页源码含「暂无数据」渲染分支，绝不返回 `availability=1` 或 `0ms`。

## Non-goals

- 不在本仓重复实现 SLA 聚合或目录页逻辑，不改兄弟仓 `fd-wanxing` 的代码或测试；
- 不改 `product-blueprints/wanxing.yaml` 的故事正文、acceptance 文本与 ready 状态（不手改 verified）；
- 不执行生产写入或读取本机生产凭据（探针只在 127.0.0.1 起真实 observer/facade/上游实例与临时 SQLite 数据根）。

## Impact

- 文档：`product-blueprints/wanxing.yaml`（仅 links.changes + history v32）、`openspec/changes/wanxing-sla-readout-evidence/*`。
- 测试：`scripts/wanxing-sla-readout-probe.mjs`、`scripts/test-wanxing-runtime-stories.mjs`（依赖兄弟仓 `fd-wanxing` 含 SLA 实现的检出与已安装依赖，缺失时探针报红）。