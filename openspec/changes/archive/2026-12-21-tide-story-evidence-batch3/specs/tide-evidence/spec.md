## ADDED Requirements

### Requirement: tide 第三批 18 场景有可执行判据
`tide-story-evidence-batch3` MUST 为 18 条 ready 故事场景声明可执行判据，全部锚在 CLI 真实输出、台账事件或实现符号上；缺能力如实红。

#### Scenario: 判据声明双侧登记
- **WHEN** `check-story-acceptance-decl.mjs tide-story-evidence-batch3` 运行
- **THEN** 18 场景全部合法，且每条故事的 `links.changes` 含本 change

#### Scenario: 逐场景实跑
- **WHEN** 对每条声明的场景运行对应 `test-tide-stories.mjs` 断言
- **THEN** 全部 exit 0，判据读真实 CLI/台账/代码，非 TODO 桩
