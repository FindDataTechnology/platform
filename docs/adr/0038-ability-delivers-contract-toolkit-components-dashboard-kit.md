# ADR-0038: Ability 是可装配能力包：契约、Toolkit、Components 与 Dashboard Kit

日期: 2027-01-01
状态: 已接受（用户裁决：「这应该就是我们的范式要求吧」；「ability 从重新调整了，这是一次非常重要的且重大的变更」；纳入 Tide 软件设计与领域范式的长期原则）

## 背景

现有 `ability/1` 主要把 Ability 当作后端能力契约（输入/输出边界、权限、验证）来登记：
`abilities/*/ability.json` 声明 `contract / consumers / exposes`，能解决“能力是什么、谁能调”，
但没有声明“能力给使用方提供哪些可复用工具面、组件和看板件”。

结果是：

- 同一类能力被多个 pack 反复实现或直接复制：会议录音转写、AI 纪要挂在平台 voice 路由与
  智语页面里，会议在场/转写又在 `abilities/live-stage/` 下，会议能力被拆散在 live-stage 与
  zhiyu 两个产品线，缺少平台级 `meeting` 能力对象；
- Chat 这类跨页面高频能力没有“平台 Ability + 可嵌入复合组件 + 工具面”的统一交付形态，
  每个宿主只能各自拼 UI 与调用；
- pack 只能引用 Ability 的契约，不能引用它的 UI / Dashboard 组装件，智能体构建应用时仍要
  从零写界面和看板，无法做到“引用一个能力就获得它的可复用交付面”。

用户进一步明确：这不是单点优化，而是 Tide 软件设计与领域范式的原则性变更。领域范式
（`docs/domain-patterns/`）历次演进都会重整所有领域的技术实现方式；Ability 的定义从
“只有后端契约”调整为“可装配能力包”，属于同等级的范式要求，必须成文、可审查、可迁移。

## 裁决

1. **Ability 是平台级、可版本化的可装配能力包，不是某个 pack 的私有模块。**
   - 一个 Ability 由平台/领域拥有，可被多个 pack 同时引用；pack 是消费方与组合方，不是
     Ability 的所有者。
   - 依赖方向固定为 **pack → ability**，Ability 不得依赖任何具体 pack、pack 路由或 pack 私有状态。
   - 会议、Chat 等横向能力必须是平台级 Ability（例如 `meeting`、`chat`），由智语、直播、
     工作台等按引用消费；禁止各产品线再复制一套实现。

2. **Ability 的交付面是四类可选制品：`contract` 必须，`toolkit` / `components` / `dashboards` 可选。**
   - **Contract（必须）**：API / 数据模型 / 权限 / 多租户边界 / 输入输出契约 / 验证方式；
     权限与租户隔离必须在服务端 Contract 执行，组件隐藏按钮不算权限控制。
   - **Toolkit（可选）**：给智能体调用的工具集合，每个工具声明名称、输入/输出 schema、
     所需权限、调用示例与评测方式，宿主按当前用户/租户注入上下文。
   - **Components（可选）**：宿主可嵌入的 UI 组件，分三层——headless hooks/逻辑、原子组件、
     复合组件（如 `MeetingRoom`、`RecordingButton`、`MinutesEditor`、`ChatPanel`、`ChatDock`）；
     组件通过 props/slots/events 与宿主通信，主题、i18n、鉴权、租户、当前用户、路由由宿主注入，
     禁止组件直接读 pack 私有状态或硬编码全局路由。
   - **Dashboards（可选）**：可声明 widget（数据绑定/动作/刷新策略）与 `workbench-spec/1` 看板模板；
     dashboard 是“widget + 模板”，不是不可拆的整块写死页面，pack 可组合、裁剪或覆写模板。
   - 不是每个 Ability 都要四样都有：纯后端能力可以只有 Contract；一旦声明了 UI 消费面，
     就必须同时声明组件契约、宿主注入协议与可运行证据。

3. **Pack 通过语义引用装配 Ability，不允许复制代码或硬编码路径。**
   - pack manifest / dashboard 通过 Ability id + 版本范围引用能力及其制品，例如
     `meeting: "^1.2"`、`chat: "^1.0"`；宿主（壹座/FACET/pack runtime）负责解析版本、注入
     运行上下文、挂载组件与看板件。
   - dashboard 引用的是 Ability 导出的 widget / 组件/模板契约，不是把 Ability 的源码拷进
     pack 目录；pack 自己负责页面编排、品牌、路由与业务组合。
   - 引用失败、版本不兼容或宿主能力缺失时按契约降级并可见，不得静默伪造能力。

4. **版本化、演化与验证同样适用于 Toolkit / Components / Dashboards。**
   - 每个声明的 tool、component、widget 都必须有契约测试或可运行验证证据；新增面走语义化
     版本，破坏性变更必须升 major 并声明迁移方式。
   - 现有 `ability/1` manifest 以兼容方式扩展可选字段 `toolkit` / `components` / `dashboards`；
     不声明这些字段的既有 Ability 仍合法，但新 Ability 只要提供 UI 消费面就必须声明并验证。
   - 先以 `meeting` 与 `chat` 为样板，验证“一份 Ability 被 ≥2 个 pack 引用”后再推广；
     样板必须落成可运行证据，而不是只画架构图。

5. **这是跨领域范式要求，不是一次性功能。**
   - 本要求写入 Tide 开发哲学与 `AGENTS.md` 硬规则，作为所有新 Ability / pack / dashboard
     设计与评审的必过项。
   - 领域范式体系将本要求纳入下一轮范式版本（5 套业务范式 `0.5.0`）：通过现有
     `docs/domain-patterns/` 版本化、blueprint pin 与 `domain-pattern.mjs` 迁移链路逐域落地，
     不做一次性大爆炸改写；在 0.5.0 迁移完成前，所有新增或修改的 Ability 与 pack 立即按本
     原则审查。

## 直接后果

- 新增规范文档：`docs/tide/development-philosophy.md`「能力组装范式」节与
  `docs/domain-patterns/ability-composition-requirement.md`（领域范式落地清单）。
- `AGENTS.md` 增加能力组装硬规则；`docs/domain-patterns/README.md` 增加范式要求与 0.5.0
  迁移方向说明。
- 后续实现任务（不在本 ADR 中一次做完）：
  - `ability/1` manifest 校验器接受并校验 `toolkit` / `components` / `dashboards` 字段；
  - 平台 `meeting` Ability 收敛（含 `meeting-presence`、`meeting-stt`、`meeting-capture`、
    `meeting-minutes`）与平台 `chat` Ability（含工具面 + `ChatPanel`/`ChatDock`/`Thread`）；
  - 智语、直播与工作台至少两个消费方按语义引用接入并留视觉/端到端证据；
  - 5 套业务范式升 `0.5.0`，同步 platform-capabilities、模块证据、蓝图 pin 与校验门。

## 非目标

- 不把每个 pack 的全部页面、业务布局都塞进 Ability；pack 仍拥有自己的组合页、品牌与业务编排。
- 不造一个巨型 UI 单体；Ability 提供的是分层的原子组件、复合组件与可组合 widget 模板。
- 不新建第二套 dashboard 运行时、鉴权或租户机制，全部复用平台既有组件库/工作台/RBAC/租户。
- 不在本 ADR 里声称 17 个领域已完成 0.5.0 迁移；迁移状态以实际 pin、测试与运行证据为准。
