# Spec Delta

## ADDED Requirements

### Requirement: 能力条目新增 bench 类

能力层 SHALL 支持 `kind: "bench"` 的能力条目，与 `skill`、`mcp` 共用 origin / visibility / scope 三轴。`bench` 条目的名称 SHALL 取自其资产类别与来源标识；血缘 SHALL 表达为 `lineage`，不得通过名称字符串编码。

#### Scenario: bench 条目出现在统一能力表

- **WHEN** 读取一份声明了 `bench` 的 pack 的能力面
- **THEN** 统一能力表包含 `kind=bench` 的条目，且其 origin/visibility/scope 与同类规则一致

#### Scenario: 不可见时投影为占位

- **WHEN** 以低于条目可见性的受众读取能力面
- **THEN** 该 bench 条目投影为 opaque 占位，而不是消失

### Requirement: bench 支柱与三列执行状态

支柱推导 SHALL 增加 bench 支柱；当声明非法时 SHALL 返回 `state: "invalid"` 并指名字段路径，MUST NOT 抛错或静默回落到正常外观。bench 支柱 SHALL 区分 declared / effective / executed，执行状态只在确有消费者时为真。

#### Scenario: 非法声明显示为 invalid

- **WHEN** 一份 manifest 的 `bench` 声明了未知模式
- **THEN** 能力面显示 bench 支柱为 invalid 并给出错误路径，其它支柱正常

#### Scenario: 声明与执行分开显示

- **WHEN** 一个合法声明没有对应的执行消费者
- **THEN** 页面同时显示 declared 与 executed=否
