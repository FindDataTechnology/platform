---
story: none
story_exempt_reason: "一次性事故修复：边缘机重启后 Caddy 绑定 tailscale IP 的 boot-order race（2026-12-14 实测 18 分钟全站 500），恢复既有可达性判据，不改变任何调度/产品行为"
---

# Proposal: edge-caddy-boot-order

## Why（2026-12-14 08:12 事故实证，finddata-90 修复）

全站 000→502 的最后一环：运营商链路恢复后 **Caddy 绑定 mesh IP 失败退出**：

```
caddy[908]: http app module: start: listening on 100.64.0.11:9000:
  bind: cannot assign requested address
```

unit 已有 `After=tailscaled.service` + `Wants=`——不够：**tailscaled active ≠
tailscale0 的 IP 已就绪**（daemon 起来到接口地址可绑之间有数秒窗口），Caddy
在窗口内启动即绑失败。`Restart=always` 在场但**未触发**（journal 无 Scheduled
restart 记录，08:12 一次失败后停摆 18 分钟直至手动 restart）。

## What Changes

1. **unit 增加就绪后置**：`ExecStartPre=/bin/sh -c 'until ip -4 addr show
   tailscale0 | grep -q 100.64.0.11; do sleep 1; done'`（有超时上限），或
   `After=tailscaled.service` 升级为带 `ExecStartPre` 的就绪探测。
2. **Restart 语义收紧**：`Restart=always` → 保留并加 `RestartSec=5` +
   显式 `StartLimitIntervalSec=0`（若被 start-limit 压死则解除；本次未压死但
   一次性失败不重试的行为仍需排除）。
3. **探针**：`edge_caddyfile.sh` 或 chain-probes 增一条「边缘机 caddy active 且
   bind 成功」（HTTP 200 on /api/config from the edge host loopback）。

## 判据

- 正例：重启边缘机 → 5 分钟内 caddy active 且 `100.64.0.11:9000` 可绑、全域名 200。
- 负例：不重启 tailscaled 单独 stop/start caddy → 仍成功（IP 已就绪）。
- 存量：本次已手动 restart 恢复（08:44），change 防复发。
