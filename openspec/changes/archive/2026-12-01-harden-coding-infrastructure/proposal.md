# Proposal: harden-coding-infrastructure

## Why

一次持续数小时的多 agent / 多会话开发暴露：**基础设施大多已建，但有三个洞没接通**，每一个都真撞过事故：

- **主 checkout 脏基**：本地 main 落后 origin 16 / 领先 134、50 个"未提交"——今天**两次**把提交落到旧基上。
- **stale-checkout 幻影**：那 50 个"未提交"里 **26 个（52%）是幻影**（`git hash-object` 与 origin/main 一致），"真未提交 vs stale"只能逐个手查，险误提交。
- **验证真实性断层**：`composeDescriptor` 丢弃 `workspace.shared` 的 bug **骗过了所有单元测试**（模拟 payload），直到改用真 ChildManager + 真磁盘才逼出来。
- **越界工作树**：`/private/tmp` 下 100+ 个树（卫生链第 16 项已早早点名，但没清）；8 个 DEAD、1 个幽灵 MISSING。

既有资产不重造：`check_worktree_hygiene.py`（36KB，卫生链第 16 项，已在跑）做 LIVE/DEAD 分类/回收/生成物造脏过滤/越界点名。本变更只**补它没覆盖的洞**。

## What Changes

- **补 stale-checkout 甄别**：`check_worktree_hygiene.py` 增加"真未提交 vs stale 幻影"判定（逐文件 `hash-object` 对 `origin/<branch>`），幻影不再计入脏，主 checkout 的幻影改动被单独标注。这是它今天唯一的盲区。
- **主 checkout 禁提交闸**：主 checkout（`main`）应只读基座，改动必须走 worktree；提交前若当前位于主 checkout 且工作树与 origin 有分叉，SHALL 阻止并指向 worktree。——把记忆里"多会话协定第 4 条（遇分叉用 worktree）"从**建议**升成**闸**。
- **新能力 `verification-authenticity`**：跨边界装配逻辑（descriptor 组合、服务启动、协议适配、数据落盘）的验证 SHALL 至少一条**真跑**路径（真进程/真盘/真 IO），MUST NOT 仅以构造 payload 的 mock 测试为唯一证据。给出"必须真跑"的判据标尺（按改动面判定）。
- **fd-workspace 纳入卫生链**：把今天建的共享工作区能力（盘/认领/网关）登记进卫生链，机检其可用性，而非只靠手动。

## Capabilities

### New Capabilities
- `worktree-hygiene`: 多 worktree / 主 checkout 的卫生契约——LIVE/DEAD/越界分类、**stale-checkout 幻影甄别**、主 checkout 禁提交（只读基座）、回收与越界整改信号。
- `verification-authenticity`: "该真跑的必须真跑"——跨边界装配/服务/IO 类改动的验证必须含真跑路径，按改动面判定，mock-only 证据不合格。

### Modified Capabilities
- 无（`test-process-hygiene` 管进程泄漏、`release-line-hygiene` 管推送 lint，均与本变更不重叠，仅并列于提交安全链）。

## Impact

- **改**：`fd-infra-deploy/tools/check_worktree_hygiene.py`（加 stale 感知 + 主 checkout 闸，卫生链第 16 项自动带上）；`fd_hygiene_check.sh` 可能的条目。
- **新增**：`openspec/specs/worktree-hygiene/`、`openspec/specs/verification-authenticity/`（工作区根或 paas，按既有组织）。
- **不改**：既有 LIVE/DEAD 分类、回收逻辑、生成物造脏过滤；`test-process-hygiene`、`release-line-hygiene`。
- **受益**：今天四次事故类型（提交错基、幻影误判、mock 骗过、越界树堆积）各对应一条闸/判据。