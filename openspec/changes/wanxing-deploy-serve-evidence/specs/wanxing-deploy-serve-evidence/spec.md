# Delta for wanxing-deploy-serve-evidence

## Purpose

锁定 `us-wx-deploy-serve` 故事验收场景 `acc-wx-5` 的可复跑判据与带日期回执：一次声明即驻留的服务经审核后目录可见、经统一稳定门面凭凭据可调、无凭据与跨 workload 凭据被拒，observer 同数据根重启后仍在且同一凭据仍可调。作为 `wanxing-deploy-serve-evidence` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: 一次声明即驻留的服务经统一门面凭凭据可调
`us-wx-deploy-serve.acc-wx-5` 的判据 SHALL 真跑兄弟仓 `fd-wanxing` Runtime Plane（真实 observer 应用 + SQLite 账本 + 回环 HTTP 上游，不触网、不读本机凭据）：声明 workload 后 MUST 立即 `status=online` 且 `listing=unlisted`（审核前公开目录不可见）；周期健康探针 MUST 探成 `healthy`、`reason=null` 并带真实 `probed_at`；上架提交 + 审核通过后服务 MUST 在公开目录可见，并声明稳定入口 `entry.stable_path` 与 `entry.auth={required:true, scheme:"Bearer", credential:"workload-key"}`。

#### Scenario: 发布服务并等待驻留 → 目录可见
- **GIVEN** 部署面与驻留形态（dossier.outcomes 第二条）：Runtime Plane 的 workload 声明面与健康探针/持久化账本
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-deploy-serve --scenario acc-wx-5`
- **THEN** 退出 0：声明即 `online` 且未审核前目录不可见；等待探针 `healthy`；审核通过后目录可见且带稳定入口与 Bearer/workload-key 鉴权声明

### Requirement: 统一门面调用带鉴权
经稳定入口 `/api/fleet/v1/workloads/:id/entry/*`，持签发的 `wxk_` 调用方凭据 MUST 返回 200 且上游真实回显、响应头带 `x-wanxing-lease-id` 与 `x-wanxing-invocation-id`；平台 token MUST 返回 200；无凭据 MUST 返回 401 `AUTH_REQUIRED`；跨 workload 凭据 MUST 返回 401 `INVALID_CALLER_KEY`。

#### Scenario: 凭凭据可调，无凭据与跨 workload 凭据被拒
- **WHEN** 分别以 workload-key、平台 token、无凭据、另一 workload 的凭据调用稳定入口
- **THEN** workload-key 与平台 token 均 200 且回显真实上游；无凭据 401 `AUTH_REQUIRED`；跨 workload 凭据 401 `INVALID_CALLER_KEY`

### Requirement: 部署一次即驻留
发布并审核通过后 SHALL 关闭 observer，再以同一数据根重开 observer（真实 SQLite 重开）：workload MUST 仍为 `online`、`listing=approved`、仍在公开目录可见；周期健康探针 MUST 再次把服务探成 `healthy`；此前签发的同一 workload-key MUST 仍能经稳定入口得到 200；`usage.calls_total` MUST 保留重启前的成功调用计数并连续递增，`usage.calls_rejected` MUST 保留拒绝计数。

#### Scenario: 重启后驻留与凭据连续性
- **WHEN** 重开同一数据根的 observer 后读目录并再次经稳定入口调用
- **THEN** workload 仍 `online`、目录仍可见、健康恢复 `healthy`、同一凭据 200、`usage.calls_total=3`、`usage.calls_rejected=2`

### Requirement: 仓内带日期的部署-驻留回执
本 change SHALL 在 `receipts/deploy-serve-2026-12-29.json` 持有 2026-12-29 真跑采集的部署-驻留回执，含 `date`/`captured_at`、`subject.repo=fd-wanxing`、40 位提交号、关键文件 sha256 与全部判据读数；测试 MUST 每轮先真跑探针再校验回执口径，并核对回执钉住的提交与关键文件指纹和真跑检出相符。

#### Scenario: 回执口径校验与蓝图双侧登记
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-deploy-serve --scenario acc-wx-5` 与 `node scripts/check-story-acceptance-decl.mjs wanxing-deploy-serve-evidence`
- **THEN** 场景命令退出 0 并校验回执日期/提交号/文件指纹/判据读数；1 条 dotted 场景声明 valid，`product-blueprints/wanxing.yaml` 的 `us-wx-deploy-serve` 的 `links.changes` 含 `wanxing-deploy-serve-evidence` 且 status 仍为 ready

### Requirement: 探针缺失兄弟仓或被拒绝时具名报红
`scripts/test-wanxing-runtime-stories.mjs` SHALL 定位兄弟仓 `fd-wanxing` 的 Runtime Plane 实现（`FD_WANXING_ROOT` 可覆盖；扫描兄弟仓与 `git worktree list` 检出，要求实现文件与依赖都在；都没有时在临时目录克隆主仓并检出回执钉住的提交 `d88d9f9` 复用其 `node_modules`，跑完清理）；找不到实现/依赖、探针断言失败或回执缺失/口径不符 MUST 以非零退出并输出具名 `fail`，不得改用静态文件锚放绿。

#### Scenario: 回执缺失或检出不可用时报红
- **WHEN** 回执被删除或 `fd-wanxing` 检出不可用
- **THEN** 命令非零退出并输出 `fail us-wx-deploy-serve.acc-wx-5` 及缺失原因