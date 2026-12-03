# Spec Delta

## Purpose

定义 surface（受众面）作为一等可组合对象：它把一组已登记的 item（技能/工具面/看板块/记忆/知验台资产等）按受众与布局组合成一个可读、可授权、可变更控制的视图——dashboard 与 toolkit 由此从 pack 的发布时属性降为「对 item 的视图」，人消费、AI 编排、owner 签字。

## ADDED Requirements

### Requirement: surface 是一等对象，携带受众、条目、布局与签名者

系统 SHALL 把 surface 表达为一个独立对象，至少携带：`id`、`audience`（`human` / `ai`）、`items[]`（每条为对已登记 item 的引用）、`layout[]`（块的呈现顺序与参数）、`mutability`（见 capability-layer 第四轴）、`authored_by`（`ai` / `human`）、`version`。surface SHALL 可独立于任何单个 pack 存在——其 `items[]` MAY 引用来自多个 pack 的条目。

surface SHALL NOT 自带取数方式：其任何层级出现 URL、端点、查询语句或凭据 SHALL 被拒绝（沿用 `console` 段「声明即暴露不配置」的边界）。

#### Scenario: 跨 pack 组合条目

- **WHEN** 一个 surface 的 `items[]` 同时引用来自 pack A 的看板块与来自 pack B 的工具面
- **THEN** 该 surface 校验通过，且它不隶属任一 pack 的发布版本

#### Scenario: 携带取数方式被拒

- **WHEN** surface 的 `layout` 块参数里出现 `url`、`endpoint` 或 `query`
- **THEN** 校验拒绝并指明该字段路径，surface 不落库

### Requirement: manifest console 是默认 surface spec，缺省逐字节不变

一份 pack manifest 的 `console` 段 SHALL 被解释为该 pack 附带的**默认 surface spec**；当安装未产生任何 surface 覆盖时，人类面与机器面读取该 pack 的看板 SHALL 得到与「把 console 直接当唯一看板声明」逐字节一致的结果。缺省 `console` SHALL 使制品逐字节不变。

surface 覆盖存在时，读面 SHALL 呈现覆盖后的 surface，并标明「默认来自声明 / 已被 surface 覆盖」两种状态之一。

#### Scenario: 无覆盖时与今天一致

- **WHEN** 一份声明了 `console` 的 pack 安装后从未产生 surface 覆盖
- **THEN** 其看板读面与变更引入前的输出逐字节一致

#### Scenario: 有覆盖时标明来源

- **WHEN** 一个团队产生了对该 pack 默认 surface 的覆盖
- **THEN** 读面呈现覆盖后的 surface，并标注其为「已被 surface 覆盖」而非声明默认值

### Requirement: AI 编排只落候选，owner 是唯一签名者

系统 SHALL 提供唯一一个供 AI 编排 surface 的工具面动作，其效果**仅**是落一个版本化、可审计的候选 surface 变更。接受、锁定与分叉 SHALL 是 owner 的独立手势，工具面 MUST NOT 能触达它们。

候选表面 SHALL 携带证据（哪次执行暴露出布局缺口、该变更修什么、适用边界），缺证据的候选 SHALL 被结构化拒绝。

#### Scenario: AI 提议不生效

- **WHEN** AI 经工具面提交一个 surface 布局候选
- **THEN** 落一条候选记录，当前生效的 surface 不变，直到 owner 接受

#### Scenario: 工具面够不到接受

- **WHEN** 检视交给 AI 的工具面
- **THEN** 其中不存在接受、锁定或分叉任一动作，这些只经 owner 侧接口可达

#### Scenario: 缺证据被拒

- **WHEN** 一个 surface 候选未携带证据三元组
- **THEN** 候选被拒并点名缺失字段

### Requirement: AI-to-AI 分享是一份带受众与期限的授权

系统 SHALL 允许把一个 surface 授予另一个 cell 或 agent 消费，授权的形状 SHALL 为 `{grantId, surfaceSpec, itemRefs[], audience, expiresAt}`。消费方凭授权读取 surface 时，投影 SHALL 对不可见条目呈现 opaque 占位，MUST NOT 泄漏该条目的存在、名字或内容。授权过期 SHALL 惰性失效（读取时判定，不依赖后台清理）。

分享授权 SHALL NOT 产生市场成交或计费——它只把能力出境的可见性扩大，不改归属与分成。

#### Scenario: 过期即失效

- **WHEN** 消费方持一份已过 `expiresAt` 的授权读取 surface
- **THEN** 读取被拒或该授权不再贡献任何可见条目，且系统不产生计费记录

#### Scenario: 不可见条目变占位

- **WHEN** 授权携带的 surface 引用了消费方无权见的 item
- **THEN** 投影呈现 opaque 占位而非该 item 的名字或内容

### Requirement: 变更控制按条目可变性生效，不按来源一刀切

surface 内每个被引用 item 的可变更性 SHALL 取自该 item 自身的 `mutability`（见 capability-layer），surface 层 SHALL NOT 用「来自 pack 与否」一刀切决定能否变更。一个 `owner-only` 的 surface SHALL 允许 AI 继续提议候选，但 MUST NOT 使候选自动生效。

#### Scenario: 可编辑条目就地迭代

- **WHEN** surface 引用的某看板块 item 被声明为 `editable`，且 AI 提交布局候选
- **THEN** 候选被接受后该块就地更新，原件不变归属

#### Scenario: owner-only 下 AI 只能提议

- **WHEN** surface 的 `mutability` 为 `owner-only`，AI 提交布局候选
- **THEN** 候选落在待审态，生效 surface 不变，直到 owner 接受
