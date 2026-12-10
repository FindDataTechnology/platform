# pack-memory-scope-runtime — Design

## Context

- `agent-memory-declaration` 已有 `store.home`、`read.scope`、`write.authority` 三轴；但运行时消费面只在读面，MCP 写工具仍默认允许 `target: shared`。
- `fleet-memory` 的 namespace 形状已支持 `d/<packId>` 一根多 project（`shared` + 成员 project），但声明层没有把 `home` 映射到这两个 project。
- Blueprint Studio 的 `blueprints.db` 是编辑态真源；tide 的波次决议在 SQLite 台账；两者都需要一个 shared 记忆投影面。

## Decisions

### D1 在 MCP 数据面裁决，不在 prompt 里

`write.authority` / `read.scope` 由 fd-memory MCP 的写工具与召回路径执行，不靠 persona 文字。理由：模型可以忽略 prompt，不能忽略 403。

### D2 根由身份解析，分区由声明选择

令牌解析出 root（`d/<packId>` 或 `u/<user>`）；`store.home` 只选该 root 下的 project（`shared` / `<agentId>` / owner）。声明永远不能寻址 root，避免一个可分发的 pack 把数据写进别人的库。

### D3 三轴各自执行

- `store.home`：写/读目标 project。
- `read.scope`：召回过滤器；`shared` 只查 shared，`own+shared` 并集带 `source`，`off` 跳过注入。
- `write.authority`：`private` 拒 shared 写，`shared` 允许；与 Grant 冲突取窄。

### D4 声明 / 生效 / 执行三态

读面返回 `declared`（清单写的）、`effective`（继承链解析后的）、`enforced`（数据面实际执行的规则或 `none`）。声明了但 Grant 更窄时 `effective=none`；声明了但代码没有消费方时 `enforced=unverified`，不标生效。

### D5 tide 与蓝图

tide pack 声明：conductor/steward `write.authority=shared`，worker `private`；`read.scope=own+shared`。波次决议、gate 证据索引、蓝图摘要写 shared；实施执行史写 own。Blueprint Studio 在 approve/cast 后写一条 shared `tide/blueprint/<id>` 投影，`blueprints.db` 仍是编辑态真源。

### D6 兼容

未声明 `write.authority` 的存量 pack 保持 legacy（shared target 可用）；不批量迁移旧页；`read.scope=own` 仍拒收。新行为只在显式声明时生效。

## Risks / Trade-offs

- [两套真源] 台账/蓝图 DB 与记忆投影可能不一致 → 投影带 `ledger_ref`，读面以台账为准，投影标 `stale`。
- [Grant 与声明冲突] 以窄者为准并在读面显示，避免「声明 shared 但实际写不进」被误读为生效。
- [旧 pack 行为] 不默认收紧，避免存量共享写入突然 403；tide 显式声明。
