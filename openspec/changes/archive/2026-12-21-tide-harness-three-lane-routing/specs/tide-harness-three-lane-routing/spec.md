# tide-harness-three-lane-routing delta

## ADDED Requirements

### Requirement: 三车道体量分层（大→doubao-cdp，小→doubao-acp，claude-acp 兜底）

`scripts/lib/harness-tiering.mjs` MUST 导出 `SIZE_TIER_HARNESS = { big: "doubao-cdp", small: "doubao-acp" }` 与
`tieredHarnessBySize({ acceptance, files })`：`acceptance.length >= 3 || files.length >= 4` → `doubao-cdp`，否则 → `doubao-acp`，`via: "tiered"`。
`tierHarnessForCard` 在卡声明存在时 MUST 返回 `canonicalHarnessName(declared)`（`claude → claude-acp`、`doubao → doubao-cdp`），`via: "declared"`。

#### Scenario: 大卡走桌面 CDP 桥

- **WHEN** 未声明卡 `acceptance.length >= 3`（或 `files.length >= 4`）
- **THEN** `tierHarnessForCard` 返回 `{ harness: "doubao-cdp", via: "tiered" }`

#### Scenario: 小卡/空卡走官方 ACP CLI

- **WHEN** 未声明卡 `acceptance.length <= 2` 且 `files.length <= 3`
- **THEN** `tierHarnessForCard` 返回 `{ harness: "doubao-acp", via: "tiered" }`

#### Scenario: 声明永远优先且别名归一

- **WHEN** 卡声明 `harness: "claude"`（小卡）或 `harness: "doubao"`（大卡）
- **THEN** 结果分别为 `{ harness: "claude-acp", via: "declared" }` / `{ harness: "doubao-cdp", via: "declared" }`

### Requirement: resolveCardHarness 优先链接入 tiered，换人沿三车道阶梯

`lib/no-deliverable-escalation.js` 的 `decideCardHarness` MUST 按 **换人 > declared > agent > tiered > rolePref > 阶梯主力** 选择；
`ESCALATE_TO` MUST 为 `"claude-acp"`；`DEFAULT_LADDER.priority` MUST 为 `["doubao-cdp", "doubao-acp", "claude-acp"]`；
`resolveCardHarness` MUST 调 `tieredHarnessBySize(cardTierInputOf(task))` 并把结果作为 `tiered` 传入。

#### Scenario: 无声明小卡零依据 → tiered doubao-acp

- **WHEN** 空事件、无 declared 的小卡调 `resolveCardHarness`
- **THEN** 结果 `{ harness: "doubao-acp", via: "tiered" }`

#### Scenario: 阶梯逐级换人，终点兜底

- **WHEN** base=`doubao-cdp` 触发换人
- **THEN** 目标 `doubao-acp`；base=`doubao-acp` 触发换人 → 目标 `claude-acp`；base=`claude-acp` 触发换人 → 返回 `null`（阶梯终点，`ladderExhausted`）

### Requirement: 接入面只在 doubao-cdp 注入 CDP 桥

`scripts/tide-run-backlog.mjs` 的 `FACET_ACP_BIN` MUST 仅在 `taskHarness.harness === "doubao-cdp"` 时注入 `scripts/acp-cdp-bridge.mjs`；
`doubao-acp` MUST 不注入桥（facet 走 catalog `doubao` 的原生 `doubao acp serve`）；`harness-alias.js` 的
`FACET_HARNESS_OF` MUST 把 `doubao-cdp` / `doubao-acp` 都映射到 `doubao`、`claude-acp` 映射到 `claude`。

#### Scenario: doubao-acp 不注入桥

- **WHEN** 卡最终 harness=`doubao-acp` 被派发
- **THEN** `--harness` 实参为 `doubao` 且环境无 `FACET_ACP_BIN` 指向桥脚本

### Requirement: 死线与已知模型覆盖三车道

`TURN_DEADLINE_MS` MUST 含 `claude-acp`/`claude` 40min 与 `doubao-cdp`/`doubao-acp`/`doubao` 20min；
`scripts/lib/dynamic-deadline.mjs` 的 `envHardKey` MUST 把非字母数字归一为 `_`（`doubao-cdp` → `TIDE_TURN_DEADLINE_MS_DOUBAO_CDP`）；
`KNOWN_HARNESS_MODELS` MUST 登记 `doubao-acp` 与 `claude-acp`。

#### Scenario: 三车道死线

- **WHEN** `turnDeadlineMsFor("claude-acp", null)` / `turnDeadlineMsFor("doubao-cdp", null)` / `turnDeadlineMsFor("doubao-acp", null)`
- **THEN** 分别返回 40min / 20min / 20min

### Requirement: dispatch-policy 内置规则与 resolver 三车道对拍等价

`lib/dispatch-policy.js` MUST 导出 `$tiered`（体量分层去向）与 `$escalateTo`（`nextHarness(inputs.baseHarness, ladder)`，无下一家 → 留 base）两个变量引用；
`BUILTIN_DEFAULT_RULES` MUST 为 escalate→`$escalateTo`、declared→`$declared`、big-card/big-files/fallback→`$tiered`；
20 张真实卡快照与带 rolePrefs 的配置下 `routeCard` MUST 与 `resolveCardHarness` harness 逐字节相等。

#### Scenario: 快照对拍

- **WHEN** 对 20 张快照逐张比较 `routeCard(inputsOf(snap))` 与 `resolveCardHarness(taskOf(snap))`
- **THEN** `harness` 全部相等（escalation 快照的 `baseHarness` 取 `routeCard` 非换人结果）

### Requirement: 路由规则写进 tide-dispatch skill（用户点名的 skills 优化点）

`~/.agents/skills/tide-dispatch/references/harness-routing.md` MUST 说明三车道、别名归一、`~/.facet/harness.json` 配置项、
`FACET_ACP_BIN` 注入规则、429 冷却、死线 env 键与排障命令；`SKILL.md` MUST 引用该文件。

#### Scenario: 新 agent 不用考古

- **WHEN** 一个 worker / 人读 `tide-dispatch` SKILL.md
- **THEN** 能直接找到 `references/harness-routing.md` 并知道大卡→doubao-cdp、小卡→doubao-acp、claude-acp 兜底