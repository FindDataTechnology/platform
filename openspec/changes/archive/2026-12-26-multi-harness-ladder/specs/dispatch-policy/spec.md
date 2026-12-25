# multi-harness-ladder — dispatch-policy spec delta

## ADDED Requirements

### Requirement: The harness ladder is derived from configuration, never a literal

换人目标、忙时偏置、批缺省、各级派发缺省 SHALL 全部由 `~/.facet/harness.json` 的
`priority` 顺序派生（`lib/harness-ladder.js` 纯函数），MUST NOT 在任何派发代码里出现
harness 名字面量。缺 `priority` 时 MUST 退回内置默认阶梯（与现状逐值等价：doubao 主、
claude 备、claude 为终点）。改一行 priority MUST 让主力、备胎、换人目标、阶梯终点
同时改变，代码零改动。

#### Scenario: 换 priority 一行就到另一家（机制判据）

- **GIVEN** `priority: ["doubao","claude"]`
- **WHEN** 某卡在 doubao 上连续空转
- **THEN** 换人目标是 claude（阶梯下一个）
- **AND** 把 priority 改成 `["claude","doubao"]` 后，同一张卡在 claude 上空转换到 doubao
- **AND** 两次之间不改任何代码

#### Scenario: 第三家 harness 无需改代码就能进阶梯

- **GIVEN** `priority: ["codex","qwen","claude"]`
- **WHEN** codex 空转、再 qwen 空转
- **THEN** 换人路径是 codex → qwen → claude
- **AND** 到 claude 后仍失败 = 阶梯终点 = dispatch_exhausted（不再重派）

#### Scenario: 阶梯到头不 wrap

- **GIVEN** `priority: ["doubao","claude"]`，卡已在 claude
- **WHEN** claude 也连续空转
- **THEN** `escalationTarget` 返回 null（没有下一步）
- **AND** 不写 from=claude,to=claude 的噪音事件

### Requirement: Built-in dispatch rules reference the ladder, not a harness name

`lib/dispatch-policy.js` 的内置默认规则表 MUST 用变量引用阶梯（主力 = `$ladderPrimary`、
大卡保护 = 主力档、换人 = 阶梯终点）而非写死 `"claude"`。加载期从配置解析；
配置缺位时解析为内置默认阶梯，`routeCard` 输出与旧 `resolveCardHarness` 逐值等价。

#### Scenario: 内置规则跟随 priority

- **GIVEN** `priority: ["codex","qwen"]`，无 `dispatch-policy.json`
- **WHEN** 一张无声明、无岗位偏好的卡解析 harness
- **THEN** 落到 codex（阶梯主力），不是写死的 doubao/claude

### Requirement: Card size decides the turn clock, never who runs the card

卡体量分层（`acceptance.length >= 3` 或 `files.length >= 4` = big）SHALL 只决定回合
死线（big=长钟、small=短钟，经 `dynamicDeadlineMsFor`），MUST NOT 决定执行 harness。
执行 harness 的优先级 SHALL 为 `卡声明 > agent 声明 > 岗位偏好 > 阶梯主力`。
（「大卡无条件派 claude」是 2026-12-19 用户裁决废止的行为：它让大卡永远回 claude，
即使 rolePrefs 全改豆包也无效。）

#### Scenario: 大卡在 rolePref=doubao 时跑 doubao，但拿大卡长钟

- **WHEN** 一张 `acceptance` 3 条的大卡，岗位偏好 implementer→doubao
- **THEN** 执行 harness = doubao（via=role），不是 claude
- **AND** 它的回合死线用 big 基线（长钟），不是 short

#### Scenario: 无 rolePref 时大卡落阶梯主力

- **WHEN** 大卡无声明、岗位无偏好，`priority: ["codex","qwen"]`
- **THEN** 执行 harness = codex（阶梯主力），死线仍是 big 长钟
