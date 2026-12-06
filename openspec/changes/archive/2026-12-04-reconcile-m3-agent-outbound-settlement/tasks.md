# Tasks

## 1. 结算口径对齐（择一，记录裁定）

- [x] 1.1 未选 (a)：出站无 per-caller `sk-` 接线，引入它需 caller 键可取、跨 facade 重路由与幂等三件齐备，且与 ADR-0014「内部 registry 双轨=部署者全包」冲突；裁定 (b)。
- [x] 1.2 选 (b)：roadmap `:391` K4 文案改为「成本计量（部署者键付费），非 settlement v2」；`:372` M3 状态与 K4 统一；M3 出口判据改为「user→agent 边界结算，agent↔agent 成本计量（ADR-0014 双轨 / ADR-0022 内部互调不分成）」。
- [x] 1.3 文档不再把「user→agent 结算」误报成「agent 互相调用+结算」；`:239` 四切片完结与 M3 出口 ◐ 并列说明。

## 2. 数据引用真证据

- [x] 2.1 connector-mt 租户隔离已 live 实证，引用为数据面证据：service PAT + actor 头的 401/403 分层（open-connector-mt `docs/runtime-api.md`；paas `docs/served-agent-connector-access.md`，`/api/tenant/service-whoami` 404→403、启动日志 `service OBO: allow-all`，sha-b22839c / sha-b20f029）。未另采新的双向读租户数据整链样本。

## 3. 验收

- [x] 3.1 红绿/证据：`node --test scripts/test-m3-settlement-doc.mjs` 锁定 roadmap 两方向口径、K4「非 settlement v2」、platform-billing spec 的内部委派条款，以及出站 a2a 无 `sk-`（证伪锚点）。
- [x] 3.2 真机/沙箱：口径测试对树内文档与 spec 求值通过；行为面无需变更（本变更只校正文档与 spec，不改结算代码）。
