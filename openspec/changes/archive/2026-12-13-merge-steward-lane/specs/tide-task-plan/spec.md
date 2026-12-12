# tide-task-plan delta（merge-steward-lane 5.1）

## MODIFIED Requirements

### Requirement: 机器可读任务计划是派发的唯一来源

`tide` 编制下的 change MUST 携带 `tasks.yaml` 任务计划工件（由 project-local schema `tide` 的 task-plan 工件生成）。派发器 MUST 以 `tasks.yaml` 为唯一机器可读输入；`tasks.md` MUST 退化为人读投影，MUST NOT 再作为派发或交付判定的依据。无 `tasks.yaml` 的存量 change 可按 legacy 路径派发（一张 implement 卡 + 两张 review/verify 占位卡），但报告 MUST 显式标注 `legacy`。

legacy 占位卡 MUST 满足：taskId 为 `bl-<change>--review` / `bl-<change>--verify`；`kind` 分别为 `review` / `verify`；role 分别为 `tide-reviewer` / `tide-verifier`；`needs` 为 `[bl-<change>]`，使它们在 implement 卡结算前保持 `queued`、由多轮派发按序提升。占位卡的 gate 判据 MUST 是审核岗/验证岗自己能写出的一个文件（`openspec/changes/<change>/notes/{review,verify}.md` 中 `verdict: pass` 一行），MUST NOT 复用实现卡的 `tasks.md` 勾选判据。占位卡 MUST 只由 implementer 车道的派发生成；`--role reviewer|verifier|steward` 的单卡回合 MUST NOT 另建一套并行行。

`tasks.yaml` 形状 MUST 至少含：`tasks[]`，每项 `{id, kind, role, change, repo, files[], acceptance[], needs[], cls}`，其中 `kind ∈ {implement, review, verify}`，`cls ∈ {codeable, env-gated}`，`needs` 是任务 id 数组（可为空）。

#### Scenario: 派发从任务计划分卡

- **WHEN** 对一个带 `tasks.yaml` 的 change 派发
- **THEN** 每个 `kind=implement` 任务生成一张独立任务卡（`bl-<change>--<taskid>`），卡的 role 取自任务的 `role` 字段，而非统一的 worker

#### Scenario: 无计划退回 legacy 并标注

- **WHEN** 派发一个没有 `tasks.yaml` 的存量 change
- **THEN** 走 legacy 路径，报告点名 `legacy`

#### Scenario: legacy 补齐 review/verify 行

- **WHEN** implementer 车道派发一个没有 `tasks.yaml` 的 change
- **THEN** 同一波次内 MUST 建出 `bl-<change>`、`bl-<change>--review`、`bl-<change>--verify` 三张卡；后两张 `needs=[bl-<change>]` 且初始为 `queued`
- **AND** 台账因此具备 review/verify 段可读的任务行，`tide admit` 不再只能从实现卡事件推断 verify

#### Scenario: role 回合不复制占位卡

- **WHEN** 以 `--role reviewer` / `--role verifier` / `--role steward` 派发同一个 legacy change
- **THEN** 只建该 lane 自己的一张卡，MUST NOT 再生成一套 review/verify 占位卡
