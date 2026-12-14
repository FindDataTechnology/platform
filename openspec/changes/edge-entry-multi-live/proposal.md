---
stories: [us-edge-multi-live]
---

## Stories

- us-edge-multi-live

# Proposal: edge-entry-multi-live

## Why（2026-12-14 00:58 实测，事故记录 docs/ops/2026-12-14-edge-outage.md）

全部 `*.finddatatech.cloud` 同时 000（不是 502——是**入口不可达**）。根因：
DNS 所有域名只解析到 `103.236.89.212`（china-cheap-1），而该机与同岛
china-cheap-3 双机同时失联（公网 ICMP 100% 丢、mesh 无回包但 status 伪活）。
承载 edge Caddy 的那台机器是**全站单点**：它一死，lex/wire/mcp/wanxing/craw/
facet 全部消失，且没有任何远程杠杆（mesh/SSH/DERP 都不通）。

`us-edge-multi-live` 现有 A1/A2 只覆盖「上游多活」（Caddy → 后端节点），本次
事故暴露的是**入口机本身单点**这一层——A1/A2 全绿的配置在入口机失联时一样全站 000。

## What Changes

1. **DNS 多入口**：每个域名至少 2 个 A 记录指向不同机器，且两台都常驻同版本
   Caddy + 同一份 edge 路由（`fd-infra-deploy/edge/` 是唯一真源，已有
   `edge-add.sh` 片段机制可复用）；健康切换靠 DNS 轮询 + 客户端重试（或后续接
   智能 DNS，本 change 先做到「两台都能服务」）。
2. **判据细分 000 vs 502**：现有告警（a2 今晚报告的判据缺陷）只判 `!=200`。
   MUST 区分：502=后端问题（A2 域），000=入口不可达（A3 域），告警文案与 runbook
   动作不同。
3. **第二台入口机的落点**：从现有节点里选一台已具备公网 IP 且能跑 Caddy 的
   （china-cheap-2 `103.236.94.58` 公网可达但 :443 未开，是候选）。

## 判据

- A3：任一域名 `dig +short` 返回 ≥2 个不同 IP；两台各自 `curl` 同域 200。
- 负例：断掉其中一台，域名仍 200（DNS 轮询 + 客户端重试可接受的最简验证）。
