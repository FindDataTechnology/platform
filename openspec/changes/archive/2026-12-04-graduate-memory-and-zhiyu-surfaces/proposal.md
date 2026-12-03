# Proposal

## Why

`pack-declared-builtin-surfaces` 建立了「内建功能入口由 pack 声明驱动」的 seam，但只首切了知识库（commit `38f945c82`）。它自己的 tasks 5.2 把永忆、智语列为「后续 change」。今天这两块仍是内建硬编码：

- `memory` 与 `zhiyu` 都在 `packages/core/src/lib/surfaces.ts` 的 `RESERVED_SURFACES`（约 66 / 97 行）。保留面按 spec「不被任何 pack 增删」，同 slug 的 pack 声明会被静默压制——装/卸无从谈起。
- `PUBLIC_NAV_SLUGS`（`surfaces.ts` 约 206 行）只放行 `knowledge`，校验层不认 `memory`/`zhiyu` 的声明。
- `web/src/App.tsx` 的 `/memory`（约 508 行）与 `/zhiyu`、`/zhiyu/:roomId`（约 567-568 行）无条件挂载。
- `server.js`（约 2039 行）自举只装 `["knowledge"]`。
- 工厂预设 `standard-snapshot` 的 nav 由 `RESERVED_SURFACES` 派生（`surfaces.ts` 约 426 行）；两块移出保留面后不会自动保留位置，必须显式补回，否则默认导航静默少两项。

用户的方向明确：智语、知识库、永忆都应是一种「特殊 pack」。知识库已完成；本 change 把永忆、智语按同一 seam 接完，并把首切时只写在 tasks 注释与事后补记里的几条安全规则固化为能力要求。

## What Changes

- **永忆、智语移出保留面，做成自举 pack**：`packs/memory/manifest.json`、`packs/zhiyu/manifest.json` 只声明 nav 入口与前端路由（照 `packs/knowledge` 形状），不搬实现体。两块后端仍在平台进程内（`gateway/zhiyu/`、`fd-memory` 接线）。
- **默认导航由「自举安装 + 工厂预设点名」保证**：工厂预设 nav 显式包含 `memory`、`zhiyu`，保持今日顺序（memory 在 `resources` 之后，zhiyu 在 `channels` 之后）；自举安装表扩为 `["knowledge","memory","zhiyu"]`。保留清单不再兜底——与首切同形的行为变更，自带「自举被阻或预设漏项则默认导航少入口」的新失败模式，必须显式验收。
- **路由按声明挂载，访客车道豁免**：`/memory`、`/zhiyu`、`/zhiyu/:roomId` 改「有声明才挂」。`/zhiyu/embed/*`、`/zhiyu/join/*` 在鉴权前渲染，MUST NOT 被声明门切断——它们是嵌入与入会契约，与装不装 pack 无关。
- **显示态契约不变**：卸载只撤入口与路由，不停 `gateway/zhiyu/` 后端、不删记忆数据；`installed_packs` 仍是唯一真源，不新增声明面表。
- **四条安全规则能力化**：保留面不得残留 pack 声明 slug；默认 nav 必须由自举 + 预设保证且可检；访客/匿名车道豁免；卸载是显示态。

## Capabilities

### New Capabilities

- `builtin-surface-graduation`：把一项内建功能的入口迁到 pack 声明时 MUST 遵守的四条规则——移出保留面、默认 nav 由自举安装与工厂预设保证、访客/匿名车道不受声明门影响、卸载只撤入口不动后端与数据。

### Modified Capabilities

（无——不改 pack 声明 schema，不改既有 `builtin-surface-binding` 的语义；本 change 只是把同一 seam 用到另两块，并把首切隐含的规则显式化。）

## Impact

- `packages/core/src/lib/surfaces.ts`：`RESERVED_SURFACES` 删 `memory`/`zhiyu`；`PUBLIC_NAV_SLUGS` 纳入两 slug；工厂预设 nav 显式补位。
- `packs/memory/manifest.json`、`packs/zhiyu/manifest.json`：新增自举 pack。
- `server.js`：自举安装表 `["knowledge"]` → 三块。
- `web/src/App.tsx`：`/memory`、`/zhiyu`、`/zhiyu/:roomId` 条件挂载；访客车道保持无条件。
- 测试：`scripts/test-pack-surfaces.mjs`、`scripts/test-layout-resolution.mjs` 增三臂（默认 nav 顺序不变 / 无自举安装时入口消失 / 访客车道在无声明时仍渲染）；e2e 一条卸载往返（hermetic 下钉 `resolvedLayout.declared` 契约）。
- 移动端 `app/src/app/(tabs)/` 的 zhiyu tab 是否吃声明面由实现确认；若移动端是独立布局源，本 change 明确其不在范围，不改移动端导航源。

## Assumptions

- `nav.memory`、`nav.zhiyu` 两个 i18n key 已存在（`web/src/locales/*/common.json`），无需新增五语条目。
- 智语访客车道本来就是未鉴权早返回，声明门只包主路由不会破坏嵌入。
