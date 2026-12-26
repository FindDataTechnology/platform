## ADDED Requirements

### Requirement: 能力账本绑定与复用闭环

能力声明与 capability atom MAY 携带可选 `ledgerId`；`capability-set/1` 快照 MUST 保留该字段（旧快照无 ledgerId 时摘要保持兼容）。`runtime-assembly/1` MUST 把选中 atom 绑定到能力账本能力：绑定能力状态不是 `ready` 时 MUST 报 `RUNTIME_CAPABILITY_NOT_READY`，显式提供 `ledgerId` 但账本缺失或严格模式（`requireLedgerReady=true`）未绑定时 MUST 报 `RUNTIME_CAPABILITY_NOT_BOUND`。装配持久化成功后 MUST 幂等记录对应能力复用事件（`evidenceRef=runtime-assembly:<assemblyId>`），账本漂移（保存时能力不存在/非 ready）MUST fail-closed。

#### Scenario: ledgerId 进入快照并强制 ready

- **WHEN** 带 `ledgerId` 的能力声明经 manifest→atom→capability-set 进入运行时装配，账本能力为 ready 或 draft，或严格模式无绑定时保存
- **THEN** ledgerId 保留且 ready 能力绑定成功、`persistentLayers.capability.ledger.bound=1` 并幂等写入复用事件；draft 报 RUNTIME_CAPABILITY_NOT_READY；严格模式未绑定报 RUNTIME_CAPABILITY_NOT_BOUND；无 ledgerId 旧快照仍可装配

### Requirement: 沙箱边界实际强制

`runtime-assembly/1` 的写入与环境边界 MUST 在宿主真实执行而非只声明：在 macOS 上 `workspaceWrites=task-cwd-only`/`hostWrites=forbidden` MUST 通过 `sandbox-exec` 只允许写任务 cwd、系统临时目录与 agent 状态目录，越界写 MUST 被拒绝；`secrets=by-reference` MUST 过滤环境中的凭证类变量（`*_TOKEN/*_SECRET/*_API_KEY/*_PASSWORD/*_CREDENTIAL/*_AUTH` 等）并保留枚举的 `secretRefs`/`envAllowlist` 与显式 agent/credential env；cwd 逃逸 `workspaceRoot` MUST 报 `SANDBOX_CWD_ESCAPE`；网络白名单当前只做声明审计并 MUST 如实标 `enforced=false`。真实 doubao ACP 在沙箱与过滤环境下 MUST 能完成 `initialize` 与 `end_turn`。

#### Scenario: 越界写拒绝、凭证过滤与真实 ACP 沙箱运行

- **WHEN** 在 macOS 上以 task-cwd-only 边界运行沙箱测试，或通过 `openAcpSession` 以真实 doubao ACP 执行一回合
- **THEN** 任务 cwd 内写入成功、HOME 非状态目录写入被拒绝且文件不存在；凭证类环境变量被过滤、显式绑定保留；真实 ACP 探针输出 `workspaceWrites=os-sandbox` 且 `end_turn` 返回「沙箱」

### Requirement: 运行执行审计、检查点、会话租约与回合幂等

系统 SHALL 在共享 PG 维护 `harness_runtime_executions`、`harness_runtime_checkpoints`、`harness_runtime_leases`、`harness_runtime_turns` 四表。每次 work-session 回合 MUST 自动记录运行执行审计（assembly/session/attempt/resumed/resumeDegraded/recovered/错误）与回合账本；成功回合 MUST 写入/更新持久检查点并在下次打开同一 sessionKey 时把检查点摘要注入 systemPrompt。同一 `tenant+project+sessionKey+harness` 并发打开时 MUST 通过租约保证只一个 base lane 写者，竞争者 MUST 派生确定性 `#lane-<8hex>` fork sessionKey，stop MUST 释放租约。相同 task+prompt 且已完成（fingerprint 相同）的回合 MUST 幂等重放持久结果并标 `idempotent-replay`，不得重复执行副作用；抛出异常/失败回合 MUST NOT 记为 completed。ACP 原生恢复不可用回落 `session/new` 时 MUST 标 `resumeDegraded=true` 与 `resumeError`，并在 facts/evidence 与审计中保留。HTTP/CLI/overview/看板 MUST 暴露 executions/checkpoints/leases/turns 读面且 fail-closed。

#### Scenario: 自动审计、检查点、幂等重放与 fork lane

- **WHEN** 真实 PG 下执行同一 goal sessionKey 的 work-session 回合、二次同 task+prompt 重试、以及 base 会话持有租约时打开第二会话
- **THEN** executions/turns 各写一行、成功回合写 checkpoint 并在下次提示词中携带摘要；二次执行返回 idempotent-replay 且不再调用 ACP turn；第二会话得到 `#lane-<8hex>` fork 且 lease.contendedBy 指向 base holder；stop 后租约清空；HTTP 与 CLI 读面返回一致记录且 overview/看板展示计数与表格

#### Scenario: 原生恢复降级与检查点兜底

- **WHEN** agent 不支持或 session/load 恢复失败，普通 lane 回落 session/new；或此前 attempt 抛出失败后同一回合重试
- **THEN** turn 结果、facts/evidence 与运行执行审计携带 resumeDegraded=true/resumeError；失败回合不会被写成 completed 也不会被下一次重试误判为已完成；重启后的 systemPrompt 包含上次成功检查点摘要与输出摘要
