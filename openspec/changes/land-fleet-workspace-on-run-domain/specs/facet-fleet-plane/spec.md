## ADDED Requirements

### Requirement: workspace 是组织事实，随铸队成对传递

舰队级 `workspace` 声明 SHALL 与岗位、节奏、槽位键、编排边同属组织事实：从供给域（谦面）铸运行域舰队（from-pack → 运行域 from-template）时 SHALL 随铸队请求落到运行域舰队行，运行域读面 SHALL 读回同一值，MUST NOT 只留在谦面。在成对铸队能力（`sync-fleet-organization-across-domains`）落地前，本要求的跨域部分 SHALL 标为依赖而非判红。

#### Scenario: 跨域铸队带 workspace

- **WHEN** 谦面 from-pack 成对铸运行域舰队且铸造请求携带 workspace 声明
- **THEN** 运行域舰队行读到同一 `{root, members}`，读面返回同一值

#### Scenario: 成对铸队未接时不判红

- **WHEN** from-pack 仍只落本地（运行域成对铸队未接线）
- **THEN** 本要求的跨域部分无对象，按依赖阻塞记录，不判该能力失败