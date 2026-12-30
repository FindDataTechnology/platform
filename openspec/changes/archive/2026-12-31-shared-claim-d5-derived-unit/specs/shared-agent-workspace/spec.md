# shared-agent-workspace Specification

## ADDED Requirements

### Requirement: cell 停机释放的是由盘根派生的认领键

共享盘认领键 MUST 是由盘根派生的 unit（`deriveSharedWorkspaceUnit(root)`），描述符里手写的 unit 标签 MUST NOT 成为第二把锁；验证「停机释放认领」的用例 MUST 用同一个派生键去探测，否则断言的对象不是 runner 真正持有的锁。

#### Scenario: spawn 后派生键被占、stopAll 后释放且数据不丢

- **GIVEN** 真实 `fd-workspace-mcp` 服务（`PYTHONPATH` 指向该仓）与一个声明了共享盘的描述符（字面 `unit: "u-d5"`）
- **WHEN** `PYTHONPATH=… node --test --test-concurrency=1 agent-runner/test/shared-claim-lifecycle.test.mjs`
- **THEN** 退出 0：spawn 后 outsider 认领派生键得 409；`stopAll()` 后再认领得 200；写入共享盘的文件 byte-for-byte 存活
