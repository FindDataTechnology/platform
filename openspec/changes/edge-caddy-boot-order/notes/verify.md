# Verifier evidence — bl-edge-caddy-boot-order--verify

verdict: fail

## 说明

判据原文：「重启边缘机后 5 分钟内 caddy active 且 `100.64.0.11:9000` 可绑、
全域名 200」。

2026-12-16 20:xx 实测（未重启边缘机，只做当前态的全域名可达性）：

## 实测

47 个公网域名（从 `fd-infra-deploy/edge/Caddyfile` 提取）：

- **可达 38/47**（2xx/3xx/401/403 计为正常响应）
- 异常 9 个：

| 域名 | 状态 | 判定 |
|---|---|---|
| bastion | 404 | 预期（跳板机根路径无 handler） |
| jenkins | 410 | 预期（已退役） |
| dl / hook / meet | 000（DNS 未解析） | 待确认是否已废弃 |
| law-api | 404 | 待确认 |
| **cms** | **502** | **真故障：上游不可达** |
| **paas-admin** | **502** | **真故障：上游不可达** |
| **paper** | **503** | **真故障（已定位根因）** |

## paper 的根因（已定位，非 caddy 问题）

`fd-prod/fd-paper-trading` pod **270 次重启、39 小时**，endpoints 为空：
```
ConnectionRefusedError: [Errno 111] Connect call failed ('100.64.0.12', 5435)
```
`100.64.0.12` = **china-cheap-3**（跨岛节点），与 AGENTS.md 记载的
「跨岛节点到不了 island-B 的 172.16.0.x」是同一形态。这是**服务自身的 DB
指向问题**，不是 caddy boot-order。

## 结论：fail

1. **判据本身未满足**：全域名 200 不成立（3 个真故障）。
2. **但故障不在本 change 的范围**：caddy 本身的 boot-order 稳定性未在本次
   验证（需要重启边缘机才能测，未做）；3 个 5xx 都是**上游服务**的问题。

## 建议的动作（不属于本 change）

1. `fd-paper-trading` 的 DB 指向跨岛地址 → 迁到 island-B 内 PG 或解耦
   （参照 `archive/2026-11-23-decouple-wire-db-from-cheap-3`）。
2. cms / paas-admin 的 502 按同法排查（`kubectl --context cheap get pods` →
   endpoints 是否为空 → 容器日志）。
3. 告警缺口：paper 重启 270 次、39 小时，`docs/runbooks/cluster-health.md` 的
   探针显然没有送达或没有读者——这是「基础设施层」的系统性缺口。

## 边界

本判词**没有**验证 caddy 重启后的 boot-order 行为（需要重启边缘机，属于有风险
的运维动作，未执行）。若要判定该 change 的原始意图，应在维护窗口重启边缘机后
重测。
