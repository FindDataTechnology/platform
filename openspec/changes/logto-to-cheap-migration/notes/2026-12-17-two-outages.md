# 两次故障时间线（2026-12-17）

- 04:5x–05:1x 首次：xinru 盘 100% → fd-postgres recovery PANIC → Logto 500 →
  platform CrashLoop 45 次 → 全站 502。用户带外重启后恢复。
- 16:1x–17:5x 二次：盘已 66%（我清了 stale lease 回收 11G），`fd-logto` 容器
  Up、本地直连 200，但公网 502 持续——同机 free 仅 91MB，mesh 转发链路超时。
- 链路：DNS → china-cheap-1 nginx(443) → caddy(8444) → 100.64.0.3:3001(xinru)。
- 部署面真源：china-cheap-1 `/etc/caddy/auth-caddyfile`（不在任何仓内——迁移
  顺带把它收进 fd-infra-deploy）。
