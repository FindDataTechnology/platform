# verification-scaffold-kernel Specification

## Purpose

判定核是整套验证脚手架的唯一公共依赖：三态不立，后面的 manifest/provider/标签/扫描/样板都会各自发明「怎么算通过」。本 change 只做纯确定性内核，不接 IO、不接引擎。

## ADDED Requirements

### Requirement: acc-us-vs-kernel-tri-state-1 证据

判定核在证据缺失与校验等级不足两种情形下都返回 `undetermined` 且绝不返回 `pass`，并带封闭枚举内的具名 reason。

#### Scenario: 缺证据与等级不足均返回 undetermined

- **WHEN** 运行 `node scripts/probe-verification-kernel.mjs --story us-vs-kernel-tri-state --scenario acc-us-vs-kernel-tri-state-1`
- **THEN** 退出 0 并输出 `pass us-vs-kernel-tri-state.acc-us-vs-kernel-tri-state-1`：`evidence` 为空的 claim 得 `state=undetermined`/`reason=missing_evidence`；`level=L2` 而 `maxLevel=L0` 得 `state=undetermined`/`reason=no_verifier`；两者 `state` 均不等于 `pass` 且 `reason` 属于 `VERDICT_REASONS`；另有一条区间完全落在目标内的 claim 得 `pass`/`within_tolerance` 作为对照，证明探针能区分三态而非恒返回同一值

### Requirement: acc-us-vs-kernel-tri-state-2 证据

组合裁决取最弱环、父误差界不小于子件最大误差界，并记录造成降级的子件 id。

#### Scenario: 组合取最弱环且误差界单调变宽

- **WHEN** 运行 `node scripts/probe-verification-kernel.mjs --story us-vs-kernel-tri-state --scenario acc-us-vs-kernel-tri-state-2`
- **THEN** 退出 0 并输出 `pass us-vs-kernel-tri-state.acc-us-vs-kernel-tri-state-2`：对 `[pass(bound=0.2),undetermined(bound=0.9)]` 调用 `combine` 得父 `state=undetermined`、`reason=weakest_child`、父 `bound>=0.9` 且等于子件最大 `bound`，`demoted_by` 含该 `undetermined` 子件 id；对 `[pass,fail]` 得父 `state=fail` 且 `demoted_by` 含 `fail` 子件；对全 `pass` 得父 `state=pass`、`bound` 为子件最大 `bound`
