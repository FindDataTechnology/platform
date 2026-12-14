# pack-memory-scope-runtime — Proposal

## Why

ADR-0006 和 tide 都把「波次决议 / 蓝图」放在 fd-memory 的 shared 分区，把执行史放成员 own；但实测 `store.home`、`read.scope`、`write.authority` 都没有运行时消费者：MCP 写工具默认允许 `target: shared`，召回也不按 scope 过滤，`shared` 目前只是文字纪律。Blueprint Studio 另写 `blueprints.db`，与共享记忆是两套。结果是「设计上共享，制品上各写各的」。

## What Changes

- fd-memory MCP 写面按 `write.authority` 裁决：`private` 拒绝 `target: shared`，`shared` 允许；未声明保持 legacy。
- `read.scope` 真正过滤召回：`shared` 只返回共享，`own+shared` 返回两侧并带 `source`，`off` 不注入但保留数据。
- `store.home` 解析到分区：`fleet` = pack 共享 project，`member` = 成员 project，`person` = owner root；根仍由令牌身份解析，声明不得携带路径。
- 读面区分 `declared` / `effective` / `enforced`，声明了但没执行必须标未执行。
- tide/Blueprint Studio 显式声明：波次决议、蓝图进 shared；实施岗执行史 private。

## Capabilities

### Modified Capabilities

- `agent-memory-declaration`: 三条轴从「可声明」升级为「在 MCP 数据面可执行」。

## Impact

- fd-memory：MCP 写工具 `target` 裁决、召回 scope 过滤、`store.home` 分区解析。
- paas：`pack-memory.js` 的声明解析与读面；tide pack 的 `memory` 块。
- Blueprint Studio：审批/铸造后的蓝图投影到 shared `tide/blueprint/<id>`，`blueprints.db` 仍是编辑态真源。
- 兼容：未声明 `write.authority` 的存量 pack 保持 legacy；不批量改旧页。
