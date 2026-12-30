# verification-scaffold-sample-real-engine Specification

## Purpose

校验侧继承行业既有校验工具而不是自建引擎；引擎不在的机器上必须显式暴露环境受限，而不是把没验过的当成验过。

## ADDED Requirements

### Requirement: acc-us-vs-sample-real-engine-1 SPICE 真引擎

rc-lowpass 样板由真实 ngspice 执行 deck：原算例 pass，改电路 fail，无引擎 undetermined。

#### Scenario: 原算例 pass、改 R=2k fail、无引擎不 pass

- **WHEN** 运行 `node scripts/probe-verification-sample-spice.mjs --scenario acc-us-vs-sample-real-engine-1 --allow-env-gated`
- **THEN** 有引擎时退出 0 并输出 `pass us-vs-sample-real-engine.acc-us-vs-sample-real-engine-1.原算例 pass 且读数接近解析解` 与 `...改 R=2k 后变 fail`：1 kHz 增益 ≈ −1.4451 dB（理论 −1.4443，容差 ±2%）；R=2k 后 ≈ −4.1147 dB 并 `fail out_of_tolerance`；把 `NGSPICE_BIN` 指到不存在的路径时必须 `undetermined no_verifier`。无引擎机器上只输出 `env_gated ... ok-with-explicit-gate`，输出中不出现 `pass `

### Requirement: acc-us-vs-sample-real-engine-2 Lean 内核双门

命题样板由真实 Lean 4 内核检查：干净证明 pass（闭包 3/3），sorry 蒙过的假命题 fail，内核拒绝 fail，无引擎不给 pass。

#### Scenario: 闭包干净才 pass，编过的假命题必须 fail

- **WHEN** 运行 `node scripts/probe-verification-sample-lean.mjs --scenario acc-us-vs-sample-real-engine-2 --allow-env-gated`
- **THEN** 有引擎时退出 0 并输出四条 `pass`：`proof.lean` → `pass axiom_free_theorems (axiom_closure_clean: 3/3 ...)`；`proof-sorry.lean` → `fail ... (sorry_used: bad_two_plus_two -> [sorryAx])` 且退出 1（该文件 Lean 退出码为 0，证明判据不是退出码）；`proof-wrong.lean` → `fail ... (kernel_rejected ...)`；`LEAN_BIN` 指向不存在路径时 → `undetermined ... (no_verifier ...)`。无引擎机器上只输出 `env_gated ... ok-with-explicit-gate`
