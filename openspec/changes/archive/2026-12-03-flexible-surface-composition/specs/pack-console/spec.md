# Spec Delta

## MODIFIED Requirements

### Requirement: manifest 可声明团队控制台

pack manifest SHALL 可选携带 `console` 对象，形状为 `{ headline?, blocks[] }`；`blocks[]` 每项 SHALL 为 `{ block, params?, surfaces? }`。`headline` SHALL 引用一个已声明块内的字段路径。`blocks[].block` SHALL 是块注册表中已注册的 id，未知 id SHALL 被拒绝并指名该字段路径与未知值。`blocks[].params` SHALL 只接受该块声明的参数集合，未知键 SHALL 被拒绝。`blocks[].surfaces` SHALL 取 `platform` / `share` 的子集，缺省 SHALL 等于两者都含。`blocks` SHALL 至多 8 项且 SHALL NOT 出现重复 `block`。声明校验 SHALL 由发布面与安装面共用的同一校验器执行，错误 SHALL 指名具体字段路径。

声明 SHALL NOT 携带取数方式：`console` 内任何层级出现 URL、端点、查询语句、凭据或脚本 SHALL 被拒绝。`console` 不得改变任何运行时契约——技能名、MCP `registryName`、工具面、组闸、计费键一个不动。缺省 `console` SHALL 使制品逐字节不变，且团队不呈现控制台入口。

该 `console` 对象 SHALL 被解释为该 pack 附带的**默认 surface spec**：当无 surface 覆盖时，其为该团队看板的唯一来源；当存在 surface 覆盖时，看板读面 SHALL 呈现覆盖后的 surface 并标注「已覆盖」，而 `console` 仍作为默认值可回退。此解释 MUST NOT 改变 `console` 本身的校验规则——它仍受同一块注册表、参数白名单与禁取数方式约束。

#### Scenario: 合法声明通过校验

- **WHEN** 一份 manifest 声明 `console.headline = "kpi.deliverables"` 与六个已注册块，参数与 surfaces 皆在各自允许集合内
- **THEN** 校验通过，该声明按 locale 投影到市场读面，并可被安装

#### Scenario: 未知块或未知参数被拒

- **WHEN** 一份 manifest 声明 `blocks[2].block = "sales-funnel"`（未注册），或给 `team` 块传 `params.limit`
- **THEN** 校验拒绝，错误指名 `console.blocks[2].block` 或 `console.blocks[N].params.limit` 及允许集合

#### Scenario: 携带取数方式被拒

- **WHEN** 一份 manifest 的块参数里出现 `url`、`endpoint` 或 `query` 任一字段
- **THEN** 校验拒绝并指明该字段路径，声明不落库

#### Scenario: 未声明则零变更

- **WHEN** 一份不含 `console` 的 agent 与一份含 `console` 的同版 agent 分别安装到两台机器
- **THEN** 前者的市场条目、安装态与运行时行为与本次变更前逐字节一致，且不出现控制台入口

#### Scenario: console 作为默认 surface 可被覆盖

- **WHEN** 一个声明了 `console` 的团队产生了 surface 覆盖
- **THEN** 看板读面呈现覆盖后的 surface 并标注「已覆盖」，`console` 声明的块作为默认值保留可回退
