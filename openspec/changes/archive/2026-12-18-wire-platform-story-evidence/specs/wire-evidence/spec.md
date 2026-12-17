# wire-evidence Specification

## ADDED Requirements

### Requirement: 柏讯故事证据必须锚真实鉴权代码与测试

us-wp-credential-discipline 与 us-wp-metering-follows-credential 的证据 SHALL 来自
wire-ops-mcp 的鉴权实现与测试；跨仓不可达时 MUST unknown。

#### Scenario: 匿名必拒
- **WHEN** 无 Bearer 请求工具面
- **THEN** 测试 test_anonymous_rejected 存在并通过

#### Scenario: 凭据纪律写进证据文档
- **WHEN** 读 docs/line-auth-evidence.md
- **THEN** 明写只转发进站 Bearer、wdk 客户级凭据语义
