# tide-harness-doubao-cdp delta

## ADDED Requirements

### Requirement: tide 通道名规范 `<产品>-<接入面>` 与旧名别名归一

`lib/harness-alias.js` MUST 导出 `HARNESS_ALIASES`（`doubao → doubao-cdp`）、`FACET_HARNESS_OF`（`doubao-cdp → doubao`）、
`canonicalHarnessName(name)`、`canonicalHarnessList(list)`、`facetHarnessName(name)`、`legacyHarnessNames(name)`，纯函数零 IO。
`canonicalHarnessName` MUST 把旧名 `doubao` 归一为 `doubao-cdp`，其它名字 / 空值 / 非字符串原样返回。

#### Scenario: 旧名声明归一

- **WHEN** 卡声明 `harness: doubao`（既有 tasks.yaml 与台账旧卡）
- **THEN** `canonicalHarnessName("doubao") === "doubao-cdp"`
- **AND** `canonicalHarnessName("claude") === "claude"`、`canonicalHarnessName(null) === null`

#### Scenario: tide 通道名映射到 facet catalog 名

- **WHEN** `facetHarnessName("doubao-cdp")`
- **THEN** 返回 `"doubao"`（`facet chat --harness` 只认 catalog 名；桥由 `FACET_ACP_BIN` 注入）

### Requirement: resolveCardHarness 与执行/记账/阶梯/冷却同一处按规范名分桶

`scripts/tide-run-backlog.mjs` 的 `resolveCardHarness` MUST 在解析边界归一 declared / agentDecl / rolePref / priority 阶梯 / fallback；
`facet chat` 的 `--harness` 参数 MUST 用 `facetHarnessName(taskHarness.harness)`；`FACET_ACP_BIN` 注入条件与 raw-acp spawn spec 同映射；
`KNOWN_HARNESS_MODELS` MUST 登记 `doubao-cdp`；`DEFAULT_LADDER.priority` MUST 为 `["doubao-cdp","claude"]`。

#### Scenario: 声明 doubao 的卡解析为 doubao-cdp

- **WHEN** task 的 `card.source.tide.harness === "doubao"` 调 `resolveCardHarness(task, { harnessConfig: { priority: ["doubao","claude"], rolePrefs: {} } })`
- **THEN** 结果 `{ harness: "doubao-cdp", via: "declared" }`；换人阶梯下一家为 `claude`

#### Scenario: 空转换人沿规范阶梯走

- **WHEN** base= `doubao-cdp` 且收敛事件达到换人阈值（默认阶梯 `["doubao-cdp","claude"]`）
- **THEN** `escalationFor` 产出 `detail.from === "doubao-cdp"`、`detail.to === "claude"`

### Requirement: 旧 env 死线覆盖对规范名继续生效

`scripts/lib/dynamic-deadline.mjs` 的 `dynamicDeadlineMsFor` MUST 在 `TIDE_TURN_DEADLINE_MS_DOUBAO_CDP` 缺席时回落查旧名
`TIDE_TURN_DEADLINE_MS_DOUBAO`（`tide-launch.sh` 的 export 在泵启动时固定，不回溯已跑进程）；`tide-launch.sh` MUST 同时导出新名。

#### Scenario: 已跑泵进程的旧 env 仍生效

- **WHEN** env 只有 `TIDE_TURN_DEADLINE_MS_DOUBAO=2100000`，harness=`doubao-cdp`
- **THEN** `dynamicDeadlineMsFor` 返回 `2100000`