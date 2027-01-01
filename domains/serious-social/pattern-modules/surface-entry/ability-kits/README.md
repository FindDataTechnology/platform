# serious-social / surface-entry / ability-kits

> 由领域范式构造器创建（pattern surface-entry@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据


## 交付记录（meeting@1.0.0）

- 平台 Ability：`abilities/meeting/ability.json`（contract + toolkit + components + dashboards 四面齐备）。
- 工具面：`abilities/meeting/toolkit/meeting-tools.mjs`，宿主注入 fetch 后包装共享 capture/minutes REST lane。
- 组件面：`RecordingButton` / `MinutesEditor` / `MeetingWidget`（`abilities/meeting/components/`），宿主注入主题/i18n/鉴权/租户/路由；桌面会议页 `web/src/pages/MeetingRoomPage.tsx` 已装配 MeetingWidget + CaptureSession。
- 看板面：`abilities/meeting/dashboards/meeting-overview.spec.json` + `meeting-overview.html`（workbench-spec/1，含数据绑定/动作/刷新策略与静态预览）。
- 语义引用：`packs/zhiyu/manifest.json` 与 `packs/live-stage/manifest.json` 均通过 `abilityRefs: [{ id: "meeting", range: "^1.0.0" }]` 引用，不复制实现。
- 测试证据：`abilities/meeting/toolkit/meeting-tools.test.mjs`、`abilities/meeting/components/meeting-components.test.mjs`、`abilities/meeting/tests/meeting-kit.test.mjs`、`lib/ability-composition.test.mjs`。
