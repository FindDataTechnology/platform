# Spec Delta

## ADDED Requirements

### Requirement: 跨分片重复的独立依赖树至多完整安装一次

对每个独立锁文件的依赖树（`~/.dsh-matrix`、`facet/cli`、`app`），CI SHALL 在依赖未变时跨分片/跨 run 复用已安装产物，使同一份完整安装在一个 run 内至多发生一次。根与 `web/` 依赖 SHALL 依赖 `setup-node` 的 npm 下载缓存，不对其 `node_modules` 做跨 job 复用（公开快照的符号链接风险）。

#### Scenario: 分片复用安装产物

- **WHEN** 一个 run 启动 8 个 unit 分片与 4 个 e2e 分片
- **THEN** 每个独立依赖树在锁文件未变时由缓存提供，完整安装至多执行一次
- **AND** 缓存以对应锁文件哈希 + OS + Node 版本为键，锁文件变化即重建

#### Scenario: 缓存未命中

- **WHEN** 安装产物缓存未命中（锁文件变化或首跑）
- **THEN** 该 job 就地执行与原流程一致的安装，且 run 结果不得因此被误报为代码失败

### Requirement: 红门不得以跳过换绿

CI 判定为绿 SHALL 只源于判据本身通过；`continue-on-error`、`if: false`、删除测试、放宽断言都不得作为回绿手段。

#### Scenario: 绿来自判据通过

- **WHEN** push 到 `main` 的 CI 显示为绿
- **THEN** 所有门（lint、单测、e2e、flake 预算、coverage 完整性）均已实际执行并通过

#### Scenario: 笼统的红被消除

- **WHEN** CI 为红
- **THEN** 红点可定位到具体 job 与具体测试/文件，而非一个覆盖全链路的状态

### Requirement: 克隆深度匹配测试需求

CI checkout 的 `fetch-depth` SHALL 只在确证有测试依赖仓库历史时取全历史，其余 job SHALL 使用满足其测试的最小深度。

#### Scenario: 无历史依赖的 job 用浅克隆

- **WHEN** 一个 job 的测试经复跑确认不读取历史提交
- **THEN** 该 job 使用默认浅克隆

#### Scenario: 有历史依赖的测试不被打红

- **WHEN** 某测试确实读取仓库历史（如查找引入某改动的提交）
- **THEN** 关闭其历史依赖或对其所在 job 保留全历史，二者择一并写明理由，不得使该测试因克隆深度而失败

### Requirement: 单 run 的 job 数与并发占用受控

CI SHALL 将单次 push 的 job 数与账号级并发槽占用控制在不会让并行会话的 run 互相长时间排队为目标的预算内，并在设计文档中记录该预算。

#### Scenario: 并行会话不互相堵死

- **WHEN** 多个会话在短时间内各自向 `main` 推送并触发 CI
- **THEN** 这些 run 能在合理时间内推进，而非因单 run 占满并发槽而长时间 `queued`
