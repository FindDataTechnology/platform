# investment-research-evidence Specification

## Purpose

us-inv-demo-first-run（登录演示工作区，三步跑通首个取数请求）已是 ready，但没有挂任何 change，也没有可执行的场景证据生产者——蓝图无法把它判成 verified。

## ADDED Requirements

### Requirement: 首跑演示故事的验收以 domains.json 入口/步骤/预期字段与回执为证据源

investment-research 蓝图的 `us-inv-demo-first-run` SHALL 以 domains.json 的 `investment-research` 条目（demo.entry 登录链接、demo.steps、demo.cold_start、demo.expected、demo.channel_evidence、evidence.public_ok/click_ok）与 market-catalog.json 的 fd-daas-mcp 在册声明为验收对象；证据 MUST 是机器可读断言，字段对照 MUST 含负例自证。

#### Scenario: 登录演示工作区入口与现场请求一致
- **WHEN** 读取投资研究条目的 demo.entry 与 faces[workspace]
- **THEN** 入口是 platform.finddatatech.cloud 的 workspace 登录链接，预填 prompt 等于 demo.prompt；evidence.public_ok=false 且 click_ok=false；三步步骤与 cold_start.typical_sec=120 在；demo.expected 三个系列与 channel_evidence.workspace 2026-11-30 回执一致

#### Scenario: 逐字段核对，任一字段不一致即未通
- **WHEN** 对照 demo.expected 逐字段核对 indicator、source、rows、latest
- **THEN** 三个示例系列四字段逐项一致即判通过；任一字段不一致或缺系列即判未通（负例自证）