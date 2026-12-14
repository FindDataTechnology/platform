# Spec Delta — bench-verdict-tools

## MODIFIED Requirements

### Requirement: 回写通道携带结论身份

`bench_run_report` SHALL 接受可选的身份字段 `ruler_kind` / `ruler_key` / `ruler_digest` / `ruling_domain_path` / `ruler_derived_from` / `gate` / `outcome`。提供这些字段时 SHALL 把本次运行落成一条完整评测结论；不提供时行为 SHALL 与本次变更前逐字节一致。

结论身份 SHALL 是一组全有或全无的字段：`ruler_kind` / `ruler_key` / `ruler_digest` / `ruling_domain_path` / `gate` / `outcome` 缺任一项 SHALL 被拒绝并指名缺失项；`ruler_derived_from` 可空，但出现在请求里即纳入同一组校验。

`gate` SHALL 只接受 `no-worse` / `regression` / `all-pass` / `calibrated`，`outcome` SHALL 只接受 `pass` / `fail` / `inconclusive`；未知值 SHALL 被拒绝并列出闭集，MUST NOT 静默收下。

回执 SHALL 区分「运行已入账」与「结论已入账」两件事。结论未能入账时工具 MUST NOT 报「已记入台账」，SHALL 如实指明结论未落及其原因；对端未实现结论写面时 SHALL 报「结论写面未上线」，MUST NOT 报成「无结论可写」或静默成功。

工具本 SHALL NOT 在本地重算或补全结论身份（例如替调用方推断 `ruling_domain_path`）——推断出来的层级会把「按谁的标准判的」这件事写错，而写错的归属比缺失更难发现。

#### Scenario: 带身份的运行成为结论

- **WHEN** 一次运行回写携带尺子 digest、所属域路径、门与结局，且对端结论写面已上线
- **THEN** 该运行在知验台落成一条可查询的结论，工具回执同时标注运行入账与结论入账

#### Scenario: 结论被丢弃时不得报成功

- **WHEN** 对端只回「运行已入账」而没有结论
- **THEN** 工具回执标注「结论未落」并给出原因，MUST NOT 显示「已记入台账」

#### Scenario: 身份缺项被拒

- **WHEN** 调用方传了尺子 digest 与门，但没有 `ruling_domain_path`
- **THEN** 工具拒绝并指名 `ruling_domain_path`

#### Scenario: 旧调用方零变化

- **WHEN** 一个既有调用方按旧签名回写（不传新字段）
- **THEN** 行为与本次变更前逐字节一致

#### Scenario: 未知门被拒

- **WHEN** 调用方传 `gate="better-than"`
- **THEN** 工具拒绝并列出四道门的合法取值
