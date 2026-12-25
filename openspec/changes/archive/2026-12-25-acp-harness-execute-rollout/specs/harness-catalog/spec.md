# Delta: harness-catalog

## ADDED Requirements

### Requirement: 执行面登记与验证分面独立，install 不推定 execute

catalog 中一条 harness 的 `execute` 段（adapter / layout / names）与 `execute` 验证档位 SHALL 独立于 `install` 段与其验证档位存在与判定：`install.verified=full` SHALL NOT 推定 `execute` 已登记或已验证。`execute` 段一经声明，其字段 SHALL 成套出现（adapter 决定通道类型，layout 决定物化形状，names 是 runner 侧可点名字符串并全部登记为该 id 的 alias）；缺失成套字段的不完整 execute 段 SHALL 被不变量测试拒绝。`verified.execute` 的档位 SHALL 只能来自 rig 真跑 evidence（真实 turn 调用 facet MCP 工具并通过双读数比对），写档时必须携带 `at` 日期与 evidence 描述；无法真跑时 SHALL 如实保持空档并记录 blocker，MUST NOT 以「命令可启动」「握手成功」等代理信号代替 turn 证据。

#### Scenario: 只有 install 的 harness 不出现在托管集合

- **WHEN** 一条 harness 声明了 `install` 段与 `install.verified=full` 但 `execute` 段缺失
- **THEN** 它对 CLI 安装面可用，对 runner 托管集合不可见，部署声明该 harness 被 deploy gate 拒绝

#### Scenario: 不完整的 execute 段被不变量测试拒绝

- **WHEN** 一条 harness 的 `execute` 段声明了 adapter 但缺 layout 或缺 names
- **THEN** `lib/harness-catalog.test.js` 的不变量测试失败并点名缺失字段

#### Scenario: execute 档位必须携带真跑证据

- **WHEN** 一条 harness 的 `verified.execute` 被写为 full 而其 evidence 不含真实 turn 的双读数描述
- **THEN** 验证 pin 测试失败并指出证据不足
