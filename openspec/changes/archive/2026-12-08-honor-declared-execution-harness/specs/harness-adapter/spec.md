# Spec Delta — harness-adapter

## ADDED Requirements

### Requirement: 宿主托管集合同时门控 serving spawn 与岗位轮

runner 判定「本宿主托管哪些执行 harness」的集合 SHALL 只有一个来源，并 SHALL 同时被两条执行路径预检：serving 部署的 spawn 预检，以及 cell 岗位轮（`server/cron-runner.js` 的 `runPersonaTurn`）在开轮前的预检。任一处的存在 MUST NOT 掩盖另一处的缺口；两处用的托管集合 MUST NOT 各写一份。

岗位轮的预检 MUST 发生在任何模型/凭据切换之前，声明不被托管时 SHALL 以结构化失败（`harness_not_hosted_here`，结算为 `failed`、失败类别 `harness_unsupported`）返回，MUST NOT 用宿主默认执行器代为跑一轮再记成功。

#### Scenario: serving 已挡而岗位轮未挡视为未修复

- **WHEN** serving 部署的 spawn 预检已拒绝一个不被托管的 harness，而 cell 岗位轮仍静默用 dsh 执行该声明
- **THEN** 该缺口被视为未修复

#### Scenario: 岗位轮预检不消耗模型与凭据

- **WHEN** 某岗位声明一个本宿主不托管的 harness
- **THEN** 该轮在 `resolveTurnKeyBinding` / `switchModelTo` / `applyTaskKey` / `dshBridge.prompt` 之前被拒绝

### Requirement: catalog 能力档位必须被求值或被登记为 advisory

harness catalog 的 `execute.capabilities` 中每个键 SHALL 要么有一个真实消费者（`CAPABILITY_CONSUMERS`），要么被显式登记为仅供 runner 侧参考（`ADVISORY_CAPABILITIES`）。新增一个未登记的键 SHALL 使不变量测试变红，MUST NOT 让一个恒无读者的能力字段在读面上看起来在生效。

#### Scenario: 未登记的键被测试拒绝

- **WHEN** 向某条 harness 记录的 `execute.capabilities` 新增一个既非消费者也未登记 advisory 的键
- **THEN** `lib/harness-catalog.test.js` 的不变量测试失败并点名该键
