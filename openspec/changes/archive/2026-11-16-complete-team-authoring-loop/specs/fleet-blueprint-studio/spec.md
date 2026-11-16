## ADDED Requirements

### Requirement: 成员闭包在校验期判定

蓝图校验链 SHALL 新增一段成员闭包判定，在**铸造之前**拒掉「岗位指向一个不存在的本包智能体」这一类今天只在实化期静默降级、只在试跑期才可能暴露的缺陷。

判定规则 SHALL 为：

- 当成员 `target.kind === "pack-preset"` 且 `target.packId` 为**自引用**（字面量恰为 `{{PACK_ID}}` 或 `{{PACK_ID:self}}`）时，`target.presetId` SHALL 命中同一文档 `content.agents[].id` 中的一项；未命中 SHALL 以逐字段指名的 finding 拒绝，稳定 code SHALL 为 `fleet_preset_unresolved`，原文 SHALL 同时点名成员 `ref` 与未被解析的 `presetId`。
- 当 `target.packId` 为跨包引用（`{{PACK_ID:<name>}}`）时，该成员的闭包 SHALL NOT 在校验期静态判定——被引用包的内容属于铸造期的市场解析结果，静态不可知。这类成员 SHALL 如实留空，由既有实化降级路径承担其未命中后果。
- 当 `target.presetId` 或 `target.packId` 含 `${param}` 参数占位时，该成员的闭包 SHALL NOT 在校验期判定——占位在实化期才被替换为真值（既有模板参数槽契约）。
- `target.kind` 非 `pack-preset` 的成员 SHALL NOT 受本段影响。

本段 SHALL 作为既有校验链的一个 finding 来源合入同一条链与同一份 `findings` 分桶，SHALL NOT 另起第二套校验器、SHALL NOT 改写其它段的错误格式。校验通过的既有蓝图 SHALL 行为零变化。

#### Scenario: 自引用指向不存在的岗位被拒

- **WHEN** 一份蓝图声明成员 `target = { kind: "pack-preset", packId: "{{PACK_ID}}", presetId: "ghost-post" }`，而 `content.agents` 中没有 id 为 `ghost-post` 的条目
- **THEN** 校验失败，finding 的 code 为 `fleet_preset_unresolved`，原文点名成员 ref 与 `ghost-post`，且铸造准入被同一份校验结果拦下

#### Scenario: 自引用命中即通过

- **WHEN** 成员 `presetId` 命中本包 `content.agents` 的某个 id
- **THEN** 本段不产生 finding，其余各段照常判定

#### Scenario: 跨包引用不误伤

- **WHEN** 成员 `target = { kind: "pack-preset", packId: "{{PACK_ID:policy-pack}}", presetId: "any-id" }`，本包未声明该 id 的 agent
- **THEN** 本段不产生 finding（铸造期由市场解析落实，未命中按既有实化降级如实呈现）

#### Scenario: 参数占位不误伤

- **WHEN** 成员的 `presetId` 含 `${chiefAgent}` 参数占位
- **THEN** 本段不产生 finding，占位形状仍由既有模板参数槽校验判定

#### Scenario: 存量资产零行为变化

- **WHEN** 对既有官方 starter 种子与已上架蓝图重跑校验链
- **THEN** 本段不新增任何 finding（自引用全部命中、跨包引用全部豁免）
