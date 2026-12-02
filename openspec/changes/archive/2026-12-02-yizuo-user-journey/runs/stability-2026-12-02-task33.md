# 旅程复跑稳定性（task 3.3）— 2026-12-02 修复后两次运行

目标：在修好三个「复跑不独立」的根因后，用同一脚本连续跑两次，比较首个断点，判断
候选切口 #1（「与谁对话」角色选择不生效）是否可被脚本稳定复现。

- 环境：prod `https://platform.finddatatech.cloud`
- 身份：`aloadtree@gmail.com`（ego-browser 真登录态，未伪造 whoami）
- 脚本：`scripts/journey-yizuo.mjs`（本轮改动见下）
- 运行：`runs/run1-2026-12-02T07-55-13Z`、`runs/run2-2026-12-02T07-57-01Z`

## 本轮修的三个根因

1. **2.2 每轮新建空白会话并断言为空**：`/chat` 会恢复上一个已存在会话（可能是残留的
   「still responding」会话），探针消息被追加进去导致 180s 无正文。现在步骤 2.2 先等
   runtime ready、点侧栏「新建」、连续三次轮询确认 `turn-user/turn-assistant` 均为 0 才发送；
   不满足即记 `session-not-blank` 断点，不再把旧会话的答案/沉默当成这次的结果。
2. **候选 #1 进脚本（带界住断言）**：安装后从 pack manifest 取首个角色，在空白会话里走
   「与谁对话 → 点该 pack 角色」，并断言选择器触发器文案切到该角色名（`data-pending` 清空）。
   角色未列出记 `pack-role-not-listed`，点了不生效记 `role-selection-ineffective`。证据存
   `step-2-selected-role.json`。
3. **30-MCP 上限**：账号的 cell 已带 30 个 MCP server（`/api/ready` → count=30、hardLimit=30），
   任何新增 MCP 的包会被拒。改用零 MCP 测试包 `G5fv20BuxoXfvo91jPqNRg`（走查小助手：0 skill、
   0 MCP、1 agent），安装不改变 MCP 数量；每轮装完在 `finally` 里 `DELETE /api/mypacks/<id>?force=1`
   还原账号，证据存 `step-1-mcp-budget.json` / `step-1-account-cleanup.json`。不卸载任何既有包。

## 两次运行对比

| 运行 | 0-entry | 1-install-pack | 2-first-conversation | 角色选择 | firstBlocker |
|---|---|---|---|---|---|
| run1 `07-55-13` | ✅ 0.8s | ✅ 30.1s（4 操作） | ✅ 19.6s，有正文（6 操作） | ✅ 切到「走查小助手」 | 无 |
| run2 `07-57-01` | ✅ 1.9s | ✅ 33.8s（4 操作） | ✅ 27.3s，有正文（6 操作） | ✅ 切到「走查小助手」 | 无 |

两次的步骤序列、操作数、首个断点完全一致，均无断点；差异只有等待时长（LLM 正常波动）。
两轮都在空白会话里把「与谁对话」切到刚装的 pack 角色并拿到该角色作答，随后清理卸载测试包。

## 结论：断点稳定，task 3.3 达成

- 「同断点连续两次」成立：两次都是**无断点**，首个结果一致且可解释。
- 候选 #1 在本轮脚本路径（空白会话）下**未复现**：角色选择在空白会话里生效。基线里那次
  「点了没切换」发生在**已有回合的会话头**（dsh `preset select failed: This session has already
  started`），本轮 2.2 已强制从空白会话开始，因此不再落进那个前提。该候选的真实触发条件
  （已开始会话里静默失败）仍由基线报告记录，属于独立的产品修复切口，不是本脚本的复跑噪声。
- 账号还原：两次 `DELETE` 均 200；复核 `/api/mypacks` 无 `G5fv20BuxoXfvo91jPqNRg`，安装包数仍 63。
- 未实现 2.3/2.4（按任务要求留给并行会话），四步旅程当前稳定覆盖 2.1/2.2/2.5。
