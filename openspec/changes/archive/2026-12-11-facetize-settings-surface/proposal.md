# Proposal

## Why

设置面是壹座最大的「范式代码」聚集地：`web/src/components/settings/` 19 个文件约 4.5k 行，ConnectorBindingsView 602 行、StorageSection 597 行、SearchServiceCard 415 行、MandateSection 343 行——加载/错误/空态、筛选、表单、确认对话框全部手写，与 `facet-components`（谦面范式零件包，已在 paas 内建成并发布就绪）要消灭的形状完全重合。与此同时带出两个存量缺陷：`openspec/specs/settings-surface` 仍写「exactly ten sections」，而代码与 surface registry 已是十三节（`mandate`、`mandate-intake`、`storage` 落地时 spec 未跟随）；`components/ui/states-kit` 与 facet-components 的 States 两套同义原语并存，settings 内 34 处消费者零迁移。

## What Changes

- 设置面内迁移到 `@finddatatechnology/facet-components`：Connections（ConnectorBindingsView 的列表/绑定行）、Storage、Roles、Layout、Delegation、Mandate 等段用 DataTable / MasterDetail / FormDialog / FilterBar / States（Empty/Loading/Error/Confirm）重写，删除手写范式代码；`states-kit` 在 settings 子树内退役（其他页面不动）。逐段的「用哪件 + 需要哪些 props + kit 缺什么」见 `notes/section-kit-map.md`（2026-12-11，基线 `dac92b7b1`）。
- **不变量**：settings 节 slugs、分组、深链别名、注册表↔定义的机检一致（`test-layout-registry-agreement`）全部不变；连接卡（CredentialDoors/各 ConnectPanel）的**填写面**不删——门 K/门 A 总览仍是纯跳转块（settings-connect-center 4.4 的结论维持）。
- 修 spec 漂移：`settings-surface` 从「ten sections」改为十三节canonical清单（general, account, pairing, connections, models, roles, layout, delegation, mandate, mandate-intake, branding, status, storage），补 mandate/mandate-intake/storage 的归属分组与管理组连续性约束。
- facet-components 的采用以此为第一个真实迁移案（其在途 change 的 11.1「paas/web 真实迁移」以此为落点收口），并保留 sentinel 页回归。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `settings-surface`: 节集合从十节修为十三节（补 mandate / mandate-intake / storage 及其分组归属）；新增「设置段 MUST 以 facet-components 范式零件渲染，MUST NOT 在 settings 子树新增手写加载/空/错误/确认范式」的要求；分发与深链语义不变。

## Impact

- 代码：`paas/web/src/components/settings/*`（重写若干段）、`web/src/components/ui/states-kit`（settings 内消费者清零，组件本身保留给其他页面）、`web/package.json`（若 facet-components 仍走 file: 桥接则维持，发布后按 12.5 切 ^1.0.0）。
- 测试：`scripts/test-layout-registry-agreement.mjs`、settings 相关 e2e/单测须全绿；`npm --prefix web run typecheck`、`biome check` 受影响文件。
- 不触碰：settings slugs、REST 合同、连接卡 mint/paste/disconnect 流程。
