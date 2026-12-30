# ability-upgrade-safety Specification

## Purpose
Ability 升级安全面：两个不可变版本的确定性差异（ability-diff/1）、通道切换对现有挂载的只读影响预览（ability-channel-impact/1），以及对应的 HTTP 读接口、CLI 与 #/abilities 可见面。

## Requirements

### Requirement: 两个不可变版本可确定性对比并输出升级提示

`diffAbilityManifests(fromManifest, toManifest)` SHALL 为纯函数并输出 `ability-diff/1`，覆盖 `bump`、`breaking` 声明、`contract`、`skills`、`mcpServers`、`permissions`、`metadata` 差异与 advisory `warnings`；仅版本号变化时 `changed` 为 false。`GET /api/abilities/:id/diff?from=&to=` SHALL 公开只读返回 `{ ok: true, diff }`，缺参 400、版本不存在 404。

#### Scenario: major 版本差异与警告

- **WHEN** 对比 `1.0.0` 与声明 `compatibility.breaking=true` 的 `2.0.0`，且输入契约、技能正文、MCP required/allowTools、权限和 owner 均有变化
- **THEN** 返回 `bump: "major"`、`changed: true`、对应各 section 差异，并包含 `major_version_bump`、`breaking_change_declared`、`contract_changed`、`skills_content_changed`、`mcp_required_added`、`permissions_added` 警告

### Requirement: 通道切换影响预览只读且按挂载分类

`previewChannelMove` 与 `GET /api/abilities/:id/channels/:channel/impact?version=` SHALL 复用通道移动目标校验但保持只读，不修改通道指针、挂载或 `ability_channel_events`；返回 `ability-channel-impact/1` 的 `affected` / `unchanged` / `blocked` 分类与 mount 计数，并附 from→to 的 diff。固定 range 的挂载按 range 独立选版本，计入 unchanged。

#### Scenario: stable 前移只影响跟随通道的挂载

- **WHEN** stable 当前为 `1.1.0`、canary 指向 `2.0.0`，已有 `range:"^1.0.0"`、`channel:"stable"` 通配 `range:"*"` 与 `canary` 三类挂载，预览将 stable 切到 `2.0.0`
- **THEN** 仅 stable 通配挂载进入 `affected`，range 与 canary 挂载计入 `unchanged`，预览后 stable 仍为 `1.1.0` 且挂载快照与事件数不变

### Requirement: CLI 与 `#/abilities` 暴露差异和影响预览

`facet ability diff` / `facet ability impact` SHALL 输出单行 JSON，缺参退出 2；`#/abilities` 展开详情 SHALL 提供版本差异面板与 stable/自定义通道影响预览按钮，文案覆盖五语言 locale。

#### Scenario: CLI 只读预览不改通道

- **WHEN** 通过 CLI 对 `legal-research` 执行 `diff --from 1.0.0 --to 2.0.0` 与 `impact --version 2.0.0`
- **THEN** 分别输出 diff/impact JSON；impact 报 `affectedCount: 1` 且 `store.getAbility(...).stableVersion` 保持 `1.1.0`
