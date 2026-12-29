# 万星（Constellation）调度账本总览 · 迭代留档（2026-12-30）

> 性质：**补录**。本迭代先在 `fd-wanxing` / `fd-infra-deploy` 实现并上线，随后按用户要求补做 Tide 蓝图故事与留档记录；不是由 `facet sprint loop` 自动生成的运行记录（因此目录中没有 `pkt-*` change-summary / `central-verification-*.json`）。补录原因：上一轮快速实现没有同步生成长周期记录，导致「做完了但蓝图与 Tide 记录里查不到」。

## 1. 结果一句话

`fleet-runner` controller 定时只读执行 `FACET fleet status --config <file> --json`，把跨机调度账本摘要投影为 `wanxing-fleet-status-summary/1` 写入 `/status.fleetStatus`；万星控制台调度器页新增「调度账本总览」，展示目标（goals）/工作（work）/节点（nodes）状态。生产镜像已生效，4 台 runner 均在线，控制台公开资产包含「调度账本总览」标记。

## 2. 实现与提交

| 仓库 / 工作树 | 提交 | 内容 |
| --- | --- | --- |
| `fd-wanxing`（工作树 `fd-wanxing-fleet-main-wt`） | `4202451` | `feat(wanxing): surface FACET goal/work/node ledger summary in scheduler console`：`services/fleet-runner/runner.js`、`index.mjs`、`scripts/test-fleet-runner.mjs`、`wanxing-web/src/views/console/FleetRunnersView.jsx` |
| `fd-wanxing` | `f01712a` | `docs(wanxing): record scheduler ledger overview verification`：`docs/wanxing-fleet-runner.md`（含 `fleetStatus` schema/轮询说明与 2026-12-30 生产验证记录） |
| `fd-infra-deploy`（工作树 `fd-infra-deploy-wanxing-fleet-wt`） | `daffe24d` | `all-services/prod/wanxing-web.yaml` 镜像更新为 `ccr.ccs.tencentyun.com/yizuo/wanxing-web:sha-4202451`（generation 146，2/2 Ready） |

### 2.1 内核行为

- **controller 路径**：`fleet-runner` controller 默认每 `30000ms` 通过 `execFile` 调用 `FACET fleet status --config <file> --json`；env `WANXING_FLEET_RUNNER_FLEET_STATUS_MS` 可调（设 `0` 关闭）；node-only runner 不轮询。
- **摘要形状**：`schema: wanxing-fleet-status-summary/1`，`ok`、`generatedAt`、`goals`（含 `paused`/`completed` 计数）、`work`（按 `pending`/`committed`/`predicate_failed`/`not_executed`/`abandoned` 计数）、`nodes`（含 `online` 节点列表；`online`/`stale` 计数）；丢弃 50 条任务样本等明细；采集失败写 `{ error: { code, message } }` 且不把 `ok` 伪造成 true。
- **控制台**：`wanxing-web` `FleetRunnersView.jsx` 调度器页展示「调度账本总览」区块，消费 `/api/wanxing/v1/console/fleet-runners` 返回的 `fleetStatus` 摘要（与 runner 健康列表同一轮询响应）。

### 2.2 证据

- 单元/构建：`fleet-runner` 10/10；`wanxing-web` 191/191 + `vite build`；GitHub `images` workflow run `52579633596`（head `4202451`）全绿。
- 部署：生产 `wanxing-web` 为 `wanxing-web:sha-4202451`，Pod 2/2 Ready，ArgoCD `all-services-prod` health Healthy；ArgoCD sync revision `5442c038c8699aa0e7320682b5c06b78f78f8620`（整体 sync OutOfSync 为后续自动提交/其他资源差异，Web 已生效）。
- 2026-12-30 生产实测（2026-12-30 当日执行）：
  - 公网 `GET https://wanxing.finddatatech.cloud/api/wanxing/v1/console/fleet-runners` 未鉴权返回 `401`（鉴权面正常）。
  - Pod 内带 `FLEET_OBSERVER_TOKEN` 请求 `http://127.0.0.1:3080/api/wanxing/v1/console/fleet-runners` 返回 4 个 runner，均 `reachable=true` / `httpStatus=200` / `state=running` / `restarts=0`。
  - `/status.fleetStatus`：`ok=true`，`goals 9`（`paused 6` / `completed 3`）；`work 458`（`pending 393` / `committed 38` / `predicate_failed 23` / `not_executed 2` / `abandoned 2`）；`nodes 6`（`online 4`：`mac-steward-duty`、`win-xinru2`、`win-xinru3`、`win-chengsi`；`stale 2`）。
  - 公网前端资产 `https://wanxing.finddatatech.cloud/assets/ConsoleView-CVqaOWa1.js` 返回 200，包含「调度账本总览」与 `fleet-overview*` 标记。
- Windows 节点同步：`win-xinru2`（SSH 134.175.147.84 / tailnet 100.64.0.19）、`win-xinru3`（SSH 111.230.147.208 / tailnet 100.64.0.7）、`win-chengsi`（SSH 124.220.7.175 / 经 Mac 隧道 100.64.0.2:3203）均同步 `C:\facet\fleet-runner\runner.js` 与 `index.mjs` 并重启 `FacetWorkNode`；Mac controller `com.finddata.facet-fleet-goal-driver` 已重启并监听 `100.64.0.2:3201`，`fleet-driver.sh` 的 `RUNNER` 指向 `fd-wanxing-fleet-main-wt/services/fleet-runner/index.mjs`。

## 3. Tide 蓝图与文档指针

- 产品蓝图：`product-blueprints/wanxing.yaml` **version 36**（2026-12-30）新增 `us-wx-fleet-scheduler-overview`（「调度账本总览」）三条验收场景 `acc-wx-fso-1/2/3`，`status: ready`；`links.changes: []`（本轮尚未补建独立 change 载体，不手改 `verified`，由 Tide 证据链判定）。
- 本文件：`docs/tide/sprints/wanxing-fleet-scheduler-ledger-20261230/README.md`。
- 关联机制文档：`docs/wanxing-fleet-runner.md`（fd-wanxing 仓库内）记录 `fleetStatus` 轮询/摘要/失败语义和生产验证。

## 4. 复盘与后续规划（长期记忆）

- **为什么补录**：这次是「先快速实现并上线、后补蓝图/记录」；Tide 要求能力面（不是按迭代流水）在蓝图里有聚合故事与验收判据，且文档/证据随交付落仓。后续 fast-sprint 批次默认通过 `execution.centralVerify` 在落 main 前生成 `central-verification-<batchId>.json`，避免类似无集中证据的情况。
- **后续可迭代项**：
  1. 为万星调度账本建立独立 change 载体并挂回 `us-wx-fleet-scheduler-overview` 的 `links.changes`，由 Tide 证据链推导 `verified`；
  2. 控制台调度器页可进一步展示 `work` 积压原因与节点最近心跳时间，而不是只给计数；
  3. 将 `fleetStatus` 轮询失败告警接入万星现有告警/审计面（目前是摘要内 `{error}`，不单独告警）。