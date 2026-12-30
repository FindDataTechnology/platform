# verification-gate-receipt-identity Specification

## Purpose

change 级 gate 回执必须说清两件事：这条判词是「真有断言并通过」还是「这台机器没有引擎」，以及它是哪台机器跑出来的。否则「没验过」会被折成「验过」，跨机跑出的真判词也无法回填。

## ADDED Requirements

### Requirement: acc-us-vs-gate-receipt-identity-1 证据

`env_gated` 是独立状态，不得落成 pass。

#### Scenario: 无引擎机器上的 gated 运行记为 env_gated 而不是 pass

- **WHEN** 运行 `node scripts/probe-gate-receipt-identity.mjs --scenario acc-us-vs-gate-receipt-identity-1`
- **THEN** 退出 0 并输出 `pass us-vs-gate-receipt-identity.acc-us-vs-gate-receipt-identity-1`：一个只打印 `env_gated … ok-with-explicit-gate` 且退出 0 的 fixture change，经 `tide-gate-record` 得到 `verdict=env_gated`、场景项 `status=env_gated`、CLI 以非 0 退出；回执带 `machine.id/host`，证据保留包含 `env_gated` 的 stdout 尾巴；该回执在台账面映射为 `env_gated_pending`，故事判词为 `ready` 且报 `device_tail_unverified`

### Requirement: acc-us-vs-gate-receipt-identity-2 证据

只有真做了断言的运行才算 pass，失败优先于 gated。

#### Scenario: 断言 / 无断言 / 失败的区分力

- **WHEN** 运行 `node scripts/probe-gate-receipt-identity.mjs --scenario acc-us-vs-gate-receipt-identity-2`
- **THEN** 退出 0 并输出 `pass us-vs-gate-receipt-identity.acc-us-vs-gate-receipt-identity-2`：打印 `pass <story>.<scenario>` 的运行判 pass 且 `markedCount=1`；只退出 0 不打印标记的运行判 pass 但 `markedCount=0`；退出 3 的运行判 fail 且 CLI 非 0 退出；同时含一条 pass 与一条失败的 change 判 fail（fail 优先于 pass 与 env_gated）

### Requirement: acc-us-vs-gate-receipt-identity-3 证据

回执按机器并存，跨机回填只认带身份的回执。

#### Scenario: 两台机器的回执并存且只有真跑过的 pass 才升级

- **WHEN** 运行 `node scripts/probe-gate-receipt-identity.mjs --scenario acc-us-vs-gate-receipt-identity-3`
- **THEN** 退出 0 并输出 `pass us-vs-gate-receipt-identity.acc-us-vs-gate-receipt-identity-3`：本机 gated 回执与 `--import` 进来的能力机 pass 回执对同一 change 并存（2 条）；两者分别映射为 `env_gated_pending` 与 `pass`；只有 gated 时故事报 `device_tail_unverified`，有 pass 后不再报且不判红；无 `machine.id` 的回执导入被拒（退出 2，输出含 `machine identity`）且回执库内容不变
