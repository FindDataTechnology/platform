# 范式要求：Ability 组装范式（跨领域，2027-01-01）

> 落地状态（2027-01-01）：5 套业务范式 `0.5.0` 已提升为 `active`，17 个领域均已迁到 `0.5.0`。`ability-composition` 门已从“声明/脚手架通过”升级为真实交付面与语义引用审计（要求至少一个 contract+toolkit+components+dashboards 完整 kit 被 ≥2 个 pack 通过 `abilityRefs` 引用，所有入口/测试/引用必须可解析）。
> 首批样板：`meeting@1.0.0`（`abilities/meeting/`）与 `chat@1.0.0`（`abilities/chat/`）均已落地：meeting 由智语 `packs/zhiyu` 与直播 `packs/live-stage` 语义引用，桌面会议页 `MeetingRoomPage` 已装配 `MeetingWidget`；chat 由智语 `packs/zhiyu` 与 `packs/facet-guide` 语义引用，会议房间挂载 `ChatPanel`、`CopilotDock` 复用 `ChatDock`。16 个领域 ability-kits 缺口已全部闭环（领域 contract Ability + pack `abilityRefs` + 契约测试），`node scripts/domain-docs-patrol.mjs --strict` 输出 `abilityKitGaps=0`；新增缺口仍由 patrol 生成 `ability-kit-<domain>` Tide active change；本轮 16 个已完成工作包已归档到 `openspec/changes/archive/2027-01-01-ability-kit-<domain>/`。

> 状态：已生效（用户 2027-01-01 裁决；范式级重大变更，纳入 Tide 软件设计与领域范式）
> 对应裁决：`docs/adr/0038-ability-delivers-contract-toolkit-components-dashboard-kit.md`
> 适用范围：全部领域、全部 Ability、全部 pack 与 dashboard；下一轮 5 套业务范式 `0.5.0` 的统一要求。

## 1. 一句话要求

**Ability 不再只是后端契约，而是平台级、可版本化、可装配的能力包；pack 只做语义引用与组合，不复制实现。**

Ability 可声明四类交付面：`contract`（必须）+ `toolkit` / `components` / `dashboards`（可选）。
横向能力（会议、Chat 等）归平台 Ability，多个 pack 按引用共享；任何产品线不得再私有复制一套。

## 2. 强制检查项（设计评审 / 新 Ability / 改 pack 时逐条过）

1. **归属**：这个能力是平台级 Ability，还是 pack 私有业务？会议、Chat、录音纪要、通知等
   跨产品能力必须是平台 Ability；pack 只能作为消费方。
2. **契约**：是否声明 `contract`（输入/输出、权限、租户边界、服务端裁决、验证方式）？
3. **Toolkit（如提供）**：每个 tool 是否声明 schema、权限、调用示例与评测？
4. **Components（如提供）**：是否区分 headless / 原子 / 复合组件；props/slots/events 是否清晰；
   主题、i18n、鉴权、租户、当前用户、路由是否由宿主注入；是否禁止读取 pack 私有状态和硬编码路由？
5. **Dashboards（如提供）**：是否是 widget + `workbench-spec/1` 模板（可组合/裁剪/覆写），
   而不是锁死整块页面？
6. **引用**：pack manifest / dashboard 是否按 Ability id + 版本范围语义引用（如 `meeting: "^1.2"`），
   而不是复制源码、硬编码文件路径或重新实现？
7. **依赖方向**：Ability 是否零依赖任何具体 pack？pack → Ability 单向依赖是否保持？
8. **验证**：每个声明的 tool / component / widget 是否有契约测试或可运行证据（UI 面有视觉证据）？
9. **失败降级**：引用解析失败、版本不兼容、宿主能力缺失时是否可见降级而非静默伪造？
10. **版本**：新增面是否走语义化版本；破坏性变化是否升 major 并声明迁移方式？

## 3. 领域范式 0.5.0 迁移方向

本要求是跨领域范式要求，不改写已发布的 0.4.0 历史版本，按 `domain-pattern` 既有“新版本 +
迁移说明 + blueprint pin”的方式落地：

- 5 套业务范式（`analysis-workbench` / `execution-tooling` / `retrieval-catalog` /
  `surface-entry` / `transaction-fulfillment`）下一版 `0.5.0` 必须包含 Ability 组装要求：
  - `abilities` 契约字段增加 `toolkit` / `components` / `dashboards` 的可选交付面声明与宿主注入约定；
  - 领域模块中涉及横向能力的部分改为引用平台 Ability（如 `meeting`、`chat`），禁止领域内重写；
  - `verification` 增加“所声明交付面均有契约/运行证据、至少一处语义引用而非复制”的检查项；
  - `platform-capabilities.yaml` 登记 Ability 组装相关能力与权威实现，模块证据指向登记实现。
