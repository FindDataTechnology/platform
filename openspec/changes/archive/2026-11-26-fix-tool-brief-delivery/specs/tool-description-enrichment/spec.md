## ADDED Requirements

### Requirement: 增强以运行时注册名寻址

overlay 的条目 SHALL 以 dsh 实际注册的工具名寻址 —— `mcp__<serverName>__<leaf>` 中的
`serverName` 即本次拼装写入 `mcp.json`/DB 的名字，MUST NOT 假定它与市场目录的 registry
条目名相同。当同一服务在目录里叫 `facet-market-mcp`、而本 cell 以 `facet-market` 拼装时，
策展 brief SHALL 投影到 `facet-market` 名下；名字映射 SHALL 由显式别名表声明，且每一条
SHALL 能由「注释记录的工具名集合 = 该服务的真实工具名集合」证明，MUST NOT 由 URL 或
credentialRef 推断（两者与服务名都不是一一对应）。

映射 SHALL NOT 为未拼装的服务生成条目（无死条目），也 SHALL NOT 移除目录名自身已有的条目。

#### Scenario: 短名拼装时 brief 送达

- **WHEN** 一个 cell 以 `facet-market` 拼装某服务，而目录条目名为 `facet-market-mcp` 且携带 brief
- **THEN** overlay 含 `facet-market__<leaf>` 条目，模型可见描述按策略包含该 brief

#### Scenario: 未拼装的服务不产生条目

- **WHEN** 别名表覆盖的服务在本 cell 未被拼装
- **THEN** overlay 不含该短名的任何条目

#### Scenario: 拼装名与目录名相同的情况逐字节不变

- **WHEN** 某服务在目录与拼装中同名
- **THEN** overlay 的键与引入本要求前完全一致

### Requirement: 判据看送达，不看文件存在

本能力的验收 SHALL 以「送达 agent 的 brief 条数」为准，MUST NOT 以「注释文件随包」
「目录条目存在」或「overlay 文件存在」代替。验证 SHALL 在生产形态上执行：对每个 cell 读
`mcp.patch.yml` 的 `serverName` 集合与 `tool-description.json` 的 `descriptions` 键集合，
统计交集。

#### Scenario: 零送达可被判红

- **WHEN** overlay 文件存在但没有任何一个键命中该 cell 已拼装的 `serverName`
- **THEN** 验收判红并给出命中数（生产 2026-11-24 基线：21 个 cell、0 命中）