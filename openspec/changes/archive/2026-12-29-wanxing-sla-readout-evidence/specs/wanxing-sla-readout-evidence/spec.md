# Delta for wanxing-sla-readout-evidence

## Purpose

锁定 wanxing 蓝图 `us-wx-sla-readout`（每个服务的可用性读数公开可查）两条验收场景的证据口径：目录页给出运行中服务近周期的成功率、延迟读数（P50/P95/max）与可调统计窗口（窗口外调用不计入）；刚上架零调用的服务明确显示「暂无数据」，不编造 100%/0ms。证据以兄弟仓 `fd-wanxing` Runtime Plane 与 wanxing-facade 公开目录面的真跑探针（真实 observer 应用 + SQLite 账本 + 回环 HTTP 上游）及 `scripts/test-wanxing-runtime-stories.mjs` 的 `acc-wx-sla-1` / `acc-wx-sla-2` 判据为准，并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: 运行中的服务在目录页公开成功率、延迟读数与统计窗口
`us-wx-sla-readout.acc-wx-sla-1` 的判据 SHALL 真跑兄弟仓 `fd-wanxing` Runtime Plane 与 wanxing-facade 公开目录面（真实 observer 应用 + SQLite 账本 + 回环 HTTP 上游，不触网、不读本机凭据）：审核上架后的服务经稳定入口产生 ok/failed/rejected 轨迹，查公开目录页与 `/sla` 时 `sla_window` MUST 给出 `window_hours`/`window_start`/`window_end`、`calls`/`ok`/`failed`、`availability`、`latency_ms`（nearest-rank 百分位，只计 ok/failed）与 `target`；显式窗口 MUST 可调且窗口外调用不计入；目录页渲染面 MUST 含 SLA 展示与「暂无数据」分支。

#### Scenario: 目录页给出近周期成功率、延迟读数与统计窗口
- **GIVEN** 服务已运行一段时间：经稳定入口 2 笔 ok（20ms/30ms）+ 1 笔 failed（500，60ms）调用与 1 笔 401 rejected 已入轨迹
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-sla-readout --scenario acc-wx-sla-1`
- **THEN** 退出 0：目录列表/详情 `sla_window` 与默认 `/sla` 一致为近 24h 窗口（`window_start=tNow-24h`、`window_end=tNow`），calls=3/ok=2/failed=1/availability=0.6667，P50/P95/max=30/60/60ms；1h 窗口只计窗口内 2 笔（availability=0.5）且起点移动，3h 窗口回到 3 笔，168h 可用，非法窗口 400 INVALID_QUERY；目录页渲染 SLA 读数与「暂无数据」分支

### Requirement: 刚上架无调用的服务明确显示「暂无数据」，不编造 100%
`us-wx-sla-readout.acc-wx-sla-2` 的判据 SHALL 真跑同一 observer + 公开目录面：声明、提交上架并审核通过但零调用的服务，查公开目录详情/列表、workload 视图与 `/sla`（默认 24h 及显式 1h/168h）MUST 返回 `calls=0`、`availability=null`、`latency_ms={samples:0,p50_ms:null,p95_ms:null,max_ms:null}`、`target=null`；目录页 MUST 显示「暂无数据」而非编造的 100% 或 0ms。

#### Scenario: 零调用服务读数为 null 且界面显示「暂无数据」
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-sla-readout --scenario acc-wx-sla-2`
- **THEN** 退出 0：目录页/详情与 `/sla` 全部窗口均 calls=0/availability=null/latency 全 null，不出现 100% 或 0ms；401 被拒调用不触达上游且读数仍为 null；目录页「暂无数据」渲染分支存在

### Requirement: 探针缺失兄弟仓或断言失败时具名报红，不得静态放绿
`scripts/test-wanxing-runtime-stories.mjs` SHALL 定位兄弟仓 `fd-wanxing` 含 SLA 实现（`function slaFor(` 与 `workloads/:id/sla` 路由）且依赖已安装的检出（`FD_WANXING_ROOT` 可覆盖并扫描 `git worktree list`）；找不到实现/依赖或任一真跑断言失败 MUST 以非零退出并输出具名 `fail`，不得 skip 或用静态文件锚放绿。

#### Scenario: 缺实现或缺依赖时报红
- **WHEN** 在无 `fd-wanxing` SLA 实现或依赖未安装的环境运行上述场景命令
- **THEN** 命令非零退出并输出 `fail us-wx-sla-readout.acc-wx-sla-1`/`acc-wx-sla-2` 及缺失原因

### Requirement: 声明与蓝图双侧登记
`product-blueprints/wanxing.yaml` 的 `us-wx-sla-readout` 的 `links.changes` MUST 含 `wanxing-sla-readout-evidence`，且故事 status MUST 保持 ready（不手改 verified）。

#### Scenario: 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs wanxing-sla-readout-evidence`
- **THEN** 2 条 dotted 场景声明 valid