- 17 个领域按 `docs/domain-patterns/domain-pattern-map.yaml` 逐域升级 pin，运行
  `node scripts/domain-pattern.mjs plan/verify/apply` 与 `scripts/check-domain-patterns.mjs` 验收；
  不允许无理由跳过，个别不适用项按既有 exemptions 机制带 owner 与期限。
- 0.5.0 迁移落地前，**新增或修改的 Ability / pack / dashboard 立即执行本要求**；存量按迁移批次
  逐步收敛，不以“旧版本还没迁”为理由继续复制实现。

## 4. 首批样板（先验证再推广）

1. **会议 Ability（`meeting`）**：收敛当前散落在 `live-stage` 与平台 voice 路由中的
   `meeting-presence` / `meeting-stt` / `meeting-capture` / `meeting-minutes`；提供契约、
   会议工具面、`RecordingButton` / `MinutesEditor` 等组件与会议 widget；智语与直播（至少两个
   pack）语义引用。
2. **Chat Ability（`chat`）**：平台级对话工具面 + `ChatPanel` / `ChatDock` / `Thread` 复合组件 +
   最近会话 widget；智语房间、CopilotDock 等至少两个宿主引用。

样板以真实引用、真实运行与证据为准；未跑通前不得在对外文档中宣称“已支持任意 Ability
自动装配”。

### 4.1 meeting 样板落地记录（2027-01-01）

- 契约与清单：`abilities/meeting/ability.json`（`meeting@1.0.0`，contract/toolkit/components/dashboards 四面齐备，`host_mount` 声明 theme/i18n/auth/tenancy/router）。
- Toolkit：`abilities/meeting/toolkit/meeting-tools.mjs`（宿主注入 fetch + 同源凭证，包装共享 `/api/voice/captures` 与智语房间发送车道；`meeting-tools.test.mjs` 覆盖成功、错误码、URL 编码与缺参 fail-closed）。
- Components：`RecordingButton`、`MinutesEditor`、`MeetingWidget`（`abilities/meeting/components/`，pack-neutral、不直接 fetch/读会话）；桌面会议页接入 `MeetingWidget` + 既有 `CaptureSession`。
- Dashboard：`meeting-overview.spec.json`（`workbench-spec/1`，4 个 widget 含 binding/actions/refresh）+ 静态预览 `meeting-overview.html`。
- 语义引用：`packs/zhiyu/manifest.json` 与 `packs/live-stage/manifest.json` 均声明 `{ id: "meeting", range: "^1.0.0" }`；`auditAbilityComposition` 断言无非法清单、无重复入口，且该完整 kit 被两个 pack 引用。
- 验收：`lib/ability-composition.test.mjs`、`abilities/meeting/tests/meeting-kit.test.mjs`、`scripts/domain-docs-patrol.test.mjs`；`ability-composition` 领域门在门户汇总中带 `kit=meeting@1.0.0 ... packs=live-stage,zhiyu`。
- 用户可见面验收：`e2e/meeting-ability-widget.spec.js`（已登记 `verification/bindings/ability-layer.yaml` 的 visual 绑定）在真实会议页验证录音能力可用时渲染 `MeetingWidget`/`RecordingButton`、不可用时无入口、未连接时按钮禁用并留存截图。
- 巡检入队：`node scripts/domain-docs-patrol.mjs --enqueue` 已为 16 个仍有 ability-kits 缺口的领域生成 `openspec/changes/ability-kit-<domain>/`（`{bench, commitment-market, data-ontology, ecommerce, education, erp, facet, gov-politics, investment-research, law-workbench, marketing, securities-trading, serious-text, video-creation, wanxing, yizuo-platform}`），由 Tide 正常流程派发；`serious-social` 已闭环为无缺口。

### 4.2 Chat 样板落地记录（2027-01-01）

