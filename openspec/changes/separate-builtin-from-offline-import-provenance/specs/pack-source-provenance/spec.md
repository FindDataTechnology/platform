# Spec Delta: pack-source-provenance

## Purpose

让已装包的来源成为可区分的三值（市场安装 / 平台内置 / 用户离线导入），读面按来源给不同语义与操作；内置能力不得被标成用户动作。

## ADDED Requirements

### Requirement: 已装包来源必须是三值可辨

已装包记录 SHALL 携带来源，取值闭集为：市场安装（`market`）、平台内置（`builtin`）、用户离线导入（`bundle`）。写入口 SHALL 把未知来源降级为 `market`；平台自举的包 MUST NOT 记成用户离线导入，反之亦然。

#### Scenario: 自举写内置

- **WHEN** 平台自举安装一个内置入口包
- **THEN** 其来源为 `builtin`

#### Scenario: 离线导入写导入

- **WHEN** 用户离线导入一个第三方包
- **THEN** 其来源为 `bundle`

#### Scenario: 市场安装与未知值

- **WHEN** 从市场安装，或写入方给出一个闭集外的来源值
- **THEN** 落库来源为 `market`

### Requirement: 读面按来源给不同徽标

已装列表 SHALL 为不同来源渲染可区分的徽标：平台内置标「平台内置」、离线导入标「离线安装」、市场安装不带来源徽标。MUST NOT 用同一个文案覆盖内置与导入。

#### Scenario: 内置不显示“离线安装”

- **WHEN** 查看一个平台内置包
- **THEN** 徽标为「平台内置」，不是「离线安装」

#### Scenario: 导入仍显示离线安装

- **WHEN** 查看一个用户离线导入的包
- **THEN** 徽标为「离线安装」

### Requirement: 内置包的更新语义如实

平台内置包的更新 SHALL 表达为随平台升级，MUST NOT 提供“从市场拉取更新”的动作；若 UI 显示可更新，SHALL 注明来源是平台而非市场。

#### Scenario: 内置包无市场更新动作

- **WHEN** 查看内置包
- **THEN** 市场 latest 无对应条目，`hasUpdate` 为 false，没有“从市场升级”按钮

#### Scenario: 导入/市场包不受影响

- **WHEN** 查看离线导入或市场包
- **THEN** 其更新动作语义不变

### Requirement: 存量来源迁移可复现

既有以 `bundle` 记录的、实为平台内置的包 SHALL 被一次性迁移为 `builtin`；迁移判据 SHALL 明确（包标识集合 `knowledge`/`memory`/`zhiyu` 且 version=1），并可在迁移前后对拍。

#### Scenario: 存量迁移

- **WHEN** 执行迁移 153
- **THEN** 满足判据的行来源变为 `builtin`，其余行不变

#### Scenario: 迁移幂等

- **WHEN** 重复执行迁移
- **THEN** 结果不变
