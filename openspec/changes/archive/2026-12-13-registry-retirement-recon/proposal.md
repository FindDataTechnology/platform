# Proposal

## Why

finddata 工作区 ADR-0007 D4 给 fd-mcp-registry 定的退役路线是「能力逐个重写为线上插件，最后一个就位后退役」，蓝图 O4 的判据是「每一项能力都有插件等价物，最终可退役且不减既有客户的能力面」（`product-blueprints/facet-core.yaml:29-30`）。O4 的五项里只落了一个 audit-ledger 插件，而它记的是 facet 插件宿主的装/卸/启停事件，不是 registry `registry/audit/` 的 MCP 调用审计——按 O4 判据，它证明的是「插件形态可行」，不是「一面可退」。

2026-12-11 的 24h 实测（`notes/recon-facts-2026-12-11.md`）显示各面压力差了两个数量级：mcp-gateway 3306 次/24h、31 个 fd-prod 部署引用；quota/budget/usage/billing 路由 0 次；a2a federation 只有 62 行空转日志。没有逐面台账与统一退役闸，下一件插件按直觉挑，最可能先碰最重的 mcp-gateway，或把「24h 零调用」误当「无人使用」先拆 quota。

## What Changes

- **六面台账**：audit-ledger（形态试点，等价待核）、目录读面（agents/skills/virtual-servers/packs intro）、a2a-discovery、quota（执行面与管理面分开）、egress-auth、mcp-gateway；每面记观测窗活体计数、消费方引用、插件等价物或零使用证明、状态、退役顺位。
- **顺序判定**：目录读面第一（本地等价物已落、54/54 字段对拍在案）；a2a-discovery 第二（0 peer / 0 location block，按零使用移除）；quota 管理 API 第三（先排除内部定时与 inline 执行面误判）；egress-auth 第四（先定位 20 次调用的触发者）；mcp-gateway 最后（3306 次/24h + 31 个部署，且 MCP 调用审计必须随它一起交付）。
- **退役闸门**：等价物验收或零使用证明、消费方清零、连续 7 天非探针零流量、数据导出与恢复演练、回滚预案、能力面不减证据，六项全过才允许退役；auth-server/mongodb/九件套底座在全部能力面退役或迁移到插件等价物后才拆。
- **侦察纪律**：实测事实与判读分离；事实带取证命令、观测窗口、采集时间；判读引用事实；超过 7 天的事实须重测。
- **Non-goals**：不实现任何插件、不改部署/配置、不迁移流量、不删除数据、不修改 `notes/`。

## Capabilities

### New Capabilities

- `registry-retirement`: fd-mcp-registry 退役的常设契约——六面台账的字段与完整性、顺序判定规则、六项退役闸门、零使用判定标准、底座拆除前置条件，以及「audit-ledger 形态试点不等于调用审计等价物」的判定。

### Modified Capabilities

（无——本 change 只新增退役治理契约，不改任何既有能力的行为。）

## Impact

- 文档：本 change 的 proposal/design/tasks/specs 四件套；后续落 `docs/registry-retirement-ledger.md` 与 `scripts/check-registry-retirement.mjs`（见 tasks，本轮提案不实施）。
- 代码：本 change 不动运行时代码；不触碰 `notes/recon-facts-2026-12-11.md`。
- 风险：24h 快照代表性不足（用 7 天规则 + 内部定时/inline 审计兜底）；mcp-gateway 的 31 个消费方迁移是最大工作量；a2a「零 peer」需排除配置事故；audit-ledger 易被误计为已完成面（spec 显式钉住）。