- 契约与清单：`abilities/chat/ability.json`（`chat@1.0.0`，contract/toolkit/components/dashboards 四面齐备，`host_mount` 声明 theme/i18n/auth/tenancy/router）。
- Toolkit：`abilities/chat/toolkit/chat-tools.mjs`（宿主注入 fetch + 同源凭证，包装共享 `/api/chat-history/sessions` REST 面：会话列表/读取/新建/重命名/置顶/删除/导出共 7 个工具；`chat-tools.test.mjs` 覆盖请求、编码、参数校验、错误码与网络失败）。附 `chat-tools.d.mts` 供宿主 TypeScript 引用。
- Components：`Thread`（headless 消息线程）、`ChatPanel`（会话列表 + Thread + 输入框壳）、`ChatDock`（嵌入式停靠壳），位于 `abilities/chat/components/`，pack-neutral、不直接 fetch、不读 localStorage/cookie、不硬编码路由。
- Dashboard：`chat-overview.spec.json`（`workbench-spec/1`，5 个 widget 含最近会话 widget `chat-session-roster` 与 binding/actions/refresh）+ 静态预览 `chat-overview.html`。
- 语义引用与真实宿主：`packs/zhiyu/manifest.json` 与 `packs/facet-guide/manifest.json` 均声明 `{ id: "chat", range: "^1.0.0" }`；`web/src/pages/MeetingRoomPage.tsx` 通过 `createChatToolkit` 拉取会话并挂载 `ChatPanel`（最近会话 widget），`web/src/components/CopilotDock.tsx` 以 `ChatDock` 承载原 `copilot-dock` 壳并保留全部既有 testid/交互。
- 验收：`abilities/chat/tests/chat-kit.test.mjs`、`abilities/chat/toolkit/chat-tools.test.mjs`、`abilities/chat/components/chat-components.test.mjs`、`lib/ability-composition.test.mjs`；`e2e/meeting-ability-widget.spec.js` 在真实会议页验证最近会话 `ChatPanel` 渲染（含 `/api/chat-history/sessions` route mock）并留存截图。

### 4.3 16 个领域 ability-kits 缺口闭环（2027-01-01）

- 16 个领域各落地一条领域契约 Ability（`abilities/<ability>/ability.json`，当前仅声明 `contract` 交付面；宿主注入鉴权/租户/数据面，不伪造 toolkit/components/dashboards 入口），并由对应领域 pack 在 `manifest.json` 中通过 `abilityRefs: [{ id, range: "^1.0.0" }]` 语义引用；领域 `ability-kits/README.md` 勾选三项清单并记录消费方式，`implementation.json` 登记 Ability 清单、pack manifest 与契约测试真实路径，`openspec/changes/archive/2027-01-01-ability-kit-<domain>/tasks.md` 全部勾选并归档。
- 领域 → Ability / pack：bench→`bench-eval-query`/`packs/bench`；commitment-market→`commitment-contract`/`packs/facet-commitment-market`；data-ontology→`ontology-entity-query`/`packs/facet-data-ontology`；ecommerce→`ecommerce-storefront-catalog`/`packs/facet-ecommerce`；education→`lesson-preparation`/`packs/domain-mcp-education`；erp→`erp-ledger-core`/`packs/domain-mcp-erp`；facet→`market-supply`/`packs/facet-guide`；gov-politics→`policy-transmission-analysis`/`packs/wire-gov-politics`；investment-research→`industry-chain-analysis`/`packs/domain-mcp-investment`；law-workbench→`matter-workspace`/`packs/domain-mcp-legal`；marketing→`marketing-signal-watch`/`packs/facet-marketing`；securities-trading→`paper-trading-conversation`/`packs/wire-securities-trading`；serious-text→`literature-evidence-search`/`packs/domain-mcp-text`；video-creation→`video-production`/`packs/constellation-video-creation`；wanxing→`wanxing-declare-run`/`packs/facet-wanxing`；yizuo-platform→`base-workspace-assembly`/`packs/facet-yizuo-platform`。
- 契约测试：`abilities/domain-ability-kits.test.mjs` 校验 16 份领域 Ability manifest、`validateAbilityComposition`、各 pack `abilityRefs` 解析与 `validatePackManifest`；`node scripts/domain-docs-patrol.mjs --strict` 输出 `domains=17 gaps=0 abilityKitGaps=0`；`node scripts/check-domain-patterns.mjs --strict` 全绿（192 implemented）。

## 5. 双面呈现（范式级，2027-01-02）

同一份 Ability manifest 是唯一事实源：机器语义（contract / toolkit / components / dashboards /
host_mount / verifiers / abilityRefs / 版本与 digest）完整保留给 AI 与构建者；面向普通用户的
能力广场、能力使用页必须从同一 manifest 生成人类投影（`presentation?` 标题 / 一句话 / 适合谁 /
亮点 / 3 个典型场景 / 可交互预览，五语覆盖），并把技术规格折叠到「给开发者 / AI 读」。禁止在
页面另写一套与 manifest 不同步的能力介绍；`presentation` 由 kernel fail-closed 校验并随版本发布。
样板：`chat@1.1.1`、`meeting@1.1.1`。裁决见 `docs/adr/0040-ability-dual-presentation-single-source.md`。
