# Design: edge-entry-multi-live

## D1 为什么是 DNS 多 A 而不是负载均衡器

现状没有 LB；引入 LB 是更大的工程且本身成为新单点。多 A 记录 + 两台同配置
Caddy 的最小形态能消掉「一台死=全站死」，代价是 DNS 传播窗口（可接受，告警
先行）。智能 DNS/健康检查留作后续。

## D2 配置真源不分裂

`fd-infra-deploy/edge/Caddyfile` + `edge/routes/*.caddy` 已是唯一真源，
`edge_caddyfile.sh check|pull|apply` 是唯一写路径。第二台机只部署同一份 +
同一个 `edge-add.sh` 片段目录，不新开第二套配置。

## D3 与 us-edge-multi-live A1/A2 的关系

A1/A2 = 「Caddy 到后端多上游」（已有 change platform-single-node-unpin 在做）；
A3 = 「客户端到 Caddy 多入口」。两层正交，都要绿才算「单节点离线不出 5xx/000」。
