# tide-gate delta — env-gated id 口径

## Purpose

cls: env-gated 卡在本 workspace 上**永远拿不到 pass**，被判 env_gated_pending 且无法落账，整条 change 的 admit 反复缺 verify 段。逐层读代码后确认是三处口径分裂： **classForSpec**（scripts/tide-run-backlog.mjs:4070）写 { codeable: [], envGated: [spec.id] } —— 写入的是**卡 id**（如 "4.1"）。 **envGatedRows**（同文件 :3958）用 t.cls === "env-gated" 收集， prompt 里也以卡 id 呈现。

## ADDED Requirements

### Requirement: env-gated 声明以 acceptance id 为口径

`cls: env-gated` 的卡，其环境门集合 SHALL 以**该卡 acceptance 的 item id** 表达，
贯穿 plan 解析（`classForSpec`）、派发提示（`envGatedRows`）与 gate 判定
（`splitAcceptanceByClass`）三处；MUST NOT 用卡 id 充数。

#### Scenario: 全 pass 的 env-gated 卡不再被降级为 pending

- **WHEN** 一张 `cls: env-gated` 卡的每条 acceptance 都被真证为 `pass`
- **THEN** gate verdict 不是 `env_gated_pending`（应为 `pass`），且 `envGatedPending.count` 为空

#### Scenario: 真 fail 仍判 block

- **WHEN** 同一张卡的某条 env 声明 acceptance 返回 `fail`
- **THEN** verdict 是 `block`，不得被降级成 `env_gated_pending`

### Requirement: 第四态可落账

`refreshEvidenceGate` SHALL 接受完整判定集（`pass|block|unknown|env_gated_pending`）
并写入 `evidence_ref.gateVerdict`；admit 读到的 gate 判词 MUST 与 `task.gate`
事件一致。非判定集的字符串仍按 `verdict_not_settled` 拒绝。

#### Scenario: regate 判出 env_gated_pending 后 admit 可见

- **WHEN** `tide-regate` 对 verify 卡判出 `env_gated_pending`
- **THEN** 该卡 `evidence_ref.gateVerdict === "env_gated_pending"`，且 `tide admit` 的
  verify 段读到同一值
