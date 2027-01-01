# ability-parity (delta)

## ADDED Requirements

### Requirement: 语义等价是可判定的五项比较

系统 SHALL 产出 `parity/1` 报告，比较同一 `ability-bundle/1`（同 digest）在两个落位上的五项语义：`snapshotDigest`、`contract`（含 `ok`、违规码、`grantedPermissionsSource`）、`toolSurface`（MCP 行、`allowTools` 并集、端点解析）、`promptSegment`（注入的 `## 能力契约状态`）、`scenarioStructure`（golden 任务产出的字段与失败语义）。任一语义项不等 SHALL 判定 `blocked`。

#### Scenario: 工具面漂移被拦
- **WHEN** 两落位解析出的 `allowTools` 并集不同
- **THEN** 报告 `blocked`，点名 server 与差异工具，发布流程被阻断

#### Scenario: 措辞差异不算差异
- **WHEN** 同一 golden 任务两边输出文本不同但字段与失败语义一致
- **THEN** 报告 `pass`，不作阻断

### Requirement: 运行质量差异只标注不判定

报告 SHALL 含 `enhancement[]`，记录时延、并发上限、起停时延、冗余、通道灰度等运行质量差异；这些项 MUST NOT 影响 `pass/blocked` 判定，但 MUST 在部署面与 SLA 判定中如实展示。

#### Scenario: 云侧更快不等于更强
- **WHEN** 云侧首回合时延低于本地
- **THEN** 报告 `enhancement` 记录该差异，语义判定仍以五项为准

### Requirement: 闸门是阻断而非警告

parity 判定 `blocked` 时，发布流程 SHALL 失败；MUST NOT 以警告形式放行。报告 SHALL 含可复跑的命令与落位标识，供第三方复现。

#### Scenario: 红即停
- **WHEN** 一次 parity 运行结果为 `blocked`
- **THEN** 该版本不得进入 stable 通道，发布命令以非零退出

#### Scenario: 可复现
- **WHEN** 第三方按报告中的命令重跑
- **THEN** 得到同一 `blocked/pass` 结论与同一差异清单

### Requirement: 内核版本锁步是等价的前提

报告 SHALL 记录两个落位的 `kernelVersion` 与包 lockfile 标识；两者不一致时 MUST 判定 `blocked`（`ability_kernel_mismatch`），不得以「配置差异」解释语义差异。

#### Scenario: 版本不一致直接红
- **WHEN** 云侧内核版本高于本地声明的版本
- **THEN** 报告 `blocked` 并指出两版本号，不进入五项比较
