# Spec Delta

## ADDED Requirements

### Requirement: Pack changes re-derive the focused surface without a process restart

装包或升级改变了某个 agent 的资源声明（技能/服务器）后，系统 SHALL 在不重启进程的前提下
重新派生该 preset 的聚焦面（技能根目录与工具范围），并让运行中的子进程拿到新面。
派生 SHALL 复用与启动时相同的函数，不得出现「boot 一套、装包另一套」。派生失败 SHALL
可观测（warn + 保留旧面），不得静默让包技能持续不可见。

#### Scenario: Installing a pack exposes its skills immediately

- **WHEN** 安装一个带技能的新包，且部署启用了 scoped skills
- **THEN** 不重启进程，聚焦该包角色时技能清单包含包内技能
- **AND** 运行中的会话无需用户手动重启

#### Scenario: Upgrading a pack that adds resources takes effect

- **WHEN** 升级的包版本给 agent 新增了 `resources.skills` / `resources.mcpServers`
- **THEN** 聚焦面按新声明重建，技能与服务器范围随之更新

#### Scenario: Rebuild failure is visible

- **WHEN** 重建 scoped 面失败
- **THEN** 日志给出失败原因并保留旧面
- **AND** 诊断接口能看出该 preset 仍处于旧面
