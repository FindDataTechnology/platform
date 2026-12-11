# Proposal

## Why

ADR-0007 D4 的退役路线要求「fd-mcp-registry 的每项能力逐个重写为线上插件，最后一个就位后退役」。今晚 audit-ledger 落地后进度是 **1/5**（audit-ledger ✅；mcp-gateway / egress-auth / quota / a2a-discovery 未建）。但退役的前提不是「五件都写完」，而是**先知道 registry 今天到底被谁、按什么面在用**——否则插件化会照抄一个没人用的面，或者漏掉一个有人依赖的面。

本 change 是**侦察**（recon）：对 `fd-mcp-registry` 的真实使用面取证并把「每项能力 → 插件等价物」的映射与优先级定下来。产出是 proposal 的事实基线 + 一张「面 → 调用方 → 频率 → 退役阻碍」的表，供后续各插件的 change 立账。**本 change 不写产品代码。**

## 侦察结果（2026-12-11 实测，cheap 集群 mcp-registry namespace）

registry pod 四件全 Running：`registry-c7fcf45c6`（40h）、`auth-server`（40h）、`mcpgw`（5d15h）、`mongodb`（6d16h）。

**24 小时真实流量**（registry 容器日志全量）：
| 面 | 次数 | 读法 |
|---|---|---|
| `GET /health` `/healthz` | 37 | 存活探针（Caddy active check + k8s probe）——退役时换到新插件的健康面 |
| `POST /mcp`（mcpgw） | 3306 | **MCP 网关流量本体**——最大的真实负载，几乎全是 fd-wire-cell-* 的 agent 会话（`/fd-wire-cell-wiretester2/mcp` 等）。这是 mcp-gateway 插件的对等物必须承接的 |
| `GET /api/agents?limit=500` | 13 | 目录读面——facet 的 registry-bridge 拉 agent 清单（`REGISTRY_URL=https://mcp.finddatatech.cloud` 在 platform-config 里） |
| `GET /api/virtual-servers/*` | 16 | 虚拟服务器目录（8 个 virtual server 各 2 次）——按 surreal 名分组的 MCP 面 |
| `GET /api/skills?limit=500` | 2 | 技能目录 |
| `POST /api/internal/egress-token` | 20 | **egress-auth 的活体面**——出口 token 签发；调用方是 registry 内部（日志 124 条 INFO） |
| `POST /fd-wire-cell-*/mcp` | 6 | 按 cell 的 MCP 路由（chatwoot 系的 agent lane） |
| `GET /agent/packs/<id>/intro-facet/` | 2 | pack 介绍页（agent 站） |

**消费方清单**（configmap / deploy 扫描）：
- facet：`REGISTRY_URL` + `REGISTRY_VENDOR_LANE=service-token`（platform-config）；facet 的 registry-bridge 拉 agents/skills/packs 目录；
- 壹座/萬星侧：`AGENT_SERVING_REGISTRY_TOKEN`（wanxing-fleet secret）——**agent serving 的 registry token**；
- mcp.json：14 个 server 里 **1 个**走 `credentialRef: "registry"`（fd-erp-ledger-mcp）+ 1 个 URL 指 `mcp.finddatatech.cloud`；
- fd-wire 系：6 个 `fd-*-line-token` secret + `fd-wire-env`——line token 是 registry 签发/校验的 credential；
- auth-server：Logto/OIDC M2M（auth0_m2m / okta_m2m / m2m_management 路由存在）。

**体积事实**：registry 的 API 面 30+ 路由模块（agent_routes 113KB、egress_auth_routes 76KB、federation 53KB、config 56KB…），mongodb 是它的唯一状态库。九件套 compose（mongodb/openbao/keycloak/postgres/otel/prometheus/grafana/registry/auth-server）就是 ADR-0007 说的「用户要拆的中心化」。

## What Changes

**本 change 只有一个工件：侦察报告**（`notes/recon-2026-12-11.md`，产出即本 proposal 的上表 + 每条能力的退役阻碍与建议顺序）。**不立五件插件的实施 change**——那由调度岗按本报告的优先级逐件立。

**建议的插件优先级（供调度岗裁决）**：
1. **mcp-gateway**（3306 次/24h 的最大面）：承接 `POST /mcp` 的转发与 virtual-server 目录。退役阻碍：fd-wire-cell 系列会话直接依赖；
2. **egress-auth**（20 次/24h 的活体面）：出口 token 签发。退役阻碍：20 次调用方需逐个改接线；
3. **quota**：采购/计量面——流量里**没看到活体调用**（可能是 registry 内部定时任务或从未接线），要先确认再决定是否插件化；
4. **a2a-discovery**：agent 互相发现——`/api/agents` 的 13 次里需要分辨「facet 目录拉取」与「agent 间发现」两种语义；
5. 目录读面（agents/skills/packs）已被 facet 的本地目录源（mcp-local 插件 + market-catalog 快照）承接——**这类可以最先退役**（decouple-local-from-registry 已把本地路打通）。

## Capabilities

### New Capabilities

- `registry-retirement-recon`: 退役侦察的产出契约——每个 registry 能力面的调用方/频率/退役阻碍，与插件等价物的优先级映射；作为后续各插件 change 的输入。

### Modified Capabilities

（无）

## Impact

- 无代码。工件 = 侦察报告（notes）+ 本 proposal。
- 下游：调度岗按优先级逐件立 change（mcp-gateway → egress-auth → quota 确认 → a2a-discovery）；facet-core 蓝图的 O4（registry 每项能力有插件等价物）由此获得可执行的排序。
- **Non-goals**：不做 registry 的任何修改；不退役任何面（退役是最后一件插件就位后的事）；不评估 auth-server 的 Logto 迁移（那是独立议题）。
