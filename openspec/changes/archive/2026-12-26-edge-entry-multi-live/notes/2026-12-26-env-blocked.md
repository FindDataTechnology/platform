# edge-entry-multi-live 环境门复核（2026-12-26）

## 已完成/已实证

- 1.1.4 补齐入库：`scripts/edge-entry-probe.mjs` + `scripts/test-edge-entry-probe.mjs`（12/12 pass），
  runbook 中「探针尚未入库」说明已更新。
- 1.1.5 第二入口机 `103.236.94.58` 实测：
  - `craw.finddatatech.cloud` @103.236.89.212 → 200，@103.236.94.58 → 200；
  - `platform.finddatatech.cloud` @两台 → 200/200；
  - `facet.finddatatech.cloud` @103.236.89.212 → 200，@103.236.94.58 → 502（第二台路由/上游待查）。
- 探针真实输出（单 A，仍判红）：
  `✗ craw.finddatatech.cloud: 入口单点：craw.finddatatech.cloud A 记录只有 1 个（103.236.89.212）`
  `✓ craw.finddatatech.cloud @103.236.89.212: 200 ok` → exit 1。

## BLOCKED(needs-environment)

- 1.2.2 / 3.1：DNS 加第二个 A 记录需要注册商控制台凭据，当前 `dig +short` 仍只有
  `103.236.89.212` 一个 IP；`dns-has-two-targets` 判据保持红。
- 解除条件：由持有 DNS 凭据的人在注册商处把 `*.finddatatech.cloud`（至少 craw/platform/facet）
  增加第二条 A 记录 `103.236.94.58`，然后执行
  `test $(dig +short craw.finddatatech.cloud A | grep -c '^[0-9]') -ge 2` 并确认两台各自 200，
  再勾 3.1 / 归档验收。
