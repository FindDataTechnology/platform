# verification-scaffold-sample Specification

## Purpose

用户十分钟内要看到「可校验的工作面」长什么样。样板必须能被单独拷走，因此自检内联判定语义而不依赖内核；同时自检必须对有区分力：越界 fail、缺证据 undetermined。

## ADDED Requirements

### Requirement: acc-us-vs-sample-fan-1 证据

一条命令生成样板工程、文件齐全、自检通过且不依赖网络。

#### Scenario: 空目录一条命令生成样板并自检通过

- **WHEN** 运行 `node scripts/probe-verification-sample.mjs --story us-vs-sample-fan --scenario acc-us-vs-sample-fan-1`
- **THEN** 退出 0 并输出 `pass us-vs-sample-fan.acc-us-vs-sample-fan-1`：对临时空目录执行 `node scripts/ability-init.mjs --template fan-axial --out <tmpdir> --self-check` 后退出 0，目录内存在 `manifest.yaml`、`metrics.yaml`、`sample.csv`、`check.mjs`、`README.md`；`manifest.yaml` 六槽齐全；`check.mjs` 就地运行输出 `pass` 且退出 0；全程无网络调用

### Requirement: acc-us-vs-sample-fan-2 证据

样板自检对越界与缺证据分别给出 `fail` 与 `undetermined`，证明判据有区分力而非自证。

#### Scenario: 越界得 fail、缺证据得 undetermined

- **WHEN** 运行 `node scripts/probe-verification-sample.mjs --story us-vs-sample-fan --scenario acc-us-vs-sample-fan-2`
- **THEN** 退出 0 并输出 `pass us-vs-sample-fan.acc-us-vs-sample-fan-2`：把 `sample.csv` 目标指标改成超出 `target.tolerance` 后跑 `check.mjs` 输出 `fail` 且非零退出；把证据列数值清空后输出 `undetermined` 且非零退出；两次都不是 `pass`；数值改回区间内输出 `pass` 且退出 0，证明三次结果随输入变化而非恒定值
