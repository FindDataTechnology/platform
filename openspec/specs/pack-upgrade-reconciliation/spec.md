# pack-upgrade-reconciliation Specification

## Purpose
规定升级/重装一个 pack 时的对账：安装后的能力集必须等于新 manifest 的声明集，新版本移除的 skill/bot 必须被剪枝；用户改过的项不得被静默销毁。

## Requirements

### Requirement: 升级后能力集等于新 manifest

当安装一个已安装 pack 的新版本时，宿主 MUST 删除仅由旧版本声明、而新 manifest 不再声明的 pack 自有行——包括 `custom_skills` 行、materialized 技能文件、pack 自有 bot 行与运行条目。升级完成后，该 pack 拥有的可调用能力集 MUST 等于新 manifest 的 skills/bots 声明集。

#### Scenario: 新版本移除的 skill 不再存在

- **WHEN** 已装 v1 声明 skills `A`、`B`，升级到只声明 `A` 的 v2
- **THEN** `B` 的 `custom_skills` 行被删除
- **THEN** `B` 的 materialized 目录被删除，不能再被调用
- **THEN** `A` 按新版本内容更新

#### Scenario: 新版本移除的 bot 不再存在

- **WHEN** v1 声明一个 bot、v2 不再声明它
- **THEN** 该 bot 的运行条目停止、行被删除
- **THEN** 操作者的渠道凭据保留在 detach ledger，重装可复用

#### Scenario: 绑定共享资源不因升级被误删

- **WHEN** 升级一个引用了共享 MCP server 的 pack
- **THEN** 共享 MCP 配置不因剪枝被删除（它不是 pack 自有行）

### Requirement: 被用户修改的项不得静默删除

若一个将被剪枝的 skill 在安装后被用户修改过（body、files 或 frontmatter 任一变化），升级 MUST NOT 默认删除它。宿主 MUST 在安装报告中点名该保留项，并在显式要求（force）时才删除。

#### Scenario: 修改过的 skill 在升级时被保留并报出

- **WHEN** 用户修改了将被 v2 移除的 skill `B`，然后升级
- **THEN** `B` 仍存在，未被删除
- **THEN** 安装报告的 `keptModified` 列出 `B`
- **THEN** 只有显式 `force` 才删除 `B`

### Requirement: 剪枝对同版本重装幂等

当重装相同版本，或新 manifest 与已装 manifest 的能力声明一致时，剪枝集合 MUST 为空，MUST NOT 删除或重建任何现有行。

#### Scenario: 重装同版本不误删

- **WHEN** 已装 v2 并再次安装 v2
- **THEN** 没有任何 skill/bot 被删除
- **THEN** 现有行与文件保持不变
