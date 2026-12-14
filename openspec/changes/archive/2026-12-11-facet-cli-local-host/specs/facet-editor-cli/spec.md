# Spec Delta

## ADDED Requirements

### Requirement: 本地会话宿主

CLI SHALL 提供 `chat` 子命令，在用户本机起一个会话（REPL 或单轮 `--prompt`），底层经内核会话运行层驱动；会话状态 SHALL 落用户根，SHALL NOT 依赖任何云端服务或平台账号即可完成一轮 turn。

#### Scenario: 本地单轮对话

- **WHEN** 用户在本机执行 `facet chat --prompt "..."` 且已配置用户 provider
- **THEN** 一轮 turn 在本地完成并返回文本，状态落用户根，不触达平台

#### Scenario: 负例——必须联网登录才能对话即违约

- **WHEN** 用户已配置用户 provider 且离线，执行 `facet chat` 仍失败于"需要登录平台"
- **THEN** 判定违约

### Requirement: harness 自动发现

CLI 在执行 `chat` / `install` 且未显式指定 `--harness` / `--target` 时 SHALL 扫描已知落点判断本机已装的 harness；唯一命中则默认使用它，多个命中则要求用户选择，`--harness` / `--target` 覆盖自动发现。

#### Scenario: 唯一命中选择

- **WHEN** 本机只装了一个已知 harness 落点，执行不带 target 的 install
- **THEN** 装进该落点，无需用户指定

#### Scenario: 零命中仍可跑内建 harness

- **WHEN** 本机没有任何已知外部 harness 落点，执行 `chat`
- **THEN** 以内建 dsh harness 起会话成功；若需外部 harness 则给出明确安装指引，不是静默失败

### Requirement: 用户 provider 配置

CLI SHALL 提供 `provider` 子命令，把用户自带的 `{baseUrl, apiKey, model}` 写入用户根配置文件（0600）；解析顺序 SHALL 为 命令/env 显式 > 用户配置文件 > 平台便捷登录 > 无，SHALL NOT 默认使用平台托管凭证。

#### Scenario: 写入并生效

- **WHEN** 用户执行 `facet provider --base-url ... --api-key ... --model ...` 后 `facet chat`
- **THEN** 会话模型调用走该 base url + key，凭证文件权限 0600

#### Scenario: 负例——静默改用平台账即违约

- **WHEN** 用户已配置 provider，但 chat 实际使用了平台托管凭证
- **THEN** 判定违约
