# Tasks

本 change 的实现阶段未发生：缺陷在复验时已不成立（见 proposal.md 的 Outcome）。
下列步骤是 2026-11-30 实际执行的复验，用作回归基线。

## 1. 复验（全部通过）

- [x] 1.1 欢迎态通过「与谁对话」选择「柏讯 · 自适应轮动助手」。验证：控件显示该角色名。
- [x] 1.2 点「+ 新建」。验证：控件仍显示该角色（不回落「标准模式」）。
- [x] 1.3 在新建会话发送首条消息。验证：消息进入新会话；头部显示同名角色；未落进旧会话。
- [x] 1.4 刷新页面。验证：人格与模型均保持。
- [x] 1.5 CDP 模拟断网 3s 后恢复。验证：人格与模型均保持，未出现「未选择」。

## 2. 合同化

- [x] 2.1 spec delta 保留为 `agent-preset-selection` 的行为要求（选择落点/同源/重连恢复）。
  验证：`openspec validate fix-role-picker-selection-application --strict`。

## Workflow follow-up

- 若将来再次出现「选中回落」，先抓 WS 帧序（set_agent / agent_changed / session_loaded）
  再改代码；本轮未抓帧，是因为复验已全绿。
