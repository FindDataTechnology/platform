# O4 registry 退役侦察——实测事实输入（2026-12-11，主理人取证）

> 本文件是**输入材料**（可复跑的测量记录），供提案岗撰写 `registry-retirement-recon` 的
> proposal/design/specs。撰写权属提案岗；事实以下面为准，判读与排序由提案岗做。

## 1. 存活面（cheap 集群 mcp-registry namespace）

四个 pod 全 Running：`registry-c7fcf45c6`（40h）、`auth-server`（40h）、`mcpgw`（5d15h）、`mongodb`（6d16h）。
公网 `https://mcp.finddatatech.cloud/health` → 200（Host 头直连）。

## 2. 24h 真实流量（registry + mcpgw 容器日志全量）

| 面 | 次数 | 备注 |
|---|---|---|
| `POST /mcp`（mcpgw） | 3306 | 最大负载；几乎全是 fd-wire-cell-* agent 会话 |
| `GET /health` `/healthz` | 37 | 探针 |
| `POST /api/internal/egress-token` | 20 | egress-auth 活体面；调用方在 registry 进程内（日志 124 条 INFO） |
| `GET /api/virtual-servers/*` | 16 | 8 个 virtual server（zhesi/zhengxin/wire-customer/sentiment/quant/lex-ops/lex-legal/info/erp）各 2 次 |
| `GET /api/agents?limit=500` | 13 | facet registry-bridge 拉 agent 目录 |
| `POST /fd-wire-cell-*/mcp` | 6 | 按 cell 的 MCP 路由 |
| `GET /api/skills?limit=500` | 2 | 技能目录 |
| `GET /agent/packs/<id>/intro-facet/` | 2 | pack 介绍页 |
| `quota/budget/usage/billing` 相关 | **0** | 24h 零活体调用（是否内部定时未知） |
| a2a/federation 日志行 | 62 | 内容为 nginx_service 周期性「Generated 0 A2A agent location blocks / Listed 0 peers」——**目录为空、零真实 peer** |

## 3. 消费方清单（configmap / deploy 扫描）

- **fd-prod 有 31 个部署引用 `mcp.finddatatech.cloud`**（26 个 URL 直引；fd-wire-cell 三 cell 路由；`api/jwks?aud=erp-vertical-api`；`fd-find-data-business-mcp`；`api` 总面）。
- facet：`REGISTRY_URL=https://mcp.finddatatech.cloud` + `REGISTRY_VENDOR_LANE=service-token`（platform-config）。
- agent-runner-serving（fd-prod）→ REGISTRY_URL。
- mcp.json（facet）：14 个 server 中 1 个走 `credentialRef: "registry"`（fd-erp-ledger-mcp）。
- 萬星：`AGENT_SERVING_REGISTRY_TOKEN`（wanxing-fleet secret）。
- fd-wire 系：6 个 `fd-*-line-token` secret + `fd-wire-env`。
- registry 源码 API 面 30+ 路由模块（agent 113KB / egress_auth 76KB / federation 53KB / config 56KB …）；mongodb 为唯一状态库；九件套 compose = ADR-0007 要拆的中心化。

## 4. 关键判读素材（供提案岗裁决）

- **mcp-gateway 面是真实大负载**（3306/24h）且有 31 个 fd-prod 部署依赖——最重的退役阻碍。
- **egress-auth 是活体面但调用方在 registry 内部**——插件化前要先弄清这 20 次是谁触发的。
- **quota 面 24h 零活体调用**——可能从未接线，退役优先级可最低（但需内部定时任务排查确认）。
- **a2a-discovery 的 federation 是空转**（0 peer、0 location block）——可直接判「无真实使用」。
- **目录读面（agents/skills/packs）已有本地等价物**（mcp-local 插件 + market-catalog 快照，decouple-local-from-registry 已落）——这类可最先退役。
- O4 当前进度：5 件里已落 1 件（audit-ledger）。
