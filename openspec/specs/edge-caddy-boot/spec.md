# edge-caddy-boot Specification

## Purpose
全站 000→502 的最后一环：运营商链路恢复后 **Caddy 绑定 mesh IP 失败退出**： caddy[908]: http app module: start: listening on 100.64.0.11:9000: bind: cannot assign requested address

## Requirements

### Requirement: Caddy 必须在 mesh 地址就绪后启动

边缘机的 caddy.service SHALL 在绑定 100.64.0.11:9000 之前等待 tailscale0 的该地址就绪（ExecStartPre 探测，带超时上限）；启动失败时 SHALL 自动重试（RestartSec + 不因单次失败陷入 start-limit）。巡检面 SHALL 有探针验证「边缘机 caddy active 且本地 200」。

#### Scenario: 重启边缘机（正例）
- **WHEN** 边缘机重启
- **THEN** 5 分钟内 caddy active、全域名 200，无需人工 restart

#### Scenario: tailscaled 已就绪时单独重启 caddy（负例）
- **WHEN** 仅 restart caddy 而 tailscaled 未动
- **THEN** 启动成功（就绪探测直接通过）
