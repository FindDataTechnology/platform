# tide-merge-admission-cli delta（merge-steward-lane）

## MODIFIED Requirements

### Requirement: tide admit 是合并准入的 CLI 读面

`tide admit --change <change-id>` MUST 读取该 change 在台账中的 implement/review/verify 任务行与审核记录，经 `mergeGateFor` 求值，输出 `{ok, changeId, missing[], evidence, envGatedPending[], verifySource, nextActions[]}`。`--json` MUST 输出该结构化形状；非 JSON 模式 MUST 人话列出缺失段。退出码 MUST 为：0 = 可合（ok=true）；1 = 不可合（ok=false，missing 非空）；2 = 用法错误或 change 无任何任务行。

`verifySource` MUST 标明 verify 段由哪条通道作答：`verify-row`（有 verify 任务行）、`implement-gate-detail`（无 verify 行时采用实现卡最新 `task.gate` 的 verifier 四检）/ `missing`（无证据）。读者 MUST 能据此区分「真任务行」与「等价证据」，MUST NOT 把后者呈现为完整阶段。

`nextActions` MUST 仅在 review/verify 行**已登记但未派发**（status 为 `queued` / `offered`）且尚无 pass 证据时给出条目，每条含 `{taskId, stage, role, status, action, filing}`：`action` 是派发该岗的命令（`tide dispatch --changes <id> --role reviewer|verifier`），`filing` 是结论落账命令（`tide review-state <taskId> --verdict ...` / `node scripts/tide-regate.mjs <taskId> --role verifier`）。`missing` 的条目形状 MUST NOT 因此改变（仍是 `<taskId>:<stage>` 或裸段名）。

#### Scenario: 三证据齐时可合

- **WHEN** implement 卡 done 且 gate pass、review 卡 verdict pass、verify 卡 verdict pass（或 env_gated_pending）
- **THEN** `tide admit` exit 0，输出列出三段证据的 taskId 与 verdict

#### Scenario: 缺段被点名

- **WHEN** 任一段缺失或未 pass
- **THEN** exit 1，`missing` MUST 点名缺失段（如 `bl-x--2.1:review`），人话输出同段

#### Scenario: 判定留痕

- **WHEN** `tide admit` 完成一次求值且该 change 至少有一条任务行
- **THEN** MUST 写一条 `task.merge_admission` 事件（经 `mergeGateFor` 的 `recordEvent` 注入），含 missing 与 evidence

#### Scenario: verify 来源可辨

- **WHEN** 一个 legacy change 没有 verify 任务行，但实现卡最新 `task.gate` 的 detail 为 `byRole=verifier` 且四检全 pass（或 verdict=env_gated_pending）
- **THEN** exit 0，`--json` 的 `verifySource` MUST 为 `implement-gate-detail`，`evidence.verify[0].kind` MUST 同为该值；有 verify 行时 `verifySource` MUST 为 `verify-row` 且回退通道 MUST NOT 被查询

#### Scenario: 占位卡未派发时给下一动作

- **WHEN** change 的 review/verify 占位卡已登记（status=queued|offered）但尚无 pass 证据
- **THEN** `missing` 仍按 `<taskId>:<stage>` 点名，且 `nextActions` MUST 给出该卡的 `action`（派发命令）与 `filing`（结论落账命令）；人话模式 MUST 打印同一组动作
- **AND** 若该 change 根本没有 review/verify 行（历史形态），`nextActions` MUST 为空，MUST NOT 编造派发动作
