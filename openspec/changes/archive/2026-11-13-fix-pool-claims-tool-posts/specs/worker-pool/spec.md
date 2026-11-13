## ADDED Requirements

### Requirement: 池只认领有岗位的目标

池 SHALL 只认领能在其中钉住一个岗位的执行。非岗位目标 SHALL NOT 被池认领，每个 SHALL 按其自身语义回落主链的专属执行器：

| targetType | 主链执行器 | 理由 |
|---|---|---|
| `a2a` | 远端回合 | 目标在别的 agent 上，本地没有可钉的岗位 |
| `cluster` | 集群扇出 | `preset` 里是集群 id，钉成岗位会启动一个坏 child |
| `tool` | 工具执行器（一次确定性 MCP 调用） | 目标是一个 MCP 工具，不是 agent；没有回合、不换岗位、不烧 LLM |

该判定 SHALL 依据 `targetType` 本身，MUST NOT 依赖"是否带 `preset` 字段"间接得出——引擎对工具任务恒写 `preset=<工具名>`（`persona ?? agent ?? tool`），这条间接判据对它们永远为真，工具任务因此混进岗位车道并以 `Unknown agent preset: <工具名>` 失败。

未被认领的执行 SHALL 走与池未注册（cap 0）时完全相同的路径，本判定 MUST NOT 改变它们的执行方式。

#### Scenario: 工具岗的排期轮不被池抢走

- **WHEN** 一条 `targetType=tool` 的排期轮到期（其 `preset` 按既定形状就是工具名 `server::tool`），池有空闲槽
- **THEN** 池 SHALL NOT 认领它，MUST NOT 以该工具名作为岗位启动 worker
- **AND** 该轮 SHALL 在主链的工具执行器上完成一次工具调用

#### Scenario: 池的派发留痕能说清原因

- **WHEN** `WORKER_POOL_DEBUG=1` 打开，一条 `targetType=tool` 的执行经过派发判定
- **THEN** 日志 SHALL 打印 `-> fallback:targetType=tool`

#### Scenario: 岗位目标的行为逐字节不变

- **WHEN** 一条 `targetType=persona`（或缺省）的执行到期
- **THEN** 池的认领行为与本变更之前完全一致
