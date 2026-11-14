# baseline-fleet-bridge-for-member-pods

## Why

军团回合的岗位身份是**平台注入的**（每轮 prompt 里的 `【集群岗位身份】fleet=… post=…`），
但「能对这份身份做事的工具」却要由**各 pack 自己声明**。两者不对齐，于是出现一类
结构性盲岗：身份给了，工具没有。

2026-11-14 实测（用户本人 cell）：

- 已装 37 个 pack 中，声明 `fleet` 的 **2** 个、声明 `fleet-architect` 的 **4** 个，
  两者都声明的只有 **1** 个（评测舰队）；**32 个两者都没有**。
- worker 车道的 MCP 集合 = 成员 descriptor 的并集（`agent-runner/manager.js:1828`
  `for (const name of descriptor.mcpServers ?? [])`），**没有任何基线**。抽一个真实
  worker home 看：`/data/packs-<id>-mission-planner/profiles/platform/mcp.patch.yml`
  里只有 `fd-memory` 一项。
- cell 车道反而正常：`/app/mcp.json`（运维层）里有 `fleet` 与 `fleet-architect`，
  聚焦 keep 集会保住它们（实测 `member-company-ceo` 的补丁两者都在）。

后果是两个方向同时出问题：
1. **没有 `fleet`** 的 pack 在 worker 上连 `report_status`/`escalate` 都没有——
   「自报身份」通道因此只对少数 pack 生效（这也是为什么 worker 上仍有 96 轮自报：
   那是声明了 `fleet` 的那些岗）。
2. **有 `fleet` 没有 `fleet-architect`** 的岗只能报、不能读自己的舰队——47 条主人
   待办里至少 4 票是这一类（盘账岗/提案岗/评测岗报 `fleet_list`/`fleet_turns_read`/
   `fleet_spec_read` 不可调用）。

## What Changes

把「舰队桥」提升为**成员回合的部署基线**，而不是 pack 的选配项：

- 任何承载舰队岗位的运行时（`carrier=worker` 的成员 pod、`carrier=cell` 的成员 preset），
  其 MCP 集合 SHALL 含 `fleet`（报数/上报/派发）与 `fleet-architect`（读编制与回合）。
- 仍然**可被收窄**：公开面（`publicFacing`）按既有 `isPublicFace` 规则裁掉
  `fleet-architect`（它属内部编排面）；个人/运维层的显式停用仍然优先。
- 非成员回合（普通聊天、外部访客）不受影响——这条基线只对「本轮跑舰队岗位」成立。

## Impact

- 受影响能力：`agent-fleet-report-lane`（归属与报数通道的载体前提）
- 受影响代码：`agent-runner/manager.js`（`#spawnPod`/`#spawn` 的 MCP 并集播种）、
  `dsh-profile.js`（聚焦 keep 集的成员分支）
- 风险：成员 pod 的工具面变大（+2 台服务器、约 7 个只读工具）；需核对上下文预算
- 不动：`PLATFORM_BASELINE_MCP` 的全局语义（那是**所有**聚焦角色，不该含内部编排面）
