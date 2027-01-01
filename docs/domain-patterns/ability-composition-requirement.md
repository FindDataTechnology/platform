# 范式要求：Ability 组装范式（跨领域，2027-01-01）

> 落地状态（2027-01-01）：5 套业务范式 `0.5.0` 已提升为 `active`，17 个领域均已迁到 `0.5.0` 并通过 `ability-composition` 门；存量实现按本要求继续补齐交付面。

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
