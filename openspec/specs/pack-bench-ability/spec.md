# pack-bench-ability Specification

## Purpose
把知验台（本体与尺子）提升为 FACET pack 的一等能力：与技能、MCP 引用、记忆同级声明，支持「直接用官方模板 / 复制到客户自有存储自维护 / 作为可分享资产发布」三档，同时不把任何地址或凭据带进可分发的 manifest。

## Requirements

### Requirement: `bench` 是与 memory 同级的顶层声明

一份 pack manifest SHALL 可携带可选的顶层 `bench` 一节，与 `memory` / `knowledge` 同级；未声明时，manifest 的校验结果、安装行为与读面 MUST 与变更前逐字节等价。`bench` 一节 SHALL 只允许以下键：`mode`、`assets`、`source`、`store`、`domain`、`fork`、`share`；未知键 SHALL 被拒绝并指名。`domain` 可选，取值 SHALL 是域键（非地址）；它表示该团队归属的知验台域，用于建队时自动登记舰队。

#### Scenario: 未声明不改变任何行为

- **WHEN** 一份不含 `bench` 的既有 manifest 被发布与安装
- **THEN** 校验、安装报告与能力面与变更前一致

#### Scenario: 未知键被拒

- **WHEN** `bench` 中出现 `dsn` 或其他未声明的键
- **THEN** 发布与安装都以同一条错误拒绝并指名字段路径

### Requirement: 三档模式与资产类别闭集

`mode` SHALL 为 `use`、`fork`、`share` 之一；`assets` SHALL 为 `ontology`、`ruler`、`gold`、`eval-suite` 的非空子集。`mode=use` 时 MUST NOT 携带 `fork` 或 `share`；`mode=fork` 时 `fork.diff` SHALL 必填；`mode=share` 时 `share.visibility` SHALL 为 `public`、`tenant`、`private` 之一，`share.asset_classes` SHALL 是 `assets` 的子集，且 `share.envelopes` SHALL 为非空数组——每个信封 SHALL 是合法的便携资产版本，其资产类 SHALL 已被 `asset_classes` 选中。

#### Scenario: 模式与键不一致被拒

- **WHEN** `mode=use` 同时声明了 `fork`
- **THEN** 拒绝并说明 use 不接受复制字段

#### Scenario: 分享类别越界被拒

- **WHEN** `share.asset_classes` 含一个不在 `assets` 内的类别
- **THEN** 拒绝并指名该类别

#### Scenario: 没有资产的信封不算分享

- **WHEN** `mode=share` 缺少 `share.envelopes` 或其为空
- **THEN** 拒绝并说明分享必须携带被分享的资产

#### Scenario: 分享不能夹带未选中的资产类

- **WHEN** `share.asset_classes` 只选了 `ontology`，却内联了一份 `gold-set` 信封
- **THEN** 拒绝并指名该信封类别

### Requirement: 来源必须按版本与 digest 固定

`source` SHALL 携带 `tier`（`official`/`pack`/`customer`）、`name`、整数 `version` 与 `digest`；只给名称、或声明「最新版」的引用 SHALL 被拒绝。`digest` SHALL 按 `sha256` 形态校验。

#### Scenario: 缺版本与 digest 被拒

- **WHEN** `source` 只有 `name`
- **THEN** 拒绝并说明来源必须固定版本与 digest

#### Scenario: 形态非法的 digest 被拒

- **WHEN** `source.digest` 不是 `sha256:` 前缀的十六进制串
- **THEN** 拒绝并指名该字段

### Requirement: 存储只能是枚举，地址先于枚举拒绝

`store.home` SHALL 为 `platform` 或 `customer`。取值出现地址形态（路径分隔符、`://`、以 `.db` 结尾、`d-` 前缀）时，系统 SHALL 先按「地址不是声明」拒绝，并解释实际地址由部署侧按身份解析；该拒绝 MUST 发生在枚举校验之前。manifest MUST NOT 携带任何连接串、主机、路径或凭据。

#### Scenario: DSN 被拒并解释边界

- **WHEN** `store.home` 写成 `postgres://...`
- **THEN** 拒绝并说明声明只能命名存储归属，地址由部署侧解析

#### Scenario: 合法枚举通过

- **WHEN** `store.home` 为 `customer` 且部署侧已配置客户存储绑定
- **THEN** 校验通过，安装报告为 `bound`

### Requirement: 安装/建队报告为闭集状态且无回落

安装与建队 SHALL 为 `bench` 一节产出报告条目，状态 SHALL 属于闭集：`bound`、`missing`、`awaiting-store-binding`、`unreachable`、`conformance-failed`、`forked`、`published`、`enrolled`、`already-enrolled`。当 `store.home=customer` 而部署侧绑定缺失、不可达或未通过符合性检查时，系统 SHALL 报告对应状态，MUST NOT 回落到平台存储，MUST NOT 静默成功。

#### Scenario: 缺绑定不写平台存储

- **WHEN** 一份 `store=customer` 的 pack 在无客户绑定的部署中安装
- **THEN** 报告 `awaiting-store-binding`，平台存储无新增资产

#### Scenario: 对端缺该版本是 missing 不是空成功

- **WHEN** `use` 引用的版本在绑定存储中不存在
- **THEN** 报告 `missing`，不报告 `bound`

### Requirement: 能力面按三轴呈现并区分执行状态

`bench` SHALL 作为能力条目出现在市场详情、团队控制台与机器面；条目 SHALL 沿用 origin / visibility / scope 三轴，并 SHALL 按 declared / effective / executed 三列呈现。只有本版本确有消费者的子项 MAY 标记 `executed`；不把未执行的声明呈现为生效。

#### Scenario: 声明了但未执行

- **WHEN** 一份声明了 `store=customer` 但当前部署没有客户存储消费者的 pack 被查看
- **THEN** 能力面显示 declared 与 effective，`executed` 为否并给出原因

#### Scenario: 三面同源

- **WHEN** 同一 pack 在市场详情、团队控制台与机器面分别读取
- **THEN** 三者对 `bench` 能力的名称、可见性与执行状态一致
