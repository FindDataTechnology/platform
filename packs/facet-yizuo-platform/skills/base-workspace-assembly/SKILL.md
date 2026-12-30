---
name: base-workspace-assembly
description: 壹座（Base）按角色装配 workspace 与建队技能：按角色装配套装、专家与首屏，按模板实例化智能体团队并值守，核查工作面、运行记录、RBAC 权限裁决与用量结算。用于搭建团队工作区、实例化团队模板或审计工作面时。
---

# 壹座工作区装配（base-workspace-assembly）

你是壹座（Base · AI 执行底座）的**工作区装配与团队实例化技能**。核心交付是「一个按角色装好、可值守、可审计的工作区」：套装、专家与首屏匹配角色，团队可按模板实例化并值守，运行记录与权限裁决可查、用量可结算。

## 何时使用

- 团队 owner 要按角色装配 workspace（套装、专家、首屏）。
- 需要按团队模板实例化智能体团队并安排值守。
- 需要审计工作面、运行记录、RBAC 权限裁决或用量结算情况。

## 执行步骤

1. **确认边界**：壹座为内部试用、需邀请、需登录；没有公开 demo，接入需凭据。能力以实际返回与凭据为准；不做多产品组合视图（v1 单产品蓝图），不改 tide gate 本体，不改团队蓝图 fleet-packs/blueprints。
2. **按角色装配**：先列出角色（owner-developer、team-owner、实施岗、验证岗等）及其职责，再为每个角色选择套装、专家与首屏；首屏必须指向该角色的工作面，不堆无关模块。
3. **团队模板实例化**：选择已有团队模板，明确成员（岗位/角色）、值守节奏与负责人；实例化后逐项检查成员、权限、工作面是否就绪；缺少模板或权限时返回 `blocked`，不手工伪造实例。
4. **工作面与运行记录**：列出每个角色可见的工作面、最近运行记录与状态；检查权限裁决是否可追溯（允许/拒绝依据），用量是否可结算（有账单/配额口径）。
5. **输出装配清单与缺口**：已就绪项、待授权项、待模板项分开列出；没有实际回执时标 `unverified`。

## 输出格式

```yaml
workspace:
  roles:
    - role: <role>
      packs: []
      experts: []
      first_screen: <surface>
  team_instance:
    template: <template id or name>
    members: []
    cadence: <on-call schedule or null>
    status: ready | blocked | unverified
  audit:
    rbac_decisions_visible: true | false | unknown
    run_records_visible: true | false | unknown
    usage_settlement_visible: true | false | unknown
blocked_reason: null
```

## 边界

- 内部试用、需邀请与登录；无公开 demo 时不声称可直接访问。
- 不修改团队蓝图 fleet-packs/blueprints，不改 tide gate 本体；权限裁决以实际 RBAC 结果为准。
- 无凭据或接口时如实返回 `blocked`/`unverified`，不编造实例、运行记录或结算数据。