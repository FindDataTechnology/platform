# 任务：edge-caddy-boot-order

- [x] 1.1 systemd drop-in（ExecStartPre 就绪探测 + RestartSec + StartLimitIntervalSec=0）+ 绑定探针 + 运维文档 —— 真交付在 fd-infra-deploy `0481cca5`（此前该卡 done 但零 diff）
- [ ] 2.1 审核
- [ ] 3.1 验证（环境门）：重启边缘机后 5 分钟内 caddy active 且全域名 200
