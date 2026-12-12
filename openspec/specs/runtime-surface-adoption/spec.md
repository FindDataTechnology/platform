# runtime-surface-adoption Specification

## Purpose
TBD - created by archiving change adopt-dsh-runtime-surface. Update Purpose after archive.

## Requirements

### Requirement: 每个上游运行时面进入产品前必须有采纳台账

任何把 dsh 上游能力（插件、bundle、工具、连接器、界面面）接入产品的变更 SHALL 在变更记录中给出该面的台账条目，最少包含四项：**上游提供什么**（包名 + 可观察行为）、**我们自有的是什么**（代码位置或「无」）、**结论**（采纳替换 / 采纳并存 / 明确不采纳）、**回滚方式**（关掉哪个开关、撤哪一行、恢复到哪个钉版）。结论为「明确不采纳」的条目 SHALL 写明理由，理由必须是产品冲突或安全边界，而不是「暂时没时间」。

#### Scenario: 台账缺项被拒

- **WHEN** 一个变更引入上游插件或 bundle，但记录里缺「回滚方式」
- **THEN** 评审 SHALL 拒绝该变更，直到补齐四项

#### Scenario: 不采纳项有理由

- **WHEN** 台账把某个上游面标为「明确不采纳」
- **THEN** 该条目带一条产品或安全理由（例如「与 facet 策展市场互为第二套权限模型」）

### Requirement: 采纳面必须同时过供给白名单与合同/探针两道门

采纳的上游面 SHALL 进入 `dsh-matrix` 依赖或 `plugin-supply` 白名单（供应链评审点），并 SHALL 被至少一条合同或探针覆盖其在产品中的可观察行为。系统 SHALL NOT 以「装进闭包即可用」的方式启用一个未被覆盖的面；未被覆盖时 SHALL 要么补合同，要么在台账里标记为未验证并禁止对外宣称可用。

#### Scenario: 未覆盖的面不得宣称可用

- **WHEN** 某个采纳面没有合同或探针
- **THEN** 台账把它标为未验证，对外说明 SHALL NOT 声称该面可用

#### Scenario: 供给评审与钉版同轨

- **WHEN** 采纳面需要新增 `dsh-matrix` 依赖
- **THEN** 该变更同时给出闭包体积影响与 `prune.json` 的判定（剪或不剪＋证据）

### Requirement: 采纳即冻结自有实现，禁止双写

当台账结论为「采纳替换」时，变更 SHALL 先把对应的自有实现冻结（保留只读路径、停止新增功能），再接入上游面；在同一个领域里同时维护自有实现与上游面两套写入路径 SHALL 视为该变更未完成。结论为「采纳并存」时 SHALL 写明两者的分工边界（谁在什么条件下被使用）。

#### Scenario: 双写被判未完成

- **WHEN** 一个变更声称已采纳上游连接器，但自有 connector 写入路径仍在接收新功能
- **THEN** 该变更 SHALL NOT 通过验收

#### Scenario: 并存需分工边界

- **WHEN** 结论是「采纳并存」
- **THEN** 台账写明两套实现各自生效的条件，且验收至少覆盖一次「按条件切换」的现场
