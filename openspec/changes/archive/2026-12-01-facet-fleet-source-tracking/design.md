# Design

## Context

- 现状（`facet-fleet-from-cast` 已上产）：`fleets` 有 `source_pack_id`（幂等锚），`from-pack` 用 `getFleetBySourcePack({ownerEmail, packId})` 命中即返回 `{deduped:true}`，**不看 version**。`fleetDetail` 返回 `fleet`（含 `sourcePackId`），但前端 `FleetSummary` 类型没这字段、`FleetsView` 不渲染。
- 重铸行为（读 `server/routes/blueprints.js` 确认）：同一 blueprint 再铸造走 `publisher.publish({packId: blueprint.castPackId})` → 在**同一 packId 下追新版本**（v2、v3…）。所以漂移是常态，不是边角。
- 既有边界：谦面 `只管不跑`（facet-platform 契约）；壹座拥有完整迭代引擎（iteration/propose/decision→recast→publish），本变更**不搬**它。
- 数据可空性：旧舰队行无版本；`ALTER TABLE ADD COLUMN` 幂等，旧行为 null。

## Goals / Non-Goals

**Goals:**
- 让「源 pack 有新版本」可检测、可显式呈现、可显式重建，杜绝静默 dedup。
- 让「舰队来自哪份文档/哪个版本」在谦面可见、可回源。
- 零数据迁移（幂等加列），旧行诚实按「未知版本」处理。

**Non-Goals:**
- 不搬壹座迭代引擎（propose/decision/recast 链路）。
- 不做结构化 cadence/kpiSlots 编辑器。
- 不覆盖主人编辑（默认保留）。
- 不改壹座 cockpit / 不动运行域。

## Decisions

### D1. 漂移检测放在 `from-pack` 响应，不改幂等语义

`getFleetBySourcePack` 命中后，比较 `fleet.sourcePackVersion` 与 `registry.versions(packId)` 的最新 version：
- 相等或任一方未知 → 维持 `{deduped:true}`（无事发生）。
- `latest > fleetPackVersion`（都已知）→ `{deduped:true, staleSource:{fleetPackVersion, latestPackVersion}}`。

不改「命中即不铸孪生」的语义；只把「命中但陈旧」这一状态**说出来**。备选（否决）：命中即自动重建——违反「owner's rewrites never clobbered」，且与壹座事实一致（平台侧也是 owner 显式 promote/iterate）。

### D2. 重建走 `from-pack` 的 `rebuild:true` 显式分支，替换结构保留身份

`POST /api/fleets/from-pack {packId, version, rebuild:true}`：命中既有舰队且显式 rebuild 时，用新版本 `parseFleetTemplate` 后的 members/edges **替换**该舰队的 `fleet_members`/`fleet_edges`（事务内），并更新 `source_pack_version`；**保留** fleet id、state、console_slug。未带 `rebuild` 时命中只返回（含 staleSource），不动结构。

- 备选（否决）：新建一支舰队——会与「一支 team 在谦面唯一」的幂等初衷冲突，且导致多支同名舰队。
- 备选（否决）：PATCH 成员逐条——结构级替换用整批事务更诚实、可回滚。

### D3. 版本列与旧行

`source_pack_version INTEGER`（nullable）。`landFleet` 写入铸造时解析到的 version。`toFleet` 读 `sourcePackVersion`。旧行 null ⇒ 检测侧走「未知」分支（D1）：既不判陈旧也不静默重建，只在详情显示「来源版本未知」。

### D4. 回链：来源芯片 + 创作台深链

`FleetSummary` 类型补 `sourcePackId`、`sourcePackVersion`。`FleetsView` 舰队详情渲染「来源：pack `<id>` v`<N|未知>`」芯片。「在创作台打开」深链优先用蓝图 id 反查（pack manifest 的 `_casting.blueprintId`，`facet/studio.js` 的 `getPack` 已读它）；反查不到则落到 `#/studio` 首页并如实说明「按 pack 名在市场/文档库查找」，不伪造深链。

### D5. staleSource 的两处呈现

- StudioView「进入团队管理」落地路径：`from-pack` 返回 staleSource 时，在跳转前用一次性确认对话框呈现「源有新版本 vN，你的团队仍是 vM」+ 保留 / 按新版重建二选一；不自动跳。
- FleetsView 详情：常驻来源芯片；若进入时 API 带了 staleSource 标记，显示提示条。

## Risks / Trade-offs

- [重建是破坏性的（丢主人手改的成员/边）] → 默认非重建；重建需显式选择 + 确认文案写明「将用新版编制替换你在此处的成员/边修改」。
- [顺手改坏了已上产路径] → `from-pack` 不带 rebuild 时行为与现状逐字节一致（只在命中且陈旧时多一个 `staleSource` 字段，不改变 status/结构）；单测覆盖「不陈旧路径零变化」。
- [旧舰队无限期「未知版本」] → 接受：旧行是历史；下次显式 rebuild 或重新落地时可回填。

## Migration Plan

- 无脚本：`PRAGMA table_info` 判缺则 `ALTER TABLE fleets ADD COLUMN source_pack_version INTEGER`（与既有 `source_pack_id` 同一幂等套路）。
- 回滚：不调用 rebuild 即等价旧行为；列可空不影响旧读。

## Open Questions

- 无（检测语义、重建语义、回链落点、旧行处理均已定）。
