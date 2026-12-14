# snapshot-tiering — spec delta

## ADDED Requirements

### Requirement: 快照按门槛套与产品套分级判绿

CI 快照的绿判 SHALL 分两级：**门槛套**（`ci.yml`：lint/typecheck/locales/build/
unit/e2e）对所有卡生效；**产品套**（`app-build` / `image` / `image-build-check` /
`app-e2e` 等）只对交付面与其相关的卡生效。卡的 `ci` gate MUST NOT 因一张与本卡
交付面无关的产品套红而 blocked。门槛套红 MUST 挡全部卡。

#### Scenario: 产品套红不挡无关卡（51439b6f8 形态）

- **WHEN** 快照为门槛套全绿 + app-build 红，某卡交付 `lib/*.mjs`
- **THEN** 该卡的 ci gate 判 pass
- **AND** 交付 `app/**` 的卡仍 blocked（产品套红挡相关卡）
- **AND** 旧行为「所有卡一起 blocked」MUST NOT 出现

#### Scenario: 门槛套红挡全部（负例）

- **WHEN** 门槛套任一 workflow 红、产品套全绿
- **THEN** 全部等 ci 的卡 blocked
- **AND** 不存在「产品套绿豁免门槛套」的路径

### Requirement: 相关性判据从交付改动面导出

产品套对某卡的相关性 SHALL 由该卡交付 commit 的 `changed_files` 与产品套构建面
的交集判定（如 `app/**` ∩ app-build、`Dockerfile|server/**|web/**` ∩ image）。
相关性无法判定（卡无 changed_files 记录）时 MUST fail-open 回全绿判定，并产生
可观测的 `relevance_unknown` 计数；MUST NOT 静默。

#### Scenario: 相关性未知 fail-open 且留痕

- **WHEN** 某卡无 changed_files 记录且产品套有红
- **THEN** 该卡按全绿（保守）判定，不 blocked
- **AND** 快照事件写 `relevance_unknown: <count>`，board 可见

### Requirement: 快照级红的可见性不降

分级 MUST NOT 消灭快照级红事件：快照仍有整体状态（含各套分项），红套与红 job
逐项记录在台账事件里；只是卡级判词改用相关子集。MUST NOT 出现「产品套红了但
没有任何台账痕迹」。

#### Scenario: 分级后快照红仍可见

- **WHEN** 某快照产品套红但全部相关卡 pass
- **THEN** 快照事件详单含红套/红 job 原始名称
- **AND** 看板快照区块展示分套状态
