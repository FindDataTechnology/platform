# tide-turn-convergence Specification

## Purpose
定义 tide 派发对「一轮回合是否真的跑完」的确定性判定：未收敛的回合不记完成，而是续跑或在用尽后续跑上限时记为 `incomplete`；并让未知流事件不再污染日志。它是 `tide-verified-completion`（跑完后由 gate 判是否 done）之前的一环——先把"根本没干完"挡在门外。

## Requirements

### Requirement: 仅「有输出」不构成收敛

派发 MUST NOT 仅凭回合返回非空文本就判定任务完成。结算前 MUST 施加确定性收敛判据：至少检查是否出现可核验交付物（改动文件 / 分支提交 / 退出码 / 声明的产物）或 adapter 报告了非正常 `end_turn` 的收敛原因（如 `max_tokens`、工具调用未完成）。仅有开场白或对话性文本、无交付物的回合 MUST 判为未收敛。

#### Scenario: 只回开场即判未收敛

- **WHEN** adapter 一轮只返回一句开场白后 `end_turn`，没有任何交付物
- **THEN** 派发 MUST 判该轮未收敛，MUST NOT 结算为 ok/done

#### Scenario: 真实交付算收敛

- **WHEN** 一轮回合产出了可核验交付物（如改动落在白名单文件、或分支有提交）
- **THEN** 派发 MUST 判为收敛，进入正常结算路径

#### Scenario: 负例——有文本即完成即违约

- **WHEN** 实现对任意非空文本一律判完成，不检查交付物
- **THEN** 判定违约

### Requirement: 未收敛续跑，用尽记 incomplete

未收敛时派发 SHALL 在同一 attempt 内续派下一轮（携带"进度未完成、继续"提示与本轮已观测到的进度），并受轮数上限约束。续跑用尽仍未收敛 MUST 以 `incomplete` 结算，MUST NOT 记为 `ok`，MUST NOT 转为 `done`。`incomplete` SHALL 与 `interrupted` 同族：不计入失败率，但读面明确显示"未跑完"。

#### Scenario: 续跑后收敛

- **WHEN** 第一轮只开场、第二轮在提示后产出交付物
- **THEN** 派发续跑完成，最终按收敛结果结算

#### Scenario: 续跑用尽记 incomplete

- **WHEN** 达到轮数上限仍未产出交付物
- **THEN** 任务以 `incomplete` 结算，`task_events` 记录逐轮收敛原因，状态不为 done

#### Scenario: 负例——未收敛记 ok 即违约

- **WHEN** 未收敛的回合被结算为 ok
- **THEN** 判定违约

### Requirement: 白名单条目可以声明作用域

交付物观测读的是任务卡上的 `fileWhitelist`。条目 MUST 支持两种形态：**单文件**（精确匹配）与**作用域**（子树匹配）——`./`、`.`、`*`、`**`、`**/*` 表示整棵树，以 `/` 结尾（如 `openspec/changes/<id>/`）或以 `/**`、`/*` 结尾表示该目录子树。作用域条目 MUST NOT 因为"不等于任何一个文件路径"而被判成零命中。

#### Scenario: 只有作用域条目时的交付

- **WHEN** 任务卡的 `fileWhitelist` 是 `["./"]`（board 卡的默认声明）或 `["openspec/changes/<id>/"]`，且本轮只在其中写了文件
- **THEN** 观测 MUST 判为有交付物（`observed: true`），MUST NOT 报"命中文件 0 个"

#### Scenario: 作用域不放宽单文件条目

- **WHEN** 条目是 `lib/a.js`，而改动落在 `lib/a.jsx` 或 `other/lib/a.js`
- **THEN** 观测 MUST 仍判该条目未命中（单文件条目不是前缀）

#### Scenario: 负例——作用域被读成空匹配即违约

- **WHEN** 作用域条目在实现里退化成"匹配不到任何路径"，使完整交付被判 `not_converged`
- **THEN** 判定违约

### Requirement: 未知流事件静默

ACP adapter 收到未识别的 stream-json 子事件（如 `thinking_tokens` 等）时 MUST 静默忽略，MUST NOT 逐条打印 `Unexpected case` 之类的噪声日志。已知事件（文本增量、usage、工具生命周期）的处理 MUST 不变。

#### Scenario: 未知 subtype 不刷屏

- **WHEN** agent 流中出现未识别的 subtype
- **THEN** adapter 忽略该事件，不打印噪声，正常事件照常处理

#### Scenario: 负例——未知事件逐条打印即违约

- **WHEN** 每个未知 subtype 都触发一条 `Unexpected case` 日志
- **THEN** 判定违约
