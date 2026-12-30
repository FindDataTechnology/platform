# verification-scaffold-sample-game Specification

## Purpose

同一套脚手架换领域不改结构：只换指标契约与证据形态，判定语义不变。

## ADDED Requirements

### Requirement: acc-us-vs-sample-second-domain-1 证据

用第二领域（游戏）模板一条命令起样板，文件齐全，自检通过，且 manifest 指向该领域指标而非首案指标。

#### Scenario: 起游戏样板并自检通过

- **WHEN** 运行 `node scripts/probe-verification-sample-game.mjs --story us-vs-sample-second-domain --scenario acc-us-vs-sample-second-domain-1`
- **THEN** 退出 0 并输出 `pass us-vs-sample-second-domain.acc-us-vs-sample-second-domain-1`：对临时空目录执行 `ability-init --template game-tick-replay --out <tmpdir> --self-check` 后退出 0；目录含 manifest / metrics / run-a.json / run-b.json / check.mjs / README；manifest.contract.metric 为 `first_divergence_tick` 且不含 airflow 或 m3/h

### Requirement: acc-us-vs-sample-second-domain-2 证据

回放出现首个分歧得 `fail` 并报下标，缺哈希得 `undetermined`，两次都不是 `pass`。

#### Scenario: 首个分歧 fail、缺哈希 undetermined

- **WHEN** 运行 `node scripts/probe-verification-sample-game.mjs --story us-vs-sample-second-domain --scenario acc-us-vs-sample-second-domain-2`
- **THEN** 退出 0 并输出 `pass us-vs-sample-second-domain.acc-us-vs-sample-second-domain-2`：把 run-b 第 7 tick 的哈希改掉后 check.mjs 输出 `fail ... diverged at tick 7` 且退出 1；把 run-a 第 3 tick 哈希清空后输出 `undetermined ... evidence_incomplete` 且退出 1；输出中不出现 `pass `
