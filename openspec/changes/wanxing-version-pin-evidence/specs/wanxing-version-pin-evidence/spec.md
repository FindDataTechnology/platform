# Delta for wanxing-version-pin-evidence

## Purpose

锁定 `us-wx-version-pin` 故事的两条验收场景判据：调用方锁定 v1 后提供者发布 v2，已锁调用继续走 v1 且调用轨迹版本字段仍为 v1；提供者下线 v1 而仍有调用方锁定时，下线被拒并列出锁定方（不静默切断）。作为 `wanxing-version-pin-evidence` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: 锁定 v1 后发布 v2，已锁调用仍走 v1 且轨迹版本字段为 v1
`us-wx-version-pin.acc-wx-vp-1` 的判据 SHALL 真跑兄弟仓 `fd-wanxing` Runtime Plane 实现（真实 observer 应用 + SQLite 账本 + 两个回环 HTTP 上游分别代表 v1/v2）：签发 `pinned_version=v1` 的调用方凭据后由提供者发布 v2（active_version 切到 v2），已锁凭据的调用 MUST 仍返回 v1 上游的响应（`X-Wanxing-Version=v1` 且响应体 `from=v1`），未锁调用走 v2 上游；`GET /api/fleet/v1/workloads/:id/invocations` MUST 记录锁定调用 `version=v1`、`caller_kind=workload-key`、`key_id` 可回查且与 `usage` 对账。

#### Scenario: v2 发布后锁定 v1 的调用不被静默升级
- **GIVEN** 某服务有 v1 与 v2 两个版本（v1 为初始版本），调用方凭据绑定 `pinned_version=v1`
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-version-pin --scenario acc-wx-vp-1`
- **THEN** 发布 v2 后锁定调用仍走 v1 上游（响应头 `X-Wanxing-Version=v1`、响应体 `from=v1`），未锁调用走 v2；轨迹中锁定调用 `version=v1`、`caller_kind=workload-key`、`key_id` 可回查、`cost.usd=0.003`；版本列表 v1 `pinned_keys=1`

### Requirement: 仍有调用方锁定 v1 时下线被拒并返回锁定方，不静默切断
`us-wx-version-pin.acc-wx-vp-2` 的判据 SHALL 真跑同一 observer 实现：在仍有 active 的 v1 锁定凭据时调用 `POST /api/fleet/v1/workloads/:id/versions/v1/retire`，MUST 返回 `409 VERSION_IN_USE` 且 `pinned_by` 列出锁定凭据 `{key_id,label,key_prefix}`；v1 仍在线且锁定调用仍成功；吊销凭据后下线才返回 200，之后显式请求 v1 返回 `410 VERSION_RETIRED` 且入拒绝轨迹（无租约、不计费），active 版本下线仍被拒 `409 VERSION_ACTIVE`。

#### Scenario: 锁定方存在时下线 v1 被拒
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-version-pin --scenario acc-wx-vp-2`
- **THEN** retire v1 返回 `409 VERSION_IN_USE` 且 `pinned_by` 含该锁定凭据的 `key_id/label/key_prefix`；锁定调用仍走 v1；吊销凭据后 retire v1 返回 200 且版本 `status=retired`；之后请求 v1 返回 `410 VERSION_RETIRED` 并记为 `outcome=rejected`

### Requirement: 探针缺失兄弟仓或被拒绝时具名报红，不得静态放绿
`scripts/test-wanxing-runtime-stories.mjs` SHALL 定位兄弟仓 `fd-wanxing` 的 Runtime Plane 实现（`FD_WANXING_ROOT` 可覆盖；扫描兄弟仓与 `git worktree list` 检出，要求实现文件与依赖都在）；找不到实现/依赖或任一真跑断言失败 MUST 以非零退出并输出具名 `fail`，不得改用静态文件锚放绿。

#### Scenario: 缺依赖或缺实现时报红
- **WHEN** 在无 `fd-wanxing` 检出或依赖未安装的环境运行上述场景命令
- **THEN** 命令非零退出并输出 `fail us-wx-version-pin.acc-wx-vp-1`/`acc-wx-vp-2` 及缺失路径说明