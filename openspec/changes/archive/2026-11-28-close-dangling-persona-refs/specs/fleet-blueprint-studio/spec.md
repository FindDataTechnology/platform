# Spec Delta

## ADDED Requirements

### Requirement: 成员指向的 persona 必须在本包声明，不分 target kind

结构校验 SHALL 对本包自引用（`packId` 缺省或为 `{{PACK_ID}}` / `{{PACK_ID:self}}`）的成员核对 persona 指向：`pack-preset` 的 `presetId` 与 `existing-persona` 的 `id` MUST 命中同一 manifest 的 `agents[].id`；不命中 SHALL 报错点名成员与缺失的 id。该核对 MUST NOT 因 target kind 不同而跳过。

#### Scenario: existing-persona 指向未声明角色
- **WHEN** 一个成员声明 `{kind: "existing-persona", id: "risk-officer"}`，而 manifest 的 `agents[]` 里没有这个 id
- **THEN** 校验报错，点名该成员与 `risk-officer`

#### Scenario: pack-preset 的既有行为不变
- **WHEN** 一个成员声明 `{kind: "pack-preset", packId: "{{PACK_ID}}", presetId: "x"}` 且 `agents[]` 无 `x`
- **THEN** 仍然报错（与改动前一致）

### Requirement: 只有已实现的占位符形态可豁免

校验 SHALL 仅豁免**存在解析器**的占位符：`${param}` 形式（实化期取值）与 `{{PACK_ID:...}}` 形式（铸造期解析）。任何其它形态的模板占位符 SHALL 被当作未解析引用报错，MUST NOT 静默豁免。

#### Scenario: 无解析器的占位符被拒
- **WHEN** 成员指向 `{{RISK_PERSONA}}`，该形态没有任何解析实现
- **THEN** 校验报错，说明这个占位符没有解析器，而不是放行

#### Scenario: 已实现的占位符仍豁免
- **WHEN** 成员指向 `${chosen_persona}`
- **THEN** 校验不报错（实化期才定值）
