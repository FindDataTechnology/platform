# facet-bench-graph Specification

## Purpose
FACET 的本体图必须如实表达跨域引用：外部端点不是本域节点，但也不能消失或伪装成本域实体。

## Requirements

### Requirement: 跨域端点在图里标记为外部

`buildGraph` SHALL 将含 `<domain>/` 前缀的端点标记为外部节点（`external=true`，`scope=<domain>`）；本地端点 MUST 保持现有形态。渲染 SHALL 区分外部节点（虚线/前缀标签），MUST NOT 因外部节点而跨域拉取其他域的清单。

#### Scenario: 外部节点可见
- **WHEN** 某域清单里的关系指向 `finance/exchange:XNAS`
- **THEN** 图中出现带 scope 标签的外部节点，本地节点渲染不变

#### Scenario: 不跨域拉取
- **WHEN** 渲染包含外部节点的域
- **THEN** 只请求本域清单，不请求目标域
