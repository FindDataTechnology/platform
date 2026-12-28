---
stories:
  - us-wx-deploy-serve
---

# Change: wanxing-deploy-serve-evidence

## Why

`product-blueprints/wanxing.yaml` 的 `us-wx-deploy-serve`（服务部署一次即驻留，凭据即门面）已是 ready，但 `links.changes` 为空，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap（no-carrier）；验收场景 `acc-wx-5` 还明确要求「仓内无带日期的部署-驻留回执，拿到前本场景不可判过」。

Runtime Plane v6+ 的部署/驻留/目录/门面/鉴权实现已经落在兄弟仓 `fd-wanxing`（蓝图 history v9：`fd-wanxing@690d381`；本次回执钉住 `fd-wanxing` main 提交 `d88d9f9`，含 `services/fleet-observer/observer.js` / `workload-plane.js` / `store.js`）：

- `POST /api/fleet/v1/workloads` 一次声明即 `online`，默认 `listing=unlisted`；
- 周期健康探针（`requirements.health_url`）自动把服务探成 `healthy`，写入 `health.probed_at`；
- 上架提交 + 审核通过后，`GET /api/fleet/v1/catalog/workloads*` 可见，并声明 `entry.stable_path` 与 `entry.auth={required:true, scheme:"Bearer", credential:"workload-key"}`；
- 统一稳定入口 `/api/fleet/v1/workloads/:id/entry/*` 接受平台 token 或 `wxk_` workload-key（跨 workload 凭据拒绝），无凭据 401 `AUTH_REQUIRED`；
- 状态、目录、凭据与用量落在同一数据根的 SQLite 账本里，observer 重启后服务仍在、仍在目录、健康恢复、同一凭据仍可调用。

本 change 只补故事证据载体、真跑判据与带日期回执，不改已经生效的调用行为，不改故事正文与 ready 状态（不把故事标成 verified）。本轮基于当前 main `4bd46500a9` 重新落地，不触碰 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js` 等并发冲突文件。

## What Changes

1. 新增 `scripts/wanxing-deploy-serve-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的 fleet-observer（真实 Express 应用 + 真实 SQLite 账本 + 真实回环 HTTP 上游，不触网、不读本机凭据），真跑「发布一个服务并等待驻留」全链路：
   - 声明 `wx-deploy-serve`（`kind=agent-service`，`requirements.health_url=/health`）→ 201 `status=online`、`listing=unlisted`；未审核前公开目录不可见；
   - 等待周期健康探针自动返回 `health.status=healthy`、`health.reason=null`、`probed_at` 为真实时间戳；
   - 上架提交（`pending`，目录仍不可见）→ 审核通过（`approved`）→ 公开目录可见，`entry.stable_path` 与 `entry.auth`（Bearer / workload-key）齐全；
   - 签发 `wxk_` 调用方凭据，经统一门面调用：持 workload-key 200 且上游回显真实、平台 token 200；无凭据 401 `AUTH_REQUIRED`；跨 workload 凭据 401 `INVALID_CALLER_KEY`；
   - 关闭并重开同一数据根的 observer：服务仍 `online`、仍在目录、健康恢复 `healthy`、同一调用方凭据仍可 200 调用、`usage.calls_total` 连续保留（部署一次即驻留）；
   - `--capture-receipt <path>` 可复现写回带日期的部署-驻留回执。
2. 新增 `receipts/deploy-serve-2026-12-29.json`：2026-12-29 真跑采集的部署-驻留回执（含 `date`/`captured_at`、`fd-wanxing` 提交号 `d88d9f9` 与关键文件 sha256、上述全部判据读数）。
3. 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wx-deploy-serve.acc-wx-5` 判据，先真跑探针（找不到 `fd-wanxing` 实现/依赖或断言失败时具名报红，不 skip），再核对带日期回执的 schema/story/scenario/date/提交号/文件指纹/判据口径，并比对回执文件指纹与本次真跑检出。定位 `fd-wanxing` 检出时若工作机没有停在回执钉住提交的可运行检出（如主检出停在其他分支、缺 `workload-plane.js`），则在临时目录克隆主仓并检出 `d88d9f9`（复用主仓 `node_modules`，进程退出清理），不改主仓检出。
4. 新增 change 级 `acceptance.yaml`，以 1 条 dotted 场景声明覆盖 `us-wx-deploy-serve` 的 `acc-wx-5`。
5. 在 `product-blueprints/wanxing.yaml` 的 `us-wx-deploy-serve` 登记 `links.changes: [wanxing-deploy-serve-evidence]`，追加蓝图 history v29（version 28 → 29，updated 2026-12-29）；故事正文、`status: ready` 与验收场景不变（不标 verified）。

## Stories

- `us-wx-deploy-serve` — 服务部署一次即驻留，凭据即门面：把一个 agent 能力发布成常驻服务，调用方凭凭据经统一门面访问，不用每次调用都重搭鉴权与转发。

## 判据口径

- `acc-wx-5`：Given「部署面与驻留形态（dossier.outcomes 第二条）」对应 Runtime Plane 的声明面（`POST /api/fleet/v1/workloads`）与驻留形态（周期健康探针 + 同数据根重启后仍在/仍可调）；When「发布一个服务并等待驻留」= 声明后等待探针 `healthy`；Then「服务在目录可见、经统一门面可调、调用带鉴权」= 审核通过后的公开目录读面、稳定入口 200 调用、401 `AUTH_REQUIRED` / 跨 workload 401 `INVALID_CALLER_KEY` 拒绝路径。
- 回执 `receipts/deploy-serve-2026-12-29.json` 带日期（2026-12-29）与 `fd-wanxing` 提交号/文件指纹，是「仓内带日期的部署-驻留回执」的落地物；测试同时每轮真跑探针，不靠静态文案放绿。
- 蓝图文案与实现口径登记（如实记漂移，不伪造）：故事说「部署一次即驻留」，实现中声明即 `online`，但要在公开目录可见仍需走上架提交 + 审核通过（`listing=approved`）；探针同时断言审核前不可见、审核后可见，不把未审核服务说成已上架。

## Non-goals

- 不在本仓重复实现部署/驻留/目录/门面/鉴权逻辑，不改兄弟仓 `fd-wanxing` 的代码或测试；
- 不改 `product-blueprints/wanxing.yaml` 的故事正文、acceptance 文本与 ready 状态（不手改 verified）；
- 不执行生产写入或读取本机生产凭据（探针只在 127.0.0.1 起真实 observer/上游实例与临时 SQLite 数据根）。

## Impact

- 文档：`product-blueprints/wanxing.yaml`（仅 links.changes + history v29）、`openspec/changes/wanxing-deploy-serve-evidence/*`。
- 测试：`scripts/wanxing-deploy-serve-probe.mjs`、`scripts/test-wanxing-runtime-stories.mjs`（依赖兄弟仓 `fd-wanxing` 检出与已安装依赖，缺失时探针报红）。